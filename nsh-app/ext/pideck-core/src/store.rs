use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Deserialize;
use serde_json::{Value, json};

use crate::chat;
use crate::files as file_ops;
use crate::git;
use crate::history;
use crate::model::{ProjectView, ProjectsFile, RawSession, SessionCatalogFile, SessionView};
use crate::paths::{data_root, pi_sessions_dir, session_dir_name_for_path};

const DEFAULT_SESSION_LIMIT: usize = 200;
const MAX_SESSION_LIMIT: usize = 1000;

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionsQuery {
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default)]
    query: Option<String>,
    #[serde(default)]
    limit: Option<usize>,
}

fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> Result<Option<T>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let bytes = std::fs::read(path).map_err(|e| format!("读取 {} 失败: {e}", path.display()))?;
    let value = serde_json::from_slice(&bytes).map_err(|e| format!("解析 {} 失败: {e}", path.display()))?;
    Ok(Some(value))
}

fn load_projects(root: &Path) -> Result<ProjectsFile, String> {
    Ok(read_json::<ProjectsFile>(&root.join("projects.json"))?.unwrap_or(ProjectsFile {
        schema_version: None,
        revision: None,
        projects: Vec::new(),
    }))
}

fn load_sessions(root: &Path) -> Result<Vec<RawSession>, String> {
    let catalog = read_json::<SessionCatalogFile>(&root.join("session-catalog.json"))?.unwrap_or_default();
    Ok(catalog.sessions)
}

fn normalize_path_key(path: &str) -> String {
    path.replace('/', "\\").trim_end_matches('\\').to_lowercase()
}

/// 旧 PiDeck 的 ACP 归档：`<data_root>/acp-sessions/<sha1>.json`，信封头部带 acpSessionId。
/// 归档目录只有几十个文件，直接读每个文件头部建立 `acpSessionId -> 路径` 索引，避免自己实现 sha1。
fn acp_archive_index(root: &Path) -> HashMap<String, PathBuf> {
    let dir = root.join("acp-sessions");
    let Ok(read) = std::fs::read_dir(&dir) else { return HashMap::new() };
    let mut map = HashMap::new();
    for entry in read.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Ok(mut file) = std::fs::File::open(&path) else { continue };
        let mut head = vec![0u8; 1024];
        let Ok(n) = file.read(&mut head) else { continue };
        let text = String::from_utf8_lossy(&head[..n]);
        let Some(pos) = text.find("\"acpSessionId\"") else { continue };
        let rest = &text[pos + "\"acpSessionId\"".len()..];
        let Some(start) = rest.find('"') else { continue };
        let rest = &rest[start + 1..];
        let Some(end) = rest.find('"') else { continue };
        let id = &rest[..end];
        if !id.is_empty() {
            map.insert(id.to_owned(), path.clone());
        }
    }
    map
}

fn attach_acp_archives(root: &Path, sessions: &mut [SessionView]) {
    if !sessions.iter().any(|s| s.backend == "acp" && s.archive_path.is_empty()) {
        return;
    }
    let index = acp_archive_index(root);
    for session in sessions.iter_mut() {
        if session.backend == "acp" && session.archive_path.is_empty() {
            if let Some(path) = index.get(&session.acp_session_id) {
                session.archive_path = path.to_string_lossy().to_string();
            }
        }
    }
}

fn collect_jsonl_files(dir: &Path, out: &mut Vec<PathBuf>, depth: usize) {
    if depth > 2 {
        return;
    }
    let Ok(read) = std::fs::read_dir(dir) else { return };
    for entry in read.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_jsonl_files(&path, out, depth + 1);
        } else if path.extension().and_then(|e| e.to_str()) == Some("jsonl") {
            out.push(path);
        }
    }
}

