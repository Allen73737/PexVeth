//! Runs commands for Studio's terminal panel and Git view (M5).
//!
//! Commands only run inside a **trusted** workspace root: the user confirmed in a native Windows
//! dialog (which a web page cannot draw or click) that PexVeth may run commands there. Commands an
//! AI assistant proposes additionally need an explicit click in the UI before they reach this
//! module (docs/SECURITY.md §Studio). Output streams to the WebView as `process-output` events and
//! finishes with one `process-exit` event.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::process::{ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

const MAX_RUNNING: usize = 8;
const MAX_COMMAND_CHARS: usize = 8_000;

struct Proc {
    pid: u32,
    /// Present while the command accepts typed input (user commands only, until closed).
    stdin: Option<ChildStdin>,
}

#[derive(Default)]
pub struct Runner {
    next_id: AtomicU32,
    /// Process ID → OS process, for input and cancellation.
    running: Arc<Mutex<HashMap<u32, Proc>>>,
}

const MAX_INPUT_CHARS: usize = 8_000;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OutputEvent {
    id: u32,
    stream: &'static str,
    data: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ExitEvent {
    id: u32,
    code: Option<i32>,
}

#[derive(Debug, thiserror::Error)]
pub enum RunnerError {
    #[error("command is empty or too long")]
    InvalidCommand,
    #[error("too many commands are running; stop one first")]
    TooMany,
    #[error("could not start the command: {0}")]
    Spawn(String),
    #[error("Git is not installed or not on PATH")]
    GitMissing,
    #[error("{0}")]
    Git(String),
    #[error("that command has finished or no longer accepts input")]
    NoInput,
    #[error("input is too long")]
    InputTooLong,
}

fn shell(command: &str, cwd: &Path) -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = Command::new("cmd.exe");
        // /D: skip AutoRun macros. /S /C "...": run the line exactly as typed.
        cmd.raw_arg(format!("/D /S /C \"{command}\"")).current_dir(cwd).creation_flags(0x0800_0000);
        cmd
    }
    #[cfg(not(windows))]
    {
        let mut cmd = Command::new("sh");
        cmd.arg("-c").arg(command).current_dir(cwd);
        cmd
    }
}

/// One single-line command of bounded length. Newlines would let one approved line smuggle more.
pub fn validate_command(command: &str) -> Result<&str, RunnerError> {
    let command = command.trim();
    if command.is_empty() || command.chars().count() > MAX_COMMAND_CHARS || command.contains(['\0', '\r', '\n']) {
        return Err(RunnerError::InvalidCommand);
    }
    Ok(command)
}

