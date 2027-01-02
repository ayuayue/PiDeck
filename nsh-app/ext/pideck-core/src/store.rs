use std::collections::{HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::Deserialize;
use serde_json::{Value, json};

use crate::acp;
use crate::catalog;
use crate::chat;
use crate::editors;
use crate::export;
use crate::files as file_ops;
use crate::git;
use crate::history;
use crate::imports;
use crate::index;
use crate::model::{ProjectView, ProjectsFile, RawSession, SessionCatalogFile, SessionView};
use crate::model_config;
use crate::paths::{
    data_root, install_dir, nsh_state_dir, pi_agent_dir, pi_sessions_dir, session_dir_name_for_path,
};
use crate::settings;
use crate::terminal;
use crate::updater;
use crate::watch;
use crate::workspace::{self, ProjectGroup, WorkspaceFile};

/// 单窗口工作台当前绑定的聊天后端（pi / acp）。切换会话时由 chat.open 设置。
fn active_chat_backend() -> &'static std::sync::Mutex<String> {
    static BACKEND: std::sync::OnceLock<std::sync::Mutex<String>> = std::sync::OnceLock::new();
    BACKEND.get_or_init(|| std::sync::Mutex::new(String::from("pi")))
}

fn set_chat_backend(backend: &str) {
    if let Ok(mut guard) = active_chat_backend().lock() {
        *guard = backend.to_owned();
    }
}

fn current_chat_backend() -> String {
    active_chat_backend()
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|_| "pi".to_owned())
}

const DEFAULT_SESSION_LIMIT: usize = 200;
#[path = "agent_api/mod.rs"]
mod agent_api;
#[path = "remote/mod.rs"]
mod remote;
#[path = "routing_gateway/mod.rs"]
mod routing_gateway;
#[path = "schedules/mod.rs"]
pub(crate) mod schedules;
#[path = "shared_catalog.rs"]
mod shared_catalog;

const MAX_SESSION_LIMIT: usize = 2000;

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionsQuery {
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default)]
    query: Option<String>,
    #[serde(default)]
    limit: Option<usize>,
    #[serde(default)]
    archived: Option<bool>,
}

/// 统一项目条目：旧版 PiDeck 项目与 NSH 工作区新增目录合并后的视图。
#[derive(Debug, Clone)]
struct ProjectEntry {
    id: String,
    name: String,
    kind: String,
    path: String,
    environment: String,
    pinned: bool,
    sort_order: i64,
    last_opened_at: Option<f64>,
    origin: String,
}

fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> Result<Option<T>, String> {
    if !path.exists() {
        return Ok(None);
    }
    let bytes = std::fs::read(path).map_err(|e| format!("读取 {} 失败: {e}", path.display()))?;
    let value =
        serde_json::from_slice(&bytes).map_err(|e| format!("解析 {} 失败: {e}", path.display()))?;
    Ok(Some(value))
}

fn load_projects(root: &Path) -> Result<ProjectsFile, String> {
    Ok(
        read_json::<ProjectsFile>(&root.join("projects.json"))?.unwrap_or(ProjectsFile {
            schema_version: None,
            revision: None,
            projects: Vec::new(),
        }),
    )
}

fn load_sessions(root: &Path) -> Result<Vec<RawSession>, String> {
    let catalog =
        read_json::<SessionCatalogFile>(&root.join("session-catalog.json"))?.unwrap_or_default();
    Ok(catalog.sessions)
}

fn normalize_path_key(path: &str) -> String {
    path.replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

fn project_entries(root: &Path, ws: &WorkspaceFile) -> Result<Vec<ProjectEntry>, String> {
    let legacy = load_projects(root)?;
    let mut entries = Vec::new();
    for project in legacy.projects {
        let locator = project.locator.as_ref();
        let path = project.display_path();
        let kind = project.kind.clone().unwrap_or_else(|| {
            locator
                .and_then(|l| l.kind.clone())
                .unwrap_or_else(|| "local".to_owned())
        });
        let environment = locator
            .and_then(|l| l.environment.clone())
            .unwrap_or_else(|| "native".to_owned());
        entries.push(ProjectEntry {
            id: project.id.clone(),
            name: ws
                .project_names
                .get(&project.id)
                .filter(|name| !name.trim().is_empty())
                .cloned()
                .unwrap_or_else(|| {
                    project
                        .name
                        .filter(|n| !n.trim().is_empty())
                        .unwrap_or_else(|| project.id.clone())
                }),
            kind,
            path,
            environment,
            pinned: ws
                .project_pins
                .get(&project.id)
                .copied()
                .unwrap_or_else(|| project.pinned.unwrap_or(false)),
            sort_order: project.sort_order.unwrap_or(0),
            last_opened_at: project.last_opened_at,
            origin: "legacy".to_owned(),
        });
    }
    for project in &ws.local_projects {
        entries.push(ProjectEntry {
            id: project.id.clone(),
            name: ws
                .project_names
                .get(&project.id)
                .filter(|name| !name.trim().is_empty())
                .cloned()
                .unwrap_or_else(|| project.name.clone()),
            kind: "local".to_owned(),
            path: project.path.clone(),
            environment: "native".to_owned(),
            pinned: ws
                .project_pins
                .get(&project.id)
                .copied()
                .unwrap_or(project.pinned),
            sort_order: project.sort_order,
            last_opened_at: project.last_opened_at,
            origin: "local".to_owned(),
        });
    }
    Ok(entries)
}

fn visible_entries(root: &Path, ws: &WorkspaceFile) -> Result<Vec<ProjectEntry>, String> {
    let hidden: HashSet<&str> = ws.hidden_project_ids.iter().map(String::as_str).collect();
    Ok(project_entries(root, ws)?
        .into_iter()
        .filter(|entry| !hidden.contains(entry.id.as_str()))
        .collect())
}

/// 旧 PiDeck 的 ACP 归档：`<data_root>/acp-sessions/<sha1>.json`，信封头部带 acpSessionId。
/// 归档目录只有几十个文件，直接读每个文件头部建立 `acpSessionId -> 路径` 索引，避免自己实现 sha1。
fn acp_archive_index(root: &Path) -> HashMap<String, PathBuf> {
    let dir = root.join("acp-sessions");
    let Ok(read) = std::fs::read_dir(&dir) else {
        return HashMap::new();
    };
    let mut map = HashMap::new();
    for entry in read.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Ok(mut file) = std::fs::File::open(&path) else {
            continue;
        };
        let mut head = vec![0u8; 1024];
        let Ok(n) = file.read(&mut head) else {
            continue;
        };
        let text = String::from_utf8_lossy(&head[..n]);
        let Some(pos) = text.find("\"acpSessionId\"") else {
            continue;
        };
        let rest = &text[pos + "\"acpSessionId\"".len()..];
        let Some(start) = rest.find('"') else {
            continue;
        };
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
    if !sessions
        .iter()
        .any(|s| s.backend == "acp" && s.archive_path.is_empty())
    {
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
    // 支持深层子代理会话目录（如 `<session>/<subId>/run-0/session.jsonl`），跳过归档与临时产物目录。
    if depth > 5 {
        return;
    }
    let Ok(read) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in read.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            if matches!(
                name.as_str(),
                ".trash" | ".pideck-archive" | "subagent-artifacts" | "node_modules"
            ) {
                continue;
            }
            collect_jsonl_files(&path, out, depth + 1);
        } else if path.extension().and_then(|e| e.to_str()) == Some("jsonl") {
            out.push(path);
        }
    }
}

fn collect_project_pi_files(project_path: &str) -> Vec<PathBuf> {
    if project_path.trim().is_empty() {
        return Vec::new();
    }
    let mut files = Vec::new();
    let session_dir = pi_sessions_dir().join(session_dir_name_for_path(project_path));
    collect_jsonl_files(&session_dir, &mut files, 0);
    // 同时扫描项目内置 `.pi/sessions/`（Electron PiDeck 项目级会话与子代理常用落点）。
    let local_sessions = Path::new(project_path).join(".pi").join("sessions");
    if local_sessions.is_dir() {
        collect_jsonl_files(&local_sessions, &mut files, 0);
    }
    files
}

fn count_pi_session_files(project_path: &str) -> usize {
    collect_project_pi_files(project_path).len()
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

pub(crate) fn compact_title(text: &str) -> String {
    // 目标模式首行是轮次，第二行才是用户的目标。不要把后续协议写进标题。
    let mut lines = text.trim().lines();
    let header = lines.next().unwrap_or_default();
    let text = if header.starts_with("[目标模式 · ") && header.ends_with(" 轮]") {
        lines
            .next()
            .and_then(|line| line.strip_prefix("目标："))
            .filter(|goal| !goal.trim().is_empty())
            .unwrap_or(text)
    } else {
        text
    };
    let collapsed: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= 48 {
        return collapsed;
    }
    let mut out: String = collapsed.chars().take(48).collect();
    out.push('…');
    out
}

pub(crate) fn placeholder_title(title: &str) -> bool {
    matches!(title.trim(), "" | "新会话" | "新 ACP 会话" | "未命名会话")
}

// 列表会频繁重扫。首条消息和模型只看文件头，再从尾部找晚于大段工具输出的改名。
const SESSION_SCAN_BYTES: u64 = 128 * 1024;

fn session_info_name(row: &Value) -> Option<&str> {
    if row["type"] != "session_info" {
        return None;
    }
    let name = row["name"].as_str()?.trim();
    (!placeholder_title(name)).then_some(name)
}

fn tail_session_name(mut input: std::fs::File, size: u64) -> Option<String> {
    // 多读一个字节以识别行首；不能把截断行中嵌套的 JSON 当成独立条目。
    input
        .seek(SeekFrom::Start(size.checked_sub(SESSION_SCAN_BYTES + 1)?))
        .ok()?;
    let mut tail = Vec::new();
    input
        .take(SESSION_SCAN_BYTES + 1)
        .read_to_end(&mut tail)
        .ok()?;
    let start = tail.iter().position(|&b| b == b'\n')? + 1;
    String::from_utf8_lossy(&tail[start..])
        .lines()
        .rev()
        .filter(|line| line.contains("\"session_info\""))
        .find_map(|line| session_info_name(&serde_json::from_str(line).ok()?).map(str::to_owned))
}

fn read_scanned_session(file: &Path, project_id: &str) -> Option<SessionView> {
    let mut input = std::fs::File::open(file).ok()?;
    let meta = input.metadata().ok()?;
    let updated_at = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0);
    let mut bytes = Vec::new();
    input
        .by_ref()
        .take(SESSION_SCAN_BYTES)
        .read_to_end(&mut bytes)
        .ok()?;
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
    let parent_session_path = header
        .get("parentSession")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or_default()
        .to_owned();
    let header_is_subagent = !parent_session_path.is_empty()
        || header.get("origin").and_then(Value::as_str) == Some("subagent");
    let mut title = String::new();
    let mut session_name = None;
    let mut provider = String::new();
    let mut model = String::new();
    for line in lines {
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        match value.get("type").and_then(Value::as_str) {
            Some("session_info") => {
                if let Some(name) = session_info_name(&value) {
                    session_name = Some(name.to_owned());
                }
            }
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
                    let raw = content_to_text(
                        message
                            .and_then(|m| m.get("content"))
                            .unwrap_or(&Value::Null),
                    );
                    let cleaned = raw.trim();
                    if !cleaned.is_empty() {
                        title = compact_title(cleaned);
                    }
                }
            }
            _ => {}
        }
    }
    let resolved_title = if let Some(name) = tail_session_name(input, meta.len()).or(session_name) {
        name
    } else if !title.is_empty() {
        title
    } else {
        "新会话".to_owned()
    };
    Some(SessionView {
        id,
        project_id: project_id.to_owned(),
        title: resolved_title,
        source: "pi".to_owned(),
        status: "active".to_owned(),
        updated_at,
        model,
        provider,
        file_path: file.to_string_lossy().to_string(),
        backend: "pi".to_owned(),
        archive_path: String::new(),
        catalog_archive_path: String::new(),
        acp_session_id: String::new(),
        acp_tool_id: String::new(),
        acp_resumable: false,
        pinned: false,
        parent_session_path,
        parent_session_id: String::new(),
        is_subagent: header_is_subagent,
    })
}

fn scan_project_sessions(
    project_id: &str,
    project_path: &str,
    known_paths: &HashSet<String>,
) -> Vec<SessionView> {
    let files = collect_project_pi_files(project_path);
    let mut found = Vec::new();
    let mut local_seen: HashSet<String> = HashSet::new();
    for file in files {
        let key = normalize_path_key(&file.to_string_lossy());
        if known_paths.contains(&key) || !local_seen.insert(key) {
            continue;
        }
        if let Some(view) = read_scanned_session(&file, project_id) {
            found.push(view);
        }
    }
    found
}

fn find_project_entry(
    root: &Path,
    state_dir: &Path,
    project_id: &str,
) -> Result<ProjectEntry, String> {
    let ws = workspace::load(state_dir);
    project_entries(root, &ws)?
        .into_iter()
        .find(|entry| entry.id == project_id)
        .ok_or_else(|| format!("未知项目：{project_id}"))
}

fn project_root(root: &Path, state_dir: &Path, project_id: &str) -> Result<PathBuf, String> {
    let entry = find_project_entry(root, state_dir, project_id)?;
    if entry.path.trim().is_empty() {
        return Err("项目没有本地目录".to_owned());
    }
    Ok(PathBuf::from(entry.path))
}

fn build_project_views(
    entries: Vec<ProjectEntry>,
    ws: &WorkspaceFile,
    sessions: &[RawSession],
) -> Vec<ProjectView> {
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
    let mut group_of: HashMap<&str, String> = HashMap::new();
    for group in &ws.project_groups {
        for project_id in &group.project_ids {
            group_of.insert(project_id.as_str(), group.id.clone());
        }
    }

    let mut views: Vec<ProjectView> = entries
        .into_iter()
        .map(|entry| {
            let (catalog_count, catalog_active) =
                counts.get(entry.id.as_str()).copied().unwrap_or((0, 0));
            let pi_count = count_pi_session_files(&entry.path);
            let (session_count, active_session_count) = if pi_count > catalog_count {
                (pi_count, pi_count)
            } else {
                (catalog_count, catalog_active)
            };
            let exists =
                entry.kind == "chat" || (!entry.path.is_empty() && Path::new(&entry.path).exists());
            ProjectView {
                group_id: group_of.get(entry.id.as_str()).cloned(),
                id: entry.id,
                name: entry.name,
                kind: entry.kind,
                path: entry.path,
                environment: entry.environment,
                pinned: entry.pinned,
                sort_order: entry.sort_order,
                last_opened_at: entry.last_opened_at,
                exists,
                session_count,
                active_session_count,
                origin: entry.origin,
            }
        })
        .collect();
    views.sort_by(|a, b| {
        (!a.pinned)
            .cmp(&!b.pinned)
            .then_with(|| a.sort_order.cmp(&b.sort_order))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.id.cmp(&b.id))
    });
    views
}

fn session_retired(ws: &WorkspaceFile, session_id: &str) -> bool {
    ws.deleted_sessions.iter().any(|id| id == session_id)
        || ws.archived_sessions.iter().any(|id| id == session_id)
}

/// 列表与实际打开共用归属判断；归档路径、工具和原生 ID 不由前端指定。
fn catalog_view(raw: RawSession, entries: &[ProjectEntry]) -> (SessionView, Option<String>) {
    let origin = raw
        .acp_origin
        .as_ref()
        .and_then(|o| o.cwd.clone())
        .unwrap_or_default();
    let mut view = raw.into_view();
    if view.backend != "acp" {
        return (view, None);
    }
    let project = entries
        .iter()
        .find(|p| p.id == view.project_id)
        .or_else(|| {
            if origin.trim().is_empty() {
                return None;
            }
            let key = normalize_path_key(&origin);
            entries.iter().find(|p| normalize_path_key(&p.path) == key)
        });
    let Some(project) = project else {
        return (view, None);
    };
    view.project_id = project.id.clone();
    let cwd = if origin.trim().is_empty() {
        project.path.clone()
    } else {
        origin
    };
    let bound = project.environment == "native"
        && project.kind != "ssh"
        && !view.acp_session_id.trim().is_empty()
        && !view.acp_tool_id.trim().is_empty()
        && !view.id.trim().is_empty()
        && acp::matches_project_path(&project.path, &cwd);
    (view, bound.then_some(cwd))
}

/// 只在桌面端实际恢复时读取目录记录，不为浏览历史创建 registry 或复制归档。
pub(crate) fn catalog_acp_resume(
    root: &Path,
    state_dir: &Path,
    id: &str,
) -> Result<Option<acp::AcpSessionMeta>, String> {
    let Some(raw) = load_sessions(root)?.into_iter().find(|s| s.id == id) else {
        return Ok(None);
    };
    let ws = workspace::load(state_dir);
    let entries = visible_entries(root, &ws)?;
    let (mut view, cwd) = catalog_view(raw, &entries);
    let cwd = cwd
        .filter(|_| !ws.deleted_sessions.contains(&view.id))
        .ok_or("无法确认原 ACP 工具、会话或工作目录")?;
    attach_acp_archives(root, std::slice::from_mut(&mut view));
    if !view.archive_path.is_empty() && !acp::archive_is_within_state(root, &view.archive_path) {
        return Err("原 ACP 归档路径不在 PiDeck 目录内".into());
    }
    Ok(Some(acp::AcpSessionMeta {
        id: view.id,
        project_id: view.project_id,
        title: view.title,
        created_at: view.updated_at,
        updated_at: view.updated_at,
        model: view.model,
        tool_id: view.acp_tool_id,
        tool_name: view.provider,
        acp_session_id: view.acp_session_id,
        archive_path: view.archive_path,
        cwd,
    }))
}

