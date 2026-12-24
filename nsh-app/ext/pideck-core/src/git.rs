use std::path::Path;
use std::process::{Command, Output, Stdio};

use serde_json::{Value, json};

const MAX_DIFF_CHARS: usize = 240_000;

fn git_command(root: &Path, args: &[&str]) -> Result<Output, String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(root).arg("-c").arg("core.quotepath=false").args(args);
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.output().map_err(|e| format!("无法启动 git：{e}"))
}

fn decode(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).trim_end_matches(['\r', '\n']).to_owned()
}

fn parse_branch(header: &str) -> String {
    let rest = header.strip_prefix("## ").unwrap_or(header);
    if let Some(after) = rest.strip_prefix("No commits yet on ") {
        return after.trim().to_owned();
    }
    if let Some(after) = rest.strip_prefix("Initial commit on ") {
        return after.trim().to_owned();
    }
    let branch = rest
        .split("...")
        .next()
        .unwrap_or(rest)
        .split(" [")
        .next()
        .unwrap_or(rest)
        .trim();
    if branch.is_empty() { "HEAD".to_owned() } else { branch.to_owned() }
}

fn clean_path(raw: &str) -> String {
    let raw = raw.trim();
    let raw = raw.strip_prefix('"').and_then(|s| s.strip_suffix('"')).unwrap_or(raw);
    if let Some((_, new)) = raw.split_once(" -> ") {
        return new.trim().trim_matches('"').to_owned();
    }
    raw.to_owned()
}

/// `git status --porcelain=v1 -b` 的结构化视图。
pub fn status(root: &Path) -> Result<Value, String> {
    if !root.is_dir() {
        return Err(format!("项目目录不存在：{}", root.display()));
    }
    let output = git_command(root, &["status", "--porcelain=v1", "-b"])?;
    if !output.status.success() {
        let stderr = decode(&output.stderr);
        if stderr.to_lowercase().contains("not a git repository") {
            return Ok(json!({ "isRepo": false, "branch": "", "files": [], "clean": true }));
        }
        return Err(format!("git status 失败：{stderr}"));
    }
    let text = decode(&output.stdout);
    let mut lines = text.lines();
    let mut branch = String::new();
    let mut files: Vec<Value> = Vec::new();
    for line in lines.by_ref() {
        if let Some(rest) = line.strip_prefix("## ") {
            branch = parse_branch(&format!("## {rest}"));
            break;
        }
    }
    for line in lines {
        if line.len() < 3 {
            continue;
        }
        let index = line.chars().next().unwrap_or(' ');
        let worktree = line.chars().nth(1).unwrap_or(' ');
        let raw_path = &line[3..];
        let path = clean_path(raw_path);
        let status = match (index, worktree) {
            ('?', '?') => "U",
            ('!', '!') => continue,
            _ => {
                let mut label = "M";
                for ch in [index, worktree] {
                    match ch {
                        'A' => {
                            label = "A";
                            break;
                        }
                        'D' => {
                            label = "D";
                            break;
                        }
                        'R' => {
                            label = "R";
                            break;
                        }
                        'C' => {
                            label = "C";
                            break;
                        }
                        _ => {}
                    }
                }
                label
            }
        };
        files.push(json!({
            "path": path,
            "index": index.to_string(),
            "worktree": worktree.to_string(),
            "status": status,
        }));
    }
    let clean = files.is_empty();
    Ok(json!({
        "isRepo": true,
        "branch": branch,
        "files": files,
        "clean": clean,
    }))
}

fn synthesize_new_file_diff(root: &Path, rel: &str) -> Option<String> {
    let full = root.join(rel);
    let bytes = std::fs::read(&full).ok()?;
    if bytes.iter().take(8192).any(|b| *b == 0) {
        return Some(format!("diff --git a/{rel} b/{rel}\nnew file (binary)\n"));
    }
    let text = String::from_utf8_lossy(&bytes);
    let lines: Vec<&str> = text.lines().collect();
    let shown = lines.len().min(800);
    let mut out = format!("diff --git a/{rel} b/{rel}\nnew file mode 100644\n--- /dev/null\n+++ b/{rel}\n@@ -0,0 +1,{shown} @@\n");
    for line in lines.iter().take(shown) {
        out.push('+');
        out.push_str(line);
        out.push('\n');
    }
    if lines.len() > shown {
        out.push_str(&format!("… 其余 {} 行未显示\n", lines.len() - shown));
    }
    Some(out)
}

