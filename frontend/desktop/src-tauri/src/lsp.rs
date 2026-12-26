//! Language servers for Studio: go to definition, references, help and live errors (D-051).
//!
//! Only programs from the list below are started, only in a trusted folder, and only if the user
//! installed them: PexVeth downloads none. This module carries messages; Studio understands them.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::pty::find_on_path;
use crate::runner::{kill_tree, RunnerError};

const MAX_RUNNING: usize = 6;
const MAX_MESSAGE_BYTES: usize = 32 * 1024 * 1024;

/// (id, program, arguments)
const SERVERS: [(&str, &str, &[&str]); 5] = [
    ("typescript", "typescript-language-server", &["--stdio"]),
    ("python", "pyright-langserver", &["--stdio"]),
    ("rust", "rust-analyzer", &[]),
    ("go", "gopls", &[]),
    ("c", "clangd", &[]),
];

struct Server {
    pid: u32,
    stdin: Arc<Mutex<ChildStdin>>,
}

#[derive(Default)]
pub struct LanguageServers {
    next_id: AtomicU32,
    running: Arc<Mutex<HashMap<u32, Server>>>,
}

#[derive(Clone, Serialize)]
struct Message {
    id: u32,
    message: String,
}

#[derive(Clone, Serialize)]
struct Exit {
    id: u32,
}

/// The project's own copy first, so its version is the one that answers.
fn find(root: &Path, program: &str) -> Option<PathBuf> {
    let local = root.join("node_modules").join(".bin").join(if cfg!(windows) { format!("{program}.cmd") } else { program.to_string() });
    local.is_file().then_some(local).or_else(|| find_on_path(program))
}

pub fn installed(root: &Path) -> Vec<&'static str> {
    SERVERS.iter().filter(|(_, program, _)| find(root, program).is_some()).map(|(id, _, _)| *id).collect()
}

/// One message: headers, an empty line, then as many bytes as the headers said.
fn read_message(from: &mut impl BufRead) -> Option<String> {
    let mut length = None;
    loop {
        let mut line = String::new();
        if from.read_line(&mut line).ok()? == 0 {
            return None;
        }
        let line = line.trim_end();
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("content-length") {
                length = value.trim().parse::<usize>().ok();
            }
        }
    }
    let mut body = vec![0; length.filter(|n| *n <= MAX_MESSAGE_BYTES)?];
    from.read_exact(&mut body).ok()?;
    Some(String::from_utf8_lossy(&body).into_owned())
}

fn write_message(to: &mut impl Write, message: &str) -> std::io::Result<()> {
    write!(to, "Content-Length: {}\r\n\r\n{message}", message.len())?;
    to.flush()
}

impl LanguageServers {
    pub fn start(&self, app: AppHandle, root: &Path, server: &str) -> Result<u32, RunnerError> {
        let exit_app = app.clone();
        self.launch(
            root,
            server,
            move |id, message| {
                let _ = app.emit_to("main", "lsp-message", Message { id, message });
            },
            move |id| {
                let _ = exit_app.emit_to("main", "lsp-exit", Exit { id });
            },
        )
    }

    fn launch(
        &self,
        root: &Path,
        server: &str,
        on_message: impl Fn(u32, String) + Send + 'static,
        on_exit: impl Fn(u32) + Send + 'static,
    ) -> Result<u32, RunnerError> {
        let (_, program, args) = SERVERS.iter().find(|(id, _, _)| *id == server).ok_or_else(|| RunnerError::Spawn("unknown language server".into()))?;
        let path = find(root, program).ok_or_else(|| RunnerError::Spawn(format!("{program} is not installed")))?;
        if self.running.lock().map(|m| m.len()).unwrap_or(0) >= MAX_RUNNING {
            return Err(RunnerError::TooMany);
        }
        let mut cmd = Command::new(path);
        cmd.args(*args).current_dir(root).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let mut child = cmd.spawn().map_err(|e| RunnerError::Spawn(e.to_string()))?;
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let stdin = Arc::new(Mutex::new(child.stdin.take().expect("piped stdin")));
        let mut stdout = BufReader::new(child.stdout.take().expect("piped stdout"));
        if let Ok(mut map) = self.running.lock() {
            map.insert(id, Server { pid: child.id(), stdin });
        }
        let running = Arc::clone(&self.running);
        std::thread::spawn(move || {
            while let Some(message) = read_message(&mut stdout) {
                on_message(id, message);
            }
            // Its output ended, or stopped making sense: either way it is of no more use.
            let pid = running.lock().ok().and_then(|mut m| m.remove(&id)).map(|s| s.pid);
            if let Some(pid) = pid.filter(|_| !matches!(child.try_wait(), Ok(Some(_)))) {
                kill_tree(pid);
            }
            let _ = child.wait();
            on_exit(id);
        });
        Ok(id)
    }

