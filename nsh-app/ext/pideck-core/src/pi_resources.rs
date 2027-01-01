//! Desktop-only editor. External installers run only on explicit package or skill installs.
pub(crate) mod packages;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs,
    io::{ErrorKind, Read, Write},
    path::{Component, Path, PathBuf},
    sync::Mutex,
};

#[cfg(test)]
mod tests;

const LIMIT: u64 = 1024 * 1024;
static EDIT: Mutex<()> = Mutex::new(());

fn read(path: &Path) -> Result<Option<String>, String> {
    let meta = match fs::symlink_metadata(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
        Ok(meta) => meta,
    };
    if !meta.is_file() || meta.len() > LIMIT {
        return Err("只能编辑不超过 1 MiB 的普通文件".into());
    }
    let mut raw = String::new();
    fs::File::open(path)
        .and_then(|file| file.take(LIMIT + 1).read_to_string(&mut raw))
        .map_err(|e| e.to_string())?;
    if raw.len() as u64 > LIMIT {
        return Err("文件超过 1 MiB".into());
    }
    Ok(Some(raw))
}

fn config(path: &Path) -> Result<Value, String> {
    let raw = read(path)?;
    parse_config(path, raw.as_deref())
}
fn parse_config(path: &Path, raw: Option<&str>) -> Result<Value, String> {
    let Some(raw) = raw else { return Ok(json!({})) };
    serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}'))
        .ok()
        .filter(Value::is_object)
        .ok_or_else(|| {
            format!(
                "{} 不是有效的 JSON 对象，请先修复原文件",
                path.file_name().unwrap_or_default().to_string_lossy()
            )
        })
}

fn revision(text: &str) -> String {
    Sha256::digest(text)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn save(path: &Path, text: &str, original: Option<&str>) -> Result<(), String> {
    if text.len() as u64 > LIMIT {
        return Err("文件超过 1 MiB".into());
    }
    let parent = path.parent().ok_or("目录无效")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let tmp = parent.join(format!(
        ".pideck-{}-{}.tmp",
        std::process::id(),
        getrandom::u64().map_err(|e| e.to_string())?
    ));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&tmp).map_err(|e| e.to_string())?;
    let result = (|| {
        file.write_all(text.as_bytes())
            .and_then(|_| file.sync_all())
            .map_err(|e| e.to_string())?;
        drop(file);
        if read(path)?.as_deref() != original {
            return Err("文件已变化，请刷新后重试".into());
        }
        if original.is_none() {
            fs::hard_link(&tmp, path).map_err(|e| e.to_string())
        } else {
            fs::rename(&tmp, path).map_err(|e| e.to_string())
        }
    })();
    let _ = fs::remove_file(tmp);
    result
}

fn children(path: &Path) -> Result<Vec<PathBuf>, String> {
    let entries = match fs::read_dir(path) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(e.to_string()),
    };
    let mut paths = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name();
        if name.to_string_lossy().starts_with('.') || name == "node_modules" {
            continue;
        }
        let ty = entry.file_type().map_err(|e| e.to_string())?;
        if ty.is_dir() || ty.is_file() || ty.is_symlink() {
            paths.push(entry.path());
        }
    }
    Ok(paths)
}

fn extension_entries(dir: &Path) -> Vec<PathBuf> {
    let manifest = config(&dir.join("package.json")).unwrap_or_default();
    let entries: Vec<_> = manifest["pi"]["extensions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(Path::new)
        .filter(|p| {
            p.components()
                .all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
        })
        .map(|p| dir.join(p))
        .filter(|p| p.is_file())
        .collect();
    if !entries.is_empty() {
        return entries;
    }
    ["index.ts", "index.js"]
        .iter()
        .map(|n| dir.join(n))
        .find(|p| p.is_file())
        .into_iter()
        .collect()
}

fn is_link(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| {
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            // Includes directory junctions, which must not be treated as writable directories.
            meta.file_attributes() & 0x400 != 0
        }
        #[cfg(not(windows))]
        meta.is_symlink()
    })
}

