//! Supervises the local engine: the PexVeth backend bundled with the app (D-012).
//!
//! The installer ships `runtime/node.exe` and `runtime/backend/server.mjs` (built by
//! `scripts/bundle-runtime.mjs`). On launch we start it on 127.0.0.1:7410 with:
//! - its database in `%APPDATA%\com.pexveth.desktop\engine\db`;
//! - signing secrets generated once and kept in Windows Credential Manager;
//! - the user's provider keys from Credential Manager (Settings → Providers);
//! - a minimal environment (no inherited secrets) and no console window.
//!
//! If something already answers on the port (a developer's `pnpm dev:backend`), we use it and
//! start nothing. The engine also exits on its own when this process disappears
//! (`PEXVETH_PARENT_PID`), so a crash never leaves it running.

use std::fs::{self, File, OpenOptions};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;

use crate::credentials::{self, CredentialError, ENGINE_API_KEY_PEPPER, ENGINE_AUTH_SECRET, PROVIDER_FIELDS};

pub const ENGINE_PORT: u16 = 7410;
const LOG_ROTATE_BYTES: u64 = 5 * 1024 * 1024;
/// How long a clean engine shutdown may take before it is killed.
const GRACEFUL_STOP: Duration = Duration::from_secs(8);
/// Variables the engine needs from the user's environment. Everything else is dropped so stray
/// secrets in the user's shell environment never reach it.
const INHERITED_ENV: &[&str] = &[
    "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "PATH",
    "COMPUTERNAME", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EngineState {
    /// Started by us and still alive.
    Running,
    /// Another process already serves the port (development backend).
    External,
    /// This build has no bundled engine (e.g. `tauri dev` before `pnpm build:runtime`).
    Unavailable,
    Stopped,
    /// Exited unexpectedly or failed to start.
    Failed,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    pub state: EngineState,
    pub port: u16,
    /// Human-readable reason for `failed`/`unavailable`. Never contains secrets.
    pub message: Option<String>,
}

pub struct Engine {
    runtime_dir: PathBuf,
    data_dir: PathBuf,
    log_path: PathBuf,
    inner: Mutex<Inner>,
}

struct Inner {
    child: Option<Child>,
    state: EngineState,
    message: Option<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum EngineError {
    #[error("{0}")]
    Credential(#[from] CredentialError),
    #[error("could not start the local engine: {0}")]
    Io(#[from] std::io::Error),
    #[error("could not generate engine secrets")]
    Random,
}

impl Engine {
    pub fn new(runtime_dir: PathBuf, data_dir: PathBuf, log_dir: PathBuf) -> Self {
        Self {
            runtime_dir,
            data_dir,
            log_path: log_dir.join("engine.log"),
            inner: Mutex::new(Inner { child: None, state: EngineState::Stopped, message: None }),
        }
    }

    fn node_exe(&self) -> PathBuf {
        self.runtime_dir.join(if cfg!(windows) { "node.exe" } else { "node" })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        // A panic while holding the lock leaves plain data behind; keep supervising.
        self.inner.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn status(&self) -> EngineStatus {
        let mut inner = self.lock();
        if let Some(child) = inner.child.as_mut() {
            if let Ok(Some(code)) = child.try_wait() {
                inner.child = None;
                inner.state = EngineState::Failed;
                inner.message = Some(format!("The local engine stopped unexpectedly ({code}). See engine.log."));
            }
        }
        EngineStatus { state: inner.state, port: ENGINE_PORT, message: inner.message.clone() }
    }

    pub fn start(&self) -> EngineStatus {
        {
            let mut inner = self.lock();
            if inner.child.is_some() {
                drop(inner);
                return self.status();
            }
            let (state, message) = match self.spawn() {
                Ok(Some(child)) => {
                    inner.child = Some(child);
                    (EngineState::Running, None)
                }
                Ok(None) if port_in_use() => (EngineState::External, None),
                Ok(None) => (
                    EngineState::Unavailable,
                    Some("This build does not include the local engine. Run `pnpm build:runtime`, or start `pnpm dev:backend`.".into()),
                ),
                Err(err) => (EngineState::Failed, Some(err.to_string())),
            };
            inner.state = state;
            inner.message = message;
        }
        self.status()
    }

    /// Ask the engine to shut down cleanly (close its stdin), so PGlite flushes and closes its
    /// files. Only if it has not exited within `GRACEFUL_STOP` is it killed: a hard kill can leave
    /// the embedded database damaged.
    pub fn stop(&self) {
        let mut inner = self.lock();
        if let Some(mut child) = inner.child.take() {
            drop(child.stdin.take());
            let deadline = std::time::Instant::now() + GRACEFUL_STOP;
            let exited = loop {
                match child.try_wait() {
                    Ok(Some(_)) => break true,
                    Ok(None) if std::time::Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
                    _ => break false,
                }
            };
            if !exited {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        inner.state = EngineState::Stopped;
        inner.message = None;
    }

    pub fn restart(&self) -> EngineStatus {
        let ours = self.lock().child.is_some();
        self.stop();
        if ours {
            wait_for_port_release();
        }
        self.start()
    }

    /// `Ok(None)` when there is nothing to start: no bundled runtime, or the port is already served.
    fn spawn(&self) -> Result<Option<Child>, EngineError> {
        let node = self.node_exe();
        let server = self.runtime_dir.join("backend").join("server.mjs");
        if !node.is_file() || !server.is_file() || port_in_use() {
            return Ok(None);
        }

        let auth_secret = ensure_secret(ENGINE_AUTH_SECRET)?;
        let pepper = ensure_secret(ENGINE_API_KEY_PEPPER)?;
        let db_dir = self.data_dir.join("db");
        fs::create_dir_all(&db_dir)?;
        let log = open_log(&self.log_path)?;

        let mut cmd = Command::new(&node);
        cmd.arg(&server)
            .current_dir(self.runtime_dir.join("backend"))
            .env_clear()
            .envs(INHERITED_ENV.iter().filter_map(|k| std::env::var_os(k).map(|v| (*k, v))))
            .env("NODE_ENV", "production")
            .env("DEPLOYMENT", "desktop")
            .env("HOST", "127.0.0.1")
            .env("PORT", ENGINE_PORT.to_string())
            .env("PGLITE_DATA_DIR", &db_dir)
            .env("MIGRATIONS_DIR", self.runtime_dir.join("backend").join("migrations"))
            .env("AUTH_TOKEN_SECRET", auth_secret)
            .env("API_KEY_PEPPER", pepper)
            .env("PEXVETH_PARENT_PID", std::process::id().to_string())
            // Kept open while the engine runs; closing it is the clean-shutdown signal.
            .stdin(Stdio::piped())
            .stdout(Stdio::from(log.try_clone()?))
            .stderr(Stdio::from(log));
        for (field, var) in PROVIDER_FIELDS {
            if let Some(value) = credentials::runtime_get(&credentials::provider_key_name(field)?)? {
                cmd.env(var, value);
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        Ok(Some(cmd.spawn()?))
    }
}

fn port_in_use() -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], ENGINE_PORT));
    TcpStream::connect_timeout(&addr, Duration::from_millis(300)).is_ok()
}

fn wait_for_port_release() {
    for _ in 0..30 {
        if !port_in_use() {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

fn ensure_secret(name: &str) -> Result<String, EngineError> {
    if let Some(existing) = credentials::runtime_get(name)? {
        return Ok(existing);
    }
    let secret = random_hex(32)?;
    credentials::runtime_set(name, &secret)?;
    Ok(secret)
}

pub fn random_hex(bytes: usize) -> Result<String, EngineError> {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).map_err(|_| EngineError::Random)?;
    Ok(buf.iter().map(|b| format!("{b:02x}")).collect())
}

fn open_log(path: &Path) -> std::io::Result<File> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    if fs::metadata(path).map(|m| m.len() > LOG_ROTATE_BYTES).unwrap_or(false) {
        let _ = fs::rename(path, path.with_extension("old.log"));
    }
    OpenOptions::new().create(true).append(true).open(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn random_hex_has_the_requested_length_and_varies() {
        let a = random_hex(32).unwrap();
        let b = random_hex(32).unwrap();
        assert_eq!(a.len(), 64);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[test]
    fn missing_runtime_is_reported_not_spawned() {
        let dir = tempfile::tempdir().unwrap();
        let engine = Engine::new(dir.path().join("runtime"), dir.path().join("data"), dir.path().join("logs"));
        let status = engine.start();
        assert!(matches!(status.state, EngineState::Unavailable | EngineState::External));
        assert!(engine.lock().child.is_none());
    }

    #[test]
    fn rotates_large_logs() {
        let dir = tempfile::tempdir().unwrap();
        let log = dir.path().join("engine.log");
        fs::write(&log, vec![b'x'; (LOG_ROTATE_BYTES + 1) as usize]).unwrap();
        open_log(&log).unwrap();
        assert!(dir.path().join("engine.old.log").exists());
        assert_eq!(fs::metadata(&log).unwrap().len(), 0);
    }
}
