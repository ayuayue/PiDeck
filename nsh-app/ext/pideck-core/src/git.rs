use std::path::Path;
use std::process::{Command, Output, Stdio};

use serde_json::{Value, json};

const MAX_DIFF_CHARS: usize = 240_000;

fn git_command(root: &Path, args: &[&str]) -> Result<Output, String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(root).arg("-c").arg("core.quotepath=false").args(args);
    cmd.env("GIT_TERMINAL_PROMPT", "0").env("GCM_INTERACTIVE", "never");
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

/// 从 `git status -b` 的 `## branch...upstream [ahead N, behind M]` 头解析跟踪信息。
fn parse_tracking(header: &str) -> (String, u32, u32, bool) {
    let rest = header.strip_prefix("## ").unwrap_or(header).trim();
    let Some((_, tracking)) = rest.split_once("...") else {
        return (String::new(), 0, 0, false);
    };
    let (upstream, extra) = match tracking.split_once(" [") {
        Some((name, extra)) => (name.trim(), Some(extra.trim().trim_end_matches(']'))),
        None => (tracking.trim(), None),
    };
    let mut ahead = 0u32;
    let mut behind = 0u32;
    let mut gone = false;
    if let Some(extra) = extra {
        if extra.trim() == "gone" {
            gone = true;
        }
        for part in extra.split(',') {
            let part = part.trim();
            if let Some(value) = part.strip_prefix("ahead ") {
                ahead = value.trim().parse().unwrap_or(0);
            } else if let Some(value) = part.strip_prefix("behind ") {
                behind = value.trim().parse().unwrap_or(0);
            }
        }
    }
    (upstream.to_owned(), ahead, behind, gone)
}

