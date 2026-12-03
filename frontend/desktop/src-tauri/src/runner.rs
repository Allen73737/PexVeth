//! Runs commands for Studio's terminal panel and Git view (M5).
//!
//! Commands only run inside a **trusted** workspace root: the user confirmed in a native Windows
//! dialog (which a web page cannot draw or click) that PexVeth may run commands there. Commands an
//! AI assistant proposes additionally need an explicit click in the UI before they reach this
//! module (docs/SECURITY.md §Studio). Output streams to the WebView as `process-output` events and
//! finishes with one `process-exit` event.

use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

const MAX_RUNNING: usize = 8;
const MAX_COMMAND_CHARS: usize = 8_000;

#[derive(Default)]
pub struct Runner {
    next_id: AtomicU32,
    /// Process ID → OS process ID, for cancellation.
    running: Arc<Mutex<HashMap<u32, u32>>>,
}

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
    pub fn spawn(&self, app: AppHandle, cwd: &Path, command: &str) -> Result<u32, RunnerError> {
        let command = validate_command(command)?;
        if self.running.lock().map(|m| m.len()).unwrap_or(0) >= MAX_RUNNING {
            return Err(RunnerError::TooMany);
        }
        let mut child = shell(command, cwd)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .env("FORCE_COLOR", "0")
            .env("NO_COLOR", "1")
            .spawn()
            .map_err(|e| RunnerError::Spawn(e.to_string()))?;
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        if let Ok(mut map) = self.running.lock() {
            map.insert(id, child.id());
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

    /// Stop a command and everything it started.
    pub fn kill(&self, id: u32) -> bool {
        let Some(pid) = self.running.lock().ok().and_then(|m| m.get(&id).copied()) else {
            return false;
        };
        kill_tree(pid);
        true
    }

    pub fn kill_all(&self) {
        let pids: Vec<u32> = self.running.lock().map(|m| m.values().copied().collect()).unwrap_or_default();
        for pid in pids {
            kill_tree(pid);
        }
    }
}

fn kill_tree(pid: u32) {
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

fn git(cwd: &Path, args: &[&str]) -> Result<String, RunnerError> {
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

/// Stage everything and commit. The author is whatever the user's Git config says.
pub fn git_commit(cwd: &Path, message: &str) -> Result<String, RunnerError> {
    let message = message.trim();
    if message.is_empty() {
        return Err(RunnerError::Git("commit message is empty".into()));
    }
    git(cwd, &["add", "-A"])?;
    git(cwd, &["commit", "-m", message])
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
    fn validates_commands_before_spawning() {
        let long = "x".repeat(MAX_COMMAND_CHARS + 1);
        for bad in ["", "   ", long.as_str(), "echo a\nshutdown /s", "echo\0"] {
            assert!(matches!(validate_command(bad), Err(RunnerError::InvalidCommand)), "{bad:?}");
        }
        assert_eq!(validate_command("  pnpm test  ").unwrap(), "pnpm test");
        assert!(!Runner::default().kill(42));
    }
}