fn content_to_text(content: &Value) -> String {
    match content {
        Value::String(text) => text.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter_map(|block| match block.get("type").and_then(Value::as_str) {
                Some("text") => block.get("text").and_then(Value::as_str).map(str::to_owned),
                Some("image") => Some("[图片]".to_owned()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join(" "),
        _ => String::new(),
    }
}

fn compact_title(text: &str) -> String {
    let collapsed: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= 48 {
        return collapsed;
    }
    let mut out: String = collapsed.chars().take(48).collect();
    out.push('…');
    out
}

/// 只读会话文件头部（128 KB），供列表发现 PiDeck catalog 里还没有的新会话。
fn read_scanned_session(file: &Path, project_id: &str) -> Option<SessionView> {
    let meta = std::fs::metadata(file).ok()?;
    let updated_at = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0);
    let mut bytes = Vec::new();
    std::fs::File::open(file).ok()?.take(128 * 1024).read_to_end(&mut bytes).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    let mut lines = text.lines();
    let header: Value = serde_json::from_str(lines.next()?).ok()?;
    if header.get("type").and_then(Value::as_str) != Some("session") {
        return None;
    }
    let id = header
        .get("id")
        .and_then(Value::as_str)
        .map(str::to_owned)
        .or_else(|| {
            file.file_stem()
                .and_then(|s| s.to_str())
                .and_then(|stem| stem.rsplit_once('_').map(|(_, id)| id.to_owned()))
        })?;
    let mut title = String::new();
    let mut provider = String::new();
    let mut model = String::new();
    for line in lines {
        let Ok(value) = serde_json::from_str::<Value>(line) else { continue };
        match value.get("type").and_then(Value::as_str) {
            Some("model_change") => {
                if let Some(p) = value.get("provider").and_then(Value::as_str) {
                    provider = p.to_owned();
                }
                if let Some(m) = value.get("modelId").and_then(Value::as_str) {
                    model = m.to_owned();
                }
            }
            Some("message") if title.is_empty() => {
                let message = value.get("message");
                if message.and_then(|m| m.get("role")).and_then(Value::as_str) == Some("user") {
                    let raw = content_to_text(message.and_then(|m| m.get("content")).unwrap_or(&Value::Null));
                    let cleaned = raw.trim();
                    if !cleaned.is_empty() {
                        title = compact_title(cleaned);
                    }
                }
            }
            _ => {}
        }
    }
    Some(SessionView {
        id,
        project_id: project_id.to_owned(),
        title: if title.is_empty() { "新会话".to_owned() } else { title },
        source: "pi".to_owned(),
        status: "active".to_owned(),
        updated_at,
        model,
        provider,
        file_path: file.to_string_lossy().to_string(),
        backend: "pi".to_owned(),
        archive_path: String::new(),
        acp_session_id: String::new(),
    })
}

fn scan_project_sessions(project_id: &str, project_path: &str, known_paths: &HashSet<String>) -> Vec<SessionView> {
    if project_path.trim().is_empty() {
        return Vec::new();
    }
    let sessions_root = pi_sessions_dir();
    let Ok(read) = std::fs::read_dir(&sessions_root) else {
        return Vec::new();
    };
    let expected = session_dir_name_for_path(project_path).to_lowercase();
    let mut files: Vec<PathBuf> = Vec::new();
    for entry in read.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_lowercase();
        if name == expected {
            collect_jsonl_files(&path, &mut files, 0);
        }
    }
    let mut found = Vec::new();
    for file in files {
        let key = normalize_path_key(&file.to_string_lossy());
        if known_paths.contains(&key) {
            continue;
        }
        if let Some(view) = read_scanned_session(&file, project_id) {
            found.push(view);
        }
    }
    found
}

fn project_root(project_id: &str) -> Result<PathBuf, String> {
    let (root, _) = data_root();
    let projects = load_projects(&root)?;
    let project = projects
        .projects
        .into_iter()
        .find(|p| p.id == project_id)
        .ok_or_else(|| format!("未知项目：{project_id}"))?;
    let path = project.display_path();
    if path.trim().is_empty() {
        return Err("项目没有本地目录".to_owned());
    }
    Ok(PathBuf::from(path))
}

fn build_project_views(projects: ProjectsFile, sessions: &[RawSession]) -> Vec<ProjectView> {
    let mut counts: HashMap<&str, (usize, usize)> = HashMap::new();
    for session in sessions {
        if let Some(project_id) = session.project_id.as_deref() {
            let entry = counts.entry(project_id).or_default();
            entry.0 += 1;
            if session.status.as_deref() != Some("archived") {
                entry.1 += 1;
            }
        }
    }

    let mut raw = projects.projects;
    raw.sort_by_key(|p| p.sort_key());

    raw.into_iter()
        .map(|p| {
            let locator = p.locator.as_ref();
            let path = p.display_path();
            let kind = p.kind.clone().unwrap_or_else(|| locator.and_then(|l| l.kind.clone()).unwrap_or_else(|| "local".to_owned()));
            let environment = locator
                .and_then(|l| l.environment.clone())
                .unwrap_or_else(|| "native".to_owned());
            let (session_count, active_session_count) = counts.get(p.id.as_str()).copied().unwrap_or((0, 0));
            let exists = kind == "chat" || !path.is_empty() && Path::new(&path).exists();
            ProjectView {
                name: p.name.filter(|n| !n.trim().is_empty()).unwrap_or_else(|| p.id.clone()),
                id: p.id,
                kind,
                path,
                environment,
                pinned: p.pinned.unwrap_or(false),
                sort_order: p.sort_order.unwrap_or(0),
                last_opened_at: p.last_opened_at,
                exists,
                session_count,
                active_session_count,
            }
        })
        .collect()
}

fn dispatch_in(root: &Path, route: &str, body: &str) -> Result<String, String> {
    let payload: Value = if body.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(body).map_err(|e| format!("请求体不是合法 JSON: {e}"))?
    };

    match route {
        "app.info" => Ok(json!({
            "name": "PiDeck",
            "mode": "nsh",
            "version": env!("CARGO_PKG_VERSION"),
            "dataDir": root.to_string_lossy(),
            "projectsFile": root.join("projects.json").to_string_lossy(),
            "catalogFile": root.join("session-catalog.json").to_string_lossy(),
        })
        .to_string()),
        "projects.list" => {
            let projects = load_projects(root)?;
            let sessions = load_sessions(root)?;
            let schema_version = projects.schema_version.unwrap_or(2);
            let revision = projects.revision.unwrap_or(0);
            let session_total = sessions.len();
            let views = build_project_views(projects, &sessions);
            Ok(json!({
                "schemaVersion": schema_version,
                "revision": revision,
                "sessionTotal": session_total,
                "projects": views,
            })
            .to_string())
        }
        "sessions.list" => {
            let query: SessionsQuery = serde_json::from_value(payload).map_err(|e| format!("sessions.list 入参错误: {e}"))?;
            let limit = query.limit.unwrap_or(DEFAULT_SESSION_LIMIT).clamp(1, MAX_SESSION_LIMIT);
            let needle = query.query.unwrap_or_default().trim().to_lowercase();
            let project_id = query.project_id.filter(|id| !id.is_empty());

            let mut sessions: Vec<SessionView> = load_sessions(root)?
                .into_iter()
                .map(RawSession::into_view)
                .filter(|s| project_id.as_deref().is_none_or(|id| s.project_id == id))
                .filter(|s| {
                    needle.is_empty()
                        || s.title.to_lowercase().contains(&needle)
                        || s.model.to_lowercase().contains(&needle)
                        || s.provider.to_lowercase().contains(&needle)
                })
                .collect();

            // 合并 pi 在磁盘上新建、但 PiDeck Electron 尚未写入 catalog 的会话。
            let known_paths: HashSet<String> = sessions
                .iter()
                .filter(|s| !s.file_path.is_empty())
                .map(|s| normalize_path_key(&s.file_path))
                .collect();
            let projects = load_projects(root)?;
            for project in &projects.projects {
                if let Some(id) = project_id.as_deref() {
                    if project.id != id {
                        continue;
                    }
                }
                let path = project.display_path();
                let scanned = scan_project_sessions(&project.id, &path, &known_paths);
                sessions.extend(
                    scanned
                        .into_iter()
                        .filter(|s| {
                            needle.is_empty()
                                || s.title.to_lowercase().contains(&needle)
                                || s.model.to_lowercase().contains(&needle)
                                || s.provider.to_lowercase().contains(&needle)
                        }),
                );
            }

            attach_acp_archives(root, &mut sessions);
            sessions.sort_by(|a, b| b.updated_at.partial_cmp(&a.updated_at).unwrap_or(std::cmp::Ordering::Equal));
            let total = sessions.len();
            sessions.truncate(limit);
            Ok(json!({ "total": total, "sessions": sessions }).to_string())
        }
        "sessions.history" => {
            let limit = payload.get("limit").and_then(Value::as_u64).map(|n| n as usize);
            let before_index = payload.get("beforeIndex").and_then(Value::as_u64).map(|n| n as usize);
            let archive_path = payload.get("archivePath").and_then(Value::as_str).unwrap_or_default();
            let value = if !archive_path.trim().is_empty() {
                let (root, _) = data_root();
                let archive_dir = root.join("acp-sessions");
                let target = Path::new(archive_path);
                let inside = target
                    .canonicalize()
                    .ok()
                    .zip(archive_dir.canonicalize().ok())
                    .is_some_and(|(a, b)| a.starts_with(&b));
                if !inside {
                    return Err("归档路径不在 PiDeck 数据目录内".to_owned());
                }
                history::read_acp_archive(archive_path, limit, before_index)?
            } else {
                let file_path = payload.get("filePath").and_then(Value::as_str).unwrap_or_default();
                history::read_session_history(file_path, limit, before_index)?
            };
            Ok(value.to_string())
        }
        "files.tree" => {
            let project_id = payload.get("projectId").and_then(Value::as_str).unwrap_or_default();
            let rel = payload.get("path").and_then(Value::as_str).unwrap_or_default();
            let root_path = project_root(project_id)?;
            Ok(file_ops::list_tree(&root_path, rel)?.to_string())
        }
        "files.read" => {
            let project_id = payload.get("projectId").and_then(Value::as_str).unwrap_or_default();
            let rel = payload.get("path").and_then(Value::as_str).unwrap_or_default();
            let root_path = project_root(project_id)?;
            Ok(file_ops::read_file(&root_path, rel)?.to_string())
        }
        "git.status" => {
            let project_id = payload.get("projectId").and_then(Value::as_str).unwrap_or_default();
            let root_path = project_root(project_id)?;
            Ok(git::status(&root_path)?.to_string())
        }
        "git.diff" => {
            let project_id = payload.get("projectId").and_then(Value::as_str).unwrap_or_default();
            let rel = payload.get("path").and_then(Value::as_str).filter(|p| !p.trim().is_empty());
            let root_path = project_root(project_id)?;
            Ok(git::diff(&root_path, rel)?.to_string())
        }
        "pi.status" => Ok(chat::pi_status()?.to_string()),
        "chat.open" => {
            let project_id = payload.get("projectId").and_then(Value::as_str).unwrap_or_default().trim().to_owned();
            let mut request = payload.clone();
            if !project_id.is_empty() {
                let root_path = project_root(&project_id)?;
                request["cwd"] = json!(root_path.to_string_lossy());
            }
            Ok(chat::open(&request)?.to_string())
        }
        "chat.poll" => Ok(chat::poll(&payload)?.to_string()),
        "chat.state" => Ok(chat::state()?.to_string()),
        "chat.send" => Ok(chat::send(&payload)?.to_string()),
        "chat.abort" => Ok(chat::abort()?.to_string()),
        "chat.set_model" => Ok(chat::set_model(&payload)?.to_string()),
        "chat.set_thinking" => Ok(chat::set_thinking(&payload)?.to_string()),
        "chat.sync" => Ok(chat::sync()?.to_string()),
        "chat.close" => Ok(chat::close()?.to_string()),
        other => Err(format!("未知 route: {other}")),
    }
}