/// 单个文件的 unified diff；未跟踪文件合成新增 diff，已暂存改动自动回退 `--cached`。
pub fn diff(root: &Path, rel: Option<&str>) -> Result<Value, String> {
    if !root.is_dir() {
        return Err(format!("项目目录不存在：{}", root.display()));
    }
    let mut args: Vec<&str> = vec!["diff", "--no-color", "--no-ext-diff"];
    if let Some(path) = rel {
        args.push("--");
        args.push(path);
    }
    let output = git_command(root, &args)?;
    if !output.status.success() {
        return Err(format!("git diff 失败：{}", decode(&output.stderr)));
    }
    let mut text = String::from_utf8_lossy(&output.stdout).into_owned();
    if text.trim().is_empty() {
        if let Some(path) = rel {
            let cached_args: Vec<&str> = vec!["diff", "--cached", "--no-color", "--no-ext-diff", "--", path];
            if let Ok(cached) = git_command(root, &cached_args) {
                text = String::from_utf8_lossy(&cached.stdout).into_owned();
            }
        }
    }
    if text.trim().is_empty() {
        if let Some(path) = rel {
            if let Some(new_file) = synthesize_new_file_diff(root, path) {
                text = new_file;
            }
        }
    }
    let chars = text.chars().count();
    let truncated = chars > MAX_DIFF_CHARS;
    let diff = if truncated {
        let mut s: String = text.chars().take(MAX_DIFF_CHARS).collect();
        s.push_str("\n… diff 过长，已截断");
        s
    } else {
        text
    };
    Ok(json!({ "diff": diff, "truncated": truncated }))
}

fn clean_paths(paths: &[String]) -> Result<Vec<&str>, String> {
    let cleaned: Vec<&str> = paths
        .iter()
        .map(|path| path.trim())
        .filter(|path| !path.is_empty())
        .collect();
    if cleaned.is_empty() {
        return Err("没有选择要操作的变更".to_owned());
    }
    Ok(cleaned)
}

fn run_or_error(root: &Path, args: &[&str], action: &str) -> Result<Output, String> {
    let output = git_command(root, args)?;
    if output.status.success() {
        return Ok(output);
    }
    let detail = decode(&output.stderr);
    let detail = if detail.is_empty() { decode(&output.stdout) } else { detail };
    Err(format!("{action}失败：{detail}"))
}

/// `git add -A -- <paths>`：支持修改、新增、删除与重命名。
pub fn stage(root: &Path, paths: &[String]) -> Result<Value, String> {
    if !root.is_dir() {
        return Err(format!("项目目录不存在：{}", root.display()));
    }
    let paths = clean_paths(paths)?;
    let mut args = vec!["add", "-A", "--"];
    args.extend(paths);
    run_or_error(root, &args, "暂存")?;
    Ok(json!({ "ok": true, "status": status(root)? }))
}

/// `git reset HEAD -- <paths>`；尚无提交的仓库回退到 `git rm --cached`。
pub fn unstage(root: &Path, paths: &[String]) -> Result<Value, String> {
    if !root.is_dir() {
        return Err(format!("项目目录不存在：{}", root.display()));
    }
    let paths = clean_paths(paths)?;
    let mut args = vec!["reset", "-q", "HEAD", "--"];
    args.extend(paths.iter().copied());
    let output = git_command(root, &args)?;
    if !output.status.success() {
        let mut fallback = vec!["rm", "--cached", "-r", "-q", "--"];
        fallback.extend(paths);
        run_or_error(root, &fallback, "取消暂存")?;
    }
    Ok(json!({ "ok": true, "status": status(root)? }))
}

/// `git commit -m <message>`；返回提交摘要与最新状态。
pub fn commit(root: &Path, message: &str) -> Result<Value, String> {
    if !root.is_dir() {
        return Err(format!("项目目录不存在：{}", root.display()));
    }
    let message = message.trim();
    if message.is_empty() {
        return Err("提交信息不能为空".to_owned());
    }
    let output = run_or_error(root, &["commit", "-m", message], "提交")?;
    let summary = decode(&output.stdout)
        .lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("已提交")
        .to_owned();
    Ok(json!({ "ok": true, "summary": summary, "status": status(root)? }))
}

/// 本地分支列表与当前分支。
pub fn branches(root: &Path) -> Result<Value, String> {
    if !root.is_dir() {
        return Err(format!("项目目录不存在：{}", root.display()));
    }
    let current_status = status(root)?;
    if current_status["isRepo"] != true {
        return Ok(json!({ "isRepo": false, "current": "", "branches": [] }));
    }
    let current = current_status["branch"].as_str().unwrap_or("").to_owned();
    let output = run_or_error(
        root,
        &["for-each-ref", "--sort=refname", "--format=%(refname:short)", "refs/heads"],
        "读取分支",
    )?;
    let mut list: Vec<String> = decode(&output.stdout)
        .lines()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .collect();
    if !current.is_empty() && current != "HEAD" && !list.iter().any(|name| name == &current) {
        list.insert(0, current.clone());
    }
    Ok(json!({ "isRepo": true, "current": current, "branches": list }))
}

