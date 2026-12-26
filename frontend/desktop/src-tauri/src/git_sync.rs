//! Git with a remote (fetch, pull, push), and worktrees for coding agents that work side by side
//! (D-039, D-040). Like runner.rs, Git is run directly with fixed arguments, in trusted folders only.
//! Nothing here ever forces a push, rewrites history or discards work in the user's own folder.

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::runner::{git, validate_branch, RunnerError};

const MAX_DIFF_BYTES: usize = 400_000;
const MAX_WORKTREES: usize = 8;

fn fail(message: impl Into<String>) -> RunnerError {
    RunnerError::Git(message.into())
}

/// A remote address may carry a password or token (`https://user:token@host/…`). It is never shown.
pub fn redact_url(url: &str) -> String {
    match url.split_once("://") {
        Some((scheme, rest)) => {
            let host_end = rest.find('/').unwrap_or(rest.len());
            match rest[..host_end].rfind('@') {
                Some(at) => format!("{scheme}://{}", &rest[at + 1..]),
                None => url.to_string(),
            }
        }
        None => url.to_string(),
    }
}

/// Git's own messages can quote the address too.
fn redact_error(err: RunnerError) -> RunnerError {
    match err {
        RunnerError::Git(msg) => RunnerError::Git(msg.split(' ').map(|w| if w.contains("://") { redact_quoted(w) } else { w.to_string() }).collect::<Vec<_>>().join(" ")),
        other => other,
    }
}

fn redact_quoted(word: &str) -> String {
    let start = word.find(|c: char| c.is_ascii_alphabetic()).unwrap_or(0);
    format!("{}{}", &word[..start], redact_url(&word[start..]))
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GitRemote {
    /// `origin`, or the only remote there is. Null when the repository has none.
    pub name: Option<String>,
    pub url: Option<String>,
    /// The branch this one follows, such as `origin/main`. Null until it is first pushed.
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
}

fn remote_name(cwd: &Path) -> Result<Option<String>, RunnerError> {
    let out = git(cwd, &["remote"])?;
    let names: Vec<&str> = out.lines().filter(|l| !l.is_empty()).collect();
    Ok(names.iter().find(|n| **n == "origin").or(names.first()).map(|n| n.to_string()))
}

pub fn git_remote(cwd: &Path) -> Result<GitRemote, RunnerError> {
    let name = remote_name(cwd)?;
    let url = match &name {
        Some(n) => git(cwd, &["remote", "get-url", "--", n]).ok().map(|u| redact_url(u.trim())),
        None => None,
    };
    let upstream = git(cwd, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]).ok().map(|u| u.trim().to_string());
    let (ahead, behind) = match &upstream {
        Some(_) => parse_counts(&git(cwd, &["rev-list", "--left-right", "--count", "HEAD...@{upstream}"])?),
        None => (0, 0),
    };
    Ok(GitRemote { name, url, upstream, ahead, behind })
}

fn parse_counts(out: &str) -> (u32, u32) {
    let mut n = out.split_whitespace().map(|x| x.parse().unwrap_or(0));
    (n.next().unwrap_or(0), n.next().unwrap_or(0))
}

pub fn git_fetch(cwd: &Path) -> Result<(), RunnerError> {
    let name = remote_name(cwd)?.ok_or_else(|| fail("this repository has no remote to fetch from"))?;
    git(cwd, &["fetch", "--prune", "--", &name]).map(|_| ()).map_err(redact_error)
}

/// Brings in the remote's commits. Without `merge`, only when nothing diverged; with it, by a merge
/// commit. A merge that conflicts is undone, so the user's files are left as they were.
pub fn git_pull(cwd: &Path, merge: bool) -> Result<(), RunnerError> {
    if !merge {
        return git(cwd, &["pull", "--ff-only"]).map(|_| ()).map_err(redact_error);
    }
    git_fetch(cwd)?;
    merge_or_undo(cwd, "@{upstream}", &["--no-edit"])
}

/// Sends this branch. The first push also sets what it follows. Never forced.
pub fn git_push(cwd: &Path) -> Result<(), RunnerError> {
    let state = git_remote(cwd)?;
    let name = state.name.ok_or_else(|| fail("this repository has no remote to push to"))?;
    if state.upstream.is_some() {
        return git(cwd, &["push"]).map(|_| ()).map_err(redact_error);
    }
    let branch = git(cwd, &["symbolic-ref", "--short", "HEAD"]).map_err(|_| fail("switch to a branch first"))?;
    git(cwd, &["push", "--set-upstream", "--", &name, branch.trim()]).map(|_| ()).map_err(redact_error)
}