impl Runner {
    /// `interactive` gives the command a stdin the user can type into. Commands the assistant
    /// runs never get one, so a program waiting for input can't hang an assistant step.
    pub fn spawn(&self, app: AppHandle, cwd: &Path, command: &str, interactive: bool) -> Result<u32, RunnerError> {
        let command = validate_command(command)?;
        if self.running.lock().map(|m| m.len()).unwrap_or(0) >= MAX_RUNNING {
            return Err(RunnerError::TooMany);
        }
        let mut child = shell(command, cwd)
            .stdin(if interactive { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .env("FORCE_COLOR", "0")
            .env("NO_COLOR", "1")
            .spawn()
            .map_err(|e| RunnerError::Spawn(e.to_string()))?;
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let stdin = child.stdin.take();
        if let Ok(mut map) = self.running.lock() {
            map.insert(id, Proc { pid: child.id(), stdin });
        }

        let pipes: Vec<(Box<dyn Read + Send>, &'static str)> = vec![
            (Box::new(child.stdout.take().expect("piped stdout")), "stdout"),
            (Box::new(child.stderr.take().expect("piped stderr")), "stderr"),
        ];
        let readers: Vec<_> = pipes
            .into_iter()
            .map(|(mut pipe, stream)| {
                let app = app.clone();
                std::thread::spawn(move || {
                    let mut buf = [0u8; 8192];
                    while let Ok(n) = pipe.read(&mut buf) {
                        if n == 0 {
                            break;
                        }
                        let data = String::from_utf8_lossy(&buf[..n]).into_owned();
                        let _ = app.emit("process-output", OutputEvent { id, stream, data });
                    }
                })
            })
            .collect();

        let running = Arc::clone(&self.running);
        std::thread::spawn(move || {
            let code = child.wait().ok().and_then(|s| s.code());
            for r in readers {
                let _ = r.join();
            }
            if let Ok(mut map) = running.lock() {
                map.remove(&id);
            }
            let _ = app.emit("process-exit", ExitEvent { id, code });
        });
        Ok(id)
    }

    /// Send one line of typed input. The line ending is added here, so a line can't carry more.
    pub fn write_line(&self, id: u32, line: &str) -> Result<(), RunnerError> {
        if line.chars().count() > MAX_INPUT_CHARS || line.contains(['\0', '\r', '\n']) {
            return Err(RunnerError::InputTooLong);
        }
        let mut map = self.running.lock().map_err(|_| RunnerError::NoInput)?;
        let stdin = map.get_mut(&id).and_then(|p| p.stdin.as_mut()).ok_or(RunnerError::NoInput)?;
        let ending = if cfg!(windows) { "\r\n" } else { "\n" };
        let ok = stdin.write_all(line.as_bytes()).and_then(|_| stdin.write_all(ending.as_bytes())).and_then(|_| stdin.flush());
        if ok.is_err() {
            // The program closed its input; stop offering it.
            if let Some(p) = map.get_mut(&id) {
                p.stdin = None;
            }
            return Err(RunnerError::NoInput);
        }
        Ok(())
    }

    /// Close the command's input (end of file), for programs that read until it ends.
    pub fn close_input(&self, id: u32) -> bool {
        self.running.lock().ok().and_then(|mut m| m.get_mut(&id).and_then(|p| p.stdin.take())).is_some()
    }

    /// Stop a command and everything it started.
    pub fn kill(&self, id: u32) -> bool {
        let Some(pid) = self.running.lock().ok().and_then(|m| m.get(&id).map(|p| p.pid)) else {
            return false;
        };
        kill_tree(pid);
        true
    }

    pub fn kill_all(&self) {
        let pids: Vec<u32> = self.running.lock().map(|m| m.values().map(|p| p.pid).collect()).unwrap_or_default();
        for pid in pids {
            kill_tree(pid);
        }
    }
}

pub(crate) fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(0x0800_0000)
            .status();
    }
    #[cfg(not(windows))]
    {
        let _ = Command::new("kill").args(["-TERM", &pid.to_string()]).status();
    }
}

// Git, run directly (no shell) with fixed arguments.

