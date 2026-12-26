//! Real terminals for Studio (ConPTY): a shell, or one of a fixed list of AI coding tools, in a
//! trusted workspace folder. Full-screen programs, colours and arrow keys work. Like every command,
//! they need the native "trust this folder" confirmation first, and they end when PexVeth closes.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::runner::{kill_tree, RunnerError};

const MAX_OPEN: usize = 8;
const MAX_WRITE_BYTES: usize = 1_000_000;

/// The only programs that can be started by name: (command, name shown).
const TOOLS: [(&str, &str); 7] = [
    ("claude", "Claude Code"),
    ("codex", "Codex CLI"),
    ("gemini", "Gemini CLI"),
    ("agy", "Antigravity CLI"),
    ("opencode", "OpenCode"),
    ("cursor-agent", "Cursor CLI"),
    ("aider", "Aider"),
];

#[derive(Clone, Serialize, Debug, PartialEq)]
pub struct Tool {
    pub id: &'static str,
    pub name: &'static str,
}

struct Term {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    pid: Option<u32>,
}

#[derive(Default)]
pub struct Terminals {
    next_id: AtomicU32,
    open: Arc<Mutex<HashMap<u32, Term>>>,
}

#[derive(Clone, Serialize)]
pub struct Output {
    id: u32,
    data: String,
}

#[derive(Clone, Serialize)]
pub struct Exit {
    id: u32,
    code: u32,
}

pub(crate) fn find_on_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    let names: &[&str] = if cfg!(windows) { &[".exe", ".cmd", ".bat"] } else { &[""] };
    std::env::split_paths(&path).flat_map(|dir| names.iter().map(move |ext| dir.join(format!("{name}{ext}")))).find(|p| p.is_file())
}

/// Which of the known AI coding tools are installed.
pub fn installed_tools() -> Vec<Tool> {
    TOOLS.iter().filter(|(id, _)| find_on_path(id).is_some()).map(|&(id, name)| Tool { id, name }).collect()
}

fn command(tool: Option<&str>, cwd: &Path) -> Result<CommandBuilder, RunnerError> {
    let mut cmd = match tool {
        None if cfg!(windows) => {
            let mut c = CommandBuilder::new("powershell.exe");
            c.arg("-NoLogo");
            c
        }
        None => CommandBuilder::new("sh"),
        Some(id) => {
            let known = TOOLS.iter().any(|(t, _)| *t == id);
            let path = known.then(|| find_on_path(id)).flatten().ok_or_else(|| RunnerError::Spawn("that tool is not installed".into()))?;
            let script = path.extension().is_some_and(|e| !e.eq_ignore_ascii_case("exe")) && cfg!(windows);
            if script {
                // Tools installed with npm are .cmd files, which only cmd.exe can start.
                let mut c = CommandBuilder::new("cmd.exe");
                c.args(["/D", "/C"]);
                c.arg(path);
                c
            } else {
                CommandBuilder::new(path)
            }
        }
    };
    cmd.cwd(cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    Ok(cmd)
}

fn spawn_error(e: impl std::fmt::Display) -> RunnerError {
    RunnerError::Spawn(e.to_string())
}

/// Takes the complete characters from `buf`; a character split between two reads waits for the rest.
fn take_text(buf: &mut Vec<u8>) -> String {
    let end = match std::str::from_utf8(buf) {
        Ok(_) => buf.len(),
        Err(e) if e.error_len().is_none() => e.valid_up_to(),
        Err(_) => buf.len(),
    };
    let rest = buf.split_off(end);
    let text = String::from_utf8_lossy(buf).into_owned();
    *buf = rest;
    text
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols: cols.clamp(2, 500), rows: rows.clamp(2, 300), pixel_width: 0, pixel_height: 0 }
}

impl Terminals {
    pub fn open(&self, app: AppHandle, cwd: &Path, tool: Option<&str>, cols: u16, rows: u16) -> Result<u32, RunnerError> {
        let exit_app = app.clone();
        self.start(
            command(tool, cwd)?,
            size(cols, rows),
            move |id, data| {
                let _ = app.emit_to("main", "pty-output", Output { id, data });
            },
            move |id, code| {
                let _ = exit_app.emit_to("main", "pty-exit", Exit { id, code });
            },
        )
    }