fn merge_or_undo(cwd: &Path, from: &str, extra: &[&str]) -> Result<(), RunnerError> {
    let mut args = vec!["merge"];
    args.extend(extra);
    args.push(from);
    let Err(err) = git(cwd, &args) else { return Ok(()) };
    // MERGE_HEAD exists only when a merge started, so a refusal to start one has nothing to undo.
    if git(cwd, &["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]).is_err() {
        return Err(redact_error(err));
    }
    let files = git(cwd, &["diff", "--name-only", "--diff-filter=U"]).unwrap_or_default();
    git(cwd, &["merge", "--abort"])?;
    let list = files.lines().take(10).collect::<Vec<_>>().join(", ");
    Err(fail(format!("both sides changed the same lines in {list}. The merge was undone; nothing was changed.")))
}

// Worktrees. Each agent gets its own copy of the project on its own branch, in a folder beside it.

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Worktree {
    pub path: String,
    pub name: String,
    pub branch: String,
    /// Files that differ from where the agent started, committed or not.
    pub files: u32,
}

/// `C:\code\shop` keeps its agents' copies in `C:\code\shop.worktrees`.
fn worktrees_dir(root: &Path) -> Result<PathBuf, RunnerError> {
    let name = root.file_name().ok_or_else(|| fail("a drive can't be used for this"))?;
    let parent = root.parent().ok_or_else(|| fail("a drive can't be used for this"))?;
    Ok(parent.join(format!("{}.worktrees", name.to_string_lossy())))
}

/// Letters, digits and dashes: it becomes a folder and a branch name.
fn check_slug(slug: &str) -> Result<(), RunnerError> {
    let ok = !slug.is_empty() && slug.len() <= 60 && !slug.starts_with('-') && slug.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    ok.then_some(()).ok_or_else(|| fail("that name can't be used"))
}

pub fn clean_path(path: &Path) -> String {
    let s = path.display().to_string();
    s.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(s)
}

pub fn worktree_add(root: &Path, slug: &str) -> Result<PathBuf, RunnerError> {
    check_slug(slug)?;
    git(root, &["rev-parse", "--verify", "--quiet", "HEAD"]).map_err(|_| fail("commit something first; agents start from the last commit"))?;
    if worktree_list(root)?.len() >= MAX_WORKTREES {
        return Err(fail(format!("at most {MAX_WORKTREES} agents can have a copy at once; discard one first")));
    }
    let dir = worktrees_dir(root)?;
    std::fs::create_dir_all(&dir).map_err(|e| fail(e.to_string()))?;
    let path = dir.join(slug);
    let branch = validate_branch(root, &format!("agent/{slug}"))?;
    git(root, &["worktree", "add", "-b", &branch, "--", &clean_path(&path), "HEAD"])?;
    Ok(path)
}

/// Only the copies made here, never a worktree the user made themselves.
pub fn worktree_list(root: &Path) -> Result<Vec<Worktree>, RunnerError> {
    let dir = std::fs::canonicalize(worktrees_dir(root)?).ok();
    let Some(dir) = dir else { return Ok(vec![]) };
    let out = git(root, &["worktree", "list", "--porcelain"])?;
    let mut found = Vec::new();
    for entry in out.replace("\r\n", "\n").split("\n\n") {
        let field = |name: &str| entry.lines().find_map(|l| l.strip_prefix(name));
        let (Some(path), Some(branch)) = (field("worktree "), field("branch refs/heads/")) else { continue };
        let Ok(path) = std::fs::canonicalize(path) else { continue };
        if path.parent() != Some(dir.as_path()) || !branch.starts_with("agent/") {
            continue;
        }
        let files = changed_files(root, &path)?;
        found.push(Worktree { name: path.file_name().unwrap_or_default().to_string_lossy().into_owned(), path: clean_path(&path), branch: branch.to_string(), files });
    }
    Ok(found)
}

/// The copy at `path`, if it is one of ours. Everything below that changes or removes one starts here.
fn ours(root: &Path, path: &str) -> Result<Worktree, RunnerError> {
    worktree_list(root)?.into_iter().find(|w| w.path.eq_ignore_ascii_case(path)).ok_or_else(|| fail("that agent's copy no longer exists"))
}

/// Where the agent's branch left the user's, so the user's later commits don't show as the agent's.
fn start_of(root: &Path, wt: &Path) -> Result<String, RunnerError> {
    let head = git(root, &["rev-parse", "HEAD"])?;
    Ok(git(wt, &["merge-base", "HEAD", head.trim()])?.trim().to_string())
}

fn changed_files(root: &Path, wt: &Path) -> Result<u32, RunnerError> {
    let base = start_of(root, wt)?;
    let tracked = git(wt, &["diff", "--name-only", "-z", &base])?;
    let fresh = git(wt, &["ls-files", "--others", "--exclude-standard", "-z"])?;
    Ok((tracked.split('\0').chain(fresh.split('\0')).filter(|p| !p.is_empty()).count()) as u32)
}

/// Everything the agent changed, new files included.
pub fn worktree_diff(root: &Path, path: &str) -> Result<String, RunnerError> {
    let wt = PathBuf::from(ours(root, path)?.path);
    let base = start_of(root, &wt)?;
    // The copy belongs to the agent, so marking its new files is harmless and puts them in the diff.
    git(&wt, &["add", "--intent-to-add", "--all"])?;
    let mut out = git(&wt, &["diff", "--no-color", "--stat", "--patch", &base])?;
    if out.len() > MAX_DIFF_BYTES {
        let end = (0..=MAX_DIFF_BYTES).rev().find(|i| out.is_char_boundary(*i)).unwrap_or(0);
        out.truncate(end);
        out.push_str("\n[The rest of this large change is not shown.]");
    }
    Ok(out)
}

/// Commits what the agent left uncommitted in its copy, then merges its branch into the user's.
pub fn worktree_merge(root: &Path, path: &str, message: &str) -> Result<(), RunnerError> {
    let message = message.trim();
    if message.is_empty() {
        return Err(fail("commit message is empty"));
    }
    let tree = ours(root, path)?;
    let wt = Path::new(&tree.path);
    git(wt, &["add", "--all"])?;
    if git(wt, &["diff", "--cached", "--quiet"]).is_err() {
        git(wt, &["commit", "-m", message])?;
    }
    if tree.files == 0 {
        return Err(fail("this agent changed nothing"));
    }
    merge_or_undo(root, &tree.branch, &["--no-ff", "-m", message])
}

/// Deletes the agent's copy and its branch, with any work not merged. The caller has asked the user.
pub fn worktree_remove(root: &Path, path: &str) -> Result<(), RunnerError> {
    let tree = ours(root, path)?;
    git(root, &["worktree", "remove", "--force", "--", &tree.path])?;
    git(root, &["branch", "-D", "--", &tree.branch])?;
    // Leaves no empty folder beside the project; fails quietly while other copies remain.
    let _ = std::fs::remove_dir(worktrees_dir(root)?);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set_up(cwd: &Path) {
        git(cwd, &["config", "user.email", "t@example.com"]).unwrap();
        git(cwd, &["config", "user.name", "T"]).unwrap();
        // Git for Windows would otherwise check files out with other line endings than were written.
        git(cwd, &["config", "core.autocrlf", "false"]).unwrap();
    }
    fn write(dir: &Path, name: &str, text: &str) {
        std::fs::write(dir.join(name), text).unwrap();
    }
    fn commit(dir: &Path, name: &str, text: &str) {
        write(dir, name, text);
        crate::runner::git_commit(dir, name, true).unwrap();
    }

    #[test]
    fn hides_credentials_in_addresses_and_messages() {
        assert_eq!(redact_url("https://me:tok%40en@github.com/a/b@c.git"), "https://github.com/a/b@c.git");
        assert_eq!(redact_url("https://github.com/a/b.git"), "https://github.com/a/b.git");
        assert_eq!(redact_url("git@github.com:a/b.git"), "git@github.com:a/b.git");
        let RunnerError::Git(m) = redact_error(fail("unable to access 'https://me:secret@host/a.git/': nope")) else { panic!() };
        assert_eq!(m, "unable to access 'https://host/a.git/': nope");
    }

    #[test]
    fn pushes_pulls_and_undoes_a_conflicting_merge() {
        let dir = tempfile::tempdir().unwrap();
        let (server, a, b) = (dir.path().join("server.git"), dir.path().join("a"), dir.path().join("b"));
        std::fs::create_dir_all(&a).unwrap();
        git(dir.path(), &["init", "-q", "--bare", "-b", "main", "server.git"]).unwrap();
        git(&a, &["init", "-q", "-b", "main"]).unwrap();
        set_up(&a);
        commit(&a, "f.txt", "one\n");
        assert_eq!(git_remote(&a).unwrap(), GitRemote { name: None, url: None, upstream: None, ahead: 0, behind: 0 });
        assert!(git_push(&a).is_err() && git_fetch(&a).is_err());

        git(&a, &["remote", "add", "origin", &server.display().to_string()]).unwrap();
        git_push(&a).unwrap();
        assert_eq!(git_remote(&a).unwrap().upstream.as_deref(), Some("origin/main"));

        git(dir.path(), &["clone", "-q", "-c", "core.autocrlf=false", "server.git", "b"]).unwrap();
        set_up(&b);
        commit(&b, "f.txt", "two\n");
        assert_eq!(git_remote(&b).unwrap().ahead, 1);
        git_push(&b).unwrap();
        git_fetch(&a).unwrap();
        assert_eq!(git_remote(&a).unwrap().behind, 1);
        git_pull(&a, false).unwrap();
        assert_eq!(std::fs::read_to_string(a.join("f.txt")).unwrap(), "two\n");

        // Different files: a plain pull refuses, a merge works.
        commit(&a, "a.txt", "a\n");
        commit(&b, "b.txt", "b\n");
        git_push(&b).unwrap();
        assert!(git_push(&a).is_err(), "never forced");
        assert!(git_pull(&a, false).is_err());
        git_pull(&a, true).unwrap();
        assert!(a.join("b.txt").exists() && a.join("a.txt").exists());
        git_push(&a).unwrap();

        // The same line: the merge is undone and the user's version stays.
        git_pull(&b, false).unwrap();
        commit(&a, "f.txt", "mine\n");
        commit(&b, "f.txt", "theirs\n");
        git_push(&b).unwrap();
        let err = git_pull(&a, true).unwrap_err().to_string();
        assert!(err.contains("f.txt") && err.contains("undone"), "{err}");
        assert_eq!(std::fs::read_to_string(a.join("f.txt")).unwrap(), "mine\n");
        assert!(crate::runner::git_status(&a).unwrap().changes.is_empty());
    }

    #[test]
    fn gives_agents_their_own_copies_and_merges_the_chosen_one() {
        let dir = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(dir.path()).unwrap().join("shop");
        std::fs::create_dir_all(&root).unwrap();
        git(&root, &["init", "-q", "-b", "main"]).unwrap();
        set_up(&root);
        assert!(worktree_add(&root, "one").is_err(), "needs a commit to start from");
        commit(&root, "app.txt", "v1\n");
        for bad in ["", "-x", "../up", "A b", "a/b"] {
            assert!(worktree_add(&root, bad).is_err(), "{bad:?}");
        }
        let one = clean_path(&worktree_add(&root, "one").unwrap());
        let two = clean_path(&worktree_add(&root, "two").unwrap());
        assert!(worktree_add(&root, "one").is_err());

        write(Path::new(&one), "app.txt", "v2\n");
        write(Path::new(&one), "new.txt", "fresh\n");
        commit(Path::new(&two), "app.txt", "other\n");
        // The user keeps working meanwhile; that isn't counted as an agent's change.
        commit(&root, "mine.txt", "m\n");
        let counts: Vec<_> = worktree_list(&root).unwrap().into_iter().map(|w| (w.name, w.files)).collect();
        assert_eq!(counts, vec![("one".to_string(), 2), ("two".to_string(), 1)]);
        let diff = worktree_diff(&root, &one).unwrap();
        assert!(diff.contains("+fresh") && diff.contains("+v2") && !diff.contains("mine.txt"), "{diff}");
        assert_eq!(std::fs::read_to_string(root.join("app.txt")).unwrap(), "v1\n");

        worktree_merge(&root, &one, "Take one").unwrap();
        assert_eq!(std::fs::read_to_string(root.join("app.txt")).unwrap(), "v2\n");
        assert!(root.join("new.txt").exists() && root.join("mine.txt").exists());
        assert!(worktree_merge(&root, &two, "Take two").unwrap_err().to_string().contains("undone"));

        // A worktree the user made is never listed or removed.
        git(&root, &["worktree", "add", "-q", "-b", "agent/own", "../own"]).unwrap();
        let own = root.parent().unwrap().join("own");
        assert!(worktree_remove(&root, &clean_path(&own)).is_err() && own.exists());
        worktree_remove(&root, &one).unwrap();
        worktree_remove(&root, &two).unwrap();
        assert!(!Path::new(&one).exists() && !root.parent().unwrap().join("shop.worktrees").exists());
        assert!(worktree_list(&root).unwrap().is_empty());
    }
}