/// `git checkout <branch>`：只允许切换到已存在的本地分支。
pub fn checkout(root: &Path, branch: &str) -> Result<Value, String> {
    if !root.is_dir() {
        return Err(format!("项目目录不存在：{}", root.display()));
    }
    let branch = branch.trim();
    if branch.is_empty() {
        return Err("分支名不能为空".to_owned());
    }
    if branch.starts_with('-') {
        return Err(format!("分支名不合法：{branch}"));
    }
    let info = branches(root)?;
    if info["isRepo"] != true {
        return Err("当前目录不是 Git 仓库".to_owned());
    }
    let exists = info["branches"]
        .as_array()
        .map(|list| list.iter().any(|item| item.as_str() == Some(branch)))
        .unwrap_or(false);
    if !exists {
        return Err(format!("分支不存在：{branch}"));
    }
    run_or_error(root, &["checkout", branch], "切换分支")?;
    Ok(json!({ "ok": true, "branch": branch, "status": status(root)? }))
}

/// 新建本地分支并立即切换：`git checkout -b <branch>`。
pub fn create_branch(root: &Path, branch: &str) -> Result<Value, String> {
    if !root.is_dir() {
        return Err(format!("项目目录不存在：{}", root.display()));
    }
    let branch = branch.trim();
    if branch.is_empty() {
        return Err("分支名不能为空".to_owned());
    }
    if branch.starts_with('-') {
        return Err(format!("分支名不合法：{branch}"));
    }
    let info = branches(root)?;
    if info["isRepo"] != true {
        return Err("当前目录不是 Git 仓库".to_owned());
    }
    let exists = info["branches"]
        .as_array()
        .map(|list| list.iter().any(|item| item.as_str() == Some(branch)))
        .unwrap_or(false);
    if exists {
        return Err(format!("分支已存在：{branch}"));
    }
    let check = git_command(root, &["check-ref-format", "--branch", branch])?;
    if !check.status.success() {
        return Err(format!("分支名不合法：{branch}"));
    }
    run_or_error(root, &["checkout", "-b", branch], "创建分支")?;
    Ok(json!({ "ok": true, "branch": branch, "status": status(root)? }))
}

/// 丢弃全部改动：重置已暂存与未暂存改动到 HEAD，并删除未跟踪文件/目录（保留 ignored 文件）。
pub fn discard_all(root: &Path) -> Result<Value, String> {
    if !root.is_dir() {
        return Err(format!("项目目录不存在：{}", root.display()));
    }
    let current = status(root)?;
    if current["isRepo"] != true {
        return Err("当前目录不是 Git 仓库".to_owned());
    }
    if current["clean"] == true {
        return Err("没有可丢弃的工作区改动".to_owned());
    }
    let head = git_command(root, &["rev-parse", "--verify", "-q", "HEAD"])?;
    if !head.status.success() {
        return Err("仓库尚无提交，无法整体重置；请逐个文件丢弃".to_owned());
    }
    run_or_error(root, &["reset", "--hard", "HEAD"], "丢弃全部改动")?;
    run_or_error(root, &["clean", "-f", "-d", "--", "."], "删除未跟踪文件")?;
    Ok(json!({ "ok": true, "status": status(root)? }))
}

