//! Electron stores the authoritative entries in Markdown; never open its index or run its MCP.
use super::{FILE, MAX_CHARS, clean, key, now, snapshot};
use rusqlite::{Connection, OpenFlags, TransactionBehavior, params};
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{ErrorKind, Read},
    path::Path,
};

const FILES: [&str; 4] = ["MEMORY.md", "USER.md", "STANDING.md", "failures.md"];
const LIMIT: usize = 5000;

#[derive(Serialize)]
struct Entry {
    id: String,
    project: String,
    file: String,
    content: String,
}
#[derive(Default, Serialize)]
struct Preview {
    entries: Vec<Entry>,
    duplicates: usize,
    invalid: usize,
    unmatched: usize,
    imported: usize,
}

// Match resources/agent-memory/paths.mjs (JS hashes UTF-16 units, not UTF-8 bytes).
fn project_key(path: &str, legacy: bool) -> Option<String> {
    let path = if cfg!(windows) && !legacy {
        path.to_lowercase()
    } else {
        path.to_owned()
    };
    let slug = path
        .split(|c: char| !c.is_ascii_alphanumeric() && !matches!(c, '.' | '_' | '-'))
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("-");
    let slug = slug.trim_matches('-');
    if slug.is_empty() {
        return None;
    }
    if legacy && slug.len() <= 96 {
        return Some(slug.into());
    }
    let hash = path
        .encode_utf16()
        .fold(0u32, |h, c| h.wrapping_mul(31).wrapping_add(u32::from(c)));
    let prefix = &slug[..slug.len().min(80)];
    Some(if legacy {
        format!("{prefix}-{hash:x}")
    } else {
        format!("{prefix}-{hash:08x}")
    })
}

fn scope(s: &str) -> String {
    if cfg!(windows) {
        s.to_ascii_lowercase()
    } else {
        s.to_owned()
    }
}

fn metadata(path: &Path) -> Result<Option<fs::Metadata>, String> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    return Err("不支持旧版记忆链接".into());
                }
            }
            if meta.is_symlink() {
                return Err("不支持旧版记忆链接".into());
            }
            Ok(Some(meta))
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(_) => Err("读取旧版记忆失败".into()),
    }
}

fn scan(root: &Path, projects: Vec<(String, String)>) -> Result<Preview, String> {
    let mut preview = Preview::default();
    if metadata(root)?.is_none() {
        return Ok(preview);
    }
    let mut scopes: HashMap<String, HashSet<String>> = HashMap::new();
    for (id, path) in projects {
        if id.trim().is_empty() {
            continue;
        }
        let path = Path::new(&path)
            .components()
            .collect::<std::path::PathBuf>();
        let path = path.to_string_lossy();
        for alias in [
            Some(id.clone()),
            project_key(&path, false),
            project_key(&path, true),
        ]
        .into_iter()
        .flatten()
        {
            scopes.entry(scope(&alias)).or_default().insert(id.clone());
        }
    }
    let mut dirs = vec![(root.to_owned(), String::new())];
    let projects = root.join("projects");
    if metadata(&projects)?.is_some() {
        for item in fs::read_dir(&projects)
            .map_err(|_| "无法读取旧版项目")?
            .take(1001)
        {
            let item = item.map_err(|_| "无法读取旧版项目")?;
            let path = item.path();
            if !metadata(&path)?.is_some_and(|m| m.is_dir()) {
                continue;
            }
            let name = scope(&item.file_name().to_string_lossy());
            if let Some(ids) = scopes.get(&name).filter(|ids| ids.len() == 1) {
                dirs.push((path, ids.iter().next().unwrap().clone()));
            } else {
                preview.unmatched += 1;
            }
        }
        if dirs.len() + preview.unmatched > 1001 {
            return Err("旧版项目过多".into());
        }
    }
    dirs.sort();
    let mut budget = 8 * 1024 * 1024;
    let mut seen = HashSet::new();
    for (dir, project) in dirs {
        for file in FILES {
            let path = dir.join(file);
            let Some(meta) = metadata(&path)? else {
                continue;
            };
            if !meta.is_file() || meta.len() > 512 * 1024 {
                preview.invalid += 1;
                continue;
            }
            let mut raw = String::new();
            fs::File::open(&path)
                .and_then(|f| f.take(meta.len() + 1).read_to_string(&mut raw))
                .map_err(|_| "读取旧版记忆失败")?;
            if raw.len() as u64 != meta.len() || raw.len() > budget {
                return Err("旧版记忆过大或正在变化".into());
            }
            budget -= raw.len();
            for block in raw
                .trim_start_matches('\u{feff}')
                .replace("\r\n", "\n")
                .split("\n§\n")
            {
                let content = clean(block);
                if content.is_empty() {
                    continue;
                }
                let normalized = key(&content);
                if normalized.is_empty()
                    || content.contains('\0')
                    || content.chars().count() > MAX_CHARS
                {
                    preview.invalid += 1;
                    continue;
                }
                if !seen.insert((project.clone(), normalized)) {
                    preview.duplicates += 1;
                    continue;
                }
                if preview.entries.len() >= LIMIT {
                    return Err("旧版记忆条目过多".into());
                }
                let id = Sha256::digest(json!([project, file, content]).to_string())
                    .iter()
                    .map(|byte| format!("{byte:02x}"))
                    .collect();
                preview.entries.push(Entry {
                    id,
                    project: project.clone(),
                    file: file.into(),
                    content,
                });
            }
        }
    }
    Ok(preview)
}

