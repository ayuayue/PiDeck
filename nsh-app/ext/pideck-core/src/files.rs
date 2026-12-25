use std::path::{Component, Path, PathBuf};

use serde_json::{Value, json};

const MAX_TREE_ENTRIES: usize = 400;
const MAX_FILE_BYTES: usize = 512 * 1024;

const IGNORED_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    ".nsh",
    "dist",
    "build",
    ".next",
    ".nuxt",
    ".cache",
    ".turbo",
    ".venv",
    "venv",
    "__pycache__",
    ".idea",
    ".DS_Store",
];

fn is_ignored(name: &str) -> bool {
    IGNORED_DIRS.contains(&name)
}

/// 解析相对路径并保证它留在项目根内（拒绝 `..` 与绝对路径）。
pub fn resolve_inside(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel = rel.trim().trim_start_matches(['/', '\\']);
    if rel.is_empty() {
        return Ok(root.to_path_buf());
    }
    let rel_path = Path::new(rel);
    if rel_path.is_absolute() {
        return Err("路径必须是项目内的相对路径".to_owned());
    }
    for comp in rel_path.components() {
        match comp {
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err("路径越出了项目目录".to_owned());
            }
            _ => {}
        }
    }
    let joined = root.join(rel_path);
    let canonical_root = root.canonicalize().map_err(|e| format!("项目目录不可访问：{e}"))?;
    let canonical = joined.canonicalize().map_err(|e| format!("路径不存在：{e}"))?;
    if !canonical.starts_with(&canonical_root) {
        return Err("路径越出了项目目录".to_owned());
    }
    Ok(canonical)
}

fn relative_string(root: &Path, path: &Path) -> String {
    let canonical_root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    // Windows 下 canonicalize 会带 `\\?\` 前缀；路径本身也必须 canonicalize 后再相减，
    // 否则 strip_prefix 失败会回退成绝对路径，前端拿它展开目录时被 resolve_inside 拒绝。
    let canonical_path = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let p = canonical_path.strip_prefix(&canonical_root).unwrap_or(path);
    p.to_string_lossy().replace('\\', "/")
}

pub fn list_tree(root: &Path, rel: &str) -> Result<Value, String> {
    if !root.is_dir() {
        return Err(format!("项目目录不存在：{}", root.display()));
    }
    let dir = resolve_inside(root, rel)?;
    if !dir.is_dir() {
        return Err("目标不是目录".to_owned());
    }
    let mut entries: Vec<(bool, String, PathBuf)> = Vec::new();
    let read = std::fs::read_dir(&dir).map_err(|e| format!("读取目录失败：{e}"))?;
    for entry in read.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if is_ignored(&name) {
            continue;
        }
        let path = entry.path();
        let is_dir = path.is_dir();
        entries.push((is_dir, name, path));
    }
    entries.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.to_lowercase().cmp(&b.1.to_lowercase())));
    let total = entries.len();
    let truncated = total > MAX_TREE_ENTRIES;
    entries.truncate(MAX_TREE_ENTRIES);
    let items: Vec<Value> = entries
        .into_iter()
        .map(|(is_dir, name, path)| {
            let size = if is_dir { 0 } else { path.metadata().map(|m| m.len()).unwrap_or(0) };
            json!({
                "name": name,
                "path": relative_string(root, &path),
                "isDir": is_dir,
                "size": size,
            })
        })
        .collect();
    Ok(json!({
        "path": relative_string(root, &dir),
        "entries": items,
        "total": total,
        "truncated": truncated,
    }))
}

pub fn read_file(root: &Path, rel: &str) -> Result<Value, String> {
    if !root.is_dir() {
        return Err(format!("项目目录不存在：{}", root.display()));
    }
    let path = resolve_inside(root, rel)?;
    if !path.is_file() {
        return Err("目标不是文件".to_owned());
    }
    let meta = path.metadata().map_err(|e| format!("读取文件信息失败：{e}"))?;
    let size = meta.len();
    let bytes = std::fs::read(&path).map_err(|e| format!("读取文件失败：{e}"))?;
    let truncated = bytes.len() > MAX_FILE_BYTES;
    let slice = if truncated { &bytes[..MAX_FILE_BYTES] } else { &bytes[..] };
    let binary = slice.iter().take(8192).any(|b| *b == 0);
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    if binary {
        return Ok(json!({
            "path": relative_string(root, &path),
            "name": name,
            "size": size,
            "binary": true,
            "truncated": false,
            "content": "",
        }));
    }
    let mut content = String::from_utf8_lossy(slice).into_owned();
    if truncated {
        // 截断可能落在多字节字符中间；lossy 已经替换为 U+FFFD，直接保留即可。
        content.push_str("\n\n…（文件过大，仅预览前 512 KB）");
    }
    Ok(json!({
        "path": relative_string(root, &path),
        "name": name,
        "size": size,
        "binary": false,
        "truncated": truncated,
        "content": content,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn tree_and_read_stay_inside_root() {
        let root = std::env::temp_dir().join(format!("pideck-files-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
        fs::write(root.join("src/main.rs"), "fn main() {}\n").unwrap();
        fs::write(root.join("node_modules/pkg/index.js"), "x").unwrap();

        let tree = list_tree(&root, "").unwrap();
        let names: Vec<&str> = tree["entries"].as_array().unwrap().iter().map(|e| e["name"].as_str().unwrap()).collect();
        assert_eq!(names, vec!["src"]);
        // 返回的必须是相对路径，并能原样回传给 list_tree 展开子目录（Windows canonicalize 回归）。
        let src_rel = tree["entries"][0]["path"].as_str().unwrap();
        assert_eq!(src_rel, "src");
        let nested = list_tree(&root, src_rel).unwrap();
        assert_eq!(nested["path"], json!("src"));
        assert_eq!(nested["entries"][0]["path"], json!("src/main.rs"));
        let file = read_file(&root, "src/main.rs").unwrap();
        assert_eq!(file["binary"], json!(false));
        assert_eq!(file["content"], json!("fn main() {}\n"));
        assert_eq!(file["path"], json!("src/main.rs"));
        assert!(read_file(&root, "../Cargo.toml").is_err());
        let _ = fs::remove_dir_all(&root);
    }
}