/// 丢弃指定文件的工作区改动：已跟踪文件 `git restore --worktree`，未跟踪文件 `git clean -f -d`。
pub fn discard(root: &Path, paths: &[String]) -> Result<Value, String> {
    if !root.is_dir() {
        return Err(format!("项目目录不存在：{}", root.display()));
    }
    let paths = clean_paths(paths)?;
    let current = status(root)?;
    if current["isRepo"] != true {
        return Err("当前目录不是 Git 仓库".to_owned());
    }
    let files = current["files"].as_array().cloned().unwrap_or_default();
    let wanted: std::collections::HashSet<&str> = paths.iter().copied().collect();
    let mut tracked: Vec<&str> = Vec::new();
    let mut untracked: Vec<&str> = Vec::new();
    for file in &files {
        let Some(path) = file["path"].as_str() else { continue };
        if !wanted.contains(path) {
            continue;
        }
        let index = file["index"].as_str().unwrap_or(" ");
        let worktree = file["worktree"].as_str().unwrap_or(" ");
        if index == "?" || worktree == "?" {
            untracked.push(path);
        } else if worktree != " " {
            tracked.push(path);
        }
    }
    if tracked.is_empty() && untracked.is_empty() {
        return Err("没有可丢弃的工作区改动".to_owned());
    }
    if !tracked.is_empty() {
        let mut args = vec!["restore", "--worktree", "--"];
        args.extend(tracked);
        run_or_error(root, &args, "丢弃改动")?;
    }
    if !untracked.is_empty() {
        let mut args = vec!["clean", "-f", "-d", "--"];
        args.extend(untracked);
        run_or_error(root, &args, "删除未跟踪文件")?;
    }
    Ok(json!({ "ok": true, "status": status(root)? }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_branch_headers() {
        assert_eq!(parse_branch("## main...origin/main [ahead 1]"), "main");
        assert_eq!(parse_branch("## HEAD (no branch)"), "HEAD (no branch)");
        assert_eq!(parse_branch("## No commits yet on dev"), "dev");
    }

    #[test]
    fn cleans_rename_paths() {
        assert_eq!(clean_path("old.txt -> new.txt"), "new.txt");
        assert_eq!(clean_path("\"路径/文件.txt\""), "路径/文件.txt");
    }

    #[test]
    fn stages_and_commits_in_temp_repo() {
        let dir = std::env::temp_dir().join(format!("pideck-git-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        if git_command(&dir, &["init"]).is_err() {
            let _ = std::fs::remove_dir_all(&dir);
            return;
        }
        git_command(&dir, &["config", "user.email", "test@example.com"]).unwrap();
        git_command(&dir, &["config", "user.name", "PiDeck Test"]).unwrap();
        std::fs::write(dir.join("a.txt"), "hello\n").unwrap();
        std::fs::write(dir.join("b.txt"), "world\n").unwrap();
        let staged = stage(&dir, &["a.txt".into()]).unwrap();
        assert_eq!(staged["status"]["isRepo"], true);
        let files = staged["status"]["files"].as_array().unwrap();
        assert!(files.iter().any(|f| f["path"] == "a.txt" && f["index"] == "A"));
        let unstaged = unstage(&dir, &["a.txt".into()]).unwrap();
        assert!(unstaged["status"]["files"].as_array().unwrap().iter().any(|f| f["path"] == "a.txt" && f["index"] == "?"));
        stage(&dir, &["a.txt".into(), "b.txt".into()]).unwrap();
        let committed = commit(&dir, "initial commit").unwrap();
        assert_eq!(committed["status"]["clean"], true);
        assert!(commit(&dir, "   ").is_err());

        // 分支列表与切换
        let info = branches(&dir).unwrap();
        let current = info["current"].as_str().unwrap().to_owned();
        assert!(!current.is_empty());
        git_command(&dir, &["branch", "feature"]).unwrap();
        let listed = branches(&dir).unwrap();
        assert!(listed["branches"].as_array().unwrap().iter().any(|b| b == "feature"));
        let switched = checkout(&dir, "feature").unwrap();
        assert_eq!(switched["status"]["branch"], "feature");
        assert!(checkout(&dir, "no-such-branch").is_err());
        assert!(checkout(&dir, "--detach").is_err());

        // 新建分支并切换：重名、非法名称拒绝
        let created = create_branch(&dir, "topic").unwrap();
        assert_eq!(created["branch"], "topic");
        assert_eq!(created["status"]["branch"], "topic");
        assert!(create_branch(&dir, "topic").is_err());
        assert!(create_branch(&dir, "--bad").is_err());
        assert!(create_branch(&dir, "bad name").is_err());
        assert!(create_branch(&dir, "   ").is_err());

        // 丢弃全部改动：已暂存 + 未暂存 + 未跟踪文件一并清理
        std::fs::write(dir.join("a.txt"), "staged-and-changed\n").unwrap();
        stage(&dir, &["a.txt".into()]).unwrap();
        std::fs::write(dir.join("a.txt"), "changed again\n").unwrap();
        std::fs::write(dir.join("untracked-all.txt"), "temp\n").unwrap();
        std::fs::create_dir_all(dir.join("newdir")).unwrap();
        std::fs::write(dir.join("newdir").join("nested.txt"), "temp\n").unwrap();
        assert_eq!(status(&dir).unwrap()["clean"], false);
        let all_discarded = discard_all(&dir).unwrap();
        assert_eq!(all_discarded["status"]["clean"], true);
        assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap().replace("\r\n", "\n"), "hello\n");
        assert!(!dir.join("untracked-all.txt").exists());
        assert!(!dir.join("newdir").exists());
        assert!(discard_all(&dir).is_err());

        // 丢弃工作区改动：已跟踪文件恢复、未跟踪文件删除
        std::fs::write(dir.join("a.txt"), "changed\n").unwrap();
        std::fs::write(dir.join("untracked.txt"), "temp\n").unwrap();
        let dirty = status(&dir).unwrap();
        assert_eq!(dirty["clean"], false);
        let discarded = discard(&dir, &["a.txt".into(), "untracked.txt".into()]).unwrap();
        assert_eq!(discarded["status"]["clean"], true);
        assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap().replace("\r\n", "\n"), "hello\n");
        assert!(!dir.join("untracked.txt").exists());
        assert!(discard(&dir, &["a.txt".into()]).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}