fn discover_skills(
    dir: &Path,
    depth: usize,
    linked: bool,
    visited: &mut BTreeSet<(PathBuf, bool)>,
    files: &mut Vec<(bool, PathBuf, PathBuf)>,
) {
    if depth > 24 || !dir.is_dir() {
        return;
    }
    let linked = linked || is_link(dir);
    let Ok(target) = dir.canonicalize() else { return };
    if !visited.insert((target, linked)) {
        return;
    }
    let mut add_file = |path: PathBuf| {
        if path.is_file() {
            if let Ok(target) = path.canonicalize() {
                files.push((linked || is_link(&path), path, target));
            }
        }
    };
    let skill = dir.join("SKILL.md");
    if skill.is_file() {
        add_file(skill);
        return;
    }
    let mut paths = children(dir).unwrap_or_default();
    paths.sort_unstable();
    if depth == 0 {
        for path in paths.iter().filter(|path| path.extension().is_some_and(|ext| ext == "md")) {
            add_file(path.clone());
        }
    }
    for path in paths {
        discover_skills(&path, depth + 1, linked, visited, files);
    }
}

fn discover(
    dir: &Path,
    kind: &str,
    depth: usize,
    files: &mut BTreeSet<PathBuf>,
) -> Result<(), String> {
    if is_link(dir) || depth > 24 {
        return Ok(());
    }
    if kind == "extensions" {
        let entries = extension_entries(dir);
        if !entries.is_empty() || depth > 0 {
            files.extend(entries);
            return Ok(());
        }
    }
    for path in children(dir)? {
        if is_link(&path) {
            continue;
        }
        if path.is_dir() {
            if kind != "prompts" {
                discover(&path, kind, depth + 1, files)?;
            }
        } else if matches!((kind, path.extension().and_then(|s| s.to_str())), ("extensions", Some("ts" | "js")) | ("prompts", Some("md")) if depth == 0)
        {
            files.insert(path);
        }
    }
    Ok(())
}

fn normalized(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}
fn exact(pattern: &str, id: &str, root: &Path) -> bool {
    let path = pattern[1..].replace('\\', "/");
    let path = path.trim_start_matches("./");
    let matches = |s: &str| path == s || path == normalized(&root.join(s));
    matches(id) || id.strip_suffix("/SKILL.md").is_some_and(matches)
}

fn array<'a>(doc: &'a Value, key: &str) -> Result<&'a [Value], String> {
    match doc.get(key) {
        None => Ok(&[]),
        Some(Value::Array(a)) => Ok(a),
        _ => Err(format!("settings.json 中的 {key} 必须是数组")),
    }
}

fn items(root: &Path, kind: &str, doc: &Value) -> Result<Vec<Value>, String> {
    items_in(root, &crate::paths::home_dir(), kind, doc)
}