pub fn dispatch(route: &str, body: &str) -> Result<String, String> {
    let (root, _source) = data_root();
    dispatch_in(&root, route, body)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn fixture() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "pideck-core-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        fs::create_dir_all(&dir).expect("create fixture dir");
        dir
    }

    fn write_fixture(root: &Path) {
        fs::write(
            root.join("projects.json"),
            r#"{
              "schemaVersion": 2,
              "revision": 7,
              "projects": [
                { "id": "p2", "name": "Beta", "sortOrder": 2, "locator": { "kind": "local", "environment": "native", "localPath": "Z:\\definitely-missing-pideck-dir" } },
                { "id": "chat", "name": "Chat", "kind": "chat", "pinned": true, "sortOrder": -1, "locator": { "kind": "local", "environment": "native", "localPath": "Z:\\missing-chat" } },
                { "id": "p1", "name": "Alpha", "sortOrder": 1, "locator": { "kind": "local", "environment": "native", "localPath": "C:\\" } }
              ]
            }"#,
        )
        .unwrap();
        fs::write(
            root.join("session-catalog.json"),
            r#"{
              "version": 1,
              "sessions": [
                { "id": "s-old", "projectId": "p1", "title": "旧会话", "source": "pi", "status": "active", "updatedAt": 100.0 },
                { "id": "s-new", "projectId": "p1", "title": "重构 PiDeck", "source": "dsh", "status": "active", "updatedAt": 300.0, "model": { "provider": "deepseek", "modelId": "deepseek-v4-flash" } },
                { "id": "s-arch", "projectId": "p1", "title": "归档", "status": "archived", "updatedAt": 200.0 }
              ]
            }"#,
        )
        .unwrap();
    }

    #[test]
    fn projects_are_sorted_and_counted() {
        let root = fixture();
        write_fixture(&root);
        let raw = dispatch_in(&root, "projects.list", "{}").expect("projects.list");
        let value: Value = serde_json::from_str(&raw).unwrap();
        let projects = value["projects"].as_array().unwrap();
        let ids: Vec<&str> = projects.iter().map(|p| p["id"].as_str().unwrap()).collect();
        assert_eq!(ids, vec!["chat", "p1", "p2"]);
        assert_eq!(projects[0]["exists"], json!(true));
        assert_eq!(projects[1]["sessionCount"], json!(3));
        assert_eq!(projects[1]["activeSessionCount"], json!(2));
        assert_eq!(projects[2]["exists"], json!(false));
        assert_eq!(value["sessionTotal"], json!(3));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn sessions_filter_and_sort() {
        let root = fixture();
        write_fixture(&root);
        let raw = dispatch_in(&root, "sessions.list", r#"{"projectId":"p1"}"#).expect("sessions.list");
        let value: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(value["total"], json!(3));
        let sessions = value["sessions"].as_array().unwrap();
        assert_eq!(sessions[0]["id"], json!("s-new"));
        assert_eq!(sessions[0]["model"], json!("deepseek-v4-flash"));
        assert_eq!(sessions[0]["provider"], json!("deepseek"));

        let raw = dispatch_in(&root, "sessions.list", r#"{"projectId":"p1","query":"重构"}"#).unwrap();
        let value: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(value["total"], json!(1));
        assert_eq!(value["sessions"][0]["id"], json!("s-new"));

        let raw = dispatch_in(&root, "sessions.list", r#"{"projectId":"p2"}"#).unwrap();
        let value: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(value["total"], json!(0));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn unknown_route_is_an_error() {
        let root = fixture();
        let err = dispatch_in(&root, "nope", "{}").unwrap_err();
        assert!(err.contains("未知 route"));
        let _ = fs::remove_dir_all(&root);
    }

    /// 开发 smoke：直接读本机 Electron 版留下的真实数据目录，验证模型兼容。
    #[test]
    #[ignore = "读取本机真实 PiDeck 用户数据目录，仅用于开发 smoke"]
    fn reads_real_pideck_data() {
        let (root, source) = data_root();
        let projects_raw = dispatch_in(&root, "projects.list", "{}").expect("projects.list");
        let projects: Value = serde_json::from_str(&projects_raw).unwrap();
        let first_id = projects["projects"]
            .as_array()
            .and_then(|list| list.first())
            .and_then(|p| p["id"].as_str())
            .expect("真实数据目录里至少应有一个项目")
            .to_owned();
        let sessions_raw = dispatch_in(&root, "sessions.list", &json!({ "projectId": first_id }).to_string())
            .expect("sessions.list");
        let sessions: Value = serde_json::from_str(&sessions_raw).unwrap();
        eprintln!(
            "data_source={source} dir={} projects={} sessions_total={} first_project_sessions={}",
            root.display(),
            projects["projects"].as_array().map(Vec::len).unwrap_or(0),
            projects["sessionTotal"],
            sessions["total"]
        );
        assert!(!first_id.is_empty());
    }
}