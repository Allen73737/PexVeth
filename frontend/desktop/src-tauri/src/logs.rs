//! What went wrong, kept on this PC (D-042). The app writes its own errors and crashes to `app.log`,
//! next to the engine's `engine.log`. Nothing is sent anywhere: Settings → Diagnostics shows the logs
//! and makes a report the user reads, copies and posts themselves.

use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const ROTATE_BYTES: u64 = 1024 * 1024;
const MAX_ENTRY: usize = 8_000;
const MAX_READ: u64 = 256 * 1024;

pub struct Logs {
    dir: PathBuf,
    /// Keeps two threads from writing over each other.
    file: Mutex<()>,
    /// The last run ended without closing properly.
    pub crashed: bool,
}

impl Logs {
    pub fn open(dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&dir);
        let marker = dir.join("running");
        let crashed = marker.exists();
        let _ = fs::write(&marker, "PexVeth is running. If this file is still here at the next start, the last run crashed.");
        Self { dir, file: Mutex::new(()), crashed }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// Call when the app closes normally.
    pub fn closed(&self) {
        let _ = fs::remove_file(self.dir.join("running"));
    }

    /// Never fails: a problem with the log must not become a problem with the app.
    pub fn write(&self, level: &str, message: &str) {
        // A panic while writing must not lose the panic's own entry.
        let _guard = self.file.lock().unwrap_or_else(|p| p.into_inner());
        let path = self.dir.join("app.log");
        if fs::metadata(&path).is_ok_and(|m| m.len() > ROTATE_BYTES) {
            let _ = fs::rename(&path, self.dir.join("app.old.log"));
        }
        let level: String = level.chars().filter(|c| c.is_ascii_alphabetic()).take(8).collect();
        let text: String = redact(message).chars().take(MAX_ENTRY).collect();
        // Indented, so a message can't pass itself off as another entry.
        let text = text.trim_end().replace('\r', "").replace('\n', "\n    ");
        if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(f, "{} {level} {text}", utc(SystemTime::now()));
        }
    }

    /// The end of one log, with anything private removed.
    pub fn tail(&self, name: &str) -> std::io::Result<String> {
        if !matches!(name, "app" | "engine") {
            return Err(std::io::ErrorKind::NotFound.into());
        }
        let mut file = match File::open(self.dir.join(format!("{name}.log"))) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(String::new()),
            Err(e) => return Err(e),
        };
        let len = file.metadata()?.len();
        let from = len.saturating_sub(MAX_READ);
        file.seek(SeekFrom::Start(from))?;
        let mut bytes = vec![];
        file.take(MAX_READ).read_to_end(&mut bytes)?;
        let text = String::from_utf8_lossy(&bytes);
        // The first line is probably cut in half.
        let whole = if from > 0 { text.split_once('\n').map_or("", |(_, rest)| rest) } else { &text };
        Ok(redact(whole))
    }
}

/// Removes what a log should never pass on: email addresses, keys and tokens, and the user's name in paths.
pub fn redact(text: &str) -> String {
    let home = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")).unwrap_or_default();
    redact_with(text, &home)
}

fn redact_with(text: &str, home: &str) -> String {
    let mut text = text.to_string();
    if home.len() > 3 {
        // JSON logs double each backslash.
        for h in [home.replace('\\', "\\\\"), home.to_string(), home.replace('\\', "/")] {
            text = replace_ignoring_case(&text, &h, "~");
        }
    }
    let mut out = String::with_capacity(text.len());
    let mut word = String::new();
    for c in text.chars().chain(['\n']) {
        if c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | '@' | '+' | '%') {
            word.push(c);
        } else {
            out.push_str(hide(&word).unwrap_or(&word));
            word.clear();
            out.push(c);
        }
    }
    out.pop();
    out
}