fn items_in(root: &Path, home: &Path, kind: &str, doc: &Value) -> Result<Vec<Value>, String> {
    let mut rows = Vec::new();
    if kind == "mcp" {
        if let Some(value) = doc.get("mcpServers") {
            for (name, server) in value.as_object().ok_or("mcpServers 必须是对象")? {
                let transport = if server.get("url").is_some() {
                    "HTTP"
                } else if server.get("command").is_some() {
                    "stdio"
                } else {
                    "配置异常"
                };
                rows.push(json!({"id":name,"name":name,"detail":transport,"enabled":server["enabled"] != false}));
            }
        }
        return Ok(rows);
    }
    let patterns = array(doc, kind)?
        .iter()
        .map(|s| s.as_str().ok_or("资源路径必须是字符串"))
        .collect::<Result<Vec<_>, _>>()?;
    let mut candidates = Vec::new();
    if kind == "skills" {
        for (dir, shared) in [(root.join(kind), false), (home.join(".agents/skills"), true)] {
            let mut files = Vec::new();
            discover_skills(&dir, 0, !shared && is_link(root), &mut BTreeSet::new(), &mut files);
            candidates.extend(files.into_iter().map(|(linked, path, target)| (shared, linked, path, target)));
        }
        // Prefer a writable Pi copy, then a Pi link, then the common directory.
        candidates.sort_unstable();
    } else {
        let mut files = BTreeSet::new();
        discover(&root.join(kind), kind, 0, &mut files)?;
        candidates.extend(files.into_iter().map(|path| (false, false, path, PathBuf::new())));
    }
    let mut seen = BTreeSet::new();
    for (shared, linked, path, target) in candidates {
        let reference = shared || linked;
        let id = if reference {
            format!("{}:{}", if shared { "shared" } else { "link" }, normalized(&path))
        } else {
            let id = normalized(path.strip_prefix(root).map_err(|_| "路径无效")?);
            if root.join(&id) != path {
                continue;
            }
            id
        };
        if kind == "skills" && !seen.insert(target) {
            continue;
        }
        let stem = if path.ends_with("SKILL.md")
            || path.ends_with("index.ts")
            || path.ends_with("index.js")
        {
            path.parent().and_then(Path::file_name)
        } else {
            path.file_stem()
        };
        let name = stem.unwrap_or_default().to_string_lossy();
        if reference {
            rows.push(json!({"id":id,"name":name,"detail":normalized(&path),"enabled":null,"reference":true,"skillOrigin":if shared { "shared" } else { "link" }}));
            continue;
        }
        let forced = |prefix: char| {
            patterns
                .iter()
                .any(|s| s.starts_with(prefix) && exact(s, &id, root))
        };
        let enabled = if forced('-') {
            Some(false)
        } else if forced('+') || !patterns.iter().any(|s| s.starts_with('!')) {
            Some(true)
        } else {
            None
        };
        rows.push(json!({"id":id,"name":name,"detail":id,"enabled":enabled}));
    }
    if kind == "extensions" {
        for entry in array(doc, "packages")? {
            if let Some(source) = entry.as_str().or_else(|| entry["source"].as_str()) {
                rows.push(packages::row(root, source, entry));
            }
        }
        for path in patterns.iter().filter(|s| !s.starts_with(['+', '-', '!'])) {
            rows.push(json!({"id":format!("path:{path}"),"name":path,"detail":"本地引用 · settings.json","reference":true}));
        }
    }
    Ok(rows)
}

fn validate_server(text: &str) -> Result<Value, String> {
    let server: Value = serde_json::from_str(text)
        .map_err(|e| format!("JSON 格式错误（第 {} 行，第 {} 列）", e.line(), e.column()))?;
    let has = |key: &str| server.get(key).is_some();
    let valid = |key: &str| server[key].as_str().is_some_and(|s| !s.trim().is_empty());
    let ty = server.get("type").map_or(Some(""), Value::as_str);
    if has("command") == has("url")
        || !(valid("command") && matches!(ty, Some("" | "stdio"))
            || matches!(ty, Some("" | "http" | "streamable-http"))
                && server["url"].as_str().is_some_and(|s| {
                    s.strip_prefix("https://")
                        .or_else(|| s.strip_prefix("http://"))
                        .is_some_and(|v| {
                            !v.is_empty() && !v.starts_with('/') && !v.contains(char::is_whitespace)
                        })
                }))
    {
        return Err("请填写 command 或 HTTP(S) url，且 type 必须与传输方式一致".into());
    }
    if has("args")
        && !server["args"]
            .as_array()
            .is_some_and(|a| a.iter().all(Value::is_string))
    {
        return Err("args 必须是字符串数组".into());
    }
    for key in ["env", "headers"] {
        if has(key)
            && !server[key]
                .as_object()
                .is_some_and(|m| m.values().all(Value::is_string))
        {
            return Err(format!("{key} 必须是字符串键值对"));
        }
    }
    if has("enabled") && !server["enabled"].is_boolean() {
        return Err("enabled 必须是布尔值".into());
    }
    Ok(server)
}