pub(crate) fn run(
    root: &Path,
    state: &Path,
    projects: Vec<(String, String)>,
    confirm: bool,
    body: &Value,
) -> Result<Value, String> {
    let ids = if confirm {
        let ids: HashSet<String> =
            serde_json::from_value(body["ids"].clone()).map_err(|_| "请选择要导入的记忆")?;
        if ids.is_empty() || ids.len() > LIMIT {
            return Err("请选择要导入的记忆".into());
        }
        ids
    } else {
        HashSet::new()
    };
    // Re-read on confirmation: no paths, project IDs or memory text are accepted from the UI.
    let mut preview = scan(&root.join("memory"), projects)?;
    if confirm
        && preview
            .entries
            .iter()
            .filter(|e| ids.contains(&e.id))
            .count()
            != ids.len()
    {
        return Err("旧版记忆已变化，请重新预览".into());
    }
    let mut db = if confirm {
        super::db(state)
    } else {
        Connection::open_with_flags(state.join(FILE), OpenFlags::SQLITE_OPEN_READ_ONLY)
    }
    .map_err(|e| e.to_string())?;
    let tx = db
        .transaction_with_behavior(if confirm {
            TransactionBehavior::Immediate
        } else {
            TransactionBehavior::Deferred
        })
        .map_err(|e| e.to_string())?;
    let at = now();
    if confirm {
        super::purge(&tx, at).map_err(|e| e.to_string())?;
    }
    let mut candidates = vec![];
    for entry in preview.entries {
        if confirm && !ids.contains(&entry.id) {
            continue;
        }
        let normalized = key(&entry.content);
        if confirm {
            let changed=tx.execute("INSERT INTO memories(project,content,normalized,pinned,source,updated)
            VALUES(?,?,?,0,?,?) ON CONFLICT(project,normalized) DO NOTHING",params![entry.project,entry.content,normalized,format!("legacy:{}",entry.file),at]).map_err(|e|e.to_string())?;
            preview.imported+=changed;
            preview.duplicates+=1-changed;
        }else if tx.query_row("SELECT EXISTS(SELECT 1 FROM memories WHERE project=? AND normalized=? AND (expires IS NULL OR expires>?))",params![entry.project,normalized,at],|r|r.get::<_,bool>(0)).map_err(|e|e.to_string())? {
            preview.duplicates+=1;
        }else{candidates.push(entry);}
    }
    preview.entries = candidates;
    let mut result = snapshot(&tx, body).map_err(|e| e.to_string())?;
    result["legacy"] = json!(preview);
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::{fixture, manage};

    #[test]
    fn preview_and_confirmation_are_scoped_read_only_and_idempotent() {
        let dir = fixture();
        let root = dir.join("electron");
        let file = root.join("memory/USER.md");
        let cwd = dir.join("项目").join("work");
        let path = cwd.to_string_lossy().to_string();
        let project = root
            .join("memory/projects")
            .join(project_key(&path, false).unwrap());
        fs::create_dir_all(&project).unwrap();
        fs::create_dir_all(root.join("memory/projects/unmatched")).unwrap();
        fs::write(
            root.join("memory/projects/unmatched/MEMORY.md"),
            "not global",
        )
        .unwrap();
        let raw = format!(
            "\u{feff}First\r\n§\r\nfirst。\r\n§\r\n{}\r\n§\r\nOther",
            "x".repeat(401)
        );
        fs::write(&file, &raw).unwrap();
        fs::write(
            project.join("failures.md"),
            "[correction] Build\nwith cargo",
        )
        .unwrap();
        manage(
            &dir,
            "save",
            &json!({"content":"FIRST","pinned":true,"project":"","temporary":false}),
        )
        .unwrap();
        let call = |confirm, body: Value| {
            run(
                &root,
                &dir,
                vec![("p".into(), path.clone())],
                confirm,
                &body,
            )
        };
        let preview = call(false, json!({})).unwrap();
        let data = &preview["legacy"];
        assert_eq!(data["duplicates"], 2);
        assert_eq!(data["invalid"], 1);
        assert_eq!(data["unmatched"], 1);
        assert_eq!(data["entries"].as_array().unwrap().len(), 2);
        assert_eq!(preview["items"].as_array().unwrap().len(), 1);
        let entry = data["entries"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["project"] == "p")
            .unwrap();
        assert_eq!(entry["content"], "[correction] Build with cargo");
        let selection = json!({"ids":[entry["id"]]});
        assert!(call(true, json!({"ids":[entry["id"],"forged"]})).is_err());
        let result = call(true, selection.clone()).unwrap();
        assert_eq!(result["legacy"]["imported"], 1);
        assert_eq!(result["items"].as_array().unwrap().len(), 2);
        assert_eq!(result["items"][0]["source"], "legacy:failures.md");
        assert_eq!(result["items"][1]["pinned"], true);
        assert_eq!(
            call(true, selection.clone()).unwrap()["legacy"]["imported"],
            0
        );
        assert_eq!(fs::read_to_string(file).unwrap(), raw);
        fs::write(project.join("failures.md"), "edited externally").unwrap();
        assert!(call(true, selection).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn missing_source_and_ambiguous_keys_do_not_import() {
        let dir = fixture();
        let root = dir.join("old");
        assert!(scan(&root, vec![]).unwrap().entries.is_empty());
        assert!(!root.exists());
        let p = root.join("projects/work-a-b");
        fs::create_dir_all(&p).unwrap();
        fs::write(p.join("MEMORY.md"), "private").unwrap();
        let result = scan(
            &root,
            vec![
                ("1".into(), "/work/a-b".into()),
                ("2".into(), "/work/a/b".into()),
            ],
        )
        .unwrap();
        assert!(result.entries.is_empty());
        assert_eq!(result.unmatched, 1);
        fs::remove_dir_all(dir).unwrap();
    }
}
