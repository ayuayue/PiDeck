//! Remote Git edits target one file, a reviewed index, or the current branch's upstream.
use super::{ApiError, ApiResult, access::secret};
use base64::prelude::*;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

#[cfg(test)]
mod sync_tests;
#[cfg(test)]
mod tests;
mod upstream;

fn conflict(reason: &str) -> ApiError {
    ApiError(409, reason.into())
}

fn unsupported() -> ApiError {
    conflict("远程写入仅支持普通 Git 仓库根目录，请在电脑上处理子目录、链接或特殊仓库")
}

fn changed() -> ApiError {
    conflict("暂存区或分支已变化，请刷新并重新确认")
}

// Do not let the desktop's own Git environment redirect this command to another index or repository.
fn command(root: &Path) -> Command {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(root);
    for (key, _) in std::env::vars_os() {
        let name = key.to_string_lossy().to_ascii_uppercase();
        if name.starts_with("GIT_")
            && !matches!(name.as_str(), "GIT_CONFIG_GLOBAL" | "GIT_CONFIG_SYSTEM")
        {
            cmd.env_remove(key);
        }
    }
    cmd.env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_LITERAL_PATHSPECS", "1");
    #[cfg(test)]
    cmd.env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", root.join(".git/test-global"))
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("GIT_AUTHOR_NAME", "Test")
        .env("GIT_COMMITTER_NAME", "Test")
        .env("GIT_AUTHOR_EMAIL", "test@example.invalid")
        .env("GIT_COMMITTER_EMAIL", "test@example.invalid");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd
}

// Drain stdout independently so neither a full pipe nor a stuck filter can block the gateway.
fn execute(mut cmd: Command) -> ApiResult<(i32, String)> {
    const LIMIT: u64 = 8 * 1024 * 1024;
    let failure = || conflict("Git 操作失败，请在电脑上检查仓库、签名和本机校验");
    let mut child = cmd
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| conflict("无法启动 Git，请在电脑上检查安装"))?;
    let deadline = Instant::now() + Duration::from_secs(45);
    let result = (|| {
        let stdout = child.stdout.take().ok_or_else(failure)?;
        let (tx, rx) = mpsc::channel();
        thread::Builder::new()
            .spawn(move || {
                let mut bytes = Vec::new();
                let read = stdout.take(LIMIT + 1).read_to_end(&mut bytes);
                let _ = tx.send(read.map(|_| bytes));
            })
            .map_err(|_| failure())?;
        let timeout = || conflict("Git 操作超时，请在电脑上确认仓库状态");
        let bytes = rx
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .map_err(|_| timeout())?
            .map_err(|_| failure())?;
        if bytes.len() as u64 > LIMIT {
            return Err(ApiError(413, "Git 变更过多，请在电脑上处理".into()));
        }
        loop {
            if let Some(status) = child.try_wait().map_err(|_| failure())? {
                return Ok((
                    status.code().ok_or_else(failure)?,
                    String::from_utf8(bytes).map_err(|_| unsupported())?,
                ));
            }
            if Instant::now() >= deadline {
                return Err(timeout());
            }
            thread::sleep(Duration::from_millis(5));
        }
    })();
    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result
}

fn metadata(path: &Path) -> ApiResult<Option<fs::Metadata>> {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(unsupported()),
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err(unsupported()); // Includes junctions and other reparse points.
        }
    }
    if meta.is_symlink() {
        return Err(unsupported());
    }
    Ok(Some(meta))
}

// A missing leaf can be a tracked deletion. Git's index must still identify exactly one file.
fn check_path(root: &Path, rel: &str) -> ApiResult<()> {
    if rel.len() > 4096
        || rel.trim() != rel
        || rel.contains(['\\', ':', '*', '?', '[', ']'])
        || rel.chars().any(char::is_control)
        || rel.split('/').any(|part| {
            part.is_empty()
                || part.ends_with(['.', ' '])
                || part.eq_ignore_ascii_case(".git")
                || part.eq_ignore_ascii_case("git~1")
        })
    {
        return Err(ApiError(400, "请选择项目内的单个普通文件".into()));
    }
    let mut path = root.canonicalize().map_err(|_| unsupported())?;
    let mut parts = rel.split('/').peekable();
    while let Some(part) = parts.next() {
        path.push(part);
        let Some(meta) = metadata(&path)? else { break };
        #[cfg(windows)]
        if path.canonicalize().map_err(|_| unsupported())? != path {
            return Err(unsupported());
        }
        if parts.peek().is_none() {
            if !meta.is_file() {
                return Err(conflict("不支持批量操作目录或特殊文件"));
            }
            if !super::transfer::single_link(&path, &meta) {
                return Err(unsupported());
            }
        } else if !meta.is_dir() || metadata(&path.join(".git"))?.is_some() {
            return Err(unsupported());
        }
    }
    Ok(())
}