fn collect_sessions(
    root: &Path,
    state_dir: &Path,
    project_filter: Option<&str>,
    archived_filter: Option<bool>,
) -> Result<Vec<SessionView>, String> {
    let ws = workspace::load(state_dir);
    let entries = visible_entries(root, &ws)?;
    collect_selected_sessions(
        root,
        state_dir,
        &ws,
        &entries,
        archived_filter,
        true,
        |id| project_filter.is_none_or(|filter| filter == id),
    )
}

fn collect_selected_sessions(
    root: &Path,
    state_dir: &Path,
    ws: &WorkspaceFile,
    entries: &[ProjectEntry],
    archived_filter: Option<bool>,
    desktop: bool,
    include: impl Fn(&str) -> bool,
) -> Result<Vec<SessionView>, String> {
    let hidden: HashSet<&str> = ws.hidden_project_ids.iter().map(String::as_str).collect();
    let mut acp_tool_names = settings::legacy_acp_tool_names(root);
    let nsh_settings = settings::load(state_dir);
    for tool in &nsh_settings.acp_tools {
        acp_tool_names.insert(tool.id.clone(), tool.name.clone());
    }

    let mut sessions: Vec<SessionView> = load_sessions(root)?
        .into_iter()
        .filter_map(|raw| {
            let (mut view, cwd) = catalog_view(raw, entries);
            if hidden.contains(view.project_id.as_str()) {
                return None;
            }
            if !include(&view.project_id) {
                return None;
            }
            if view.backend == "pi"
                && placeholder_title(&view.title)
                && !view.file_path.is_empty()
                && !ws.session_titles.contains_key(&view.id)
                && let Some(scanned) =
                    read_scanned_session(Path::new(&view.file_path), &view.project_id)
                && scanned.id == view.id
                && !placeholder_title(&scanned.title)
            {
                view.title = scanned.title;
            }
            if view.backend == "acp" && !view.acp_tool_id.is_empty() {
                view.acp_resumable = desktop
                    && cwd.is_some()
                    && nsh_settings.acp_enabled
                    && nsh_settings.acp_tool(&view.acp_tool_id).is_some_and(|t| {
                        t.enabled && settings::supports_chat_protocol(&t.protocol)
                    });
                if let Some(name) = acp_tool_names.get(&view.acp_tool_id) {
                    if view.provider.is_empty() || view.provider.eq_ignore_ascii_case("acp") {
                        view.provider = name.clone();
                    }
                }
            }
            Some(view)
        })
        .collect();

    let known_paths: HashSet<String> = sessions
        .iter()
        .filter(|session| !session.file_path.is_empty())
        .map(|session| normalize_path_key(&session.file_path))
        .collect();

    for entry in entries {
        if !include(&entry.id) {
            continue;
        }
        let scanned = scan_project_sessions(&entry.id, &entry.path, &known_paths);
        sessions.extend(scanned);
    }

    attach_acp_archives(root, &mut sessions);

    // NSH 自管导入会话（来自外部 CLI 的 pi JSONL 副本）。
    for imported in imports::session_views(state_dir) {
        if !include(&imported.project_id) {
            continue;
        }
        if hidden.contains(imported.project_id.as_str()) {
            continue;
        }
        sessions.push(SessionView {
            id: imported.id,
            project_id: imported.project_id,
            title: imported.title,
            source: imported.source,
            status: imported.status,
            updated_at: imported.updated_at,
            model: imported.model,
            provider: "imported".to_owned(),
            file_path: imported.file_path,
            backend: "pi".to_owned(),
            archive_path: String::new(),
            catalog_archive_path: String::new(),
            acp_session_id: String::new(),
            acp_tool_id: String::new(),
            acp_resumable: false,
            pinned: false,
            parent_session_path: String::new(),
            parent_session_id: String::new(),
            is_subagent: false,
        });
    }

    // NSH 自管 ACP 会话（可由运行时继续对话）。
    for meta in acp::registry_sessions(state_dir) {
        if !include(&meta.project_id) {
            continue;
        }
        if hidden.contains(meta.project_id.as_str()) {
            continue;
        }
        if let Some(row) = sessions.iter_mut().find(|session| session.id == meta.id) {
            // 同一会话续聊后只展示一行，优先使用包含新回合的 NSH 归档。
            if row.backend == "acp"
                && row.project_id == meta.project_id
                && row.acp_tool_id == meta.tool_id
                && row.acp_session_id == meta.acp_session_id
                && acp::archive_is_within_state(state_dir, &meta.archive_path)
            {
                row.catalog_archive_path =
                    std::mem::replace(&mut row.archive_path, meta.archive_path);
                row.updated_at = row.updated_at.max(meta.updated_at);
                if !meta.model.is_empty() {
                    row.model = meta.model;
                }
            }
            continue;
        }
        sessions.push(SessionView {
            id: meta.id,
            project_id: meta.project_id,
            title: meta.title,
            source: "acp".to_owned(),
            status: "active".to_owned(),
            updated_at: meta.updated_at,
            model: meta.model,
            provider: meta.tool_name,
            file_path: String::new(),
            backend: "acp".to_owned(),
            archive_path: meta.archive_path,
            catalog_archive_path: String::new(),
            acp_session_id: meta.acp_session_id,
            acp_tool_id: meta.tool_id,
            acp_resumable: true,
            pinned: false,
            parent_session_path: String::new(),
            parent_session_id: String::new(),
            is_subagent: false,
        });
    }

    let pinned: HashSet<&str> = ws.pinned_sessions.iter().map(String::as_str).collect();
    let deleted: HashSet<&str> = ws.deleted_sessions.iter().map(String::as_str).collect();
    let archived: HashSet<&str> = ws.archived_sessions.iter().map(String::as_str).collect();
    sessions.retain(|session| !deleted.contains(session.id.as_str()));
    for session in &mut sessions {
        if let Some(title) = ws
            .session_titles
            .get(&session.id)
            .filter(|title| !title.trim().is_empty())
        {
            session.title = title.clone();
        }
        session.pinned = pinned.contains(session.id.as_str());
    }
    if archived_filter == Some(true) {
        sessions.retain(|session| archived.contains(session.id.as_str()));
    } else {
        sessions.retain(|session| !archived.contains(session.id.as_str()));
    }

    // 解析子代理的父会话 ID（支持 pi parentSessionPath 与 Codex threadId）。
    let mut id_by_path: HashMap<String, String> = HashMap::new();
    let mut id_by_acp: HashMap<String, String> = HashMap::new();
    let mut existing_ids: HashSet<String> = HashSet::new();
    for session in &sessions {
        existing_ids.insert(session.id.clone());
        if !session.file_path.is_empty() {
            id_by_path.insert(normalize_path_key(&session.file_path), session.id.clone());
        }
        if !session.acp_session_id.is_empty() {
            id_by_acp.insert(session.acp_session_id.clone(), session.id.clone());
        }
    }
    for session in &mut sessions {
        if !session.parent_session_path.is_empty() {
            if let Some(parent_id) =
                id_by_path.get(&normalize_path_key(&session.parent_session_path))
            {
                if parent_id != &session.id {
                    session.parent_session_id = parent_id.clone();
                    session.is_subagent = true;
                }
            }
        } else if !session.parent_session_id.is_empty() {
            if let Some(mapped) = id_by_acp.get(&session.parent_session_id) {
                if mapped != &session.id {
                    session.parent_session_id = mapped.clone();
                }
            } else if !existing_ids.contains(&session.parent_session_id) {
                session.parent_session_id.clear();
            }
        }
    }

    sessions.sort_by(|a, b| {
        b.updated_at
            .partial_cmp(&a.updated_at)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(sessions)
}

fn projects_payload(root: &Path, state_dir: &Path, ws: &WorkspaceFile) -> Result<Value, String> {
    let projects_file = load_projects(root)?;
    let sessions: Vec<RawSession> = load_sessions(root)?
        .into_iter()
        .filter(|session| !session_retired(ws, &session.id))
        .collect();
    let entries = visible_entries(root, ws)?;
    let visible_ids: HashSet<&str> = entries.iter().map(|entry| entry.id.as_str()).collect();
    let mut views = build_project_views(entries.clone(), ws, &sessions);
    let mut extra_counts: HashMap<String, usize> = HashMap::new();
    for view in imports::session_views(state_dir) {
        if !session_retired(ws, &view.id) {
            *extra_counts.entry(view.project_id).or_default() += 1;
        }
    }
    let catalog_ids: HashSet<_> = sessions.iter().map(|s| s.id.as_str()).collect();
    for meta in acp::registry_sessions(state_dir) {
        if !session_retired(ws, &meta.id) && !catalog_ids.contains(meta.id.as_str()) {
            *extra_counts.entry(meta.project_id).or_default() += 1;
        }
    }
    for view in &mut views {
        if let Some(extra) = extra_counts.get(&view.id) {
            view.session_count += extra;
            view.active_session_count += extra;
        }
    }
    let mut groups: Vec<ProjectGroup> = ws
        .project_groups
        .iter()
        .cloned()
        .map(|mut group| {
            group
                .project_ids
                .retain(|id| visible_ids.contains(id.as_str()));
            group
        })
        .collect();
    groups.sort_by_key(|group| (group.sort_order, group.name.to_lowercase()));
    let chat_project_id = entries
        .iter()
        .filter(|entry| entry.kind == "chat")
        .find(|entry| entry.id == "builtin-chat")
        .or_else(|| entries.iter().find(|entry| entry.kind == "chat"))
        .map(|entry| entry.id.clone())
        .unwrap_or_default();
    Ok(json!({
        "schemaVersion": projects_file.schema_version.unwrap_or(2),
        "revision": projects_file.revision.unwrap_or(0),
        "sessionTotal": sessions.len(),
        "projects": views,
        "groups": groups,
        "chatProjectId": chat_project_id,
        "pinnedSessions": ws.pinned_sessions,
        "device": ws.device,
        "lastSelectedProjectId": ws.last_selected_project_id,
        "expandedProjectIds": ws.expanded_project_ids,
        "stateFile": workspace::state_file(state_dir).to_string_lossy(),
    }))
}

/// 原归档和续聊后的归档均指向同一会话，避免搜索返回孤立的只读副本。
fn search_paths(sessions: &[SessionView]) -> HashMap<String, usize> {
    let mut paths = HashMap::new();
    for (index, session) in sessions.iter().enumerate() {
        for path in [
            &session.file_path,
            &session.archive_path,
            &session.catalog_archive_path,
        ] {
            if !path.is_empty() {
                paths.insert(normalize_path_key(path), index);
            }
        }
    }
    paths
}

fn search_item(mut value: Value, snippet: &str, match_in: &str, score: f64) -> Value {
    if let Some(obj) = value.as_object_mut() {
        obj.insert("snippet".to_owned(), json!(snippet));
        obj.insert("matchIn".to_owned(), json!(match_in));
        obj.insert("score".to_owned(), json!(score));
    }
    value
}

/// 在所有会话（含已归档、导入、ACP）里按 id 定位。用于复制/导出这类服务端自证路径的操作。
fn find_session_any(
    root: &Path,
    state_dir: &Path,
    session_id: &str,
) -> Result<SessionView, String> {
    if session_id.trim().is_empty() {
        return Err("缺少 sessionId".to_owned());
    }
    for archived in [false, true] {
        if let Some(found) = collect_sessions(root, state_dir, None, Some(archived))?
            .into_iter()
            .find(|session| session.id == session_id)
        {
            return Ok(found);
        }
    }
    Err(format!("未找到会话：{session_id}"))
}

fn next_copy_session_id() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id() as u128;
    let a = (nanos & 0xffff_ffff) as u32;
    let b = ((nanos >> 32) & 0xffff) as u16;
    let c = (((nanos >> 48) & 0x0fff) as u16) | 0x4000;
    let d = ((((nanos >> 16) ^ pid) & 0x0fff) as u16) | 0x8000;
    let e = ((nanos >> 64) ^ (pid << 20)) & 0xffff_ffff_ffff;
    format!("{a:08x}-{b:04x}-{c:04x}-{d:04x}-{e:012x}")
}

fn copy_title(base: &str) -> String {
    let trimmed = base.trim();
    if trimmed.is_empty() {
        return "未命名会话 副本".to_owned();
    }
    let mut kept: String = trimmed.chars().take(64).collect();
    kept.push_str(" 副本");
    kept
}

/// 复制 pi 会话文件：复制到同一目录并改写首行 `session.id`，标题写入工作区覆盖表。
fn copy_session(root: &Path, state_dir: &Path, session_id: &str) -> Result<Value, String> {
    let session = find_session_any(root, state_dir, session_id)?;
    if session.backend != "pi" || session.source != "pi" {
        return Err("仅支持复制本地 pi 会话文件".to_owned());
    }
    if session.provider == "imported" {
        return Err("导入会话暂不支持复制".to_owned());
    }
    if session.file_path.trim().is_empty() {
        return Err("当前会话没有可复制的 pi 会话文件".to_owned());
    }
    let source = PathBuf::from(&session.file_path);
    if !source.is_file() {
        return Err(format!("会话文件不存在：{}", source.display()));
    }
    let raw = std::fs::read_to_string(&source).map_err(|e| format!("读取会话文件失败：{e}"))?;
    let mut lines = raw.split_inclusive('\n');
    let first = lines.next().ok_or_else(|| "会话文件为空".to_owned())?;
    let mut header: Value =
        serde_json::from_str(first.trim()).map_err(|e| format!("解析会话文件头失败：{e}"))?;
    if header.get("type").and_then(Value::as_str) != Some("session") {
        return Err("会话文件头不是 pi session 记录".to_owned());
    }
    let source_stem = source
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    let prefix = source_stem
        .rsplit_once('_')
        .map(|(left, _)| left)
        .unwrap_or_default();
    let parent = source.parent().unwrap_or_else(|| Path::new("."));
    let mut new_id = String::new();
    let mut dest = PathBuf::new();
    for _ in 0..64 {
        new_id = next_copy_session_id();
        let file_name = if prefix.is_empty() {
            format!("{new_id}.jsonl")
        } else {
            format!("{prefix}_{new_id}.jsonl")
        };
        dest = parent.join(file_name);
        if !dest.exists() {
            break;
        }
    }
    if dest.exists() || new_id.is_empty() {
        return Err("无法为会话副本分配唯一文件名".to_owned());
    }
    header["id"] = json!(new_id);
    let mut out =
        serde_json::to_string(&header).map_err(|e| format!("序列化会话文件头失败：{e}"))?;
    out.push('\n');
    for line in lines {
        out.push_str(line);
    }
    if !out.ends_with('\n') {
        out.push('\n');
    }
    std::fs::write(&dest, out).map_err(|e| format!("写入会话副本失败：{e}"))?;
    let title = copy_title(&session.title);
    workspace::rename_session(state_dir, &new_id, &title)?;
    Ok(json!({
        "ok": true,
        "sessionId": new_id,
        "projectId": session.project_id,
        "filePath": dest.to_string_lossy(),
        "title": title,
    }))
}

fn allocate_pi_clone_path(source: &Path) -> Result<(String, PathBuf), String> {
    let source_stem = source
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    let prefix = source_stem
        .rsplit_once('_')
        .map(|(left, _)| left)
        .unwrap_or_default();
    let parent = source.parent().unwrap_or_else(|| Path::new("."));
    let mut new_id = String::new();
    let mut dest = PathBuf::new();
    for _ in 0..64 {
        new_id = next_copy_session_id();
        let file_name = if prefix.is_empty() {
            format!("{new_id}.jsonl")
        } else {
            format!("{prefix}_{new_id}.jsonl")
        };
        dest = parent.join(file_name);
        if !dest.exists() {
            break;
        }
    }
    if dest.exists() || new_id.is_empty() {
        return Err("无法为会话副本分配唯一文件名".to_owned());
    }
    Ok((new_id, dest))
}

/// 从指定消息处分叉：新文件只保留该消息及其 parentId 链上的祖先记录，标题写入工作区覆盖表。
fn fork_session(
    root: &Path,
    state_dir: &Path,
    session_id: &str,
    message_id: &str,
) -> Result<Value, String> {
    if message_id.trim().is_empty() {
        return Err("缺少 messageId".to_owned());
    }
    let session = find_session_any(root, state_dir, session_id)?;
    if session.backend != "pi" || session.source != "pi" {
        return Err("仅支持从本地 pi 会话分叉".to_owned());
    }
    if session.provider == "imported" {
        return Err("导入会话暂不支持分叉".to_owned());
    }
    if session.file_path.trim().is_empty() {
        return Err("当前会话没有可复制的 pi 会话文件".to_owned());
    }
    let source = PathBuf::from(&session.file_path);
    if !source.is_file() {
        return Err(format!("会话文件不存在：{}", source.display()));
    }
    let raw = std::fs::read_to_string(&source).map_err(|e| format!("读取会话文件失败：{e}"))?;
    let mut lines = raw.split_inclusive('\n');
    let first = lines.next().ok_or_else(|| "会话文件为空".to_owned())?;
    let mut header: Value =
        serde_json::from_str(first.trim()).map_err(|e| format!("解析会话文件头失败：{e}"))?;
    if header.get("type").and_then(Value::as_str) != Some("session") {
        return Err("会话文件头不是 pi session 记录".to_owned());
    }
    let mut entries: Vec<(String, Option<String>, Value)> = Vec::new();
    for line in lines {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let Some(id) = value.get("id").and_then(Value::as_str) else {
            continue;
        };
        let parent = value
            .get("parentId")
            .and_then(Value::as_str)
            .map(str::to_owned);
        entries.push((id.to_owned(), parent, value));
    }
    if !entries.iter().any(|(id, _, _)| id == message_id) {
        return Err("未找到要分叉的消息记录".to_owned());
    }
    let by_id: std::collections::HashMap<&str, &(String, Option<String>, Value)> = entries
        .iter()
        .map(|entry| (entry.0.as_str(), entry))
        .collect();
    let mut chain: Vec<&Value> = Vec::new();
    let mut cursor = Some(message_id.to_owned());
    let mut guard = 0usize;
    while let Some(id) = cursor {
        guard += 1;
        if guard > entries.len() + 2 {
            break;
        }
        let Some(entry) = by_id.get(id.as_str()) else {
            break;
        };
        chain.push(&entry.2);
        cursor = entry.1.clone();
    }
    chain.reverse();

    let (new_id, dest) = allocate_pi_clone_path(&source)?;
    header["id"] = json!(new_id);
    let mut out =
        serde_json::to_string(&header).map_err(|e| format!("序列化会话文件头失败：{e}"))?;
    out.push('\n');
    for entry in chain {
        out.push_str(
            &serde_json::to_string(entry).map_err(|e| format!("序列化分叉记录失败：{e}"))?,
        );
        out.push('\n');
    }
    std::fs::write(&dest, out).map_err(|e| format!("写入分叉会话失败：{e}"))?;
    let base = session.title.trim();
    let mut title: String = if base.is_empty() {
        "未命名会话".to_owned()
    } else {
        base.chars().take(64).collect()
    };
    title.push_str(" · 分叉");
    workspace::rename_session(state_dir, &new_id, &title)?;
    Ok(json!({
        "ok": true,
        "sessionId": new_id,
        "projectId": session.project_id,
        "filePath": dest.to_string_lossy(),
        "title": title,
        "forkedFrom": message_id,
    }))
}

fn export_file_slug(title: &str) -> String {
    let mapped: String = title
        .chars()
        .map(|ch| {
            if ch.is_alphanumeric() || ch == '-' || ch == '_' {
                ch
            } else {
                '_'
            }
        })
        .collect();
    let mut slug: String = mapped.trim_matches('_').chars().take(48).collect();
    if slug.is_empty() {
        slug = "session".to_owned();
    }
    slug
}

struct ExportPayload {
    session: SessionView,
    items: Vec<Value>,
    truncated: bool,
}

fn collect_export_payload(
    root: &Path,
    state_dir: &Path,
    session_id: &str,
) -> Result<ExportPayload, String> {
    let session = find_session_any(root, state_dir, session_id)?;
    let value = if !session.archive_path.trim().is_empty() {
        history::read_acp_archive(&session.archive_path, Some(1000), None)?
    } else if !session.file_path.trim().is_empty() {
        history::read_session_history(&session.file_path, Some(1000), None)?
    } else {
        return Err("当前会话没有可导出的历史记录".to_owned());
    };
    let mut items = value
        .get("items")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for item in &mut items {
        let count = item["imageCount"].as_u64().unwrap_or(0);
        if count > 0 {
            let text = item["text"].as_str().unwrap_or_default();
            item["text"] = json!(format!("{text}\n[图片 ×{count}]").trim_start_matches('\n'));
        }
    }
    let truncated = value
        .get("hasMore")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    Ok(ExportPayload {
        session,
        items,
        truncated,
    })
}

fn export_meta(root: &Path, state_dir: &Path, session: &SessionView) -> String {
    let project_name = find_project_entry(root, state_dir, &session.project_id)
        .map(|entry| entry.name)
        .unwrap_or_else(|_| session.project_id.clone());
    let model = if session.model.trim().is_empty() {
        "默认模型"
    } else {
        session.model.trim()
    };
    format!("{project_name} · {} · {model}", session.source)
}

fn write_export_file(
    state_dir: &Path,
    session: &SessionView,
    items: &[Value],
    truncated: bool,
    ext: &str,
    content: &str,
    format: &str,
) -> Result<Value, String> {
    let dir = state_dir.join("exports");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建导出目录失败：{e}"))?;
    let now = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let path = dir.join(format!("{}-{now}.{ext}", export_file_slug(&session.title)));
    std::fs::write(&path, content).map_err(|e| format!("写入导出文件失败：{e}"))?;
    Ok(json!({
        "ok": true,
        "path": path.to_string_lossy(),
        "title": session.title,
        "count": items.len(),
        "truncated": truncated,
        "format": format,
    }))
}

/// 导出单文件 HTML 到 NSH 状态目录 `exports/`，不修改旧会话文件。
fn export_session_html(state_dir: &Path, root: &Path, session_id: &str) -> Result<Value, String> {
    let payload = collect_export_payload(root, state_dir, session_id)?;
    let meta = export_meta(root, state_dir, &payload.session);
    let html = export::render_html(
        &payload.session.title,
        &meta,
        &payload.items,
        payload.truncated,
    );
    write_export_file(
        state_dir,
        &payload.session,
        &payload.items,
        payload.truncated,
        "html",
        &html,
        "html",
    )
}

/// 导出 Markdown 到 NSH 状态目录 `exports/`，保留代码围栏、思考过程与工具折叠块。
fn export_session_markdown(
    state_dir: &Path,
    root: &Path,
    session_id: &str,
) -> Result<Value, String> {
    let payload = collect_export_payload(root, state_dir, session_id)?;
    let meta = export_meta(root, state_dir, &payload.session);
    let md = export::render_markdown(
        &payload.session.title,
        &meta,
        &payload.items,
        payload.truncated,
    );
    write_export_file(
        state_dir,
        &payload.session,
        &payload.items,
        payload.truncated,
        "md",
        &md,
        "markdown",
    )
}

fn resolve_app_dir(
    kind: &str,
    root: &Path,
    state_dir: &Path,
    install_path: &Path,
    pi_dir: &Path,
) -> Result<(PathBuf, bool), String> {
    match kind.trim() {
        "data" | "state" => Ok((state_dir.to_path_buf(), true)),
        "install" => Ok((install_path.to_path_buf(), false)),
        "legacyData" => Ok((root.to_path_buf(), false)),
        "piAgent" => Ok((pi_dir.to_path_buf(), false)),
        other => Err(format!("不支持的目录类型：{other}")),
    }
}

fn dispatch_in(root: &Path, state_dir: &Path, route: &str, body: &str) -> Result<String, String> {
    let mut payload: Value = if body.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(body).map_err(|e| format!("请求体不是合法 JSON: {e}"))?
    };

    if let Some(action) = route.strip_prefix("pluginRecords.") {
        let project_id = payload
            .get("projectId")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let exists = project_entries(root, &workspace::load(state_dir))?
            .iter()
            .any(|entry| entry.id == project_id);
        return crate::plugin_records::dispatch(state_dir, action, &payload, exists)
            .map(|value| value.to_string());
    }
    if let Some(action) = route.strip_prefix("plugins.") {
        return match action {
            "enhanceInput" => crate::ai_workflows::enhance_input(
                state_dir.to_path_buf(),
                payload
                    .get("text")
                    .and_then(Value::as_str)
                    .ok_or("插件请求缺少 text")?,
            )
            .map(|value| value.to_string()),
            "generateCommitMessage" => {
                let project_id = payload
                    .get("projectId")
                    .and_then(Value::as_str)
                    .ok_or("插件请求缺少 projectId")?;
                let root_path = project_root(root, state_dir, project_id)?;
                crate::ai_workflows::generate_commit(state_dir.to_path_buf(), root_path)
                    .map(|value| value.to_string())
            }
            "predictNextInput" => crate::ai_workflows::predict_next_input(
                state_dir.to_path_buf(),
                payload.get("history").and_then(Value::as_str).ok_or("插件请求缺少 history")?,
            ).map(|value| value.to_string()),
            _ => Err(format!("未知 AI 插件路由：{action}")),
        };
    }
    if let Some(action) = route.strip_prefix("fonts.") {
        return crate::fonts::dispatch(action).map(|v| v.to_string());
    }
    if let Some(action) = route.strip_prefix("network.") {
        return crate::network::dispatch(state_dir, action, &payload).map(|v| v.to_string());
    }
    if let Some(action) = route.strip_prefix("commerce.") {
        return crate::commerce::dispatch(action, &payload, &pi_agent_dir(), state_dir)
            .map(|v| v.to_string());
    }
    if matches!(route, "memory.previewLegacy" | "memory.importLegacy") {
        let projects = visible_entries(root, &workspace::load(state_dir))?
            .into_iter()
            .map(|entry| (entry.id, entry.path))
            .collect();
        return crate::memory::legacy::run(root, state_dir, projects, route == "memory.importLegacy", &payload)
            .map(|v| v.to_string());
    }
    if let Some(action) = route.strip_prefix("memory.") {
        return crate::memory::manage(state_dir, action, &payload).map(|v| v.to_string());
    }
    let display_chat = |mut response: Value| {
        crate::paste::restore(state_dir, &mut response);
        response.to_string()
    };
    let field = match route {
        "chat.send" => Some("message"),
        "chat.compact" => Some("customInstructions"),
        _ => None,
    };
    if let Some(field) = field
        && let Some(text) = payload[field].as_str()
        && let Some(expanded) = crate::paste::expand(state_dir, text)?
    {
        payload[field] = Value::String(expanded);
        payload["expandedPaste"] = Value::Bool(true);
    }

    match route {
        "app.info" => Ok(json!({
            "name": "PiDeck",
            "mode": "nsh",
            "version": env!("CARGO_PKG_VERSION"),
            "dataDir": root.to_string_lossy(),
            "stateDir": state_dir.to_string_lossy(),
            "installDir": install_dir().to_string_lossy(),
            "piAgentDir": pi_agent_dir().to_string_lossy(),
            "projectsFile": root.join("projects.json").to_string_lossy(),
            "catalogFile": root.join("session-catalog.json").to_string_lossy(),
            "workspaceFile": workspace::state_file(state_dir).to_string_lossy(),
            "indexFile": state_dir.join("session-index.nsh.json").to_string_lossy(),
            "updateFile": updater::state_file(state_dir).to_string_lossy(),
        })
        .to_string()),
        "app.openDir" => {
            let kind = payload
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim();
            let (dir, allow_create) =
                resolve_app_dir(kind, root, state_dir, &install_dir(), &pi_agent_dir())?;
            if allow_create && !dir.exists() {
                std::fs::create_dir_all(&dir).map_err(|e| format!("创建目录失败：{e}"))?;
            }
            if !dir.exists() {
                return Err(format!("目标目录不存在：{}", dir.display()));
            }
            editors::reveal_in_file_manager(&dir)?;
            Ok(json!({
                "ok": true,
                "kind": kind,
                "path": dir.to_string_lossy(),
            })
            .to_string())
        }
        "projects.list" => {
            let ws = workspace::load(state_dir);
            Ok(projects_payload(root, state_dir, &ws)?.to_string())
        }
        "projects.add" => {
            let raw_path = payload
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let name = payload.get("name").and_then(Value::as_str);
            let ws = workspace::load(state_dir);
            let entries = project_entries(root, &ws)?;
            let cleaned = raw_path.trim().trim_matches('"');
            let path_key = normalize_path_key(cleaned);
            if let Some(existing) = entries.iter().find(|entry| {
                !entry.path.trim().is_empty() && normalize_path_key(&entry.path) == path_key
            }) {
                let hidden = ws.hidden_project_ids.iter().any(|id| id == &existing.id);
                if hidden {
                    workspace::unhide_project(state_dir, &existing.id)?;
                }
                return Ok(json!({ "ok": true, "added": false, "id": existing.id }).to_string());
            }
            let (added, id) = workspace::add_project(state_dir, raw_path, name)?;
            Ok(json!({ "ok": true, "added": added, "id": id }).to_string())
        }
        "projects.remove" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let removed = workspace::remove_local_project(state_dir, id)?;
            if !removed {
                workspace::hide_project(state_dir, id)?;
            }
            Ok(json!({ "ok": true }).to_string())
        }
        "projects.rename" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let name = payload
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let ws = workspace::load(state_dir);
            let exists = project_entries(root, &ws)?
                .iter()
                .any(|entry| entry.id == id);
            if !exists {
                return Err(format!("未知项目：{id}"));
            }
            let saved = workspace::rename_project(state_dir, id, name)?;
            Ok(json!({ "ok": true, "name": saved }).to_string())
        }
        "projects.pin" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let pinned = payload
                .get("pinned")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let ws = workspace::load(state_dir);
            let exists = project_entries(root, &ws)?
                .iter()
                .any(|entry| entry.id == id);
            if !exists {
                return Err(format!("未知项目：{id}"));
            }
            workspace::set_project_pinned(state_dir, id, pinned)?;
            Ok(json!({ "ok": true }).to_string())
        }
        "projectGroups.create" => {
            let name = payload
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let project_ids: Vec<String> = payload
                .get("projectIds")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            let id = workspace::create_group(state_dir, name, &project_ids)?;
            Ok(json!({ "ok": true, "id": id }).to_string())
        }
        "projectGroups.update" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let name = payload.get("name").and_then(Value::as_str);
            let project_ids: Option<Vec<String>> = payload
                .get("projectIds")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                });
            let collapsed = payload.get("collapsed").and_then(Value::as_bool);
            workspace::update_group(state_dir, id, name, project_ids.as_deref(), collapsed)?;
            Ok(json!({ "ok": true }).to_string())
        }
        "projectGroups.delete" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default();
            workspace::delete_group(state_dir, id)?;
            Ok(json!({ "ok": true }).to_string())
        }
        "workspace.sidebarState" => {
            let selected = payload.get("selectedProjectId").map(|v| v.as_str());
            let expanded: Option<Vec<String>> = payload
                .get("expandedProjectIds")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                });
            workspace::set_sidebar_state(state_dir, selected, expanded.as_deref())?;
            Ok(json!({ "ok": true }).to_string())
        }
        "models.catalog" => Ok(catalog::catalog(state_dir).to_string()),
        "configSync" => crate::config_sync::dispatch(&pi_agent_dir(), state_dir, payload)
            .map(|v| v.to_string()),
        "models.sync" => Ok(catalog::sync(state_dir).to_string()),
        "models.auth" => Ok(chat::pi_auth::dispatch(state_dir, &payload)?.to_string()),
        "models.config.get" => Ok(model_config::get(state_dir).to_string()),
        "models.config.saveProvider" => {
            Ok(model_config::save_provider(state_dir, &payload)?.to_string())
        }
        "models.config.deleteProvider" => {
            Ok(model_config::delete_provider(state_dir, &payload)?.to_string())
        }
        "models.config.setDefaults" => {
            Ok(model_config::set_defaults(state_dir, &payload)?.to_string())
        }
        "models.config.testModel" => Ok(model_config::test_model(state_dir, &payload)?.to_string()),
        "sessions.list" => {
            let query: SessionsQuery = serde_json::from_value(payload)
                .map_err(|e| format!("sessions.list 入参错误: {e}"))?;
            let limit = query
                .limit
                .unwrap_or(DEFAULT_SESSION_LIMIT)
                .clamp(1, MAX_SESSION_LIMIT);
            let needle = query.query.unwrap_or_default().trim().to_lowercase();
            let project_id = query.project_id.filter(|id| !id.is_empty());
            let mut sessions = collect_sessions(
                root,
                state_dir,
                project_id.as_deref(),
                Some(query.archived.unwrap_or(false)),
            )?;
            if !needle.is_empty() {
                sessions.retain(|session| {
                    session.title.to_lowercase().contains(&needle)
                        || session.model.to_lowercase().contains(&needle)
                        || session.provider.to_lowercase().contains(&needle)
                });
            }
            let total = sessions.len();
            if sessions.len() > limit {
                // 保留前 `limit` 条主会话，同时把属于这些主会话的子代理会话一并保留，防止父会话丢失子代理。
                let mut kept_root_ids: HashSet<String> = HashSet::new();
                let mut root_count = 0usize;
                for s in &sessions {
                    if s.parent_session_id.is_empty() {
                        if root_count < limit {
                            kept_root_ids.insert(s.id.clone());
                            root_count += 1;
                        }
                    }
                }
                sessions.retain(|s| {
                    if s.parent_session_id.is_empty() {
                        kept_root_ids.contains(&s.id)
                    } else {
                        kept_root_ids.contains(&s.parent_session_id)
                    }
                });
            }
            Ok(json!({ "total": total, "sessions": sessions }).to_string())
        }
        "sessions.byIds" => {
            let ids: HashSet<String> = payload
                .get("ids")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            let sessions: Vec<SessionView> = collect_sessions(root, state_dir, None, Some(false))?
                .into_iter()
                .filter(|session| ids.contains(&session.id))
                .collect();
            Ok(json!({ "total": sessions.len(), "sessions": sessions }).to_string())
        }
        "sessions.search" => {
            let raw_query = payload
                .get("query")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim();
            if raw_query.is_empty() {
                return Ok(json!({ "total": 0, "results": [], "indexing": false, "indexed": 0, "totalDocs": 0 }).to_string());
            }
            let limit = payload
                .get("limit")
                .and_then(Value::as_u64)
                .map(|n| n as usize)
                .unwrap_or(60)
                .clamp(1, 200);
            let project_filter = payload
                .get("projectId")
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty());
            let all_sessions = collect_sessions(root, state_dir, project_filter, Some(false))?;
            let ws = workspace::load(state_dir);
            let by_path = search_paths(&all_sessions);
            let needle = raw_query.to_lowercase();
            let out = index::search(root, state_dir, raw_query, 500);
            let pinned: HashSet<&str> = ws.pinned_sessions.iter().map(String::as_str).collect();
            let mut items: Vec<(f64, f64, Value)> = Vec::new();
            let mut seen: HashSet<String> = HashSet::new();
            for hit in out.hits {
                let key = normalize_path_key(&hit.path);
                let session = by_path
                    .get(&key)
                    .and_then(|idx| all_sessions.get(*idx))
                    .cloned();
                let resolved = match session {
                    Some(session) => session,
                    None => {
                        let is_acp = hit.path.to_lowercase().ends_with(".json");
                        let fallback_id = if hit.session_id.is_empty() {
                            format!("file:{}", key)
                        } else {
                            hit.session_id.clone()
                        };
                        if session_retired(&ws, &fallback_id) {
                            continue;
                        }
                        let fallback_title = ws
                            .session_titles
                            .get(&fallback_id)
                            .cloned()
                            .unwrap_or_else(|| hit.title.clone());
                        SessionView {
                            id: fallback_id.clone(),
                            project_id: String::new(),
                            title: fallback_title,
                            source: if is_acp {
                                "acp".to_owned()
                            } else {
                                "pi".to_owned()
                            },
                            status: "active".to_owned(),
                            updated_at: hit.updated_at,
                            model: String::new(),
                            provider: String::new(),
                            file_path: if is_acp {
                                String::new()
                            } else {
                                hit.path.clone()
                            },
                            backend: if is_acp {
                                "acp".to_owned()
                            } else {
                                "pi".to_owned()
                            },
                            archive_path: if is_acp {
                                hit.path.clone()
                            } else {
                                String::new()
                            },
                            catalog_archive_path: String::new(),
                            acp_session_id: if is_acp {
                                hit.session_id.clone()
                            } else {
                                String::new()
                            },
                            acp_tool_id: String::new(),
                            acp_resumable: false,
                            pinned: pinned.contains(fallback_id.as_str()),
                            parent_session_path: String::new(),
                            parent_session_id: String::new(),
                            is_subagent: false,
                        }
                    }
                };
                if !seen.insert(resolved.id.clone()) {
                    continue;
                }
                let value = serde_json::to_value(&resolved)
                    .map_err(|e| format!("序列化搜索结果失败: {e}"))?;
                items.push((
                    hit.score,
                    resolved.updated_at,
                    search_item(value, &hit.snippet, &hit.match_in, hit.score),
                ));
            }
            for session in &all_sessions {
                if seen.contains(&session.id) {
                    continue;
                }
                let metadata_match = session.title.to_lowercase().contains(&needle)
                    || session.model.to_lowercase().contains(&needle)
                    || session.provider.to_lowercase().contains(&needle);
                if !metadata_match {
                    continue;
                }
                let value = serde_json::to_value(session)
                    .map_err(|e| format!("序列化搜索结果失败: {e}"))?;
                items.push((
                    1.0,
                    session.updated_at,
                    search_item(value, "标题或模型匹配", "metadata", 1.0),
                ));
            }
            items.sort_by(|a, b| {
                b.0.partial_cmp(&a.0)
                    .unwrap_or(std::cmp::Ordering::Equal)
                    .then_with(|| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal))
            });
            let total = items.len();
            let results: Vec<Value> = items
                .into_iter()
                .take(limit)
                .map(|(_, _, value)| value)
                .collect();
            Ok(json!({
                "total": total,
                "results": results,
                "indexing": out.status.indexing,
                "indexed": out.status.indexed,
                "totalDocs": out.status.total,
            })
            .to_string())
        }
        "sessions.pin" => {
            let session_id = payload
                .get("sessionId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let pinned = payload
                .get("pinned")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            workspace::set_session_pinned(state_dir, session_id, pinned)?;
            Ok(json!({ "ok": true }).to_string())
        }
        "sessions.rename" => {
            let session_id = payload
                .get("sessionId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let title = payload
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let saved = workspace::rename_session(state_dir, session_id, title)?;
            Ok(json!({ "ok": true, "title": saved }).to_string())
        }
        "sessions.archive" => {
            let session_id = payload
                .get("sessionId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let archived = payload
                .get("archived")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            workspace::set_session_archived(state_dir, session_id, archived)?;
            Ok(json!({ "ok": true, "archived": archived }).to_string())
        }
        "sessions.delete" => {
            let session_id = payload
                .get("sessionId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            workspace::delete_session(state_dir, session_id)?;
            Ok(json!({ "ok": true }).to_string())
        }
        "sessions.goals" => {
            let goals = workspace::list_session_goals(state_dir);
            Ok(json!({ "goals": goals }).to_string())
        }
        "sessions.goalSet" => {
            let session_id = payload
                .get("sessionId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let goal = payload.get("goal").cloned().unwrap_or(Value::Null);
            workspace::set_session_goal(state_dir, session_id, goal)?;
            Ok(json!({ "ok": true }).to_string())
        }
        "sessions.goalDelete" => {
            let session_id = payload
                .get("sessionId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            workspace::delete_session_goal(state_dir, session_id)?;
            Ok(json!({ "ok": true }).to_string())
        }
        "sessions.copy" => {
            let session_id = payload
                .get("sessionId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            Ok(copy_session(root, state_dir, session_id)?.to_string())
        }
        "sessions.exportHtml" => {
            let session_id = payload
                .get("sessionId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            Ok(export_session_html(state_dir, root, session_id)?.to_string())
        }
        "sessions.exportMarkdown" => {
            let session_id = payload
                .get("sessionId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            Ok(export_session_markdown(state_dir, root, session_id)?.to_string())
        }
        "sessions.fork" => {
            let session_id = payload
                .get("sessionId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let message_id = payload
                .get("messageId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            Ok(fork_session(root, state_dir, session_id, message_id)?.to_string())
        }
        "index.status" => {
            let status = index::status(root, state_dir);
            serde_json::to_string(&status).map_err(|e| format!("序列化索引状态失败: {e}"))
        }
        "index.rebuild" => {
            let status = index::rebuild(root, state_dir);
            serde_json::to_string(&status).map_err(|e| format!("序列化索引状态失败: {e}"))
        }
        "sessions.toolOutput" => {
            let session_id = payload["sessionId"].as_str().unwrap_or_default();
            let tool_call_id = payload["toolCallId"].as_str().unwrap_or_default();
            let session = find_session_any(root, state_dir, session_id)?;
            let text = if session.backend == "acp" {
                if session.archive_path.trim().is_empty() {
                    return Err("该 ACP 会话没有已保存的归档原文".into());
                }
                history::read_tool_output(&session.archive_path, true, tool_call_id)?
            } else if session.backend == "pi" && !session.file_path.trim().is_empty() {
                history::read_tool_output(&session.file_path, false, tool_call_id)?
            } else {
                return Err("该会话不支持读取工具输出原文".into());
            };
            Ok(display_chat(json!({ "text": text })))
        }
        "sessions.messageImages" => {
            let session_id = payload["sessionId"].as_str().unwrap_or_default();
            let target = match payload["toolCallId"].as_str() {
                Some(id) => history::ImageTarget::Tool(id),
                None => {
                    history::ImageTarget::User(payload["messageId"].as_str().unwrap_or_default())
                }
            };
            let session = find_session_any(root, state_dir, session_id)?;
            if session.backend == "acp" && !session.archive_path.trim().is_empty() {
                let history::ImageTarget::User(message_id) = target else {
                    return Err("ACP 归档仅支持查看用户消息图片".into());
                };
                return Ok(Value::Array(history::read_acp_message_images(
                    &session.archive_path,
                    message_id,
                )?)
                .to_string());
            }
            if session.backend != "pi" || session.file_path.trim().is_empty() {
                return Err("仅支持查看本地 pi 或 ACP 会话图片".into());
            }
            Ok(Value::Array(history::read_message_images(&session.file_path, target)?).to_string())
        }
        "sessions.history" => {
            let limit = payload
                .get("limit")
                .and_then(Value::as_u64)
                .map(|n| n as usize);
            let before_index = payload
                .get("beforeIndex")
                .and_then(Value::as_u64)
                .map(|n| n as usize);
            let turns = payload
                .get("turnLimit")
                .and_then(Value::as_u64)
                .map(|n| n as usize);
            let archive_path = payload
                .get("archivePath")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let value = if !archive_path.trim().is_empty() {
                let archive_dir = root.join("acp-sessions");
                let target = Path::new(archive_path);
                let inside_legacy = target
                    .canonicalize()
                    .ok()
                    .zip(archive_dir.canonicalize().ok())
                    .is_some_and(|(a, b)| a.starts_with(&b));
                if !inside_legacy && !acp::archive_is_within_state(state_dir, archive_path) {
                    return Err("归档路径不在 PiDeck 或 NSH 状态目录内".to_owned());
                }
                history::read_timeline(archive_path, true, limit, before_index, turns)?
            } else {
                let file_path = payload
                    .get("filePath")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                history::read_timeline(file_path, false, limit, before_index, turns)?
            };
            if let Some(expected) = payload["beforeId"].as_str()
                && value["boundaryId"].as_str() != Some(expected)
            {
                // 数字位置只是提示，边界 ID 失效时不下发错误分支的消息。
                return Ok(display_chat(json!({
                    "cursorMismatch": true, "items": [], "boundaryId": value["boundaryId"],
                    "sessionId": value["sessionId"], "cwd": value["cwd"], "total": value["total"],
                    "start": value["start"], "hasMore": value["hasMore"]
                })));
            }
            Ok(display_chat(value))
        }
        "files.tree" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let rel = payload
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let root_path = project_root(root, state_dir, project_id)?;
            Ok(file_ops::list_tree(&root_path, rel)?.to_string())
        }
        "files.read" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let rel = payload
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let root_path = project_root(root, state_dir, project_id)?;
            Ok(file_ops::read_file(&root_path, rel)?.to_string())
        }
        "files.readPath" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let path = payload
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let root_path = if project_id.trim().is_empty() {
                None
            } else {
                project_root(root, state_dir, project_id).ok()
            };
            Ok(file_ops::read_path(root_path.as_deref(), path)?.to_string())
        }
        "files.writePath" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let path = payload
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let content = payload
                .get("content")
                .and_then(Value::as_str)
                .ok_or_else(|| "缺少文件内容".to_owned())?;
            let root_path = if project_id.trim().is_empty() {
                None
            } else {
                project_root(root, state_dir, project_id).ok()
            };
            Ok(file_ops::write_path(root_path.as_deref(), path, content)?.to_string())
        }
        "paste.save" => {
            let id = payload["id"].as_str().unwrap_or_default();
            let text = payload["text"].as_str().unwrap_or_default();
            Ok(json!(crate::paste::save(state_dir, id, text)?).to_string())
        }
        "files.search" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let query = payload
                .get("query")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let limit = payload.get("limit").and_then(Value::as_u64).unwrap_or(12) as usize;
            let root_path = project_root(root, state_dir, project_id)?;
            Ok(file_ops::search_files(&root_path, query, limit)?.to_string())
        }
        "editors.detect" => {
            let refresh = payload
                .get("refresh")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            Ok(editors::detect_payload(refresh).to_string())
        }
        "editors.open" => {
            let editor_id = payload
                .get("editorId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let path = payload
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let line = payload
                .get("line")
                .and_then(Value::as_u64)
                .and_then(|v| u32::try_from(v).ok());
            let column = payload
                .get("column")
                .and_then(Value::as_u64)
                .and_then(|v| u32::try_from(v).ok());
            let root_path = if project_id.trim().is_empty() {
                None
            } else {
                project_root(root, state_dir, project_id).ok()
            };
            Ok(
                editors::open_target(editor_id, root_path.as_deref(), path, line, column)?
                    .to_string(),
            )
        }
        "images.openData" => {
            let data_url = payload
                .get("dataUrl")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let name = payload.get("name").and_then(Value::as_str);
            Ok(editors::open_data_image(data_url, name)?.to_string())
        }
        "images.readLocal" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let path = payload
                .get("path")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let project_only = payload
                .get("projectOnly")
                .and_then(Value::as_bool)
                .unwrap_or(!project_id.trim().is_empty());
            let root_path = if project_id.trim().is_empty() {
                None
            } else {
                Some(project_root(root, state_dir, project_id)?)
            };
            Ok(editors::read_local_image(root_path.as_deref(), path, project_only)?.to_string())
        }
        "projects.watch" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let entry = find_project_entry(root, state_dir, project_id)?;
            let project_path = entry.path.clone();
            Ok(watch::signature(
                Path::new(&project_path),
                &pi_sessions_dir(),
                &root.join("session-catalog.json"),
                &project_path,
            )
            .to_string())
        }
        "terminal.shells" => Ok(terminal::shells().to_string()),
        "terminal.list" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            Ok(terminal::list(project_id).to_string())
        }
        "terminal.create" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let shell = payload.get("shell").and_then(Value::as_str);
            let root_path = project_root(root, state_dir, project_id)?;
            Ok(terminal::create(project_id, &root_path, shell)?.to_string())
        }
        "terminal.input" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let data = payload
                .get("data")
                .and_then(Value::as_str)
                .unwrap_or_default();
            Ok(terminal::input(id, data)?.to_string())
        }
        "terminal.resize" => {
            let id = payload.get("id").and_then(Value::as_str).unwrap_or_default();
            let cols = payload.get("cols").and_then(Value::as_u64).unwrap_or(0);
            let rows = payload.get("rows").and_then(Value::as_u64).unwrap_or(0);
            Ok(terminal::resize(id, cols, rows)?.to_string())
        }
        "terminal.poll" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let since = payload.get("since").and_then(Value::as_u64).unwrap_or(0);
            Ok(terminal::poll(id, since)?.to_string())
        }
        "terminal.stop" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default();
            Ok(terminal::stop(id)?.to_string())
        }
        "terminal.restart" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default();
            Ok(terminal::restart(id)?.to_string())
        }
        "terminal.close" => {
            let id = payload
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default();
            Ok(terminal::close(id)?.to_string())
        }
        "git.status" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let root_path = project_root(root, state_dir, project_id)?;
            Ok(git::status(&root_path)?.to_string())
        }
        "git.diff" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let rel = payload
                .get("path")
                .and_then(Value::as_str)
                .filter(|p| !p.trim().is_empty());
            let root_path = project_root(root, state_dir, project_id)?;
            Ok(git::diff(&root_path, rel)?.to_string())
        }
        "git.stage" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let paths = payload
                .get("paths")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str().map(str::to_owned))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let root_path = project_root(root, state_dir, project_id)?;
            Ok(git::stage(&root_path, &paths)?.to_string())
        }
        "git.unstage" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let paths = payload
                .get("paths")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str().map(str::to_owned))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let root_path = project_root(root, state_dir, project_id)?;
            Ok(git::unstage(&root_path, &paths)?.to_string())
        }
        "git.commit" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let message = payload
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let root_path = project_root(root, state_dir, project_id)?;
            Ok(git::commit(&root_path, message)?.to_string())
        }
        "git.branches" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let root_path = project_root(root, state_dir, project_id)?;
            Ok(git::branches(&root_path)?.to_string())
        }
        "git.checkout" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let branch = payload
                .get("branch")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let root_path = project_root(root, state_dir, project_id)?;
            Ok(git::checkout(&root_path, branch)?.to_string())
        }
        "git.branchCreate" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let branch = payload
                .get("branch")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let root_path = project_root(root, state_dir, project_id)?;
            Ok(git::create_branch(&root_path, branch)?.to_string())
        }
        "git.push" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let root_path = project_root(root, state_dir, project_id)?;
            Ok(git::push(&root_path)?.to_string())
        }
        "git.pull" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let root_path = project_root(root, state_dir, project_id)?;
            Ok(git::pull(&root_path)?.to_string())
        }
        "git.discardAll" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let root_path = project_root(root, state_dir, project_id)?;
            Ok(git::discard_all(&root_path)?.to_string())
        }
        "git.discard" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let paths = payload
                .get("paths")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str().map(str::to_owned))
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let root_path = project_root(root, state_dir, project_id)?;
            Ok(git::discard(&root_path, &paths)?.to_string())
        }
        "git.log" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let limit = payload.get("limit").and_then(Value::as_u64).unwrap_or(40) as usize;
            let skip = payload.get("skip").and_then(Value::as_u64).unwrap_or(0) as usize;
            let root_path = project_root(root, state_dir, project_id)?;
            Ok(git::log(&root_path, limit, skip)?.to_string())
        }
        "git.commitDetail" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let hash = payload
                .get("hash")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let root_path = project_root(root, state_dir, project_id)?;
            Ok(git::commit_detail(&root_path, hash)?.to_string())
        }
        "git.commitDiff" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let hash = payload
                .get("hash")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let rel = payload
                .get("path")
                .and_then(Value::as_str)
                .filter(|p| !p.trim().is_empty());
            let root_path = project_root(root, state_dir, project_id)?;
            Ok(git::commit_diff(&root_path, hash, rel)?.to_string())
        }
        "pi.package" => crate::pi_resources::packages::change(
            &pi_agent_dir(),
            &payload,
            &settings::load(state_dir),
        )
        .map(|v| v.to_string()),
        "pi.resources" => {
            crate::pi_resources::manage(&pi_agent_dir(), &payload).map(|v| v.to_string())
        }
        "pi.status" => Ok(chat::pi_status_for(&settings::load(state_dir))?.to_string()),
        "pi.detect" => Ok(chat::pi_detect_for(&settings::load(state_dir), &payload)?.to_string()),
        "settings.get" => {
            settings::migrate_legacy_acp(state_dir, root)?;
            let loaded = settings::load(state_dir);
            chat::configure_idle_policy(
                loaded.idle_runtime_auto_release,
                loaded.idle_runtime_keep_count,
                loaded.idle_runtime_timeout_min,
            );
            Ok(settings::settings_payload(state_dir, root).to_string())
        }
        "settings.computerDriver" => Ok(chat::computer_driver(state_dir, &payload)?.to_string()),
        "settings.computerApps" => Ok(json!(chat::computer_apps()?).to_string()),
        "settings.computer" => Ok(chat::computer_settings(state_dir, &payload)?.to_string()),
        "settings.update" => {
            let res = settings::update_prefs(state_dir, &payload)?;
            let loaded = settings::load(state_dir);
            chat::configure_idle_policy(
                loaded.idle_runtime_auto_release,
                loaded.idle_runtime_keep_count,
                loaded.idle_runtime_timeout_min,
            );
            Ok(res.to_string())
        }
        "acp.presets" => Ok(settings::presets_payload(&settings::load_acp(state_dir)).to_string()),
        "acp.tools" => {
            Ok(settings::tools_payload(&settings::load_acp(state_dir), state_dir).to_string())
        }
        "acp.tools.refreshModels" => Ok(crate::acp::preview::refresh(
            state_dir,
            payload["id"].as_str().unwrap_or_default(),
            payload["revision"].as_str().unwrap_or_default(),
        )?
        .to_string()),
        "acp.tools.addPreset" => {
            let preset_id = payload
                .get("presetId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            Ok(
                json!({ "ok": true, "tool": settings::add_preset(state_dir, preset_id)? })
                    .to_string(),
            )
        }
        "acp.tools.addCustom" => {
            let name = payload
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let command = payload
                .get("command")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let args: Vec<String> = payload
                .get("args")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            let env = payload
                .get("env")
                .and_then(Value::as_object)
                .map(|map| {
                    map.iter()
                        .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_owned())))
                        .collect()
                })
                .unwrap_or_default();
            let permission = payload
                .get("permissionLevel")
                .and_then(Value::as_str)
                .unwrap_or("bypass");
            Ok(json!({ "ok": true, "tool": settings::add_custom(state_dir, name, command, args, env, permission)? }).to_string())
        }
        "acp.tools.update" => Ok(
            json!({ "ok": true, "tool": settings::update_tool(state_dir, &payload)? }).to_string(),
        ),
        "acp.tools.remove" => Ok(settings::remove_tool(
            state_dir,
            payload
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default(),
        )?
        .to_string()),
        "acp.discover" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let tool_id = payload
                .get("toolId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty());
            let root_path = project_root(root, state_dir, project_id)?;
            Ok(acp::discover_sessions(
                state_dir,
                project_id,
                &root_path.to_string_lossy(),
                tool_id,
            )?
            .to_string())
        }
        "acp.importSessions" => {
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let tool_id = payload
                .get("toolId")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let sessions = payload
                .get("sessions")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let root_path = project_root(root, state_dir, project_id)?;
            Ok(acp::import_sessions(
                state_dir,
                project_id,
                &root_path.to_string_lossy(),
                tool_id,
                &sessions,
            )?
            .to_string())
        }
        "imports.sources" => Ok(imports::sources_payload(state_dir).to_string()),
        "imports.scan" => {
            let mut request = payload.clone();
            if let Some(project_id) = request
                .get("projectId")
                .and_then(Value::as_str)
                .and_then(|id| find_project_entry(root, state_dir, id).ok())
            {
                request["projectPath"] = json!(project_id.path);
                // 只有 Chat 项目允许列出不记录归属的豆包工作会话。
                if project_id.kind == "chat" {
                    request["includeUnscoped"] = json!(true);
                }
            }
            Ok(imports::scan(state_dir, &request)?.to_string())
        }
        "imports.import" => {
            let mut request = payload.clone();
            if let Some(project_id) = request
                .get("projectId")
                .and_then(Value::as_str)
                .and_then(|id| find_project_entry(root, state_dir, id).ok())
            {
                request["projectPath"] = json!(project_id.path);
                if project_id.kind == "chat" {
                    request["includeUnscoped"] = json!(true);
                }
            }
            Ok(imports::import(state_dir, &request)?.to_string())
        }
        "chat.open" => {
            let backend = payload
                .get("backend")
                .and_then(Value::as_str)
                .unwrap_or("pi");
            let project_id = payload
                .get("projectId")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .trim()
                .to_owned();
            let mut request = payload.clone();
            if !project_id.is_empty() {
                let root_path = project_root(root, state_dir, &project_id)?;
                request["cwd"] = json!(root_path.to_string_lossy());
            }
            if backend == "acp" {
                // 打开 ACP 归档/会话只切换激活后端，不关闭后台仍在运行的 pi 运行时。
                let opened = acp::open(&request, state_dir, root)?;
                set_chat_backend("acp");
                Ok(opened.to_string())
            } else {
                let loaded = settings::load(state_dir);
                chat::configure_idle_policy(
                    loaded.idle_runtime_auto_release,
                    loaded.idle_runtime_keep_count,
                    loaded.idle_runtime_timeout_min,
                );
                // 前台切换不释放 ACP：后续切回仍应复用原进程。
                set_chat_backend("pi");
                let res = chat::open_with_settings(&request, &loaded, state_dir)?;
                catalog::merge_from_open(state_dir, &res);
                Ok(display_chat(res))
            }
        }
        "chat.runtimes" => Ok(chat::runtimes()?.to_string()),
        "chat.poll" => {
            if current_chat_backend() == "acp" {
                Ok(display_chat(acp::poll(&payload)?))
            } else {
                let mut poll = chat::desktop_poll(&payload)?;
                // 仅收到改名时检查持久化的手动覆盖，不在每次轮询读取工作区。
                if let Some(id) = poll["state"]["sessionId"].as_str().map(str::to_owned)
                    && let Some(events) = poll["events"].as_array_mut()
                    && events
                        .iter()
                        .any(|event| event["kind"] == "session_renamed")
                    && workspace::load(state_dir).session_titles.contains_key(&id)
                {
                    events.retain(|event| event["kind"] != "session_renamed");
                }
                Ok(display_chat(poll))
            }
        }
        "chat.state" => {
            if current_chat_backend() == "acp" {
                Ok(acp::state()?.to_string())
            } else {
                Ok(chat::state(&payload)?.to_string())
            }
        }
        "chat.send" => {
            // 已提交的 pi 消息可在切换到 ACP 后才启动完成。两种后端的数字 ID 不能混用。
            if payload["backend"] == "pi" {
                payload["runtimeId"]
                    .as_u64()
                    .ok_or("未指定消息所属运行时")?;
                return Ok(chat::send(&payload)?.to_string());
            }
            if payload["backend"] == "acp" || current_chat_backend() == "acp" {
                Ok(acp::send(&payload)?.to_string())
            } else {
                Ok(chat::send(&payload)?.to_string())
            }
        }
        "chat.abort" => {
            if let Some(id) = payload.get("acpEngineId") {
                return Ok(acp::interrupt(id.as_u64().ok_or("无效的 ACP 会话标识")?)?.to_string());
            }
            // 显式指定 runtimeId 时直接定向停止后台 pi 运行时，即使当前激活的是 ACP。
            if payload.get("runtimeId").and_then(Value::as_u64).is_some()
                || payload.get("engineId").and_then(Value::as_u64).is_some()
            {
                Ok(chat::abort(&payload)?.to_string())
            } else if current_chat_backend() == "acp" {
                Ok(acp::abort()?.to_string())
            } else {
                Ok(chat::abort(&payload)?.to_string())
            }
        }
        "chat.computer" => Ok(chat::computer(&payload)?.to_string()),
        "chat.answer" => Ok(chat::answer(&payload)?.to_string()),
        "chat.permission" => Ok(acp::respond_permission(&payload)?.to_string()),
        "chat.compact" => {
            if current_chat_backend() == "acp" {
                Err("当前 ACP 后端不支持本地上下文压缩".to_owned())
            } else {
                Ok(chat::compact(&payload)?.to_string())
            }
        }
        "chat.set_model" => {
            if !payload["runtimeId"].is_u64() && current_chat_backend() == "acp" {
                Ok(acp::set_model(&payload)?.to_string())
            } else {
                Ok(chat::set_model(&payload)?.to_string())
            }
        }
        "chat.set_thinking" => {
            if !payload["runtimeId"].is_u64() && current_chat_backend() == "acp" {
                Ok(acp::set_thinking(&payload)?.to_string())
            } else {
                Ok(chat::set_thinking(&payload)?.to_string())
            }
        }
        "chat.set_config_option" => {
            if current_chat_backend() == "acp" {
                Ok(acp::set_config_option(&payload)?.to_string())
            } else {
                Err("当前会话后端不支持 ACP 配置项".to_owned())
            }
        }
        "chat.sync" => {
            if current_chat_backend() == "acp" {
                Ok(acp::sync()?.to_string())
            } else {
                Ok(chat::sync(&payload)?.to_string())
            }
        }
        "chat.close" => {
            let targeted = payload.get("runtimeId").and_then(Value::as_u64).is_some()
                || payload.get("engineId").and_then(Value::as_u64).is_some()
                || payload
                    .get("sessionFile")
                    .and_then(Value::as_str)
                    .map(|v| !v.trim().is_empty())
                    .unwrap_or(false)
                || payload
                    .get("sessionId")
                    .and_then(Value::as_str)
                    .map(|v| !v.trim().is_empty())
                    .unwrap_or(false)
                || payload
                    .get("projectId")
                    .and_then(Value::as_str)
                    .map(|v| !v.trim().is_empty())
                    .unwrap_or(false)
                || payload
                    .get("allIdle")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
                || payload.get("backend").and_then(Value::as_str) == Some("acp");
            if targeted {
                if payload.get("backend").and_then(Value::as_str) == Some("acp") {
                    let result = acp::close_target(&payload)?;
                    if acp::notification_runtime().is_none() {
                        set_chat_backend("pi");
                    }
                    return Ok(result.to_string());
                }
                return Ok(chat::close(&payload)?.to_string());
            }
            if current_chat_backend() == "acp" {
                let _ = acp::close();
                set_chat_backend("pi");
                Ok(json!({ "ok": true, "closed": [] }).to_string())
            } else {
                Ok(chat::close(&payload)?.to_string())
            }
        }
        name if name.starts_with("agentApi.") => {
            agent_api::desktop(&name[9..], &payload, root, state_dir).map(|v| v.to_string())
        }
        name if name.starts_with("routingGateway.") => {
            routing_gateway::desktop(&name[15..], &payload, state_dir).map(|v| v.to_string())
        }
        name if name.starts_with("remote.") => {
            remote::desktop(&name[7..], &payload, root, state_dir).map(|v| v.to_string())
        }
        "updater.status" => updater::status(state_dir).map(|value| value.to_string()),
        "updater.check" => updater::check(state_dir).map(|value| value.to_string()),
        "updater.download" => updater::download(state_dir).map(|value| value.to_string()),
        "updater.cancelDownload" => {
            updater::cancel_download(state_dir).map(|value| value.to_string())
        }
        "updater.install" => updater::install(state_dir).map(|value| value.to_string()),
        "updater.reset" => updater::reset(state_dir).map(|value| value.to_string()),
        "updater.updatePrefs" => {
            updater::update_prefs(state_dir, &payload).map(|value| value.to_string())
        }
        other => Err(format!("未知 route: {other}")),
    }
}