pub(crate) fn git(cwd: &Path, args: &[&str]) -> Result<String, RunnerError> {
    let mut cmd = Command::new("git");
    cmd.args(args).current_dir(cwd).env("GIT_TERMINAL_PROMPT", "0").stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => RunnerError::GitMissing,
        _ => RunnerError::Spawn(e.to_string()),
    })?;
    if !out.status.success() {
        let msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(RunnerError::Git(if msg.is_empty() { "git failed".into() } else { msg }));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitChange {
    pub path: String,
    /// Two-letter porcelain code, e.g. ` M`, `A `, `??`.
    pub code: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub repository: bool,
    pub branch: Option<String>,
    pub changes: Vec<GitChange>,
}

pub fn git_status(cwd: &Path) -> Result<GitStatus, RunnerError> {
    let out = match git(cwd, &["status", "--porcelain=v1", "--branch", "-z", "--untracked-files=all"]) {
        Ok(out) => out,
        Err(RunnerError::Git(msg)) if msg.contains("not a git repository") => {
            return Ok(GitStatus { repository: false, branch: None, changes: vec![] })
        }
        Err(e) => return Err(e),
    };
    Ok(parse_status(&out))
}

fn parse_status(out: &str) -> GitStatus {
    let mut branch = None;
    let mut changes = Vec::new();
    let mut parts = out.split('\0').filter(|p| !p.is_empty());
    while let Some(entry) = parts.next() {
        if let Some(head) = entry.strip_prefix("## ") {
            let name = head.split("...").next().unwrap_or(head);
            branch = Some(name.strip_prefix("No commits yet on ").unwrap_or(name).to_string());
            continue;
        }
        if entry.len() < 4 {
            continue;
        }
        let code = entry[..2].to_string();
        let path = entry[3..].to_string();
        // Renames and copies carry the original path as the next field.
        if code.starts_with('R') || code.starts_with('C') {
            parts.next();
        }
        changes.push(GitChange { path, code });
    }
    GitStatus { repository: true, branch, changes }
}

pub fn git_diff(cwd: &Path, rel: &str) -> Result<String, RunnerError> {
    let diff = git(cwd, &["diff", "HEAD", "--no-color", "--", rel]).or_else(|_| git(cwd, &["diff", "--no-color", "--", rel]))?;
    if !diff.is_empty() {
        return Ok(diff);
    }
    // Untracked files have no diff; show them as all-new.
    git(cwd, &["diff", "--no-color", "--no-index", "--", if cfg!(windows) { "NUL" } else { "/dev/null" }, rel]).or_else(|e| match e {
        // `--no-index` exits 1 when files differ, which is the expected case here.
        RunnerError::Git(msg) if msg.is_empty() || msg == "git failed" => Ok(String::new()),
        other => Err(other),
    })
}

/// Commit. With `stage_all`, everything is staged first; otherwise only what is already staged
/// is committed. The author is whatever the user's Git config says.
pub fn git_commit(cwd: &Path, message: &str, stage_all: bool) -> Result<String, RunnerError> {
    let message = message.trim();
    if message.is_empty() {
        return Err(RunnerError::Git("commit message is empty".into()));
    }
    if stage_all {
        git(cwd, &["add", "-A"])?;
    } else if git(cwd, &["diff", "--cached", "--quiet"]).is_ok() {
        // `--quiet` exits 0 when nothing is staged.
        return Err(RunnerError::Git("nothing is staged; stage some files first".into()));
    }
    git(cwd, &["commit", "-m", message])
}

const MAX_PATHS: usize = 500;

/// Paths are passed after `--` so none can be read as an option; the caller has already checked
/// each one stays inside the workspace.
fn path_args<'a>(head: &[&'a str], paths: &'a [String]) -> Result<Vec<&'a str>, RunnerError> {
    if paths.is_empty() || paths.len() > MAX_PATHS {
        return Err(RunnerError::Git(format!("choose between 1 and {MAX_PATHS} files")));
    }
    let mut args: Vec<&str> = head.to_vec();
    args.push("--");
    args.extend(paths.iter().map(String::as_str));
    Ok(args)
}

pub fn git_stage(cwd: &Path, paths: &[String]) -> Result<(), RunnerError> {
    // `-A` also stages deletions of the listed paths.
    git(cwd, &path_args(&["add", "-A"], paths)?).map(|_| ())
}