struct Git<'a> {
    root: &'a Path,
    index: Option<&'a Path>,
}

impl<'a> Git<'a> {
    fn query(&self, args: &[&str]) -> ApiResult<(i32, String)> {
        let mut cmd = command(self.root);
        if let Some(path) = self.index {
            cmd.env("GIT_INDEX_FILE", path);
        }
        cmd.args(args);
        execute(cmd)
    }

    fn git(&self, args: &[&str]) -> ApiResult<String> {
        match self.query(args)? {
            (0, out) => Ok(out),
            _ => Err(conflict("Git 操作失败，请在电脑上检查仓库、签名和本机校验")),
        }
    }

    fn open(root: &'a Path) -> ApiResult<Self> {
        let dir = root.join(".git");
        #[cfg(windows)]
        if root.to_string_lossy().starts_with(r"\\") {
            return Err(unsupported());
        }
        if !root.is_absolute()
            || !metadata(root)?.is_some_and(|m| m.is_dir())
            || !metadata(&dir)?.is_some_and(|m| m.is_dir())
        {
            return Err(unsupported());
        }
        for file in ["HEAD", "config", "index", "refs", "objects", "logs"] {
            metadata(&dir.join(file))?;
        }
        for state in [
            "commondir",
            "MERGE_HEAD",
            "CHERRY_PICK_HEAD",
            "REVERT_HEAD",
            "rebase-apply",
            "rebase-merge",
            "sequencer",
            "BISECT_START",
            "info/sparse-checkout",
        ] {
            if metadata(&dir.join(state))?.is_some() {
                return Err(unsupported());
            }
        }
        let repo = Self { root, index: None };
        let top = repo.git(&["rev-parse", "--show-toplevel"])?;
        if Path::new(top.trim_end_matches(['\r', '\n']))
            .canonicalize()
            .map_err(|_| unsupported())?
            != root.canonicalize().map_err(|_| unsupported())?
        {
            return Err(unsupported());
        }
        Ok(repo)
    }

    // A hook can rewrite a private index during `git commit`. Leave these commits to the desktop
    // rather than disabling local checks or detecting extra files after the ref has advanced.
    fn check_hooks(&self) -> ApiResult<()> {
        let hooks = self.git(&["rev-parse", "--git-path", "hooks"])?;
        let dir = self.root.join(hooks.trim_end_matches(['\r', '\n']));
        for name in [
            "pre-commit",
            "prepare-commit-msg",
            "commit-msg",
            "post-commit",
            "post-index-change",
            "reference-transaction",
        ] {
            if dir.join(name).try_exists().map_err(|_| unsupported())? {
                return Err(conflict("仓库使用本机 Git 钩子，请在电脑上提交以完成校验"));
            }
        }
        if self
            .query(&["config", "--name-only", "--get-regexp", "^hook\\."])?
            .0
            != 1
        {
            return Err(conflict("无法确认本机 Git 钩子，请在电脑上提交"));
        }
        Ok(())
    }

    // Raw records contain old/new modes and full object IDs. Never hash worktree bytes or
    // `write-tree` during a read: even a status request must leave the object store alone.
    fn snapshot(&self) -> ApiResult<Value> {
        let branch = self
            .git(&["symbolic-ref", "-q", "HEAD"])
            .map_err(|_| unsupported())?;
        if !branch.starts_with("refs/heads/") {
            return Err(unsupported());
        }
        let head = match self.query(&["rev-parse", "--verify", "-q", "HEAD"])? {
            (0, id) => id,
            (1, _) => String::new(),
            _ => return Err(unsupported()),
        };
        let raw = self.git(&[
            "diff",
            "--cached",
            "--raw",
            "--no-abbrev",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--ignore-submodules=none",
            "-z",
            "--",
        ])?;
        let mut fields = raw.split_terminator('\0');
        let mut staged = Vec::new();
        while let Some(record) = fields.next() {
            let mut parts = record
                .strip_prefix(':')
                .ok_or_else(unsupported)?
                .split_whitespace();
            for _ in 0..2 {
                if !matches!(parts.next(), Some("000000" | "100644" | "100755")) {
                    return Err(unsupported());
                }
            }
            if !matches!(parts.nth(2), Some("A" | "M" | "D")) {
                return Err(unsupported());
            }
            let path = fields.next().ok_or_else(unsupported)?;
            check_path(self.root, path)?;
            staged.push(path);
        }
        let tree = Sha256::new()
            .chain_update(branch)
            .chain_update(head)
            .chain_update(raw.as_bytes())
            .finalize();
        Ok(json!({"tree":BASE64_URL_SAFE_NO_PAD.encode(tree),"staged":staged}))
    }