pub fn dispatch(route: &str, body: &str) -> Result<String, String> {
    let (mut root, source) = data_root();
    // 没有项目/会话索引的旧安装也可能只留下了设置。显式目录不跨环境回退。
    if route == "settings.get" && source == "default" {
        for name in ["PiDeck", "pi-desktop", "PiDeck-dev"] {
            let candidate = root.with_file_name(name);
            if candidate.join("settings.json").is_file()
                || candidate.join("settings.json.bak").is_file()
            {
                root = candidate;
                break;
            }
        }
    }
    let state_dir = nsh_state_dir();
    if route == "app.info" {
        // Startup must not depend on opening the task manager or on a healthy task file.
        let _ = chat::computer_settings(&state_dir, &Value::Null);
        let _ = schedules::start(&root, &state_dir);
        crate::memory::start(&state_dir);
    }
    if route == "schedules" {
        return schedules::dispatch(
            &root,
            &state_dir,
            serde_json::from_str(body).map_err(|e| format!("任务请求无效：{e}"))?,
        );
    }
    dispatch_in(&root, &state_dir, route, body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routing_gateway_status_is_dispatched() {
        let dir = fixture();
        let result = dispatch_in(&dir, &dir, "routingGateway.status", "{}").unwrap();
        assert_eq!(serde_json::from_str::<Value>(&result).unwrap()["keys"], json!([]));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn goal_mode_title_uses_goal_not_prompt() {
        assert_eq!(
            compact_title("[目标模式 · 第 1/3 轮]\n目标：修复 登录\n验收标准：通过测试"),
            "修复 登录"
        );
        assert_eq!(
            compact_title("[目标模式 · 重新开始 · 第 1 轮]\r\n目标：排查卡顿"),
            "排查卡顿"
        );
        assert_eq!(compact_title("目标：示例\n第二行"), "目标：示例 第二行");
    }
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

    #[test]
    fn plugin_records_routes_isolate_and_recheck_access() {
        let root = fixture();
        write_fixture(&root);
        let state = state_for(&root);
        let dir = state.join("ui-plugins");
        fs::create_dir_all(&dir).unwrap();
        let mut manifest: Value = serde_json::from_str(include_str!(
            "../../../examples/ui-plugins/project-notes.json"
        ))
        .unwrap();
        let path = dir.join("notes.json");
        fs::write(&path, manifest.to_string()).unwrap();
        let mut other = manifest.clone();
        other["id"] = json!("demo.other");
        fs::write(dir.join("other.json"), other.to_string()).unwrap();
        let enabled = |value| {
            crate::settings::update_prefs(
                &state,
                &json!({"uiPluginPrefs": {
                    "demo.project-notes": {"enabled":value,"choice":"default"},
                    "demo.other": {"enabled":true,"choice":"default"}
                }}),
            )
            .unwrap();
        };
        let call = |route, args: &Value| {
            dispatch_in(&root, &state, route, &args.to_string())
                .map(|s| serde_json::from_str::<Value>(&s).unwrap())
        };
        let get = "pluginRecords.get";
        let save = "pluginRecords.save";
        let scope = json!({"pluginId":"demo.project-notes","projectId":"p1","collection":"notes"});
        assert!(call(get, &scope).is_err());
        enabled(true);
        let empty = json!({"revision":0,"items":[]});
        assert_eq!(call(get, &scope).unwrap(), empty);
        let mut input = scope.clone();
        input["revision"] = json!(0);
        input["items"] = json!([{"id":"r1","title":"检查","body":"文档"}]);
        let saved = call(save, &input).unwrap();
        assert_eq!(saved["revision"], 1);
        assert_eq!(call(save, &input).unwrap_err(), "PLUGIN_RECORDS_CONFLICT");
        let mut query = scope.clone();
        query["projectId"] = json!("p2");
        assert_eq!(call(get, &query).unwrap(), empty);
        query["projectId"] = json!("missing");
        assert!(call(get, &query).is_err());
        query = scope.clone();
        query["pluginId"] = json!("demo.other");
        assert_eq!(call(get, &query).unwrap(), empty);
        query = scope.clone();
        query["collection"] = json!("other");
        assert!(call(get, &query).is_err());
        manifest["contributes"]["pages"][0]["content"][0]["collection"] = json!("other");
        fs::write(&path, manifest.to_string()).unwrap();
        assert_eq!(call(get, &query).unwrap(), empty);
        input["revision"] = json!(1);
        input["items"] = json!([]);
        assert!(call(save, &input).is_err());
        manifest["contributes"]["pages"][0]["content"][0]["collection"] = json!("notes");
        manifest["permissions"] = json!([]);
        fs::write(&path, manifest.to_string()).unwrap();
        assert!(call(get, &scope).is_err());
        manifest["permissions"] = json!(["storage.project"]);
        fs::write(&path, manifest.to_string()).unwrap();
        enabled(false);
        assert!(call(save, &input).is_err());
        enabled(true);
        assert_eq!(call(get, &scope).unwrap(), saved);
        assert_eq!(call(save, &input).unwrap(), json!({"revision":2,"items":[]}));
        fs::remove_file(path).unwrap();
        assert!(call(get, &scope).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn memory_routes_save_edit_delete() {
        let root = fixture();
        let state = state_for(&root);
        let call = |route, args: Value| -> Value {
            serde_json::from_str(&dispatch_in(&root, &state, route, &args.to_string()).unwrap())
                .unwrap()
        };
        let mut body = json!({"project":"p","content":"test","pinned":false,"temporary":true});
        let saved = call("memory.save", body.clone());
        assert!(dispatch_in(&root, &state, "memory.save", &body.to_string()).is_err());
        let id = saved["items"][0]["id"].clone();
        body["id"] = id.clone();
        body["content"] = json!("edited");
        assert_eq!(call("memory.save", body)["items"][0]["content"], "edited");
        assert_eq!(call("memory.delete", json!({"id":id}))["items"], json!([]));
        fs::remove_dir_all(root).unwrap();
    }

    fn state_for(root: &Path) -> PathBuf {
        let dir = root.join("nsh-state");
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn submitted_pi_message_never_falls_back_to_the_active_backend() {
        let root = fixture();
        let state = state_for(&root);
        let mut body = json!({"backend":"pi", "message":"queued"});
        let send =
            |body: &Value| dispatch_in(&root, &state, "chat.send", &body.to_string()).unwrap_err();
        assert_eq!(send(&body), "未指定消息所属运行时");
        let abort = json!({"acpEngineId": u64::MAX});
        assert_eq!(
            dispatch_in(&root, &state, "chat.abort", &abort.to_string()).unwrap_err(),
            "原 ACP 会话已关闭，请重新打开"
        );
        body["runtimeId"] = json!(u64::MAX);
        assert_eq!(send(&body), format!("运行时 {} 已关闭", u64::MAX));
        // ACP 图片必须交给 acp::send 按握手能力判断，不能被路由层旧拦截拒绝。
        let acp_images = json!({"backend":"acp", "runtimeId":u64::MAX, "message":"看图",
            "images":[{"type":"image", "mimeType":"image/png", "data":"AAAA"}]});
        assert_eq!(send(&acp_images), "原 ACP 会话已关闭，请重新打开");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn paste_files_round_trip_only_generated_references() {
        let root = fixture();
        let state = state_for(&root);
        let id = "0123456789abcdef0123";
        let text = "日志\r\n😀\n@paste-aaaaaaaaaaaaaaaaaaaa.txt";
        let body = json!({ "id": id, "text": text }).to_string();
        let raw = dispatch_in(&root, &state, "paste.save", &body).unwrap();
        let name: String = serde_json::from_str(&raw).unwrap();
        assert_eq!(name, format!("paste-{id}.txt"));
        assert_eq!(
            fs::read_to_string(state.join("paste-files").join(&name)).unwrap(),
            text
        );
        assert!(dispatch_in(&root, &state, "paste.save", &body).is_err());
        assert!(crate::paste::save(&state, "../escape", text).is_err());
        let message = format!("前 @{name} @src/main.ts @{name} 后");
        assert_eq!(
            crate::paste::expand(&state, &message).unwrap(),
            Some(format!("前 {text} @src/main.ts {text} 后"))
        );
        assert_eq!(
            crate::paste::expand(&state, &format!("@{name}.bak @paste-../x.txt")).unwrap(),
            None
        );
        fs::remove_file(state.join("paste-files").join(name)).unwrap();
        let err = dispatch_in(
            &root,
            &state,
            "chat.send",
            &json!({"message": message}).to_string(),
        )
        .unwrap_err();
        assert!(err.contains("重新粘贴"));
        fs::remove_dir_all(root).unwrap();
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
        let state = state_for(&root);
        write_fixture(&root);
        let raw = dispatch_in(&root, &state, "projects.list", "{}").expect("projects.list");
        let value: Value = serde_json::from_str(&raw).unwrap();
        let projects = value["projects"].as_array().unwrap();
        let ids: Vec<&str> = projects.iter().map(|p| p["id"].as_str().unwrap()).collect();
        assert_eq!(ids, vec!["chat", "p1", "p2"]);
        assert_eq!(projects[0]["exists"], json!(true));
        assert_eq!(projects[0]["kind"], json!("chat"));
        assert_eq!(value["chatProjectId"], json!("chat"));
        assert_eq!(projects[1]["sessionCount"], json!(3));
        assert_eq!(projects[1]["activeSessionCount"], json!(2));
        assert_eq!(projects[2]["exists"], json!(false));
        assert_eq!(value["sessionTotal"], json!(3));
        assert_eq!(value["projects"][0]["origin"], json!("legacy"));
        let _ = fs::remove_dir_all(&root);
    }

    fn catalog_acp_fixture(root: &Path, state: &Path) {
        let project = root.join("project");
        let cwd = project.join("sub");
        fs::create_dir_all(&cwd).unwrap();
        fs::write(
            root.join("projects.json"),
            json!({"projects":[
                {"id":"p1", "locator":{"localPath":project}}
            ]})
            .to_string(),
        )
        .unwrap();
        let mut sessions = Vec::new();
        for (id, tool, native, dir) in [
            ("catalog-1", "original", "native-1", cwd.as_path()),
            ("no-archive", "original", "native-2", &cwd),
            ("no-tool", "missing", "native-3", &cwd),
            ("no-id", "original", "", &cwd),
            ("outside", "original", "native-4", state),
        ] {
            sessions.push(
                json!({"id":id, "projectId":"p1", "backend":"acp", "acpToolId":tool,
                "acpSessionId":native, "acpOrigin":{"cwd":dir}, "updatedAt":100}),
            );
        }
        fs::write(
            root.join("session-catalog.json"),
            json!({"sessions":sessions}).to_string(),
        )
        .unwrap();
        fs::create_dir_all(root.join("acp-sessions")).unwrap();
        fs::write(
            root.join("acp-sessions/old.json"),
            json!({"acpSessionId":"native-1",
            "messages":[{"role":"user", "text":"original message"}]})
            .to_string(),
        )
        .unwrap();
        let mut cfg = settings::SettingsFile::default();
        cfg.default_acp_tool_id = "different".into();
        cfg.acp_tools.push(
            serde_json::from_value(json!({"id":"original", "name":"Original", "enabled":true,
            "command":"node", "args":[root.join("mock.cjs")]}))
            .unwrap(),
        );
        settings::save(state, &cfg).unwrap();
    }

    #[test]
    fn catalog_acp_only_offers_bound_sessions_without_importing_them() {
        let root = fixture();
        let state = state_for(&root);
        catalog_acp_fixture(&root, &state);
        let raw = dispatch_in(&root, &state, "sessions.list", r#"{"projectId":"p1"}"#).unwrap();
        let page: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(page["total"], 5);
        for session in page["sessions"].as_array().unwrap() {
            let id = session["id"].as_str().unwrap();
            assert_eq!(
                session["acpResumable"],
                matches!(id, "catalog-1" | "no-archive"),
                "{id}"
            );
        }
        let catalog = shared_catalog::Catalog::load(&root, &state, |_| true).unwrap();
        assert!(
            catalog
                .sessions("p1", "")
                .unwrap()
                .iter()
                .all(|s| !s.acp_resumable)
        );
        assert!(acp::registry_sessions(&state).is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn catalog_acp_loads_and_prompts_original_session_without_fallback() {
        let root = fixture();
        let state = state_for(&root);
        catalog_acp_fixture(&root, &state);
        let archive = root.join("acp-sessions/old.json");
        let original = fs::read(&archive).unwrap();
        fs::write(root.join("mock.cjs"), r#"
const fs = require('node:fs');
const send = msg => console.log(JSON.stringify({jsonrpc:'2.0', ...msg}));
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const {id, method, params} = JSON.parse(line);
  if (method === 'initialize') return send({id, result:{protocolVersion:1, agentCapabilities:{loadSession:true}}});
  fs.appendFileSync('calls', JSON.stringify({method, params})+'\n');
  if (method === 'session/load' && !fs.existsSync('reject')) return send({id, result:{}});
  if (method === 'session/prompt') return send({id, result:{stopReason:'end_turn'}});
  send({id, error:{code:-1, message:'rejected'}});
});"#).unwrap();
        let body = r#"{"projectId":"p1","sessionId":"catalog-1","backend":"acp"}"#;
        let opened = dispatch_in(&root, &state, "chat.open", body).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&opened).unwrap()["state"]["sessionId"],
            "catalog-1"
        );
        acp::send(&json!({"message":"continue"})).unwrap();
        let start = std::time::Instant::now();
        while acp::state().unwrap()["state"]["streaming"] == true {
            assert!(start.elapsed().as_secs() < 5, "mock prompt timed out");
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        acp::close().unwrap();
        let sessions = collect_sessions(&root, &state, Some("p1"), Some(false)).unwrap();
        assert_eq!(sessions.len(), 5);
        let row = sessions.iter().find(|s| s.id == "catalog-1").unwrap();
        assert!(acp::archive_is_within_state(&state, &row.archive_path));
        let paths = search_paths(&sessions);
        assert_eq!(
            paths[&normalize_path_key(&archive.to_string_lossy())],
            paths[&normalize_path_key(&row.archive_path)]
        );
        assert!(row.acp_resumable);
        let saved: Value = serde_json::from_slice(&fs::read(&row.archive_path).unwrap()).unwrap();
        assert_eq!(saved["messages"][0]["text"], "original message");
        assert_eq!(saved["messages"][1]["text"], "continue");
        assert_eq!(
            projects_payload(&root, &state, &workspace::load(&state)).unwrap()["projects"][0]["sessionCount"],
            5
        );
        let project = root.join("project");
        dispatch_in(&root, &state, "chat.open", body).unwrap();
        acp::close().unwrap();
        fs::write(project.join("reject"), "").unwrap();
        let error = dispatch_in(&root, &state, "chat.open", body).unwrap_err();
        assert!(error.contains("rejected"), "{error}");
        let calls: Vec<Value> = fs::read_to_string(project.join("calls"))
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(
            calls
                .iter()
                .map(|c| c["method"].as_str().unwrap())
                .collect::<Vec<_>>(),
            [
                "session/load",
                "session/prompt",
                "session/load",
                "session/load"
            ]
        );
        assert_eq!(calls[0]["params"]["cwd"], json!(project.join("sub")));
        assert!(calls.iter().all(|c| c["params"]["sessionId"] == "native-1"));
        assert_eq!(fs::read(archive).unwrap(), original);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn sessions_filter_and_sort() {
        let root = fixture();
        let state = state_for(&root);
        write_fixture(&root);
        let raw = dispatch_in(&root, &state, "sessions.list", r#"{"projectId":"p1"}"#)
            .expect("sessions.list");
        let value: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(value["total"], json!(3));
        let sessions = value["sessions"].as_array().unwrap();
        assert_eq!(sessions[0]["id"], json!("s-new"));
        assert_eq!(sessions[0]["model"], json!("deepseek-v4-flash"));
        assert_eq!(sessions[0]["provider"], json!("deepseek"));

        let raw = dispatch_in(
            &root,
            &state,
            "sessions.list",
            r#"{"projectId":"p1","query":"重构"}"#,
        )
        .unwrap();
        let value: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(value["total"], json!(1));
        assert_eq!(value["sessions"][0]["id"], json!("s-new"));

        let raw = dispatch_in(
            &root,
            &state,
            "sessions.list",
            r#"{"projectId":"p1","query":"deepseek"}"#,
        )
        .unwrap();
        let value: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(value["total"], json!(1));

        let raw = dispatch_in(&root, &state, "sessions.list", r#"{"projectId":"p2"}"#).unwrap();
        let value: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(value["total"], json!(0));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn workspace_local_projects_groups_and_pins() {
        let root = fixture();
        let state = state_for(&root);
        write_fixture(&root);
        let local_dir = root.join("my-local-project");
        fs::create_dir_all(&local_dir).unwrap();
        let local_path = local_dir.to_string_lossy().to_string();

        let raw = dispatch_in(
            &root,
            &state,
            "projects.add",
            &json!({ "path": local_path }).to_string(),
        )
        .expect("projects.add");
        let added: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(added["added"], json!(true));
        let local_id = added["id"].as_str().unwrap().to_owned();

        // 重复添加同一目录返回已有项目
        let raw = dispatch_in(
            &root,
            &state,
            "projects.add",
            &json!({ "path": local_path }).to_string(),
        )
        .unwrap();
        let again: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(again["added"], json!(false));
        assert_eq!(again["id"], json!(local_id));

        let raw = dispatch_in(
            &root,
            &state,
            "projectGroups.create",
            &json!({ "name": "工作区", "projectIds": ["p1", local_id] }).to_string(),
        )
        .expect("create group");
        let created: Value = serde_json::from_str(&raw).unwrap();
        let group_id = created["id"].as_str().unwrap().to_owned();

        dispatch_in(
            &root,
            &state,
            "sessions.pin",
            &json!({ "sessionId": "s-new", "pinned": true }).to_string(),
        )
        .unwrap();

        let raw = dispatch_in(&root, &state, "projects.list", "{}").unwrap();
        let value: Value = serde_json::from_str(&raw).unwrap();
        let projects = value["projects"].as_array().unwrap();
        let local = projects
            .iter()
            .find(|p| p["id"] == json!(local_id))
            .unwrap();
        assert_eq!(local["origin"], json!("local"));
        assert_eq!(local["groupId"], json!(group_id));
        assert_eq!(local["exists"], json!(true));
        let groups = value["groups"].as_array().unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0]["name"], json!("工作区"));
        assert_eq!(groups[0]["projectIds"].as_array().unwrap().len(), 2);
        assert_eq!(value["pinnedSessions"], json!(["s-new"]));

        let raw = dispatch_in(
            &root,
            &state,
            "sessions.byIds",
            r#"{"ids":["s-new","s-old"]}"#,
        )
        .unwrap();
        let value: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(value["total"], json!(2));
        let pinned: Vec<&Value> = value["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|s| s["pinned"] == json!(true))
            .collect();
        assert_eq!(pinned.len(), 1);
        assert_eq!(pinned[0]["id"], json!("s-new"));

        dispatch_in(
            &root,
            &state,
            "projects.remove",
            &json!({ "id": local_id }).to_string(),
        )
        .unwrap();
        let raw = dispatch_in(&root, &state, "projects.list", "{}").unwrap();
        let value: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(value["projects"].as_array().unwrap().len(), 3);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn session_rename_archive_and_delete_overrides() {
        let root = fixture();
        let state = state_for(&root);
        write_fixture(&root);
        dispatch_in(
            &root,
            &state,
            "sessions.pin",
            r#"{"sessionId":"s-new","pinned":true}"#,
        )
        .unwrap();

        // 重命名只写工作区覆盖，列表与搜索立即反映新标题。
        let raw = dispatch_in(
            &root,
            &state,
            "sessions.rename",
            r#"{"sessionId":"s-new","title":"  新标题  "}"#,
        )
        .unwrap();
        let renamed: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(renamed["title"], json!("新标题"));
        let raw = dispatch_in(&root, &state, "sessions.list", r#"{"projectId":"p1"}"#).unwrap();
        let value: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(
            value["sessions"]
                .as_array()
                .unwrap()
                .iter()
                .find(|s| s["id"] == json!("s-new"))
                .unwrap()["title"],
            json!("新标题")
        );
        let raw = dispatch_in(
            &root,
            &state,
            "sessions.list",
            r#"{"projectId":"p1","query":"新标题"}"#,
        )
        .unwrap();
        let value: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(value["total"], json!(1));
        assert!(
            dispatch_in(
                &root,
                &state,
                "sessions.rename",
                r#"{"sessionId":"s-new","title":"   "}"#
            )
            .is_err()
        );

        // 归档：默认列表隐藏并自动取消固定，archived=true 可列出并恢复。
        dispatch_in(
            &root,
            &state,
            "sessions.archive",
            r#"{"sessionId":"s-new","archived":true}"#,
        )
        .unwrap();
        let raw = dispatch_in(&root, &state, "sessions.list", r#"{"projectId":"p1"}"#).unwrap();
        let value: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(value["total"], json!(2));
        assert!(
            !value["sessions"]
                .as_array()
                .unwrap()
                .iter()
                .any(|s| s["id"] == json!("s-new"))
        );
        let raw = dispatch_in(
            &root,
            &state,
            "sessions.list",
            r#"{"projectId":"p1","archived":true}"#,
        )
        .unwrap();
        let value: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(value["total"], json!(1));
        assert_eq!(value["sessions"][0]["title"], json!("新标题"));
        let raw = dispatch_in(&root, &state, "projects.list", "{}").unwrap();
        let value: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(value["pinnedSessions"], json!([]));
        dispatch_in(
            &root,
            &state,
            "sessions.archive",
            r#"{"sessionId":"s-new","archived":false}"#,
        )
        .unwrap();
        let raw = dispatch_in(&root, &state, "sessions.list", r#"{"projectId":"p1"}"#).unwrap();
        let value: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(value["total"], json!(3));

        // 删除墓碑：所有列表、固定、搜索结果隐藏，不物理删除旧数据文件。
        dispatch_in(
            &root,
            &state,
            "sessions.pin",
            r#"{"sessionId":"s-old","pinned":true}"#,
        )
        .unwrap();
        dispatch_in(&root, &state, "sessions.delete", r#"{"sessionId":"s-old"}"#).unwrap();
        let raw = dispatch_in(&root, &state, "sessions.list", r#"{"projectId":"p1"}"#).unwrap();
        let value: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(value["total"], json!(2));
        let raw = dispatch_in(
            &root,
            &state,
            "sessions.byIds",
            r#"{"ids":["s-old","s-new"]}"#,
        )
        .unwrap();
        let value: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(value["total"], json!(1));
        assert_eq!(value["sessions"][0]["id"], json!("s-new"));
        let raw = dispatch_in(&root, &state, "sessions.search", r#"{"query":"重构"}"#).unwrap();
        let value: Value = serde_json::from_str(&raw).unwrap();
        assert!(
            !value["results"]
                .as_array()
                .unwrap()
                .iter()
                .any(|s| s["id"] == json!("s-old"))
        );
        assert!(root.join("session-catalog.json").is_file());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn project_rename_and_pin_overrides_keep_legacy_file_readonly() {
        let root = fixture();
        let state = state_for(&root);
        write_fixture(&root);
        let before = fs::read_to_string(root.join("projects.json")).unwrap();

        // 旧版项目：重命名与取消固定只写 NSH 工作区覆盖，不改 projects.json。
        let raw = dispatch_in(
            &root,
            &state,
            "projects.rename",
            r#"{"id":"p1","name":"  Alpha 改版  "}"#,
        )
        .unwrap();
        let renamed: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(renamed["name"], json!("Alpha 改版"));
        assert!(
            dispatch_in(
                &root,
                &state,
                "projects.rename",
                r#"{"id":"p1","name":"   "}"#
            )
            .is_err()
        );
        assert!(
            dispatch_in(
                &root,
                &state,
                "projects.rename",
                r#"{"id":"missing","name":"x"}"#
            )
            .is_err()
        );

        dispatch_in(
            &root,
            &state,
            "projects.pin",
            r#"{"id":"p1","pinned":true}"#,
        )
        .unwrap();
        let raw = dispatch_in(&root, &state, "projects.list", "{}").unwrap();
        let value: Value = serde_json::from_str(&raw).unwrap();
        let projects = value["projects"].as_array().unwrap();
        let p1 = projects.iter().find(|p| p["id"] == json!("p1")).unwrap();
        assert_eq!(p1["name"], json!("Alpha 改版"));
        assert_eq!(p1["pinned"], json!(true));
        let p2 = projects.iter().find(|p| p["id"] == json!("p2")).unwrap();
        assert_eq!(p2["pinned"], json!(false));
        // 固定项目排在未固定项目之前。
        let first_unpinned = projects
            .iter()
            .position(|p| p["pinned"] == json!(false))
            .unwrap_or(projects.len());
        let last_pinned = projects
            .iter()
            .rposition(|p| p["pinned"] == json!(true))
            .unwrap_or(0);
        assert!(last_pinned < first_unpinned);

        // 旧版项目也能取消固定（覆盖 legacy pinned=true 的 Chat）。
        dispatch_in(
            &root,
            &state,
            "projects.pin",
            r#"{"id":"chat","pinned":false}"#,
        )
        .unwrap();
        let raw = dispatch_in(&root, &state, "projects.list", "{}").unwrap();
        let value: Value = serde_json::from_str(&raw).unwrap();
        let chat = value["projects"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["id"] == json!("chat"))
            .unwrap();
        assert_eq!(chat["pinned"], json!(false));

        // 本地项目：重命名直接写本地项目记录，固定状态生效。
        let local_dir = root.join("local-project");
        fs::create_dir_all(&local_dir).unwrap();
        let raw = dispatch_in(
            &root,
            &state,
            "projects.add",
            &json!({ "path": local_dir.to_string_lossy() }).to_string(),
        )
        .unwrap();
        let added: Value = serde_json::from_str(&raw).unwrap();
        let local_id = added["id"].as_str().unwrap().to_owned();
        dispatch_in(
            &root,
            &state,
            "projects.rename",
            &json!({ "id": local_id, "name": "本地改名" }).to_string(),
        )
        .unwrap();
        dispatch_in(
            &root,
            &state,
            "projects.pin",
            &json!({ "id": local_id, "pinned": true }).to_string(),
        )
        .unwrap();
        let raw = dispatch_in(&root, &state, "projects.list", "{}").unwrap();
        let value: Value = serde_json::from_str(&raw).unwrap();
        let local = value["projects"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["id"] == json!(local_id))
            .unwrap();
        assert_eq!(local["name"], json!("本地改名"));
        assert_eq!(local["pinned"], json!(true));

        assert_eq!(
            fs::read_to_string(root.join("projects.json")).unwrap(),
            before
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn settings_get_imports_legacy_acp_once_without_touching_the_source() {
        let root = fixture();
        let state = state_for(&root);
        let overlay = root.join("builtin-extensions");
        fs::create_dir(&overlay).unwrap();
        let legacy = overlay.join("pi-deck-todo.ts");
        fs::write(&legacy, "legacy todo").unwrap();
        let source = json!({
            "piRpcNoExtensions": true,
            "removedBuiltInExtensions": ["pi-deck-plan-mode.ts", "pi-deck-goal-mode.ts"],
            "disabledExtensions": [{"scope":"user", "source":"pi-deck-ask-question.ts"}],
            "extensions": [legacy],
            "acpEnabled": false,
            "acpTools": [
                {"id":"buddy", "name":"我的助手", "command":"npx", "args":["-y", "@tencent-ai/codebuddy-code@2", "--acp"], "env":{"LANG":"zh_CN"}},
                {"id":"bad", "command":""},
                {"id":"buddy", "name":"duplicate", "command":"ignored"},
                {"id":"off", "name":"Disabled", "command":"omp", "enabled":false, "bypassPermissions":true},
                {"id":"custom", "name":"Custom", "command":"my cli", "args":["a b"]}
            ],
            "acpToolConfigDefaults":{"buddy":{"permissionLevel":"read-only"}},
            "theme":"dark"
        }).to_string();
        fs::write(root.join("settings.json"), &source).unwrap();
        let get = || {
            serde_json::from_str::<Value>(
                &dispatch_in(&root, &state, "settings.get", "{}").unwrap(),
            )
            .unwrap()
        };
        let view = get();
        assert_eq!(view["settings"]["acpEnabled"], false);
        assert_ne!(view["settings"]["theme"], "dark");
        let saved: Value =
            serde_json::from_slice(&fs::read(settings::state_file(&state)).unwrap()).unwrap();
        for key in [
            "piRpcNoExtensions",
            "removedBuiltInExtensions",
            "disabledExtensions",
            "extensions",
        ] {
            assert!(
                saved.get(key).is_none(),
                "unexpected Electron setting: {key}"
            );
        }
        let tools = view["acp"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 3);
        assert_eq!(tools[0]["id"], "buddy");
        assert_eq!(tools[0]["presetId"], "codebuddy");
        assert_eq!(tools[0]["args"][1], "@tencent-ai/codebuddy-code@2");
        assert_eq!(tools[0]["env"]["LANG"], "zh_CN");
        assert_eq!(tools[0]["permissionLevel"], "read-only");
        assert_eq!(tools[0]["enabled"], true);
        assert_eq!(tools[1]["enabled"], false);
        assert_eq!(tools[1]["permissionLevel"], "bypass");
        assert_eq!(tools[2]["permissionLevel"], "ask");
        assert_eq!(tools[2]["args"], json!(["a b"]));
        settings::remove_tool(&state, "buddy").unwrap();
        assert_eq!(get()["settings"]["acpToolCount"], 2);
        assert_eq!(
            fs::read_to_string(root.join("settings.json")).unwrap(),
            source
        );
        assert_eq!(fs::read_to_string(legacy).unwrap(), "legacy todo");
        assert!(!state.join("builtin-extensions").exists());
        assert!(!state.join("built-in-extensions").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn full_workspace_operation_flow_is_consistent_and_legacy_readonly() {
        let root = fixture();
        let state = state_for(&root);
        write_fixture(&root);
        let projects_before = fs::read_to_string(root.join("projects.json")).unwrap();
        let catalog_before = fs::read_to_string(root.join("session-catalog.json")).unwrap();

        let call = |route: &str, body: Value| -> Value {
            let raw = dispatch_in(&root, &state, route, &body.to_string())
                .unwrap_or_else(|e| panic!("{route}: {e}"));
            serde_json::from_str(&raw).unwrap()
        };

        // 1. 添加本地目录：重复添加保持幂等；文件树与文本预览可用。
        let local_dir = root.join("flow-project");
        fs::create_dir_all(local_dir.join("src")).unwrap();
        fs::write(local_dir.join("src").join("main.txt"), "hello flow\n").unwrap();
        let added = call(
            "projects.add",
            json!({ "path": local_dir.to_string_lossy() }),
        );
        assert_eq!(added["added"], json!(true));
        let local_id = added["id"].as_str().unwrap().to_owned();
        let dup = call(
            "projects.add",
            json!({ "path": local_dir.to_string_lossy() }),
        );
        assert_eq!(dup["added"], json!(false));
        assert_eq!(dup["id"], json!(local_id));
        let tree = call("files.tree", json!({ "projectId": local_id, "path": "" }));
        assert!(
            tree["entries"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["name"] == json!("src") && e["isDir"] == json!(true))
        );
        let file = call(
            "files.read",
            json!({ "projectId": local_id, "path": "src/main.txt" }),
        );
        assert_eq!(file["binary"], json!(false));
        assert_eq!(file["content"], json!("hello flow\n"));

        let image_path = "src/图 片.png";
        fs::write(local_dir.join(image_path), b"\x89PNG\r\n\x1a\n").unwrap();
        let image = call(
            "images.readLocal",
            json!({ "projectId": local_id, "path": image_path }),
        );
        assert_eq!(
            image["dataUrl"],
            json!("data:image/png;base64,iVBORw0KGgo=")
        );
        assert_eq!(image["name"], json!("图 片.png"));
        fs::write(root.join("outside.png"), b"outside").unwrap();
        let escape = json!({ "projectId": local_id, "path": "../outside.png" });
        assert!(dispatch_in(&root, &state, "images.readLocal", &escape.to_string()).is_err());

        // 2. 分组、重命名、固定：旧数据保持不变，本地项目可成为分组固定成员。
        let group = call(
            "projectGroups.create",
            json!({ "name": "全流程", "projectIds": ["p1", local_id] }),
        );
        let group_id = group["id"].as_str().unwrap().to_owned();
        call(
            "projects.rename",
            json!({ "id": local_id, "name": "全流程本地项目" }),
        );
        call("projects.pin", json!({ "id": local_id, "pinned": true }));
        let listed = call("projects.list", json!({}));
        let projects = listed["projects"].as_array().unwrap();
        let local = projects
            .iter()
            .find(|p| p["id"] == json!(local_id))
            .unwrap();
        assert_eq!(local["name"], json!("全流程本地项目"));
        assert_eq!(local["pinned"], json!(true));
        assert_eq!(local["groupId"], json!(group_id));
        // 固定项目都排在未固定项目之前（旧版 Chat 也处于固定状态）。
        let local_index = projects
            .iter()
            .position(|p| p["id"] == json!(local_id))
            .unwrap();
        let first_unpinned = projects
            .iter()
            .position(|p| p["pinned"] == json!(false))
            .unwrap_or(projects.len());
        assert!(local_index < first_unpinned);

        // 3. 会话操作链：重命名 → 固定 → 归档隐藏并取消固定 → 恢复 → 删除墓碑。
        call(
            "sessions.rename",
            json!({ "sessionId": "s-new", "title": "全流程会话" }),
        );
        call(
            "sessions.pin",
            json!({ "sessionId": "s-new", "pinned": true }),
        );
        let active = call("sessions.list", json!({ "projectId": "p1" }));
        assert!(
            active["sessions"]
                .as_array()
                .unwrap()
                .iter()
                .any(|s| s["id"] == json!("s-new")
                    && s["title"] == json!("全流程会话")
                    && s["pinned"] == json!(true))
        );
        call(
            "sessions.archive",
            json!({ "sessionId": "s-new", "archived": true }),
        );
        let active = call("sessions.list", json!({ "projectId": "p1" }));
        assert!(
            !active["sessions"]
                .as_array()
                .unwrap()
                .iter()
                .any(|s| s["id"] == json!("s-new"))
        );
        let archived = call(
            "sessions.list",
            json!({ "projectId": "p1", "archived": true }),
        );
        assert_eq!(archived["total"], json!(1));
        assert_eq!(archived["sessions"][0]["title"], json!("全流程会话"));
        assert_eq!(
            listed_from(&root, &state, "projects.list")["pinnedSessions"],
            json!([])
        );
        call(
            "sessions.archive",
            json!({ "sessionId": "s-new", "archived": false }),
        );
        call("sessions.delete", json!({ "sessionId": "s-new" }));
        let active = call("sessions.list", json!({ "projectId": "p1" }));
        assert_eq!(active["total"], json!(2));
        assert!(
            !active["sessions"]
                .as_array()
                .unwrap()
                .iter()
                .any(|s| s["id"] == json!("s-new"))
        );
        let search = call("sessions.search", json!({ "query": "全流程会话" }));
        assert!(
            !search["results"]
                .as_array()
                .unwrap()
                .iter()
                .any(|s| s["id"] == json!("s-new"))
        );

        // 4. 设置更新与路径汇报：使用独立 NSH 设置文件，索引文件名与后端一致。
        call(
            "settings.update",
            json!({ "customPiSessionDir": "  D:\\pi\\extra  ", "kimiWorkShareRoot": "  D:\\kimi  ", "acpEnabled": false }),
        );
        let settings = call("settings.get", json!({}));
        assert_eq!(
            settings["settings"]["customPiSessionDir"],
            json!("D:\\pi\\extra")
        );
        assert_eq!(settings["settings"]["kimiWorkShareRoot"], json!("D:\\kimi"));
        assert_eq!(settings["settings"]["acpEnabled"], json!(false));
        assert_eq!(settings["settings"]["defaultBackend"], json!("pi"));
        assert!(
            settings["paths"]["indexFile"]
                .as_str()
                .unwrap()
                .ends_with("session-index.nsh.json")
        );
        assert!(state.join("nsh-settings.json").is_file());

        // 5. 移除本地项目与分组：最后旧版文件字节不变。
        call("projects.remove", json!({ "id": local_id }));
        call("projectGroups.delete", json!({ "id": group_id }));
        let after = call("projects.list", json!({}));
        assert!(
            !after["projects"]
                .as_array()
                .unwrap()
                .iter()
                .any(|p| p["id"] == json!(local_id))
        );
        assert!(after["groups"].as_array().unwrap().is_empty());
        assert_eq!(
            fs::read_to_string(root.join("projects.json")).unwrap(),
            projects_before
        );
        assert_eq!(
            fs::read_to_string(root.join("session-catalog.json")).unwrap(),
            catalog_before
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn tool_output_route_uses_only_catalog_paths() {
        let root = fixture();
        let state = state_for(&root);
        write_fixture(&root);
        let pi = root.join("session.jsonl");
        let call = json!({"type":"message","id":"a","message":{"role":"assistant",
            "content":[{"type":"toolCall","id":"t","name":"read"}]}});
        let result = json!({"type":"message","id":"r","parentId":"a",
            "message":{"role":"toolResult","toolCallId":"t","content":"pi text"}});
        fs::write(&pi, format!("{call}\n{result}")).unwrap();
        fs::create_dir_all(root.join("acp-sessions")).unwrap();
        let archive = root.join("acp-sessions/old.json");
        let data = json!({"acpSessionId":"native","messages":[
            {"role":"tool","meta":{"toolCallId":"t","fullText":"acp text"}}
        ]});
        fs::write(&archive, data.to_string()).unwrap();
        let catalog = json!({"sessions":[
            {"id":"saved","projectId":"p1","backend":"pi","status":"archived","filePath":pi},
            {"id":"old","projectId":"p1","backend":"acp","acpSessionId":"native"},
            {"id":"unsaved","projectId":"p1","backend":"acp","acpSessionId":"missing"}
        ]});
        fs::write(root.join("session-catalog.json"), catalog.to_string()).unwrap();
        let request = |session: &str, tool: &str| {
            let body = json!({"sessionId":session,"toolCallId":tool,
                "filePath":archive,"archivePath":pi});
            dispatch_in(&root, &state, "sessions.toolOutput", &body.to_string())
        };
        for (id, text) in [("saved", "pi text"), ("old", "acp text")] {
            let response: Value = serde_json::from_str(&request(id, "t").unwrap()).unwrap();
            assert_eq!(response, json!({"text":text}));
        }
        assert!(request("saved", " ").unwrap_err().contains("toolCallId"));
        assert!(request("unsaved", "t").unwrap_err().contains("归档"));
        assert!(request("unknown", "t").unwrap_err().contains("未找到会话"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn copies_pi_session_file_and_exports_html() {
        let root = fixture();
        let state = state_for(&root);
        let sessions_dir = root.join("sessions");
        fs::create_dir_all(&sessions_dir).unwrap();
        let source = sessions_dir.join("2026-01-01_origin.jsonl");
        let source_body = concat!(
            "{\"type\":\"session\",\"version\":3,\"id\":\"orig\",\"cwd\":\"C:\\\\work\"}\n",
            "{\"type\":\"message\",\"id\":\"e1\",\"parentId\":null,\"message\":{\"role\":\"user\",\"content\":\"原会话 <内容>\"}}\n",
            "{\"type\":\"message\",\"id\":\"e2\",\"parentId\":\"e1\",\"message\":{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"收到 & 继续\"}]}}\n",
        );
        fs::write(&source, source_body).unwrap();
        fs::write(
            root.join("projects.json"),
            json!({
                "schemaVersion": 2,
                "revision": 1,
                "projects": [{ "id": "p1", "name": "Alpha", "sortOrder": 1, "locator": { "kind": "local", "environment": "native", "localPath": root.to_string_lossy() } }]
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            root.join("session-catalog.json"),
            json!({
                "version": 1,
                "sessions": [{
                    "id": "orig",
                    "projectId": "p1",
                    "title": "原会话",
                    "source": "pi",
                    "backend": "pi",
                    "status": "active",
                    "updatedAt": 100.0,
                    "filePath": source.to_string_lossy(),
                    "model": { "provider": "deepseek", "modelId": "deepseek-v4" }
                }]
            })
            .to_string(),
        )
        .unwrap();

        let raw = dispatch_in(&root, &state, "sessions.copy", r#"{"sessionId":"orig"}"#).unwrap();
        let copied: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(copied["ok"], json!(true));
        assert_eq!(copied["projectId"], json!("p1"));
        assert_eq!(copied["title"], json!("原会话 副本"));
        let new_id = copied["sessionId"].as_str().unwrap().to_owned();
        assert_ne!(new_id, "orig");
        let dest = PathBuf::from(copied["filePath"].as_str().unwrap());
        assert!(dest.is_file());
        assert_ne!(dest, source);
        assert_eq!(
            fs::read_to_string(&source).unwrap(),
            source_body,
            "原会话文件必须保持不变"
        );
        let copied_body = fs::read_to_string(&dest).unwrap();
        let header: Value = serde_json::from_str(copied_body.lines().next().unwrap()).unwrap();
        assert_eq!(header["id"], json!(new_id));
        assert!(copied_body.contains("原会话 <内容>"));
        assert!(copied_body.contains("收到 & 继续"));

        // 标题覆盖写入工作区；文件内容可被历史读取（真实环境中文件位于 pi 会话目录，会被自动扫描）。
        let ws = workspace::load(&state);
        assert_eq!(
            ws.session_titles.get(&new_id).map(String::as_str),
            Some("原会话 副本")
        );
        let copied_history =
            history::read_session_history(dest.to_string_lossy().as_ref(), None, None).unwrap();
        assert_eq!(copied_history["items"].as_array().unwrap().len(), 2);
        assert_eq!(copied_history["items"][0]["text"], json!("原会话 <内容>"));

        let exported_raw = dispatch_in(
            &root,
            &state,
            "sessions.exportHtml",
            r#"{"sessionId":"orig"}"#,
        )
        .unwrap();
        let exported: Value = serde_json::from_str(&exported_raw).unwrap();
        assert_eq!(exported["ok"], json!(true));
        assert_eq!(exported["title"], json!("原会话"));
        assert_eq!(exported["count"], json!(2));
        let export_path = PathBuf::from(exported["path"].as_str().unwrap());
        assert!(export_path.is_file());
        assert!(export_path.starts_with(state.join("exports")));
        let html = fs::read_to_string(&export_path).unwrap();
        assert!(html.contains("<title>原会话</title>"));
        assert!(html.contains("原会话 &lt;内容&gt;"));
        assert!(html.contains("收到 &amp; 继续"));
        assert!(!html.contains("原会话 <内容>"));
        assert!(html.contains("Alpha · pi · deepseek-v4"));

        let md_raw = dispatch_in(
            &root,
            &state,
            "sessions.exportMarkdown",
            r#"{"sessionId":"orig"}"#,
        )
        .unwrap();
        let md_exported: Value = serde_json::from_str(&md_raw).unwrap();
        assert_eq!(md_exported["ok"], json!(true));
        assert_eq!(md_exported["format"], json!("markdown"));
        let md_path = PathBuf::from(md_exported["path"].as_str().unwrap());
        assert!(md_path.is_file());
        assert_eq!(md_path.extension().and_then(|s| s.to_str()), Some("md"));
        let md = fs::read_to_string(&md_path).unwrap();
        assert!(md.starts_with("# 原会话\n\n> Alpha · pi · deepseek-v4 · 由 PiDeck 导出"));
        assert!(md.contains("## You\n\n原会话 <内容>"));
        assert!(md.contains("## Assistant\n\n收到 & 继续"));

        let fork_raw = dispatch_in(
            &root,
            &state,
            "sessions.fork",
            r#"{"sessionId":"orig","messageId":"e2"}"#,
        )
        .unwrap();
        let forked: Value = serde_json::from_str(&fork_raw).unwrap();
        assert_eq!(forked["ok"], json!(true));
        assert_eq!(forked["forkedFrom"], json!("e2"));
        assert_eq!(forked["title"], json!("原会话 · 分叉"));
        let fork_id = forked["sessionId"].as_str().unwrap().to_owned();
        let fork_path = PathBuf::from(forked["filePath"].as_str().unwrap());
        assert!(fork_path.is_file());
        assert_eq!(
            fs::read_to_string(&source).unwrap(),
            source_body,
            "分叉不能修改原会话"
        );
        let fork_header: Value = serde_json::from_str(
            fs::read_to_string(&fork_path)
                .unwrap()
                .lines()
                .next()
                .unwrap(),
        )
        .unwrap();
        assert_eq!(fork_header["id"], json!(fork_id));
        assert_eq!(
            workspace::load(&state)
                .session_titles
                .get(&fork_id)
                .map(String::as_str),
            Some("原会话 · 分叉")
        );
        let fork_lines: Vec<String> = fs::read_to_string(&fork_path)
            .unwrap()
            .lines()
            .map(str::to_owned)
            .collect();
        assert_eq!(fork_lines.len(), 3, "分叉文件应为会话头 + 目标消息及其祖先");
        assert!(fork_lines[1].contains("\"id\":\"e1\""));
        assert!(fork_lines[2].contains("\"id\":\"e2\""));
        let missing_msg = dispatch_in(
            &root,
            &state,
            "sessions.fork",
            r#"{"sessionId":"orig","messageId":"missing"}"#,
        )
        .unwrap_err();
        assert!(missing_msg.contains("未找到要分叉的消息记录"));

        // 非 pi 会话不复制；不存在的会话明确报错。
        let missing =
            dispatch_in(&root, &state, "sessions.copy", r#"{"sessionId":"missing"}"#).unwrap_err();
        assert!(missing.contains("未找到会话"));
        fs::write(root.join("session-catalog.json"), json!({ "sessions": [{ "id": "dsh", "projectId": "p1", "title": "DSH", "source": "dsh", "backend": "dsh" }] }).to_string()).unwrap();
        let rejected =
            dispatch_in(&root, &state, "sessions.copy", r#"{"sessionId":"dsh"}"#).unwrap_err();
        assert!(rejected.contains("仅支持复制本地 pi 会话文件"));
        let _ = fs::remove_dir_all(&root);
    }

    fn listed_from(root: &Path, state: &Path, route: &str) -> Value {
        let raw = dispatch_in(root, state, route, "{}").unwrap();
        serde_json::from_str(&raw).unwrap()
    }

    #[test]
    fn scanned_session_prefers_session_info_name_over_first_user_message() {
        let root = fixture();
        let file = root.join("session.jsonl");
        let content = [
            r#"{"type":"session","id":"sess-info-1"}"#,
            r#"{"type":"message","message":{"role":"user","content":"原始首条提问"}}"#,
            r#"{"type":"session_info","name":"总结后的标题"}"#,
        ]
        .join("\n");
        fs::write(&file, content).unwrap();
        let view = read_scanned_session(&file, "p1").expect("should scan session");
        assert_eq!(view.id, "sess-info-1");
        assert_eq!(view.title, "总结后的标题");

        let fallback_file = root.join("fallback.jsonl");
        let fallback = [
            r#"{"type":"session","id":"sess-info-2"}"#,
            r#"{"type":"message","message":{"role":"user","content":"仅首条提问"}}"#,
        ]
        .join("\n");
        fs::write(&fallback_file, fallback).unwrap();
        let fallback_view =
            read_scanned_session(&fallback_file, "p1").expect("should scan fallback");
        assert_eq!(fallback_view.title, "仅首条提问");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn scanned_session_reads_late_name_and_repairs_only_matching_catalog_placeholders() {
        let root = fixture();
        let state = state_for(&root);
        write_fixture(&root);
        let file = root.join("large.jsonl");
        let content = [
            json!({"type":"session","id":"late"}).to_string(),
            json!({"type":"message","message":{"role":"user","content":"起初的问题"}}).to_string(),
            json!({"type":"session_info","name":"旧名称"}).to_string(),
            json!({"type":"message","message":{"role":"toolResult","content":"x".repeat(300_000)}})
                .to_string(),
            json!({"type":"session_info","name":"最终标题"}).to_string(),
            json!({"type":"session_info","name":"新会话"}).to_string(),
            r#"{"type":"session_info","name":"未写完"#.to_owned(),
        ]
        .join("\n");
        fs::write(&file, &content).unwrap();
        assert_eq!(read_scanned_session(&file, "p2").unwrap().title, "最终标题");
        let catalog = root.join("session-catalog.json");
        let listed_title = |id: &str, title: &str| {
            fs::write(
                &catalog,
                json!({"version":1,"sessions":[{
                    "id":id, "projectId":"p2", "filePath":file, "title":title, "source":"pi"
                }]})
                .to_string(),
            )
            .unwrap();
            collect_sessions(&root, &state, Some("p2"), Some(false)).unwrap()[0]
                .title
                .clone()
        };
        assert_eq!(listed_title("late", "未命名会话"), "最终标题");
        assert_eq!(listed_title("different", "新会话"), "新会话");
        assert_eq!(listed_title("late", "目录自定义"), "目录自定义");
        assert_eq!(fs::read_to_string(file).unwrap(), content);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn unknown_route_is_an_error() {
        let root = fixture();
        let state = state_for(&root);
        let err = dispatch_in(&root, &state, "nope", "{}").unwrap_err();
        assert!(err.contains("未知 route"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn persists_and_clears_session_goals() {
        let root = fixture();
        let state = state_for(&root);
        let call = |route: &str, body: Value| -> Value {
            let raw = dispatch_in(&root, &state, route, &body.to_string()).expect(route);
            serde_json::from_str(&raw).unwrap()
        };

        let empty = call("sessions.goals", json!({}));
        assert_eq!(empty["goals"].as_object().unwrap().len(), 0);

        call(
            "sessions.goalSet",
            json!({
                "sessionId": "s-goal",
                "goal": {
                    "id": "goal-1",
                    "goal": "把所有测试修绿",
                    "status": "active",
                    "turns": 2,
                    "maxTurns": 12
                }
            }),
        );
        let loaded = call("sessions.goals", json!({}));
        assert_eq!(loaded["goals"]["s-goal"]["goal"], json!("把所有测试修绿"));
        assert_eq!(loaded["goals"]["s-goal"]["turns"], json!(2));

        // 空目标文本应被拒绝
        let err = dispatch_in(
            &root,
            &state,
            "sessions.goalSet",
            &json!({ "sessionId": "s-goal", "goal": { "goal": "   " } }).to_string(),
        )
        .unwrap_err();
        assert!(err.contains("不能为空"));

        // 删除目标
        call("sessions.goalDelete", json!({ "sessionId": "s-goal" }));
        let after_delete = call("sessions.goals", json!({}));
        assert!(after_delete["goals"].get("s-goal").is_none());

        // 删除会话时自动清理关联目标
        call(
            "sessions.goalSet",
            json!({
                "sessionId": "s-gone",
                "goal": { "id": "goal-2", "goal": "清理验证", "status": "paused", "turns": 1, "maxTurns": 10 }
            }),
        );
        call("sessions.delete", json!({ "sessionId": "s-gone" }));
        let after_session_del = call("sessions.goals", json!({}));
        assert!(after_session_del["goals"].get("s-gone").is_none());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn pi_runtime_settings_and_detect_route_roundtrip() {
        let root = fixture();
        let state = state_for(&root);
        let call = |route: &str, body: Value| -> Value {
            let raw = dispatch_in(&root, &state, route, &body.to_string()).expect(route);
            serde_json::from_str(&raw).unwrap()
        };

        // 1. 通过 settings.update 保存自定义 pi 路径配置，settings.get 能读回
        let updated = call(
            "settings.update",
            json!({
                "piRuntimeMode": "native",
                "piExecutablePath": "  Z:\\missing\\custom-pi.exe  ",
                "piWslDistro": "  Ubuntu-24.04  ",
                "piWslExecutablePath": "  /usr/local/bin/pi  "
            }),
        );
        assert_eq!(updated["settings"]["piRuntimeMode"], json!("native"));
        assert_eq!(
            updated["settings"]["piExecutablePath"],
            json!("Z:\\missing\\custom-pi.exe")
        );
        assert_eq!(updated["settings"]["piWslDistro"], json!("Ubuntu-24.04"));
        assert_eq!(
            updated["settings"]["piWslExecutablePath"],
            json!("/usr/local/bin/pi")
        );

        let fetched = call("settings.get", json!({}));
        assert_eq!(fetched["settings"]["piRuntimeMode"], json!("native"));
        assert_eq!(
            fetched["settings"]["piExecutablePath"],
            json!("Z:\\missing\\custom-pi.exe")
        );

        // 2. pi.detect 使用已保存配置并返回结构化校验错误，不抛异常
        let detected = call("pi.detect", json!({ "scanCandidates": false }));
        assert_eq!(detected["available"], json!(false));
        assert_eq!(detected["mode"], json!("native"));
        assert!(
            detected["error"]
                .as_str()
                .is_some_and(|e| e.contains("不存在"))
        );

        // 3. pi.detect 也支持草稿覆盖校验且不污染已保存配置
        let draft_err = call(
            "pi.detect",
            json!({
                "piRuntimeMode": "native",
                "piExecutablePath": "",
                "piNodePath": "",
                "piCliPath": "",
                "scanCandidates": false
            }),
        );
        assert_eq!(draft_err["available"], json!(false));
        assert!(
            draft_err["error"]
                .as_str()
                .is_some_and(|e| e.contains("请填写"))
        );
        let still_saved = call("settings.get", json!({}));
        assert_eq!(
            still_saved["settings"]["piExecutablePath"],
            json!("Z:\\missing\\custom-pi.exe")
        );

        let _ = fs::remove_dir_all(&root);
    }

    /// 开发 smoke：直接读本机 Electron 版留下的真实数据目录，验证模型兼容。
    #[test]
    #[ignore = "读取本机真实 PiDeck 用户数据目录，仅用于开发 smoke"]
    fn reads_real_pideck_data() {
        let (root, source) = data_root();
        let state_dir = nsh_state_dir();
        let projects_raw =
            dispatch_in(&root, &state_dir, "projects.list", "{}").expect("projects.list");
        let projects: Value = serde_json::from_str(&projects_raw).unwrap();
        let first_id = projects["projects"]
            .as_array()
            .and_then(|list| list.first())
            .and_then(|p| p["id"].as_str())
            .expect("真实数据目录里至少应有一个项目")
            .to_owned();
        let sessions_raw = dispatch_in(
            &root,
            &state_dir,
            "sessions.list",
            &json!({ "projectId": first_id }).to_string(),
        )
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

    #[test]
    fn app_info_and_open_dir_whitelist() {
        let root = fixture();
        let state = state_for(&root);
        let install = root.join("install");
        let pi_dir = root.join("pi-agent");

        let info_raw = dispatch_in(&root, &state, "app.info", "{}").expect("app.info");
        let info: Value = serde_json::from_str(&info_raw).unwrap();
        assert!(!info["installDir"].as_str().unwrap_or_default().is_empty());
        assert!(!info["piAgentDir"].as_str().unwrap_or_default().is_empty());

        assert_eq!(
            resolve_app_dir("data", &root, &state, &install, &pi_dir).unwrap(),
            (state.clone(), true)
        );
        assert_eq!(
            resolve_app_dir("install", &root, &state, &install, &pi_dir).unwrap(),
            (install.clone(), false)
        );
        assert_eq!(
            resolve_app_dir("legacyData", &root, &state, &install, &pi_dir).unwrap(),
            (root.clone(), false)
        );
        assert_eq!(
            resolve_app_dir("piAgent", &root, &state, &install, &pi_dir).unwrap(),
            (pi_dir.clone(), false)
        );
        let err = dispatch_in(&root, &state, "app.openDir", r#"{"kind":"../etc"}"#).unwrap_err();
        assert!(err.contains("不支持的目录类型"));

        let missing_legacy = root.join("missing-legacy");
        let missing_err = dispatch_in(
            &missing_legacy,
            &state,
            "app.openDir",
            r#"{"kind":"legacyData"}"#,
        )
        .unwrap_err();
        assert!(missing_err.contains("目标目录不存在"));
        assert!(!missing_legacy.exists());

        let _ = fs::remove_dir_all(&root);
    }
}