pub fn git_unstage(cwd: &Path, paths: &[String]) -> Result<(), RunnerError> {
    let has_head = git(cwd, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_ok();
    let head: &[&str] = if has_head { &["restore", "--staged"] } else { &["rm", "--cached", "--quiet", "-r"] };
    git(cwd, &path_args(head, paths)?).map(|_| ())
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GitBranch {
    pub name: String,
    pub current: bool,
}

pub fn git_branches(cwd: &Path) -> Result<Vec<GitBranch>, RunnerError> {
    let out = git(cwd, &["branch", "--list", "--no-color", "--format=%(HEAD)%09%(refname:short)"])?;
    Ok(parse_branches(&out))
}

fn parse_branches(out: &str) -> Vec<GitBranch> {
    out.lines()
        .filter_map(|line| {
            let (head, name) = line.split_once('\t')?;
            // Detached HEAD shows as "(HEAD detached at …)": not a branch you can switch to.
            (!name.is_empty() && !name.starts_with('(')).then(|| GitBranch { name: name.to_string(), current: head == "*" })
        })
        .collect()
}

/// A branch name Git accepts and that can't be mistaken for an option.
pub fn validate_branch(cwd: &Path, name: &str) -> Result<String, RunnerError> {
    let name = name.trim();
    if name.is_empty() || name.len() > 200 || name.starts_with('-') || name.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(RunnerError::Git("that isn't a valid branch name".into()));
    }
    git(cwd, &["check-ref-format", "--branch", name]).map_err(|_| RunnerError::Git("that isn't a valid branch name".into()))?;
    Ok(name.to_string())
}

/// Switch branches. Git refuses if uncommitted changes would be overwritten, and that message is
/// shown as-is; nothing is stashed or discarded behind the user's back.
pub fn git_switch(cwd: &Path, name: &str, create: bool) -> Result<(), RunnerError> {
    let name = validate_branch(cwd, name)?;
    let args: Vec<&str> = if create { vec!["switch", "-c", &name] } else { vec!["switch", &name] };
    git(cwd, &args).map(|_| ())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitInfo {
    pub hash: String,
    pub author: String,
    /// ISO 8601.
    pub date: String,
    pub subject: String,
    /// Branches and tags pointing here, as Git writes them.
    pub refs: String,
}

const LOG_PAGE: u32 = 50;

/// One page of the current branch's history, newest first; with `path`, only commits touching it.
pub fn git_log(cwd: &Path, skip: u32, path: Option<&str>) -> Result<Vec<GitCommitInfo>, RunnerError> {
    if git(cwd, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_err() {
        return Ok(vec![]); // No commits yet.
    }
    let (count, skip) = (format!("--max-count={LOG_PAGE}"), format!("--skip={skip}"));
    let mut args = vec!["log", "--no-color", "--format=%H%x1f%an%x1f%aI%x1f%D%x1f%s%x1e", &count, &skip];
    if let Some(path) = path {
        // Keeps following a file across renames.
        args.extend(["--follow", "--", path]);
    }
    Ok(parse_log(&git(cwd, &args)?))
}

fn parse_log(out: &str) -> Vec<GitCommitInfo> {
    out.split('\x1e')
        .filter_map(|entry| {
            let mut f = entry.trim_start().splitn(5, '\x1f').map(str::to_string);
            Some(GitCommitInfo { hash: f.next().filter(|h| !h.is_empty())?, author: f.next()?, date: f.next()?, refs: f.next()?, subject: f.next()? })
        })
        .collect()
}

const MAX_SHOW_BYTES: usize = 400_000;

/// One commit's message and changes. A very large diff is cut, and says so.
pub fn git_show(cwd: &Path, hash: &str) -> Result<String, RunnerError> {
    if hash.len() < 7 || hash.len() > 64 || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(RunnerError::Git("that isn't a commit".into()));
    }
    let mut out = git(cwd, &["show", "--no-color", "--stat", "--patch", "--format=%B", "--end-of-options", hash])?;
    if out.len() > MAX_SHOW_BYTES {
        let end = (0..=MAX_SHOW_BYTES).rev().find(|i| out.is_char_boundary(*i)).unwrap_or(0);
        out.truncate(end);
        out.push_str("\n[The rest of this large commit is not shown.]");
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_porcelain_status() {
        let out = "## main...origin/main [ahead 1]\0 M src/lib.rs\0?? notes.md\0R  new.rs\0old.rs\0";
        let s = parse_status(out);
        assert_eq!(s.branch.as_deref(), Some("main"));
        let paths: Vec<_> = s.changes.iter().map(|c| (c.code.as_str(), c.path.as_str())).collect();
        assert_eq!(paths, vec![(" M", "src/lib.rs"), ("??", "notes.md"), ("R ", "new.rs")]);
        assert_eq!(parse_status("## No commits yet on main\0").branch.as_deref(), Some("main"));
    }

    #[test]
    fn parses_branch_list() {
        let out = "*\tmain\n \tfeature/x\n*\t(HEAD detached at 1a2b3c)\n";
        assert_eq!(
            parse_branches(out),
            vec![GitBranch { name: "main".into(), current: true }, GitBranch { name: "feature/x".into(), current: false }]
        );
    }

    #[test]
    fn stages_commits_and_switches_branches_in_a_real_repository() {
        if git(Path::new("."), &["--version"]).is_err() {
            return; // Git not installed on this machine.
        }
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path();
        git(cwd, &["init", "-q", "-b", "main"]).unwrap();
        git(cwd, &["config", "user.email", "t@example.com"]).unwrap();
        git(cwd, &["config", "user.name", "T"]).unwrap();
        assert!(git_log(cwd, 0, None).unwrap().is_empty());
        std::fs::write(cwd.join("a.txt"), "a").unwrap();
        std::fs::write(cwd.join("b.txt"), "b").unwrap();

        assert!(git_commit(cwd, "nothing staged", false).is_err());
        git_stage(cwd, &["a.txt".into()]).unwrap();
        git_unstage(cwd, &["a.txt".into()]).unwrap(); // works before the first commit too
        git_stage(cwd, &["a.txt".into()]).unwrap();
        git_commit(cwd, "only a", false).unwrap();
        let st = git_status(cwd).unwrap();
        assert_eq!(st.changes.iter().map(|c| (c.code.as_str(), c.path.as_str())).collect::<Vec<_>>(), vec![("??", "b.txt")]);

        std::fs::write(cwd.join("a.txt"), "a2").unwrap();
        git_stage(cwd, &["a.txt".into()]).unwrap();
        git_unstage(cwd, &["a.txt".into()]).unwrap();
        assert!(git_status(cwd).unwrap().changes.iter().any(|c| c.code == " M"));

        std::fs::rename(cwd.join("a.txt"), cwd.join("c.txt")).unwrap();
        git_commit(cwd, "rename it\n\nwith a body | and bars", true).unwrap();
        let log = git_log(cwd, 0, None).unwrap();
        assert_eq!(log.iter().map(|c| c.subject.as_str()).collect::<Vec<_>>(), vec!["rename it", "only a"]);
        assert_eq!((log[0].author.as_str(), log[0].hash.len()), ("T", 40));
        assert!(log[0].refs.contains("main"));
        assert_eq!(git_log(cwd, 1, None).unwrap().len(), 1);
        assert_eq!(git_log(cwd, 0, Some("b.txt")).unwrap().len(), 1);
        let shown = git_show(cwd, &log[0].hash).unwrap();
        assert!(shown.contains("with a body | and bars") && shown.contains("c.txt"));
        for bad in ["HEAD", "--output=x", "abc", ""] {
            assert!(git_show(cwd, bad).is_err(), "{bad:?}");
        }

        assert!(path_args(&["add"], &[]).is_err());
        for bad in ["", "-x", "has space", "a..b", "x~1"] {
            assert!(git_switch(cwd, bad, true).is_err(), "{bad:?}");
        }
        git_switch(cwd, "feature/one", true).unwrap();
        assert_eq!(git_status(cwd).unwrap().branch.as_deref(), Some("feature/one"));
        git_switch(cwd, "main", false).unwrap();
        let names: Vec<_> = git_branches(cwd).unwrap().into_iter().map(|b| (b.name, b.current)).collect();
        assert_eq!(names, vec![("feature/one".to_string(), false), ("main".to_string(), true)]);
    }

    #[test]
    fn typed_input_reaches_the_program_and_closing_ends_it() {
        // `sort` reads until end of input, so it proves both the lines and the close arrive.
        let dir = tempfile::tempdir().unwrap();
        let mut child = shell("sort", dir.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let r = Runner::default();
        r.running.lock().unwrap().insert(7, Proc { pid: child.id(), stdin: child.stdin.take() });
        r.write_line(7, "pear").unwrap();
        r.write_line(7, "apple").unwrap();
        assert!(r.close_input(7));
        assert!(matches!(r.write_line(7, "late"), Err(RunnerError::NoInput)));
        let out = child.wait_with_output().unwrap();
        let text = String::from_utf8_lossy(&out.stdout);
        let lines: Vec<_> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        assert_eq!(lines, vec!["apple", "pear"]);
    }

    #[test]
    fn validates_commands_before_spawning() {
        let long = "x".repeat(MAX_COMMAND_CHARS + 1);
        for bad in ["", "   ", long.as_str(), "echo a\nshutdown /s", "echo\0"] {
            assert!(matches!(validate_command(bad), Err(RunnerError::InvalidCommand)), "{bad:?}");
        }
        assert_eq!(validate_command("  pnpm test  ").unwrap(), "pnpm test");
        assert!(!Runner::default().kill(42));
        let r = Runner::default();
        assert!(matches!(r.write_line(1, "hi"), Err(RunnerError::NoInput)));
        assert!(matches!(r.write_line(1, "a\nb"), Err(RunnerError::InputTooLong)));
        assert!(!r.close_input(1));
    }
}
