//! Studio's view of the user's files (M5).
//!
//! The WebView never gets general filesystem access. It works with **workspace roots**: folders
//! the user picked in the native folder dialog. Every path argument is relative to a granted root,
//! is resolved and canonicalised here, and must stay inside that root (no `..`, no absolute paths,
//! no symlinks that lead outside). Deletes go to the Recycle Bin, never a permanent removal.
//!
//! Grants and command trust are stored under the reserved `runtime.` settings prefix, which the
//! WebView's `set_setting` cannot write (commands.rs), so a page cannot grant itself a folder.

use std::collections::BTreeSet;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Serialize;
use thiserror::Error;

use crate::local_db::LocalDb;

const ROOTS_KEY: &str = "runtime.workspace_roots";
const TRUSTED_KEY: &str = "runtime.trusted_roots";
const MAX_ROOTS: usize = 20;
pub const MAX_READ_BYTES: u64 = 5 * 1024 * 1024;
pub const MAX_WRITE_BYTES: usize = 5 * 1024 * 1024;
const MAX_LIST_ENTRIES: usize = 5_000;
const MAX_INDEX_FILES: usize = 20_000;
const MAX_SEARCH_FILE_BYTES: u64 = 1024 * 1024;
/// Folders that are almost never what someone means to browse or search.
pub const SKIPPED_DIRS: &[&str] = &[".git", "node_modules", "target", "dist", "build", ".next", ".turbo", ".venv", "__pycache__", ".pnpm-store"];

#[derive(Debug, Error)]
pub enum WorkspaceError {
    #[error("this folder is not open in Studio")]
    NotGranted,
    #[error("path is outside the workspace")]
    OutsideRoot,
    #[error("not found: {0}")]
    NotFound(String),
    #[error("already exists: {0}")]
    AlreadyExists(String),
    #[error("file is larger than {} MB", MAX_READ_BYTES / 1024 / 1024)]
    TooLarge,
    #[error("the file changed on disk since it was opened")]
    Conflict,
    #[error("commands are not allowed in this folder yet")]
    NotTrusted,
    #[error("{0}")]
    Io(String),
    #[error("{0}")]
    Storage(String),
}