fn new_document(root: &Path, kind: &str, name: &str) -> Result<PathBuf, String> {
    if name.is_empty()
        || name.len() > 64
        || !name
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '-' | '_'))
    {
        return Err("名称限 64 字节以内的文字、数字、短横线和下划线".into());
    }
    let dir = root.join(kind);
    if is_link(root) || is_link(&dir) {
        return Err("不支持编辑链接目录".into());
    }
    if kind == "skills" && dir.join("SKILL.md").is_file() {
        return Err("skills 根目录已包含 SKILL.md，Pi 不会加载子目录".into());
    }
    let path = if kind == "skills" {
        if !name
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
            || name.starts_with('-')
            || name.ends_with('-')
            || name.contains("--")
        {
            return Err("技能名请用小写英文和数字，单词间用单个短横线".into());
        }
        if dir.join(name).exists() {
            return Err("同名技能目录已存在".into());
        }
        dir.join(name).join("SKILL.md")
    } else {
        dir.join(format!("{name}.md"))
    };
    Ok(path)
}

pub fn manage(root: &Path, payload: &Value) -> Result<Value, String> {
    manage_in(root, &crate::paths::home_dir(), payload)
}

fn manage_in(root: &Path, home: &Path, payload: &Value) -> Result<Value, String> {
    let _guard = EDIT.lock().map_err(|_| "配置锁不可用")?;
    let field = |key: &str| payload.get(key).and_then(Value::as_str).unwrap_or("");
    let kind = field("kind");
    let file = root.join(match kind {
        "mcp" => "mcp.json",
        "extensions" | "skills" | "prompts" => "settings.json",
        _ => return Err("未知资源类型".into()),
    });
    let original = read(&file)?;
    let mut doc = parse_config(&file, original.as_deref())?;
    let rows = items_in(root, home, kind, &doc)?;
    let version = revision(original.as_deref().unwrap_or_default());
    let action = field("action");
    if action == "list" {
        return Ok(json!({"items":rows,"version":version}));
    }
    if field("version") != version {
        return Err("配置已变化，请刷新后重试".into());
    }
    let id = field("id");
    let row = rows.iter().find(|r| r["id"] == id);
    if action != "add" && action != "installHub" && row.is_none() {
        return Err("项目不存在，请刷新".into());
    }
    if matches!(kind, "skills" | "prompts") && row.is_some_and(|r| r["reference"] == true) {
        return Err("通用目录或软链接中的技能只读，请在来源目录管理".into());
    }
    if action == "installHub" {
        if kind != "skills" {
            return Err("仅技能支持 skills.sh 安装".into());
        }
        let source = field("source");
        let skill = field("skillId");
        crate::chat::install_skill_from_hub(&crate::settings::load(&crate::paths::nsh_state_dir()), source, skill)?;
        return Ok(json!({"items":items_in(root, home, kind, &doc)?,"version":version}));
    }
    let content = field("content");
    let config_changed = match (kind, action) {
        ("mcp", "read") => {
            return Ok(
                json!({"content":serde_json::to_string_pretty(&doc["mcpServers"][id]).unwrap()}),
            );
        }
        ("mcp", "add" | "edit") => {
            if action == "add" {
                if id.is_empty()
                    || !id
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
                {
                    return Err("服务名只能包含英文字母、数字、短横线和下划线".into());
                }
                if rows.iter().any(|r| {
                    r["id"].as_str().unwrap_or_default().replace('-', "_") == id.replace('-', "_")
                }) {
                    return Err("服务名称已存在（短横线与下划线视为相同）".into());
                }
            }
            doc["mcpServers"][id] = validate_server(content)?;
            true
        }
        ("mcp", "remove") => {
            doc["mcpServers"]
                .as_object_mut()
                .ok_or("配置无效")?
                .remove(id);
            true
        }
        ("mcp", "toggle") => {
            let server = doc["mcpServers"][id]
                .as_object_mut()
                .ok_or("请先修复服务配置")?;
            server.insert(
                "enabled".into(),
                json!(payload["enabled"].as_bool().ok_or("缺少启用状态")?),
            );
            true
        }
        ("extensions", "add") => {
            let key = if id.starts_with("npm:") {
                packages::check_new(&doc, id)?;
                "packages"
            } else {
                let path = Path::new(id);
                if !path.is_absolute()
                    || !path.is_file()
                    || !matches!(path.extension().and_then(|s| s.to_str()), Some("ts" | "js"))
                {
                    return Err("请选择本地 .ts 或 .js 扩展文件".into());
                }
                "extensions"
            };
            if rows.iter().any(|r| r["name"] == id) {
                return Err("已添加该来源".into());
            }
            let mut entries = array(&doc, key)?.to_vec();
            entries.push(json!(id));
            doc[key] = json!(entries);
            true
        }
        ("extensions", "remove") => {
            let (key, source) = if let Some(s) = id.strip_prefix("package:") {
                ("packages", s)
            } else {
                (
                    "extensions",
                    id.strip_prefix("path:").ok_or("不能移除自动发现的扩展")?,
                )
            };
            let mut entries = array(&doc, key)?.to_vec();
            let index = entries
                .iter()
                .position(|v| v == source || v["source"] == source)
                .ok_or("未找到来源")?;
            entries.remove(index);
            doc[key] = json!(entries);
            true
        }
        ("extensions", "toggle") if id.starts_with("package:") => {
            packages::toggle(
                &mut doc,
                &id[8..],
                payload["enabled"].as_bool().ok_or("缺少启用状态")?,
            )?;
            true
        }
        (_, "toggle") if !id.starts_with("package:") && !id.starts_with("path:") => {
            let enabled = payload["enabled"].as_bool().ok_or("缺少启用状态")?;
            let mut patterns = array(&doc, kind)?.to_vec();
            patterns.retain(|p| {
                !p.as_str()
                    .is_some_and(|s| s.starts_with(['+', '-']) && exact(s, id, root))
            });
            patterns.push(json!(format!("{}{id}", if enabled { '+' } else { '-' })));
            doc[kind] = json!(patterns);
            true
        }
        ("skills" | "prompts", "remove") => {
            let path = root.join(id);
            if path.ancestors().take_while(|p| *p != root).any(is_link)
                || is_link(root)
                || !fs::symlink_metadata(&path).is_ok_and(|meta| meta.is_file())
            {
                return Err("只能删除 Pi 用户目录中的普通技能或提示词文件".into());
            }
            fs::remove_file(&path).map_err(|e| e.to_string())?;
            if kind == "skills" && path.ends_with("SKILL.md") {
                if let Some(parent) = path.parent().filter(|p| *p != root.join(kind)) {
                    let _ = fs::remove_dir(parent);
                }
            }
            false
        }
        ("skills" | "prompts", "read" | "add" | "edit") => {
            let path = if action == "add" {
                new_document(root, kind, id)?
            } else {
                root.join(id)
            };
            if path
                .ancestors()
                .take_while(|p| *p != root)
                .any(is_link) || is_link(root)
            {
                return Err("不支持编辑链接文件".into());
            }
            let previous = read(&path)?;
            if action == "add" && previous.is_some() {
                return Err("名称已存在".into());
            }
            if action != "add" {
                let raw = previous.as_deref().ok_or("文件已移除")?;
                if action == "read" {
                    return Ok(json!({"content":raw,"revision":revision(raw)}));
                }
                if revision(raw) != field("revision") {
                    return Err("文件已变化，请重新打开".into());
                }
            }
            if content.trim().is_empty() {
                return Err("请输入内容".into());
            }
            let text = if action == "add" && kind == "skills" {
                let description = field("description").trim();
                if description.is_empty() {
                    return Err("请输入技能说明".into());
                }
                format!(
                    "---\nname: {id}\ndescription: {}\n---\n\n{content}\n",
                    json!(description)
                )
            } else {
                content.to_owned()
            };
            save(&path, &text, previous.as_deref())?;
            false
        }
        _ => return Err("不支持该操作".into()),
    };
    let version = if config_changed {
        let raw = serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())? + "\n";
        save(&file, &raw, original.as_deref())?;
        revision(&raw)
    } else {
        version
    };
    Ok(json!({"items":items_in(root,home,kind,&doc)?,"version":version}))
}