fn hide(word: &str) -> Option<&'static str> {
    if word.split_once('@').is_some_and(|(user, host)| !user.is_empty() && host.contains('.')) {
        return Some("[email]");
    }
    const KEYS: &[&str] = &["sk-", "sk_", "gsk_", "pxv_", "pk_", "ghp_", "gho_", "ghs_", "github_pat_", "glpat-", "xoxb-", "xoxp-", "hf_", "AIza", "AKIA", "eyJ", "nvapi-", "csk-"];
    if word.len() >= 12 && KEYS.iter().any(|k| word.starts_with(k)) {
        return Some("[key]");
    }
    // Long runs of mixed letters and digits are tokens or hashes. Ids here have a short prefix and "_".
    let mixed = word.chars().any(|c| c.is_ascii_digit()) && word.chars().any(|c| c.is_ascii_alphabetic());
    let solid = word.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '+' | '%'));
    let uuid = word.len() == 36 && word.split('-').map(str::len).eq([8, 4, 4, 4, 12]);
    (word.len() >= 32 && mixed && solid && !uuid).then_some("[hidden]")
}

fn replace_ignoring_case(text: &str, what: &str, with: &str) -> String {
    let (lower, needle) = (text.to_ascii_lowercase(), what.to_ascii_lowercase());
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while let Some(i) = lower[at..].find(&needle) {
        out.push_str(&text[at..at + i]);
        out.push_str(with);
        at += i + needle.len();
    }
    out.push_str(&text[at..]);
    out
}

/// "2026-12-26T11:38:00Z", from the days since 1970 (Howard Hinnant's method).
fn utc(time: SystemTime) -> String {
    let secs = time.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs()) as i64;
    let (days, s) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{:02}T{:02}:{:02}:{:02}Z", doy - (153 * mp + 2) / 5 + 1, s / 3_600, s / 60 % 60, s % 60)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn hides_what_is_private_and_keeps_what_helps() {
        let home = r"C:\Users\Ann Lee";
        let out = redact_with(r#"open C:\Users\Ann Lee\app\a.ts and c:/users/ann lee/b, "C:\\Users\\Ann Lee\\db" for ann@example.com key=sk-abc123def456 Bearer eyJhbGciOi.abc.def t=0123456789abcdef0123456789abcdef"#, home);
        assert_eq!(out, r#"open ~\app\a.ts and ~/b, "~\\db" for [email] key=[key] Bearer [key] t=[hidden]"#);
        let kept = "Error at useReply.ts:42:7 usr_01ABC react-dom@19 550e8400-e29b-41d4-a716-446655440000 127.0.0.1:7410";
        assert_eq!(redact_with(kept, home), kept);
        assert_eq!(redact_with("naïve ✓ C:\\Users\\Ann Lee", home), "naïve ✓ ~");
    }

    #[test]
    fn keeps_entries_apart_and_notices_a_crash() {
        let dir = tempfile::tempdir().unwrap();
        let logs = Logs::open(dir.path().join("logs"));
        assert!(!logs.crashed);
        logs.write("error", "first\n2020-01-01T00:00:00Z error forged");
        logs.write("in fo!", "second");
        let text = logs.tail("app").unwrap();
        assert!(text.contains(" error first\n    2020-01-01") && text.contains(" info second\n"), "{text}");
        assert!(logs.tail("../app").is_err() && logs.tail("engine").unwrap().is_empty());
        // Not closed: the next start sees a crash. Closed: it doesn't.
        let again = Logs::open(dir.path().join("logs"));
        assert!(again.crashed);
        again.closed();
        assert!(!Logs::open(dir.path().join("logs")).crashed);
    }

    #[test]
    fn rotates_and_reads_only_whole_lines_from_the_end() {
        let dir = tempfile::tempdir().unwrap();
        let logs = Logs::open(dir.path().into());
        fs::write(dir.path().join("app.log"), "line of text\n".repeat(90_000)).unwrap();
        let tail = logs.tail("app").unwrap();
        assert!(tail.len() <= MAX_READ as usize && tail.starts_with("line of text"));
        logs.write("info", "new");
        assert!(dir.path().join("app.old.log").exists() && logs.tail("app").unwrap().lines().count() == 1);
    }

    #[test]
    fn writes_the_date() {
        assert_eq!(utc(UNIX_EPOCH + Duration::from_secs(951_782_399)), "2000-02-28T23:59:59Z");
        assert_eq!(utc(UNIX_EPOCH + Duration::from_secs(951_782_400)), "2000-02-29T00:00:00Z");
        assert_eq!(utc(UNIX_EPOCH + Duration::from_secs(1_798_285_080)), "2026-12-26T11:38:00Z");
    }
}