impl From<std::io::Error> for WorkspaceError {
    fn from(e: std::io::Error) -> Self {
        match e.kind() {
            std::io::ErrorKind::NotFound => Self::NotFound("file or folder".into()),
            std::io::ErrorKind::AlreadyExists => Self::AlreadyExists("file or folder".into()),
            _ => Self::Io(e.to_string()),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRoot {
    pub path: String,
    pub name: String,
    pub trusted: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    /// Relative to the root, `/`-separated.
    pub path: String,
    pub kind: &'static str,
    pub size: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContent {
    pub content: String,
    pub binary: bool,
    pub size: u64,
    pub modified_ms: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    pub path: String,
    pub line: usize,
    pub text: String,
}

fn load_list(db: &LocalDb, key: &str) -> Result<Vec<String>, WorkspaceError> {
    let value = db.get_setting(key).map_err(|e| WorkspaceError::Storage(e.to_string()))?;
    Ok(value.and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default())
}

fn save_list(db: &LocalDb, key: &str, list: &[String]) -> Result<(), WorkspaceError> {
    db.set_setting(key, &serde_json::json!(list)).map_err(|e| WorkspaceError::Storage(e.to_string()))
}

fn display_name(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.display().to_string())
}

/// Windows canonical paths carry a `\\?\` prefix; strip it for display and comparisons with user input.
fn clean(path: &Path) -> String {
    let s = path.display().to_string();
    s.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(s)
}

/// Grant a folder the user just picked in the native dialog. Most recent first.
pub fn grant(db: &LocalDb, picked: &Path) -> Result<WorkspaceRoot, WorkspaceError> {
    let canonical = fs::canonicalize(picked)?;
    if !canonical.is_dir() {
        return Err(WorkspaceError::NotFound(clean(&canonical)));
    }
    let path = clean(&canonical);
    let mut roots = load_list(db, ROOTS_KEY)?;
    roots.retain(|r| !r.eq_ignore_ascii_case(&path));
    roots.insert(0, path.clone());
    roots.truncate(MAX_ROOTS);
    save_list(db, ROOTS_KEY, &roots)?;
    let trusted = is_trusted(db, &path)?;
    Ok(WorkspaceRoot { name: display_name(&canonical), path, trusted })
}

pub fn recent(db: &LocalDb) -> Result<Vec<WorkspaceRoot>, WorkspaceError> {
    let trusted = load_list(db, TRUSTED_KEY)?;
    Ok(load_list(db, ROOTS_KEY)?
        .into_iter()
        // Copies made for coding agents (git_sync.rs) are opened from their own panel.
        .filter(|p| Path::new(p).is_dir() && !Path::new(p).parent().is_some_and(|d| d.to_string_lossy().ends_with(".worktrees")))
        .map(|p| WorkspaceRoot {
            name: display_name(Path::new(&p)),
            trusted: trusted.iter().any(|t| t.eq_ignore_ascii_case(&p)),
            path: p,
        })
        .collect())
}

pub fn forget(db: &LocalDb, root: &str) -> Result<(), WorkspaceError> {
    for key in [ROOTS_KEY, TRUSTED_KEY] {
        let mut list = load_list(db, key)?;
        list.retain(|r| !r.eq_ignore_ascii_case(root));
        save_list(db, key, &list)?;
    }
    Ok(())
}

pub fn is_trusted(db: &LocalDb, root: &str) -> Result<bool, WorkspaceError> {
    Ok(load_list(db, TRUSTED_KEY)?.iter().any(|t| t.eq_ignore_ascii_case(root)))
}

/// Record trust. Only call after the user confirmed in a native dialog.
pub fn set_trusted(db: &LocalDb, root: &str, trusted: bool) -> Result<(), WorkspaceError> {
    granted_root(db, root)?;
    let mut list = load_list(db, TRUSTED_KEY)?;
    list.retain(|t| !t.eq_ignore_ascii_case(root));
    if trusted {
        list.push(root.to_string());
    }
    save_list(db, TRUSTED_KEY, &list)
}

/// The canonical root directory, if `root` is a granted workspace.
pub fn granted_root(db: &LocalDb, root: &str) -> Result<PathBuf, WorkspaceError> {
    if !load_list(db, ROOTS_KEY)?.iter().any(|r| r.eq_ignore_ascii_case(root)) {
        return Err(WorkspaceError::NotGranted);
    }
    fs::canonicalize(root).map_err(|_| WorkspaceError::NotFound(root.to_string()))
}

pub fn trusted_root(db: &LocalDb, root: &str) -> Result<PathBuf, WorkspaceError> {
    let path = granted_root(db, root)?;
    if !is_trusted(db, root)? {
        return Err(WorkspaceError::NotTrusted);
    }
    Ok(path)
}

/// Resolve a relative path inside `root`. The target need not exist; its nearest existing
/// ancestor is canonicalised, so a symlink pointing outside the root is caught.
pub fn resolve(root: &Path, rel: &str) -> Result<PathBuf, WorkspaceError> {
    // Only trailing separators are tolerated; a leading one means an absolute path, which is refused.
    let rel = rel.trim_end_matches(['/', '\\']);
    let mut joined = root.to_path_buf();
    for part in Path::new(rel).components() {
        match part {
            Component::Normal(p) => joined.push(p),
            Component::CurDir => {}
            _ => return Err(WorkspaceError::OutsideRoot),
        }
    }
    let mut existing = joined.as_path();
    let mut tail = Vec::new();
    while !existing.exists() {
        tail.push(existing.file_name().ok_or(WorkspaceError::OutsideRoot)?.to_owned());
        existing = existing.parent().ok_or(WorkspaceError::OutsideRoot)?;
    }
    let mut canonical = fs::canonicalize(existing)?;
    if !canonical.starts_with(root) {
        return Err(WorkspaceError::OutsideRoot);
    }
    for part in tail.into_iter().rev() {
        canonical.push(part);
    }
    Ok(canonical)
}

fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root).unwrap_or(path).components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/")
}

pub fn list(root: &Path, dir: &str) -> Result<Vec<DirEntry>, WorkspaceError> {
    let target = resolve(root, dir)?;
    let mut out = Vec::new();
    for entry in fs::read_dir(&target)?.flatten().take(MAX_LIST_ENTRIES) {
        let Ok(meta) = entry.metadata() else { continue };
        let path = entry.path();
        out.push(DirEntry {
            name: entry.file_name().to_string_lossy().into_owned(),
            path: relative(root, &path),
            kind: if meta.is_dir() { "dir" } else { "file" },
            size: if meta.is_dir() { 0 } else { meta.len() },
        });
    }
    // Folders first ("dir" < "file"), then case-insensitive by name.
    out.sort_by(|a, b| a.kind.cmp(b.kind).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    Ok(out)
}

fn modified_ms(meta: &fs::Metadata) -> u64 {
    meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn looks_binary(bytes: &[u8]) -> bool {
    bytes.iter().take(8000).any(|b| *b == 0)
}

pub fn read(root: &Path, rel: &str) -> Result<FileContent, WorkspaceError> {
    let path = resolve(root, rel)?;
    let meta = fs::metadata(&path).map_err(|_| WorkspaceError::NotFound(rel.to_string()))?;
    if meta.is_dir() {
        return Err(WorkspaceError::Io("that is a folder".into()));
    }
    if meta.len() > MAX_READ_BYTES {
        return Err(WorkspaceError::TooLarge);
    }
    let bytes = fs::read(&path)?;
    let binary = looks_binary(&bytes);
    let content = if binary { String::new() } else { String::from_utf8_lossy(&bytes).into_owned() };
    Ok(FileContent { content, binary, size: meta.len(), modified_ms: modified_ms(&meta) })
}

/// Write a text file. With `expected_modified_ms`, refuse when the file changed on disk since it
/// was read, so an external edit is never silently overwritten. Returns the new modified time.
pub fn write(root: &Path, rel: &str, content: &str, expected_modified_ms: Option<u64>) -> Result<u64, WorkspaceError> {
    if content.len() > MAX_WRITE_BYTES {
        return Err(WorkspaceError::TooLarge);
    }
    let path = resolve(root, rel)?;
    if let (Some(expected), Ok(meta)) = (expected_modified_ms, fs::metadata(&path)) {
        if modified_ms(&meta) != expected {
            return Err(WorkspaceError::Conflict);
        }
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    // Write beside the target and rename, so a crash mid-write never leaves a truncated file.
    let tmp = path.with_file_name(format!(".{}.pexveth-tmp", path.file_name().map(|n| n.to_string_lossy()).unwrap_or_default()));
    fs::write(&tmp, content)?;
    if let Err(e) = fs::rename(&tmp, &path) {
        let _ = fs::remove_file(&tmp);
        return Err(e.into());
    }
    Ok(modified_ms(&fs::metadata(&path)?))
}

pub fn create(root: &Path, rel: &str, dir: bool) -> Result<(), WorkspaceError> {
    let path = resolve(root, rel)?;
    if path.exists() {
        return Err(WorkspaceError::AlreadyExists(rel.to_string()));
    }
    if dir {
        fs::create_dir_all(&path)?;
    } else {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::OpenOptions::new().write(true).create_new(true).open(&path)?;
    }
    Ok(())
}

pub fn rename(root: &Path, from: &str, to: &str) -> Result<(), WorkspaceError> {
    let src = resolve(root, from)?;
    let dst = resolve(root, to)?;
    if src == root {
        return Err(WorkspaceError::OutsideRoot);
    }
    if !src.exists() {
        return Err(WorkspaceError::NotFound(from.to_string()));
    }
    if dst.exists() {
        return Err(WorkspaceError::AlreadyExists(to.to_string()));
    }
    fs::rename(src, dst)?;
    Ok(())
}

/// Move to the Recycle Bin. Never deletes permanently.
pub fn trash(root: &Path, rel: &str) -> Result<(), WorkspaceError> {
    let path = resolve(root, rel)?;
    if path == root {
        return Err(WorkspaceError::OutsideRoot);
    }
    if !path.exists() {
        return Err(WorkspaceError::NotFound(rel.to_string()));
    }
    trash::delete(&path).map_err(|e| WorkspaceError::Io(e.to_string()))
}

fn walk(root: &Path, mut visit: impl FnMut(&Path, &fs::Metadata) -> bool) {
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        let mut dirs = BTreeSet::new();
        for entry in entries.flatten() {
            let Ok(meta) = entry.metadata() else { continue };
            let path = entry.path();
            if meta.is_dir() {
                let name = entry.file_name();
                if !SKIPPED_DIRS.iter().any(|s| name.eq_ignore_ascii_case(s)) && !meta.file_type().is_symlink() {
                    dirs.insert(path);
                }
            } else if !visit(&path, &meta) {
                return;
            }
        }
        stack.extend(dirs.into_iter().rev());
    }
}

/// Every file under the root (skipping build and dependency folders), for quick open.
pub fn index(root: &Path) -> Vec<String> {
    let mut out = Vec::new();
    walk(root, |path, _| {
        out.push(relative(root, path));
        out.len() < MAX_INDEX_FILES
    });
    out.sort();
    out
}

/// Case-insensitive plain-text search across text files.
pub fn search(root: &Path, query: &str, max_results: usize) -> Vec<SearchMatch> {
    let needle = query.to_lowercase();
    let mut out = Vec::new();
    if needle.is_empty() {
        return out;
    }
    walk(root, |path, meta| {
        if meta.len() > MAX_SEARCH_FILE_BYTES {
            return true;
        }
        let mut bytes = Vec::new();
        if fs::File::open(path).and_then(|mut f| f.read_to_end(&mut bytes)).is_err() || looks_binary(&bytes) {
            return true;
        }
        let text = String::from_utf8_lossy(&bytes);
        for (i, line) in text.lines().enumerate() {
            if line.to_lowercase().contains(&needle) {
                let trimmed: String = line.trim().chars().take(240).collect();
                out.push(SearchMatch { path: relative(root, path), line: i + 1, text: trimmed });
                if out.len() >= max_results {
                    return false;
                }
            }
        }
        true
    });
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(dir.path()).unwrap();
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(root.join("src/main.rs"), "fn main() {\n    println!(\"Hello\");\n}\n").unwrap();
        fs::create_dir_all(root.join("node_modules/x")).unwrap();
        fs::write(root.join("node_modules/x/index.js"), "hello").unwrap();
        (dir, root)
    }

    #[test]
    fn rejects_paths_that_escape_the_root() {
        let (_d, root) = setup();
        for bad in ["../x", "src/../../x", "C:\\Windows\\win.ini", "/etc/passwd", "\\\\server\\share"] {
            assert!(matches!(resolve(&root, bad), Err(WorkspaceError::OutsideRoot)), "{bad}");
        }
        assert_eq!(resolve(&root, "src/main.rs").unwrap(), root.join("src").join("main.rs"));
        assert_eq!(resolve(&root, "new/dir/file.txt").unwrap(), root.join("new").join("dir").join("file.txt"));
    }

    #[test]
    fn lists_folders_first_with_relative_paths() {
        let (_d, root) = setup();
        fs::write(root.join("README.md"), "# hi").unwrap();
        let entries = list(&root, "").unwrap();
        assert_eq!(entries[0].kind, "dir");
        assert!(entries.iter().any(|e| e.path == "src" && e.kind == "dir"));
        assert!(entries.iter().any(|e| e.path == "README.md" && e.size == 4));
        assert_eq!(list(&root, "src").unwrap()[0].path, "src/main.rs");
    }

    #[test]
    fn writes_atomically_and_detects_external_changes() {
        let (_d, root) = setup();
        let file = read(&root, "src/main.rs").unwrap();
        let next = write(&root, "src/main.rs", "fn main() {}\n", Some(file.modified_ms)).unwrap();
        assert_eq!(read(&root, "src/main.rs").unwrap().content, "fn main() {}\n");
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(root.join("src/main.rs"), "changed elsewhere").unwrap();
        assert!(matches!(write(&root, "src/main.rs", "mine", Some(next)), Err(WorkspaceError::Conflict)));
        assert_eq!(fs::read_to_string(root.join("src/main.rs")).unwrap(), "changed elsewhere");
        assert!(!fs::read_dir(root.join("src")).unwrap().flatten().any(|e| e.file_name().to_string_lossy().contains("pexveth-tmp")));
    }

    #[test]
    fn flags_binary_files_and_refuses_root_operations() {
        let (_d, root) = setup();
        fs::write(root.join("blob.bin"), [0u8, 1, 2, 3]).unwrap();
        assert!(read(&root, "blob.bin").unwrap().binary);
        assert!(matches!(trash(&root, ""), Err(WorkspaceError::OutsideRoot)));
        assert!(matches!(rename(&root, "", "x"), Err(WorkspaceError::OutsideRoot)));
    }

    #[test]
    fn creates_renames_and_reports_conflicts() {
        let (_d, root) = setup();
        create(&root, "docs/notes.md", false).unwrap();
        assert!(matches!(create(&root, "docs/notes.md", false), Err(WorkspaceError::AlreadyExists(_))));
        rename(&root, "docs/notes.md", "docs/todo.md").unwrap();
        assert!(root.join("docs/todo.md").exists());
        create(&root, "empty", true).unwrap();
        assert!(root.join("empty").is_dir());
    }

    #[test]
    fn index_and_search_skip_dependency_folders() {
        let (_d, root) = setup();
        assert_eq!(index(&root), vec!["src/main.rs".to_string()]);
        let hits = search(&root, "HELLO", 10);
        assert_eq!(hits.len(), 1);
        assert_eq!((hits[0].path.as_str(), hits[0].line), ("src/main.rs", 2));
    }

    #[test]
    fn grants_are_required_and_recorded() {
        let (_d, root) = setup();
        let dbdir = tempfile::tempdir().unwrap();
        let db = LocalDb::open(&dbdir.path().join("t.db")).unwrap();
        let path = clean(&root);
        assert!(matches!(granted_root(&db, &path), Err(WorkspaceError::NotGranted)));
        let granted = grant(&db, &root).unwrap();
        assert!(!granted.trusted);
        assert!(granted_root(&db, &granted.path).is_ok());
        assert!(matches!(trusted_root(&db, &granted.path), Err(WorkspaceError::NotTrusted)));
        set_trusted(&db, &granted.path, true).unwrap();
        assert!(trusted_root(&db, &granted.path).is_ok());
        forget(&db, &granted.path).unwrap();
        assert!(recent(&db).unwrap().is_empty());
    }
}
