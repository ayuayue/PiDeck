use std::path::Path;
use std::process::{Command, Output, Stdio};

use serde_json::{Value, json};

const MAX_DIFF_CHARS: usize = 240_000;

fn git_command(root: &Path, args: &[&str]) -> Result<Output, String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(root)
        .arg("-c")
        .arg("core.quotepath=false")
        .args(args);
    cmd.env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never");
    if matches!(args.first(), Some(&"push" | &"pull")) {
        crate::network::apply(&mut cmd, "git", false)?;
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.output().map_err(|e| format!("无法启动 git：{e}"))
}

pub(crate) fn staged_diff(root: &Path, limit: usize) -> Result<String, String> {
    if !root.is_dir() {
        return Err(format!("项目目录不存在：{}", root.display()));
    }
    let args = [
        "-c",
        "diff.external=",
        "diff",
        "--cached",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--unified=3",
    ];
    let output = git_command(root, &args)?;
    if !output.status.success() {
        return Err(format!("git diff 失败：{}", decode(&output.stderr)));
    }
    if output.stdout.len() > limit {
        return Err("暂存区差异过大，无法生成提交说明".into());
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn decode(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes)
        .trim_end_matches(['\r', '\n'])
        .to_owned()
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
    if branch.is_empty() {
        "HEAD".to_owned()
    } else {
        branch.to_owned()
    }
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
    let text = if !stderr.trim().is_empty() {
        stderr
    } else {
        stdout
    };
    let text = text.trim();
    if text.chars().count() > 1600 {
        format!("{}…", text.chars().take(1600).collect::<String>())
    } else {
        text.to_owned()
    }
}

fn clean_path(raw: &str) -> String {
    let raw = raw.trim();
    let raw = raw
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .unwrap_or(raw);
    if let Some((_, new)) = raw.split_once(" -> ") {
        return new.trim().trim_matches('"').to_owned();
    }
    raw.to_owned()
}

/// `git status --porcelain=v1 -b` 的结构化视图。
pub fn status(root: &Path) -> Result<Value, String> {
    status_with(root, &["status", "--porcelain=v1", "-b"])
}

/// Remote projects may be subdirectories: request only their files, relative to that directory.
pub(crate) fn project_status(root: &Path) -> Result<Value, String> {
    status_with(
        root,
        &[
            "-c",
            "status.relativePaths=true",
            "-c",
            "color.status=false",
            "status",
            "--short",
            "-b",
            "--untracked-files=all",
            "--",
            ".",
        ],
    )
}

fn status_with(root: &Path, args: &[&str]) -> Result<Value, String> {
    if !root.is_dir() {
        return Err(format!("项目目录不存在：{}", root.display()));
    }
    let output = git_command(root, args)?;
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
    let mut out = format!(
        "diff --git a/{rel} b/{rel}\nnew file mode 100644\n--- /dev/null\n+++ b/{rel}\n@@ -0,0 +1,{shown} @@\n"
    );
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
            let cached_args: Vec<&str> = vec![
                "diff",
                "--cached",
                "--no-color",
                "--no-ext-diff",
                "--",
                path,
            ];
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
    let detail = if detail.is_empty() {
        decode(&output.stdout)
    } else {
        detail
    };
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
        &[
            "for-each-ref",
            "--sort=refname",
            "--format=%(refname:short)",
            "refs/heads",
        ],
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
    let upstream = git_command(
        root,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
    )?;
    let mut published = false;
    let output = if upstream.status.success() {
        git_command(root, &["push"])?
    } else {
        let remotes = git_command(root, &["remote"])?;
        let has_origin = decode(&remotes.stdout)
            .lines()
            .any(|name| name.trim() == "origin");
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
    let upstream = git_command(
        root,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
    )?;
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
        let Some(path) = file["path"].as_str() else {
            continue;
        };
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

fn validate_commit_hash(hash: &str) -> Result<&str, String> {
    let trimmed = hash.trim();
    if trimmed.len() < 4 || trimmed.len() > 40 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(format!("无效的提交哈希：{trimmed}"));
    }
    Ok(trimmed)
}

fn parse_refs(raw: &str) -> Vec<String> {
    raw.split(',')
        .map(str::trim)
        .filter(|item| !item.is_empty())
        .map(str::to_owned)
        .collect()
}

fn parse_shortstat(raw: &str) -> (u32, u32, u32) {
    let mut files = 0u32;
    let mut insertions = 0u32;
    let mut deletions = 0u32;
    for part in raw.split(',') {
        let part = part.trim();
        let count = part
            .split_whitespace()
            .next()
            .and_then(|num| num.parse::<u32>().ok())
            .unwrap_or(0);
        if part.contains("file") {
            files = count;
        } else if part.contains("insertion") {
            insertions = count;
        } else if part.contains("deletion") {
            deletions = count;
        }
    }
    (files, insertions, deletions)
}

fn parse_commit_meta(raw: &str) -> Option<Value> {
    let fields: Vec<&str> = raw.split('\x1f').collect();
    if fields.len() < 8 {
        return None;
    }
    let hash = fields[0].trim();
    if hash.is_empty() {
        return None;
    }
    let short_hash = fields[1].trim();
    let author_name = fields[2].trim();
    let author_email = fields[3].trim();
    let unix_sec = fields[4].trim().parse::<i64>().unwrap_or(0);
    let refs = parse_refs(fields[5]);
    let parents: Vec<String> = fields[6]
        .split_whitespace()
        .filter(|p| !p.is_empty())
        .map(str::to_owned)
        .collect();
    let subject = fields[7].trim();
    let body = fields.get(8).map(|b| b.trim()).unwrap_or("");
    Some(json!({
        "hash": hash,
        "shortHash": short_hash,
        "authorName": author_name,
        "authorEmail": author_email,
        "committedAt": unix_sec.saturating_mul(1000),
        "refs": refs,
        "parents": parents,
        "subject": subject,
        "body": body,
        "filesChanged": 0u32,
        "insertions": 0u32,
        "deletions": 0u32,
    }))
}

/// 读取当前分支的提交历史（分页），包含提交时间、作者、分支/标签引用、正文与变更统计。
pub fn log(root: &Path, limit: usize, skip: usize) -> Result<Value, String> {
    if !root.is_dir() {
        return Err(format!("项目目录不存在：{}", root.display()));
    }
    let inside = git_command(root, &["rev-parse", "--is-inside-work-tree"])?;
    if !inside.status.success() {
        return Ok(json!({ "isRepo": false, "commits": [], "hasMore": false }));
    }
    let head = git_command(root, &["rev-parse", "--verify", "-q", "HEAD"])?;
    if !head.status.success() {
        return Ok(json!({ "isRepo": true, "commits": [], "hasMore": false }));
    }
    let page_size = limit.clamp(1, 100);
    let fetch_count = (page_size + 1).to_string();
    let skip_arg = format!("--skip={skip}");
    let output = run_or_error(
        root,
        &[
            "log",
            "--no-color",
            "-n",
            &fetch_count,
            &skip_arg,
            "--shortstat",
            "--format=%x1e%H%x1f%h%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%P%x1f%s%x1f%b%x1d",
        ],
        "读取提交历史",
    )?;
    let text = String::from_utf8_lossy(&output.stdout);
    let mut commits: Vec<Value> = Vec::new();
    for record in text.split('\x1e') {
        if record.trim().is_empty() {
            continue;
        }
        let (meta_part, stat_part) = match record.split_once('\x1d') {
            Some(parts) => parts,
            None => (record, ""),
        };
        let Some(mut commit) = parse_commit_meta(meta_part) else {
            continue;
        };
        if let Some(stat_line) = stat_part.lines().find(|line| line.contains("file")) {
            let (files, insertions, deletions) = parse_shortstat(stat_line);
            commit["filesChanged"] = json!(files);
            commit["insertions"] = json!(insertions);
            commit["deletions"] = json!(deletions);
        }
        commits.push(commit);
    }
    let has_more = commits.len() > page_size;
    commits.truncate(page_size);
    Ok(json!({
        "isRepo": true,
        "commits": commits,
        "hasMore": has_more,
    }))
}

/// 读取单条提交的完整信息与更改文件列表（含增删行数与重命名旧路径）。
pub fn commit_detail(root: &Path, hash: &str) -> Result<Value, String> {
    if !root.is_dir() {
        return Err(format!("项目目录不存在：{}", root.display()));
    }
    let hash = validate_commit_hash(hash)?;
    let meta_out = run_or_error(
        root,
        &[
            "show",
            "-s",
            "--no-color",
            "--format=%H%x1f%h%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%P%x1f%s%x1f%b",
            hash,
        ],
        "读取提交详情",
    )?;
    let meta_text = String::from_utf8_lossy(&meta_out.stdout);
    let mut commit = parse_commit_meta(&meta_text).ok_or_else(|| format!("找不到提交：{hash}"))?;

    let ns_out = run_or_error(
        root,
        &[
            "show",
            "--first-parent",
            "--no-color",
            "--format=",
            "--name-status",
            "-M",
            "-z",
            hash,
        ],
        "读取提交文件列表",
    )?;
    let num_out = run_or_error(
        root,
        &[
            "show",
            "--first-parent",
            "--no-color",
            "--format=",
            "--numstat",
            "-M",
            "-z",
            hash,
        ],
        "读取提交统计",
    )?;

    let mut stats_map: std::collections::HashMap<String, (u32, u32, bool)> =
        std::collections::HashMap::new();
    let num_text = String::from_utf8_lossy(&num_out.stdout);
    let num_tokens: Vec<&str> = num_text.split('\0').collect();
    let mut ni = 0usize;
    while ni < num_tokens.len() {
        let token = num_tokens[ni].trim_start_matches(['\r', '\n']);
        if token.is_empty() {
            ni += 1;
            continue;
        }
        let mut parts = token.splitn(3, '\t');
        let Some(ins_str) = parts.next() else {
            ni += 1;
            continue;
        };
        let Some(del_str) = parts.next() else {
            ni += 1;
            continue;
        };
        let path_part = parts.next().unwrap_or("");
        let binary = ins_str.trim() == "-" || del_str.trim() == "-";
        let ins = ins_str.trim().parse::<u32>().unwrap_or(0);
        let del = del_str.trim().parse::<u32>().unwrap_or(0);
        if path_part.is_empty() {
            // `-z` 模式下重命名/复制格式：`ins\tdel\t\0old_path\0new_path\0`
            if ni + 2 < num_tokens.len() {
                let new_path = num_tokens[ni + 2].to_owned();
                stats_map.insert(new_path, (ins, del, binary));
                ni += 3;
            } else {
                ni += 1;
            }
        } else {
            stats_map.insert(path_part.to_owned(), (ins, del, binary));
            ni += 1;
        }
    }

    let mut files: Vec<Value> = Vec::new();
    let mut total_ins = 0u32;
    let mut total_del = 0u32;
    let ns_text = String::from_utf8_lossy(&ns_out.stdout);
    let ns_tokens: Vec<&str> = ns_text.split('\0').collect();
    let mut i = 0usize;
    while i < ns_tokens.len() {
        let code = ns_tokens[i].trim_start_matches(['\r', '\n']).trim();
        if code.is_empty() {
            i += 1;
            continue;
        }
        let status_ch = code.chars().next().unwrap_or('M');
        if (status_ch == 'R' || status_ch == 'C') && i + 2 < ns_tokens.len() {
            let old_path = ns_tokens[i + 1];
            let new_path = ns_tokens[i + 2];
            let (ins, del, binary) = stats_map.get(new_path).copied().unwrap_or((0, 0, false));
            total_ins = total_ins.saturating_add(ins);
            total_del = total_del.saturating_add(del);
            files.push(json!({
                "path": new_path,
                "oldPath": old_path,
                "status": status_ch.to_string(),
                "insertions": ins,
                "deletions": del,
                "binary": binary,
            }));
            i += 3;
        } else if i + 1 < ns_tokens.len() {
            let path = ns_tokens[i + 1];
            let (ins, del, binary) = stats_map.get(path).copied().unwrap_or((0, 0, false));
            total_ins = total_ins.saturating_add(ins);
            total_del = total_del.saturating_add(del);
            files.push(json!({
                "path": path,
                "status": status_ch.to_string(),
                "insertions": ins,
                "deletions": del,
                "binary": binary,
            }));
            i += 2;
        } else {
            i += 1;
        }
    }

    commit["filesChanged"] = json!(files.len() as u32);
    commit["insertions"] = json!(total_ins);
    commit["deletions"] = json!(total_del);
    Ok(json!({
        "commit": commit,
        "files": files,
    }))
}

/// 读取某次提交（可选单文件）的 unified diff。
pub fn commit_diff(root: &Path, hash: &str, rel: Option<&str>) -> Result<Value, String> {
    if !root.is_dir() {
        return Err(format!("项目目录不存在：{}", root.display()));
    }
    let hash = validate_commit_hash(hash)?;
    let mut args: Vec<&str> = vec![
        "show",
        "--first-parent",
        "--no-color",
        "--no-ext-diff",
        "--format=",
        hash,
    ];
    if let Some(path) = rel {
        args.push("--");
        args.push(path);
    }
    let output = run_or_error(root, &args, "读取提交 diff")?;
    let text = String::from_utf8_lossy(&output.stdout).into_owned();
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
        assert_eq!(
            parse_tracking("## main...origin/main [ahead 1]"),
            ("origin/main".to_owned(), 1, 0, false)
        );
        assert_eq!(
            parse_tracking("## nsh...origin/nsh [ahead 2, behind 3]"),
            ("origin/nsh".to_owned(), 2, 3, false)
        );
        assert_eq!(
            parse_tracking("## main...origin/main"),
            ("origin/main".to_owned(), 0, 0, false)
        );
        assert_eq!(
            parse_tracking("## main...origin/main [gone]"),
            ("origin/main".to_owned(), 0, 0, true)
        );
        assert_eq!(parse_tracking("## main"), (String::new(), 0, 0, false));
        assert_eq!(
            parse_tracking("## No commits yet on dev"),
            (String::new(), 0, 0, false)
        );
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
        assert!(
            files
                .iter()
                .any(|f| f["path"] == "a.txt" && f["index"] == "A")
        );
        let unstaged = unstage(&dir, &["a.txt".into()]).unwrap();
        assert!(
            unstaged["status"]["files"]
                .as_array()
                .unwrap()
                .iter()
                .any(|f| f["path"] == "a.txt" && f["index"] == "?")
        );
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
        assert!(
            listed["branches"]
                .as_array()
                .unwrap()
                .iter()
                .any(|b| b == "feature")
        );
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
        assert_eq!(
            std::fs::read_to_string(dir.join("a.txt"))
                .unwrap()
                .replace("\r\n", "\n"),
            "hello\n"
        );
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
        assert_eq!(
            std::fs::read_to_string(dir.join("a.txt"))
                .unwrap()
                .replace("\r\n", "\n"),
            "hello\n"
        );
        assert!(!dir.join("untracked.txt").exists());
        assert!(discard(&dir, &["a.txt".into()]).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn pushes_and_pulls_with_bare_remote() {
        let base =
            std::env::temp_dir().join(format!("pideck-git-remote-test-{}", std::process::id()));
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
        let branch = status(&repo).unwrap()["branch"]
            .as_str()
            .unwrap()
            .to_owned();

        // 无远程 / 无上游时的清晰报错
        assert!(push(&repo).unwrap_err().contains("未配置远程仓库"));
        assert!(pull(&repo).unwrap_err().contains("尚未设置上游分支"));
        assert_eq!(status(&repo).unwrap()["upstream"], "");

        // 首次推送自动 -u origin，建立上游并让 bare 仓库 HEAD 指向该分支
        git_command(
            &repo,
            &["remote", "add", "origin", remote.to_str().unwrap()],
        )
        .unwrap();
        let first = push(&repo).unwrap();
        assert_eq!(first["published"], true);
        assert_eq!(first["upstream"], format!("origin/{branch}"));
        assert_eq!(first["status"]["ahead"], 0);
        assert_eq!(first["status"]["behind"], 0);
        git_command(
            &remote,
            &["symbolic-ref", "HEAD", &format!("refs/heads/{branch}")],
        )
        .unwrap();

        // 另一个克隆产生远程新提交，本仓库 fetch 后显示落后 1，拉取可快进
        git_command(
            &base,
            &["clone", remote.to_str().unwrap(), peer.to_str().unwrap()],
        )
        .unwrap();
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
        assert_eq!(
            std::fs::read_to_string(repo.join("b.txt"))
                .unwrap()
                .replace("\r\n", "\n"),
            "remote\n"
        );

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
        assert_eq!(
            std::fs::read_to_string(peer.join("a.txt"))
                .unwrap()
                .replace("\r\n", "\n"),
            "v2\n"
        );
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn lists_commit_history_and_reads_commit_detail_and_diff() {
        let dir = std::env::temp_dir().join(format!("pideck-git-log-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        if git_command(&dir, &["init"]).is_err() {
            let _ = std::fs::remove_dir_all(&dir);
            return;
        }
        git_command(&dir, &["config", "user.email", "test@example.com"]).unwrap();
        git_command(&dir, &["config", "user.name", "PiDeck Test"]).unwrap();

        // 无提交的空仓库返回空列表
        let empty = log(&dir, 20, 0).unwrap();
        assert_eq!(empty["isRepo"], true);
        assert_eq!(empty["commits"].as_array().unwrap().len(), 0);
        assert_eq!(empty["hasMore"], false);

        // 第一次提交：包含嵌套目录文件
        std::fs::create_dir_all(dir.join("src").join("ui")).unwrap();
        std::fs::write(
            dir.join("src").join("ui").join("panel.ts"),
            "export const v = 1;\n",
        )
        .unwrap();
        std::fs::write(dir.join("README.md"), "# Demo\n").unwrap();
        stage(&dir, &["src/ui/panel.ts".into(), "README.md".into()]).unwrap();
        commit(&dir, "feat: 初始化仓库").unwrap();

        // 第二次提交：修改 + 新增 + 多行提交说明
        std::fs::write(
            dir.join("src").join("ui").join("panel.ts"),
            "export const v = 2;\nexport const mode = 'tree';\n",
        )
        .unwrap();
        std::fs::write(
            dir.join("src").join("ui").join("history.ts"),
            "export const history = [];\n",
        )
        .unwrap();
        stage(
            &dir,
            &["src/ui/panel.ts".into(), "src/ui/history.ts".into()],
        )
        .unwrap();
        git_command(
            &dir,
            &[
                "commit",
                "-m",
                "feat: 添加提交历史",
                "-m",
                "支持悬停摘要与点击查看文件",
            ],
        )
        .unwrap();

        // 分页读取：limit=1 应返回最新提交且 hasMore=true
        let page1 = log(&dir, 1, 0).unwrap();
        assert_eq!(page1["hasMore"], true);
        let first = &page1["commits"][0];
        assert_eq!(first["subject"], "feat: 添加提交历史");
        assert_eq!(first["body"], "支持悬停摘要与点击查看文件");
        assert_eq!(first["authorName"], "PiDeck Test");
        assert_eq!(first["filesChanged"], 2);
        assert!(first["insertions"].as_u64().unwrap() >= 3);
        assert!(first["committedAt"].as_i64().unwrap() > 0);

        let page2 = log(&dir, 1, 1).unwrap();
        assert_eq!(page2["hasMore"], false);
        assert_eq!(page2["commits"][0]["subject"], "feat: 初始化仓库");

        // 提交详情与单文件 diff
        let latest_hash = first["hash"].as_str().unwrap();
        let detail = commit_detail(&dir, latest_hash).unwrap();
        let files = detail["files"].as_array().unwrap();
        assert_eq!(files.len(), 2);
        let panel_file = files
            .iter()
            .find(|f| f["path"] == "src/ui/panel.ts")
            .unwrap();
        assert_eq!(panel_file["status"], "M");
        assert_eq!(panel_file["insertions"], 2);
        assert_eq!(panel_file["deletions"], 1);
        let history_file = files
            .iter()
            .find(|f| f["path"] == "src/ui/history.ts")
            .unwrap();
        assert_eq!(history_file["status"], "A");

        let file_diff = commit_diff(&dir, latest_hash, Some("src/ui/panel.ts")).unwrap();
        let diff_str = file_diff["diff"].as_str().unwrap();
        assert!(diff_str.contains("diff --git a/src/ui/panel.ts b/src/ui/panel.ts"));
        assert!(diff_str.contains("+export const mode = 'tree';"));

        // 非法哈希拒绝防注入
        assert!(commit_detail(&dir, "--stat").is_err());
        assert!(commit_diff(&dir, "bad!", None).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