    pub fn send(&self, id: u32, message: &str) -> Result<(), RunnerError> {
        if message.len() > MAX_MESSAGE_BYTES {
            return Err(RunnerError::InputTooLong);
        }
        // The list isn't kept locked while a busy server is slow to read.
        let stdin = self.running.lock().ok().and_then(|m| m.get(&id).map(|s| Arc::clone(&s.stdin))).ok_or(RunnerError::NoInput)?;
        let mut stdin = stdin.lock().map_err(|_| RunnerError::NoInput)?;
        write_message(&mut *stdin, message).map_err(|_| RunnerError::NoInput)
    }

    pub fn stop(&self, id: u32) {
        let pid = self.running.lock().ok().and_then(|m| m.get(&id).map(|s| s.pid));
        if let Some(pid) = pid {
            kill_tree(pid);
        }
    }

    pub fn stop_all(&self) {
        let ids: Vec<u32> = self.running.lock().map(|m| m.keys().copied().collect()).unwrap_or_default();
        for id in ids {
            self.stop(id);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_messages_by_bytes_not_characters() {
        let mut wire = Vec::new();
        write_message(&mut wire, "{\"a\":\"é\"}").unwrap();
        write_message(&mut wire, "{}").unwrap();
        assert!(wire.starts_with(b"Content-Length: 10\r\n\r\n"));
        let mut from = &wire[..];
        assert_eq!(read_message(&mut from).as_deref(), Some("{\"a\":\"é\"}"));
        assert_eq!(read_message(&mut from).as_deref(), Some("{}"));
        assert_eq!(read_message(&mut from), None);
        assert_eq!(read_message(&mut &b"Content-Type: x\r\ncontent-length: 2\r\n\r\n{}"[..]).as_deref(), Some("{}"));
        for bad in ["Content-Length: 99999999999\r\n\r\n", "Content-Length: 9\r\n\r\n{}", "hello\r\n\r\n", ""] {
            assert_eq!(read_message(&mut bad.as_bytes()), None, "{bad}");
        }
    }

    #[test]
    fn starts_only_known_servers() {
        let all = LanguageServers::default();
        let err = all.launch(Path::new("."), "powershell", |_, _| {}, |_| {}).unwrap_err();
        assert!(err.to_string().contains("unknown"));
        assert!(matches!(all.send(1, "{}"), Err(RunnerError::NoInput)));
    }

    /// A stand-in in the project's own folder that answers with what it was sent.
    #[cfg(unix)]
    #[test]
    fn talks_to_the_projects_own_server_and_notices_its_end() {
        use std::os::unix::fs::PermissionsExt;
        use std::sync::mpsc::channel;
        use std::time::Duration;
        let root = std::env::temp_dir().join(format!("pexveth-lsp-{}", std::process::id()));
        let bin = root.join("node_modules/.bin");
        std::fs::create_dir_all(&bin).unwrap();
        let program = bin.join("typescript-language-server");
        std::fs::write(&program, "#!/bin/sh\nexec cat\n").unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(installed(&root).contains(&"typescript"));

        let all = LanguageServers::default();
        let ((said, says), (over, ends)) = (channel(), channel());
        let id = all.launch(&root, "typescript", move |_, m| said.send(m).unwrap(), move |id| over.send(id).unwrap()).unwrap();
        all.send(id, "{\"id\":1}").unwrap();
        assert_eq!(says.recv_timeout(Duration::from_secs(5)).unwrap(), "{\"id\":1}");
        all.stop(id);
        assert_eq!(ends.recv_timeout(Duration::from_secs(5)).unwrap(), id);
        assert!(all.send(id, "{}").is_err());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