    fn start(
        &self,
        cmd: CommandBuilder,
        size: PtySize,
        on_output: impl Fn(u32, String) + Send + 'static,
        on_exit: impl Fn(u32, u32) + Send + 'static,
    ) -> Result<u32, RunnerError> {
        if self.open.lock().map(|m| m.len()).unwrap_or(0) >= MAX_OPEN {
            return Err(RunnerError::TooMany);
        }
        let pair = native_pty_system().openpty(size).map_err(spawn_error)?;
        let mut child = pair.slave.spawn_command(cmd).map_err(spawn_error)?;
        drop(pair.slave);
        let mut reader = pair.master.try_clone_reader().map_err(spawn_error)?;
        let writer = pair.master.take_writer().map_err(spawn_error)?;
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        if let Ok(mut open) = self.open.lock() {
            open.insert(id, Term { master: pair.master, writer, pid: child.process_id() });
        }
        let reading = std::thread::spawn(move || {
            let (mut chunk, mut pending) = ([0u8; 16_384], Vec::new());
            while let Ok(n) = reader.read(&mut chunk) {
                if n == 0 {
                    break;
                }
                pending.extend_from_slice(&chunk[..n]);
                let text = take_text(&mut pending);
                if !text.is_empty() {
                    on_output(id, text);
                }
            }
        });
        let open = Arc::clone(&self.open);
        std::thread::spawn(move || {
            let code = child.wait().map(|s| s.exit_code()).unwrap_or(1);
            // Dropping the console ends the reader, after it has delivered what is left.
            let gone = open.lock().ok().and_then(|mut m| m.remove(&id));
            drop(gone);
            let _ = reading.join();
            on_exit(id, code);
        });
        Ok(id)
    }

    pub fn write(&self, id: u32, data: &str) -> Result<(), RunnerError> {
        if data.len() > MAX_WRITE_BYTES {
            return Err(RunnerError::InputTooLong);
        }
        let mut open = self.open.lock().map_err(|_| RunnerError::NoInput)?;
        let term = open.get_mut(&id).ok_or(RunnerError::NoInput)?;
        term.writer.write_all(data.as_bytes()).and_then(|()| term.writer.flush()).map_err(|_| RunnerError::NoInput)
    }

    pub fn resize(&self, id: u32, cols: u16, rows: u16) {
        if let Some(term) = self.open.lock().ok().as_ref().and_then(|m| m.get(&id)) {
            let _ = term.master.resize(size(cols, rows));
        }
    }

    /// Ends a terminal and everything it started.
    pub fn close(&self, id: u32) {
        let pid = self.open.lock().ok().and_then(|m| m.get(&id).and_then(|t| t.pid));
        if let Some(pid) = pid {
            kill_tree(pid);
        }
    }

    pub fn close_all(&self) {
        let ids: Vec<u32> = self.open.lock().map(|m| m.keys().copied().collect()).unwrap_or_default();
        for id in ids {
            self.close(id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    #[test]
    fn keeps_characters_whole_across_reads() {
        let mut buf = "é✓".as_bytes()[..3].to_vec();
        assert_eq!(take_text(&mut buf), "é");
        buf.extend_from_slice(&"é✓".as_bytes()[3..]);
        assert_eq!(take_text(&mut buf), "✓");
        let mut bad = vec![0xff, b'a'];
        assert_eq!(take_text(&mut bad), "\u{fffd}a");
        assert!(bad.is_empty());
    }

    #[test]
    fn only_known_tools_can_be_named() {
        for bad in ["cmd", "powershell", "../claude", "claude & calc"] {
            assert!(matches!(command(Some(bad), Path::new(".")), Err(RunnerError::Spawn(_))), "{bad}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn runs_a_real_console_that_takes_input_and_reports_its_exit() {
        let terms = Terminals::default();
        let (tx, rx) = mpsc::channel();
        let (done_tx, done) = mpsc::channel();
        let mut cmd = CommandBuilder::new("cmd.exe");
        cmd.args(["/D", "/Q"]);
        let id = terms
            .start(
                cmd,
                size(80, 24),
                move |_, s| {
                    let _ = tx.send(s);
                },
                move |_, code| {
                    let _ = done_tx.send(code);
                },
            )
            .unwrap();
        // ConPTY asks where the cursor is, and waits for the terminal's answer before it goes on.
        terms.write(id, "\x1b[1;1R").unwrap();
        terms.write(id, "set /a 6*7\r").unwrap();
        let (start, mut seen) = (Instant::now(), String::new());
        while !seen.contains("42") && start.elapsed() < Duration::from_secs(20) {
            seen.push_str(&rx.recv_timeout(Duration::from_millis(500)).unwrap_or_default());
        }
        assert!(seen.contains("42"), "{seen:?}");
        terms.resize(id, 120, 40);
        terms.write(id, "exit 3\r").unwrap();
        assert_eq!(done.recv_timeout(Duration::from_secs(20)).unwrap(), 3);
        assert!(matches!(terms.write(id, "late"), Err(RunnerError::NoInput)));
    }
}
