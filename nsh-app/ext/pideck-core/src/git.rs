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
        let _ = std::fs::remove_dir_all(&dir);
    }
}