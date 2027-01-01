//! 工作区变更指纹：以轻量哈希扫描项目文件、.git 状态与 pi 会话目录，
//! 供前端轮询判断是否需要静默刷新文件树、Git 状态和会话列表。

use std::path::Path;
use std::time::UNIX_EPOCH;

use serde_json::{Value, json};

use crate::paths::session_dir_name_for_path;

const MAX_WATCH_ENTRIES: usize = 6000;
const MAX_WATCH_DEPTH: usize = 8;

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

fn fnv(hash: &mut u64, text: &str) {
    for byte in text.as_bytes() {
        *hash ^= u64::from(*byte);
        *hash = hash.wrapping_mul(1_099_511_628_211);
    }
    *hash ^= 0xff;
    *hash = hash.wrapping_mul(1_099_511_628_211);
}

fn fnv_u64(hash: &mut u64, value: u64) {
    for byte in value.to_le_bytes() {
        *hash ^= u64::from(byte);
        *hash = hash.wrapping_mul(1_099_511_628_211);
    }
}

fn hex(value: u64) -> String {
    format!("{value:016x}")
}

fn stamp(hash: &mut u64, path: &Path, tag: &str) {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        fnv(hash, &format!("{tag}:missing:{}", path.display()));
        return;
    };
    let modified = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos() as u64)
        .unwrap_or(0);
    fnv(
        hash,
        &format!("{tag}:{}:{modified}:{}", path.display(), meta.len()),
    );
    fnv_u64(hash, modified);
    fnv_u64(hash, meta.len());
}

fn walk_files(dir: &Path, depth: usize, count: &mut usize, hash: &mut u64) {
    if depth > MAX_WATCH_DEPTH || *count >= MAX_WATCH_ENTRIES {
        return;
    }
    let Ok(read) = std::fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = read.flatten().collect();
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        if *count >= MAX_WATCH_ENTRIES {
            return;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if IGNORED_DIRS.contains(&name.as_str()) {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        *count += 1;
        if meta.is_dir() {
            fnv(hash, &format!("d:{name}"));
            walk_files(&path, depth + 1, count, hash);
        } else if meta.is_file() {
            let modified = meta
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|duration| duration.as_millis() as u64)
                .unwrap_or(0);
            fnv(hash, &format!("f:{name}:{modified}:{}", meta.len()));
        }
    }
}

fn walk_session_dir(dir: &Path, depth: usize, count: &mut usize, hash: &mut u64) {
    if depth > 3 || *count >= 2000 {
        return;
    }
    let Ok(read) = std::fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = read.flatten().collect();
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        if *count >= 2000 {
            return;
        }
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            walk_session_dir(&path, depth + 1, count, hash);
        } else if path.extension().and_then(|ext| ext.to_str()) == Some("jsonl") {
            *count += 1;
            let modified = meta
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map(|duration| duration.as_millis() as u64)
                .unwrap_or(0);
            fnv(
                hash,
                &format!(
                    "s:{}:{modified}:{}",
                    path.file_name().unwrap_or_default().to_string_lossy(),
                    meta.len()
                ),
            );
        }
    }
}

fn git_key(project_root: &Path) -> String {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    let git = project_root.join(".git");
    if !git.exists() {
        fnv(&mut hash, "no-git");
        return hex(hash);
    }
    for name in [
        "HEAD",
        "index",
        "packed-refs",
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "REBASE_HEAD",
    ] {
        stamp(&mut hash, &git.join(name), name);
    }
    let mut count = 0usize;
    walk_refs(&git.join("refs"), &git, 0, &mut count, &mut hash);
    hex(hash)
}

fn walk_refs(dir: &Path, git_root: &Path, depth: usize, count: &mut usize, hash: &mut u64) {
    if depth > 4 || *count >= 800 {
        return;
    }
    let Ok(read) = std::fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = read.flatten().collect();
    entries.sort_by_key(|entry| entry.file_name());
    for entry in entries {
        if *count >= 800 {
            return;
        }
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.is_dir() {
            walk_refs(&path, git_root, depth + 1, count, hash);
        } else if meta.is_file() {
            *count += 1;
            let rel = path
                .strip_prefix(git_root)
                .unwrap_or(&path)
                .to_string_lossy()
                .to_string();
            stamp(hash, &path, &rel);
        }
    }
}