    // Even a literal pathspec matches descendants. Compare every other index entry before
    // publishing the edit, including file/directory replacements and deleted directories.
    fn other_entries(&self, rel: &str) -> ApiResult<String> {
        let entries = self.git(&["ls-files", "--stage", "-z"])?;
        let mut others = String::new();
        for entry in entries.split_terminator('\0') {
            let (info, path) = entry.split_once('\t').ok_or_else(unsupported)?;
            if !info.ends_with(" 0") {
                return Err(unsupported());
            }
            if path == rel {
                if !info.starts_with("100644 ") && !info.starts_with("100755 ") {
                    return Err(unsupported());
                }
            } else {
                if path.strip_prefix(rel).is_some_and(|s| s.starts_with('/')) {
                    return Err(conflict("请选择单个文件，不能批量操作目录"));
                }
                others.push_str(entry);
                others.push('\0');
            }
        }
        Ok(others)
    }
}

// Keep Git's standard lock while Git itself operates on a disposable index. This also protects
// against another local Git client staging between confirmation and `git commit`.
struct IndexLock {
    lock: PathBuf,
    copy: PathBuf,
}

impl IndexLock {
    fn acquire(root: &Path) -> ApiResult<Self> {
        let dir = root.join(".git");
        let lock = dir.join("index.lock");
        let copy = dir.join(format!("pideck-index-{}", secret()?));
        fs::File::create_new(&lock).map_err(|_| conflict("暂存区正忙或不可写，请稍后重试"))?;
        let guard = Self { lock, copy };
        let index = dir.join("index");
        if let Some(meta) = metadata(&index)? {
            if !meta.is_file() || meta.len() > 64 * 1024 * 1024 {
                return Err(unsupported());
            }
            fs::copy(index, &guard.copy).map_err(|_| unsupported())?;
        }
        Ok(guard)
    }
}

impl Drop for IndexLock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.copy);
        let _ = fs::remove_file(&self.lock);
    }
}

pub(super) fn sync(
    root: &Path,
    op: &str,
    body: &Value,
    authorize: impl Fn() -> ApiResult<()>,
) -> ApiResult<Value> {
    match op {
        "gitInfo" => upstream::info(&Git::open(root)?),
        "gitLog" => upstream::log(&Git::open(root)?),
        "gitPull" | "gitPush" => {
            authorize()?;
            upstream::apply(root, op, body, authorize)
        }
        _ => Err(ApiError::bad()),
    }
}

pub(super) fn summary(root: &Path) -> ApiResult<Value> {
    Git::open(root)?.snapshot()
}

pub(super) fn run(
    root: &Path,
    op: &str,
    body: &Value,
    authorize: impl Fn() -> ApiResult<()>,
) -> ApiResult<Value> {
    if !matches!(op, "stage" | "unstage" | "commit") {
        return Err(ApiError::bad());
    }
    let repo = Git::open(root)?;
    authorize()?;
    let lock = IndexLock::acquire(root)?;
    let git = Git {
        root,
        index: Some(&lock.copy),
    };
    if op == "commit" {
        let message = body["message"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 8192 && !s.contains('\0'))
            .ok_or_else(|| ApiError(400, "请填写有效的提交信息".into()))?;
        let tree = body["tree"].as_str().ok_or_else(ApiError::bad)?;
        repo.check_hooks()?;
        let seen = git.snapshot()?;
        if seen["tree"] != tree || seen["staged"] == json!([]) {
            return Err(changed());
        }
        authorize()?;
        git.git(&["commit", "--quiet", "-m", message])?;
    } else {
        let rel = body["path"].as_str().ok_or_else(ApiError::bad)?;
        check_path(root, rel)?;
        let others = git.other_entries(rel)?;
        if op == "unstage"
            && !git.snapshot()?["staged"]
                .as_array()
                .is_some_and(|list| list.iter().any(|p| p == rel))
        {
            return Err(changed());
        }
        authorize()?;
        if op == "stage" {
            check_path(root, rel)?;
            git.git(&["add", "--", rel])?;
        } else {
            git.git(&["reset", "-q", "--", rel])?;
        }
        if git.other_entries(rel)? != others {
            return Err(changed());
        }
        authorize()?;
        fs::rename(&lock.copy, root.join(".git/index"))
            .map_err(|_| conflict("暂存区写入失败，请在电脑上检查"))?;
    }
    Ok(json!({"ok":true}))
}