fn output_summary(output: &Output) -> String {
    let stderr = decode(&output.stderr);
    let stdout = decode(&output.stdout);
    let text = if !stderr.trim().is_empty() { stderr } else { stdout };
    let text = text.trim();
    if text.chars().count() > 1600 {
        format!("{}…", text.chars().take(1600).collect::<String>())
    } else {
        text.to_owned()
    }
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
    let mut upstream = String::new();
    let mut ahead = 0u32;
    let mut behind = 0u32;
    let mut upstream_gone = false;
    let mut files: Vec<Value> = Vec::new();
    for line in lines.by_ref() {
        if let Some(rest) = line.strip_prefix("## ") {
            branch = parse_branch(&format!("## {rest}"));
            let tracking = parse_tracking(line);
            upstream = tracking.0;
            ahead = tracking.1;
            behind = tracking.2;
            upstream_gone = tracking.3;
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
        "upstream": upstream,
        "upstreamGone": upstream_gone,
        "ahead": ahead,
        "behind": behind,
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

/// 推送当前分支：已有上游直接 `git push`；没有上游但有 `origin` 时自动 `push -u origin <branch>`。
pub fn push(root: &Path) -> Result<Value, String> {
    if !root.is_dir() {
        return Err(format!("项目目录不存在：{}", root.display()));
    }
    let current = status(root)?;
    if current["isRepo"] != true {
        return Err("当前目录不是 Git 仓库".to_owned());
    }
    let head = git_command(root, &["rev-parse", "--verify", "-q", "HEAD"])?;
    if !head.status.success() {
        return Err("仓库尚无提交，无法推送".to_owned());
    }
    let upstream = git_command(root, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"])?;
    let mut published = false;
    let output = if upstream.status.success() {
        git_command(root, &["push"])?
    } else {
        let remotes = git_command(root, &["remote"])?;
        let has_origin = decode(&remotes.stdout).lines().any(|name| name.trim() == "origin");
        if !has_origin {
            return Err("未配置远程仓库 origin，无法推送".to_owned());
        }
        let branch = current["branch"].as_str().unwrap_or("").trim();
        if branch.is_empty() || branch == "HEAD" || branch.starts_with("HEAD ") {
            return Err("当前处于分离头指针状态，无法发布分支".to_owned());
        }
        published = true;
        git_command(root, &["push", "-u", "origin", branch])?
    };
    if !output.status.success() {
        return Err(format!("git push 失败：{}", output_summary(&output)));
    }
    let updated = status(root)?;
    Ok(json!({
        "ok": true,
        "published": published,
        "upstream": updated["upstream"].clone(),
        "output": output_summary(&output),
        "status": updated,
    }))
}

/// 拉取远程分支（仅快进）；当前分支必须已设置上游。
pub fn pull(root: &Path) -> Result<Value, String> {
    if !root.is_dir() {
        return Err(format!("项目目录不存在：{}", root.display()));
    }
    let current = status(root)?;
    if current["isRepo"] != true {
        return Err("当前目录不是 Git 仓库".to_owned());
    }
    let upstream = git_command(root, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"])?;
    if !upstream.status.success() {
        return Err("当前分支尚未设置上游分支，无法拉取".to_owned());
    }
    let output = git_command(root, &["pull", "--ff-only"])?;
    if !output.status.success() {
        return Err(format!("git pull 失败：{}", output_summary(&output)));
    }
    let updated = status(root)?;
    Ok(json!({
        "ok": true,
        "upstream": updated["upstream"].clone(),
        "output": output_summary(&output),
        "status": updated,
    }))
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
    fn parses_tracking_headers() {
        assert_eq!(parse_tracking("## main...origin/main [ahead 1]"), ("origin/main".to_owned(), 1, 0, false));
        assert_eq!(parse_tracking("## nsh...origin/nsh [ahead 2, behind 3]"), ("origin/nsh".to_owned(), 2, 3, false));
        assert_eq!(parse_tracking("## main...origin/main"), ("origin/main".to_owned(), 0, 0, false));
        assert_eq!(parse_tracking("## main...origin/main [gone]"), ("origin/main".to_owned(), 0, 0, true));
        assert_eq!(parse_tracking("## main"), (String::new(), 0, 0, false));
        assert_eq!(parse_tracking("## No commits yet on dev"), (String::new(), 0, 0, false));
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

    #[test]
    fn pushes_and_pulls_with_bare_remote() {
        let base = std::env::temp_dir().join(format!("pideck-git-remote-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let remote = base.join("remote.git");
        let repo = base.join("repo");
        let peer = base.join("peer");
        let init_bare = git_command(&base, &["init", "--bare", remote.to_str().unwrap()]);
        if init_bare.is_err() {
            let _ = std::fs::remove_dir_all(&base);
            return;
        }
        std::fs::create_dir_all(&repo).unwrap();
        git_command(&repo, &["init"]).unwrap();
        git_command(&repo, &["config", "user.email", "test@example.com"]).unwrap();
        git_command(&repo, &["config", "user.name", "PiDeck Test"]).unwrap();
        std::fs::write(repo.join("a.txt"), "v1\n").unwrap();
        stage(&repo, &["a.txt".into()]).unwrap();
        commit(&repo, "initial commit").unwrap();
        let branch = status(&repo).unwrap()["branch"].as_str().unwrap().to_owned();

        // 无远程 / 无上游时的清晰报错
        assert!(push(&repo).unwrap_err().contains("未配置远程仓库"));
        assert!(pull(&repo).unwrap_err().contains("尚未设置上游分支"));
        assert_eq!(status(&repo).unwrap()["upstream"], "");

        // 首次推送自动 -u origin，建立上游并让 bare 仓库 HEAD 指向该分支
        git_command(&repo, &["remote", "add", "origin", remote.to_str().unwrap()]).unwrap();
        let first = push(&repo).unwrap();
        assert_eq!(first["published"], true);
        assert_eq!(first["upstream"], format!("origin/{branch}"));
        assert_eq!(first["status"]["ahead"], 0);
        assert_eq!(first["status"]["behind"], 0);
        git_command(&remote, &["symbolic-ref", "HEAD", &format!("refs/heads/{branch}")]).unwrap();

        // 另一个克隆产生远程新提交，本仓库 fetch 后显示落后 1，拉取可快进
        git_command(&base, &["clone", remote.to_str().unwrap(), peer.to_str().unwrap()]).unwrap();
        git_command(&peer, &["config", "user.email", "peer@example.com"]).unwrap();
        git_command(&peer, &["config", "user.name", "Peer"]).unwrap();
        std::fs::write(peer.join("b.txt"), "remote\n").unwrap();
        stage(&peer, &["b.txt".into()]).unwrap();
        commit(&peer, "remote change").unwrap();
        assert_eq!(push(&peer).unwrap()["status"]["ahead"], 0);
        git_command(&repo, &["fetch"]).unwrap();
        let behind = status(&repo).unwrap();
        assert_eq!(behind["behind"], 1);
        assert_eq!(behind["ahead"], 0);
        let pulled = pull(&repo).unwrap();
        assert_eq!(pulled["status"]["behind"], 0);
        assert_eq!(std::fs::read_to_string(repo.join("b.txt")).unwrap().replace("\r\n", "\n"), "remote\n");

        // 本地提交后领先 1，推送后回到已同步；peer 拉取看到本地改动
        std::fs::write(repo.join("a.txt"), "v2\n").unwrap();
        stage(&repo, &["a.txt".into()]).unwrap();
        commit(&repo, "local change").unwrap();
        assert_eq!(status(&repo).unwrap()["ahead"], 1);
        let second = push(&repo).unwrap();
        assert_eq!(second["published"], false);
        assert_eq!(second["status"]["ahead"], 0);
        let peer_pulled = pull(&peer).unwrap();
        assert_eq!(peer_pulled["status"]["behind"], 0);
        assert_eq!(std::fs::read_to_string(peer.join("a.txt")).unwrap().replace("\r\n", "\n"), "v2\n");
        let _ = std::fs::remove_dir_all(&base);
    }
}