fn sessions_key(sessions_root: &Path, catalog_file: &Path, project_path: &str) -> String {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    stamp(&mut hash, catalog_file, "catalog");
    let session_dir = sessions_root.join(session_dir_name_for_path(project_path));
    if session_dir.is_dir() {
        let mut count = 0usize;
        walk_session_dir(&session_dir, 0, &mut count, &mut hash);
    } else {
        fnv(&mut hash, "no-session-dir");
    }
    hex(hash)
}

/// 计算项目文件、Git 元数据与 pi 会话目录的轻量指纹。
pub fn signature(
    project_root: &Path,
    sessions_root: &Path,
    catalog_file: &Path,
    project_path: &str,
) -> Value {
    let mut files_hash = 0xcbf2_9ce4_8422_2325u64;
    let mut count = 0usize;
    if project_root.is_dir() {
        walk_files(project_root, 0, &mut count, &mut files_hash);
    } else {
        fnv(&mut files_hash, "missing-root");
    }
    json!({
        "filesKey": hex(files_hash),
        "gitKey": git_key(project_root),
        "sessionsKey": sessions_key(sessions_root, catalog_file, project_path),
        "fileCount": count,
        "truncated": count >= MAX_WATCH_ENTRIES,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_root() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "pideck-watch-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn signature_tracks_files_git_and_sessions() {
        let root = temp_root();
        let project = root.join("proj");
        fs::create_dir_all(project.join("src")).unwrap();
        fs::create_dir_all(project.join("node_modules")).unwrap();
        fs::write(project.join("src/main.rs"), "fn main() {}\n").unwrap();
        fs::write(project.join("node_modules/ignored.js"), "x").unwrap();
        fs::create_dir_all(project.join(".git/refs/heads")).unwrap();
        fs::write(project.join(".git/index"), "idx-1").unwrap();
        fs::write(project.join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::write(project.join(".git/refs/heads/main"), "abc\n").unwrap();

        let sessions_root = root.join("sessions");
        let project_str = project.to_string_lossy().to_string();
        let session_dir = sessions_root.join(session_dir_name_for_path(&project_str));
        fs::create_dir_all(&session_dir).unwrap();
        fs::write(session_dir.join("s1.jsonl"), "{\"type\":\"session\"}\n").unwrap();
        let catalog = root.join("session-catalog.json");
        fs::write(&catalog, "{\"sessions\":[]}").unwrap();

        let first = signature(&project, &sessions_root, &catalog, &project_str);
        let again = signature(&project, &sessions_root, &catalog, &project_str);
        assert_eq!(first["filesKey"], again["filesKey"]);
        assert_eq!(first["gitKey"], again["gitKey"]);
        assert_eq!(first["sessionsKey"], again["sessionsKey"]);

        // 忽略目录变化不影响文件指纹。
        fs::write(
            project.join("node_modules/ignored.js"),
            "changed-ignored-file",
        )
        .unwrap();
        let ignored = signature(&project, &sessions_root, &catalog, &project_str);
        assert_eq!(ignored["filesKey"], first["filesKey"]);

        // 项目文件新增与内容长度变化都会改变文件指纹。
        fs::write(project.join("src/new.ts"), "export const a = 1;\n").unwrap();
        let added = signature(&project, &sessions_root, &catalog, &project_str);
        assert_ne!(added["filesKey"], first["filesKey"]);

        fs::write(
            project.join("src/main.rs"),
            "fn main() { println!(\"hi\"); }\n",
        )
        .unwrap();
        let changed = signature(&project, &sessions_root, &catalog, &project_str);
        assert_ne!(changed["filesKey"], added["filesKey"]);

        // Git index 变化触发 gitKey 变化。
        fs::write(project.join(".git/index"), "idx-2-longer").unwrap();
        let git_changed = signature(&project, &sessions_root, &catalog, &project_str);
        assert_ne!(git_changed["gitKey"], changed["gitKey"]);

        // 会话文件变化触发 sessionsKey 变化。
        fs::write(
            session_dir.join("s1.jsonl"),
            "{\"type\":\"session\"}\n{\"type\":\"message\"}\n",
        )
        .unwrap();
        let sessions_changed = signature(&project, &sessions_root, &catalog, &project_str);
        assert_ne!(sessions_changed["sessionsKey"], git_changed["sessionsKey"]);

        // 删除文件也会被检测到。
        fs::remove_file(project.join("src/new.ts")).unwrap();
        let removed = signature(&project, &sessions_root, &catalog, &project_str);
        assert_ne!(removed["filesKey"], sessions_changed["filesKey"]);
        assert_ne!(removed["filesKey"], changed["filesKey"]);

        let _ = fs::remove_dir_all(&root);
    }
}
