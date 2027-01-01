use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

const WORKSPACE_FILE: &str = "nsh-workspace.json";
static WRITE_LOCK: Mutex<()> = Mutex::new(());
static ID_COUNTER: AtomicU64 = AtomicU64::new(0);

/// 未来多桌面链接时，每个工作区数据都带设备标识；当前只有本机。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDevice {
    pub id: String,
    pub name: String,
    pub kind: String,
}

impl Default for WorkspaceDevice {
    fn default() -> Self {
        let name = std::env::var("COMPUTERNAME")
            .or_else(|_| std::env::var("HOSTNAME"))
            .ok()
            .filter(|value| !value.trim().is_empty())
            .unwrap_or_else(|| "本机".to_owned());
        Self {
            id: "local".to_owned(),
            name,
            kind: "local".to_owned(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalProject {
    pub id: String,
    pub name: String,
    pub path: String,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub sort_order: i64,
    #[serde(default)]
    pub added_at: f64,
    #[serde(default)]
    pub last_opened_at: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectGroup {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub project_ids: Vec<String>,
    #[serde(default)]
    pub collapsed: bool,
    #[serde(default)]
    pub sort_order: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFile {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub device: WorkspaceDevice,
    #[serde(default)]
    pub local_projects: Vec<LocalProject>,
    #[serde(default)]
    pub project_groups: Vec<ProjectGroup>,
    #[serde(default)]
    pub pinned_sessions: Vec<String>,
    /// 会话标题覆盖（仅 NSH 本地生效，不修改旧版 PiDeck 会话文件）。
    #[serde(default)]
    pub session_titles: HashMap<String, String>,
    /// 已归档会话 id（默认从会话列表隐藏，可在已归档中恢复）。
    #[serde(default)]
    pub archived_sessions: Vec<String>,
    /// 已删除会话墓碑（软删除，不物理删除旧版或导入的会话文件）。
    #[serde(default)]
    pub deleted_sessions: Vec<String>,
    /// 从侧栏隐藏的旧版 PiDeck 项目 id（不修改旧 projects.json）。
    #[serde(default)]
    pub hidden_project_ids: Vec<String>,
    /// 项目显示名称覆盖（旧版 PiDeck 项目不改 projects.json，本地目录会直接更新）。
    #[serde(default)]
    pub project_names: HashMap<String, String>,
    /// 项目固定状态覆盖（任意项目都写在 NSH 工作区）。
    #[serde(default)]
    pub project_pins: HashMap<String, bool>,
    /// 上次选中的项目 id（用于重启后恢复侧边栏定位）。
    #[serde(default)]
    pub last_selected_project_id: Option<String>,
    /// 侧边栏上次展开的项目 id 列表。
    #[serde(default)]
    pub expanded_project_ids: Vec<String>,
    /// 会话级目标模式状态（仅 NSH 本地工作区持久化，不触碰 pi 会话 JSONL）。
    #[serde(default)]
    pub session_goals: HashMap<String, serde_json::Value>,
}

fn default_version() -> u32 {
    1
}

impl Default for WorkspaceFile {
    fn default() -> Self {
        Self {
            version: default_version(),
            device: WorkspaceDevice::default(),
            local_projects: Vec::new(),
            project_groups: Vec::new(),
            pinned_sessions: Vec::new(),
            session_titles: HashMap::new(),
            archived_sessions: Vec::new(),
            deleted_sessions: Vec::new(),
            hidden_project_ids: Vec::new(),
            project_names: HashMap::new(),
            project_pins: HashMap::new(),
            last_selected_project_id: None,
            expanded_project_ids: Vec::new(),
            session_goals: HashMap::new(),
        }
    }
}

pub fn now_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}

fn new_id(prefix: &str) -> String {
    let millis = now_ms() as u64;
    let seq = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}-{millis:x}-{seq:x}")
}

pub fn state_file(state_dir: &Path) -> PathBuf {
    state_dir.join(WORKSPACE_FILE)
}

pub fn load(state_dir: &Path) -> WorkspaceFile {
    let path = state_file(state_dir);
    let Ok(bytes) = std::fs::read(&path) else {
        return WorkspaceFile::default();
    };
    serde_json::from_slice::<WorkspaceFile>(&bytes).unwrap_or_default()
}

pub fn save(state_dir: &Path, workspace: &WorkspaceFile) -> Result<(), String> {
    std::fs::create_dir_all(state_dir).map_err(|e| format!("创建工作区状态目录失败: {e}"))?;
    let path = state_file(state_dir);
    let tmp = state_dir.join(format!("{WORKSPACE_FILE}.tmp"));
    let bytes =
        serde_json::to_vec_pretty(workspace).map_err(|e| format!("序列化工作区失败: {e}"))?;
    std::fs::write(&tmp, bytes).map_err(|e| format!("写入工作区失败: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("替换工作区文件失败: {e}"))?;
    Ok(())
}

pub fn normalize_path_key(path: &str) -> String {
    path.replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

fn clean_dir_path(path: &str) -> String {
    let trimmed = path.trim().trim_matches('"');
    let candidate = Path::new(trimmed);
    match std::fs::canonicalize(candidate) {
        Ok(resolved) => {
            let raw = resolved.to_string_lossy().to_string();
            raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_owned()
        }
        Err(_) => trimmed.trim_end_matches(['\\', '/']).to_owned(),
    }
}

fn default_project_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.trim().is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| path.to_owned())
}

/// 添加一个本地目录为项目；路径必须存在且是目录。重复路径返回已有项目（added=false）。
pub fn add_project(
    state_dir: &Path,
    raw_path: &str,
    raw_name: Option<&str>,
) -> Result<(bool, String), String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let trimmed = raw_path.trim().trim_matches('"');
    if trimmed.is_empty() {
        return Err("项目目录路径不能为空".to_owned());
    }
    let path = clean_dir_path(trimmed);
    let candidate = Path::new(&path);
    if !candidate.is_dir() {
        return Err(format!("目录不存在或不是文件夹：{raw_path}"));
    }
    let path_key = normalize_path_key(&path);
    let mut workspace = load(state_dir);
    if let Some(existing) = workspace
        .local_projects
        .iter()
        .find(|project| normalize_path_key(&project.path) == path_key)
    {
        return Ok((false, existing.id.clone()));
    }
    let next_order = workspace
        .local_projects
        .iter()
        .map(|project| project.sort_order)
        .max()
        .unwrap_or(0)
        + 1;
    let name = raw_name
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| default_project_name(&path));
    let id = new_id("nsh-project");
    workspace.local_projects.push(LocalProject {
        id: id.clone(),
        name,
        path,
        pinned: false,
        sort_order: next_order,
        added_at: now_ms(),
        last_opened_at: None,
    });
    save(state_dir, &workspace)?;
    Ok((true, id))
}

/// 移除本地项目；旧版项目走 hide_project（不修改旧数据）。
pub fn remove_local_project(state_dir: &Path, project_id: &str) -> Result<bool, String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut workspace = load(state_dir);
    let before = workspace.local_projects.len();
    workspace
        .local_projects
        .retain(|project| project.id != project_id);
    let removed = workspace.local_projects.len() != before;
    if removed {
        for group in &mut workspace.project_groups {
            group.project_ids.retain(|id| id != project_id);
        }
        save(state_dir, &workspace)?;
    }
    Ok(removed)
}

pub fn hide_project(state_dir: &Path, project_id: &str) -> Result<(), String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut workspace = load(state_dir);
    if !workspace
        .hidden_project_ids
        .iter()
        .any(|id| id == project_id)
    {
        workspace.hidden_project_ids.push(project_id.to_owned());
    }
    for group in &mut workspace.project_groups {
        group.project_ids.retain(|id| id != project_id);
    }
    save(state_dir, &workspace)
}

pub fn unhide_project(state_dir: &Path, project_id: &str) -> Result<(), String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut workspace = load(state_dir);
    workspace.hidden_project_ids.retain(|id| id != project_id);
    save(state_dir, &workspace)
}

pub fn create_group(
    state_dir: &Path,
    name: &str,
    project_ids: &[String],
) -> Result<String, String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let name = name.trim();
    if name.is_empty() {
        return Err("分组名称不能为空".to_owned());
    }
    let mut workspace = load(state_dir);
    let id = new_id("grp");
    let next_order = workspace
        .project_groups
        .iter()
        .map(|group| group.sort_order)
        .max()
        .unwrap_or(0)
        + 1;
    let clean: Vec<String> = project_ids
        .iter()
        .map(|id| id.trim().to_owned())
        .filter(|id| !id.is_empty())
        .collect();
    for group in &mut workspace.project_groups {
        group.project_ids.retain(|id| !clean.contains(id));
    }
    workspace.project_groups.push(ProjectGroup {
        id: id.clone(),
        name: name.to_owned(),
        project_ids: clean,
        collapsed: false,
        sort_order: next_order,
    });
    save(state_dir, &workspace)?;
    Ok(id)
}

pub fn update_group(
    state_dir: &Path,
    group_id: &str,
    name: Option<&str>,
    project_ids: Option<&[String]>,
    collapsed: Option<bool>,
) -> Result<(), String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut workspace = load(state_dir);
    let Some(index) = workspace
        .project_groups
        .iter()
        .position(|group| group.id == group_id)
    else {
        return Err(format!("未知项目分组：{group_id}"));
    };
    if let Some(name) = name {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err("分组名称不能为空".to_owned());
        }
        workspace.project_groups[index].name = trimmed.to_owned();
    }
    if let Some(project_ids) = project_ids {
        let clean: Vec<String> = project_ids
            .iter()
            .map(|id| id.trim().to_owned())
            .filter(|id| !id.is_empty())
            .collect();
        for (other_index, group) in workspace.project_groups.iter_mut().enumerate() {
            if other_index != index {
                group.project_ids.retain(|id| !clean.contains(id));
            }
        }
        workspace.project_groups[index].project_ids = clean;
    }
    if let Some(collapsed) = collapsed {
        workspace.project_groups[index].collapsed = collapsed;
    }
    save(state_dir, &workspace)
}

pub fn delete_group(state_dir: &Path, group_id: &str) -> Result<(), String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut workspace = load(state_dir);
    workspace
        .project_groups
        .retain(|group| group.id != group_id);
    save(state_dir, &workspace)
}

pub fn set_session_pinned(state_dir: &Path, session_id: &str, pinned: bool) -> Result<(), String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let session_id = session_id.trim();
    if session_id.is_empty() {
        return Err("会话 id 不能为空".to_owned());
    }
    let mut workspace = load(state_dir);
    workspace.pinned_sessions.retain(|id| id != session_id);
    if pinned {
        workspace.archived_sessions.retain(|id| id != session_id);
        workspace.pinned_sessions.push(session_id.to_owned());
    }
    save(state_dir, &workspace)
}

fn validate_session_id(session_id: &str) -> Result<String, String> {
    let session_id = session_id.trim();
    if session_id.is_empty() {
        return Err("会话 id 不能为空".to_owned());
    }
    Ok(session_id.to_owned())
}

/// 重命名会话：写入 NSH 工作区的标题覆盖，不改旧版 PiDeck 会话文件。
pub fn rename_session(state_dir: &Path, session_id: &str, title: &str) -> Result<String, String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let session_id = validate_session_id(session_id)?;
    let title = title.trim();
    if title.is_empty() {
        return Err("会话标题不能为空".to_owned());
    }
    if title.chars().count() > 200 {
        return Err("会话标题过长（最多 200 个字符）".to_owned());
    }
    let mut workspace = load(state_dir);
    if workspace
        .deleted_sessions
        .iter()
        .any(|id| id == &session_id)
    {
        return Err("该会话已被删除".to_owned());
    }
    workspace
        .session_titles
        .insert(session_id, title.to_owned());
    save(state_dir, &workspace)?;
    Ok(title.to_owned())
}

/// 归档 / 取消归档会话；归档时自动取消固定。
pub fn set_session_archived(
    state_dir: &Path,
    session_id: &str,
    archived: bool,
) -> Result<(), String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let session_id = validate_session_id(session_id)?;
    let mut workspace = load(state_dir);
    if workspace
        .deleted_sessions
        .iter()
        .any(|id| id == &session_id)
    {
        return Err("该会话已被删除".to_owned());
    }
    workspace.archived_sessions.retain(|id| id != &session_id);
    if archived {
        workspace.archived_sessions.push(session_id.clone());
        workspace.pinned_sessions.retain(|id| id != &session_id);
    }
    save(state_dir, &workspace)
}

/// 软删除会话：只写入墓碑，不物理删除旧版 PiDeck 会话文件或 NSH 副本。
pub fn delete_session(state_dir: &Path, session_id: &str) -> Result<(), String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let session_id = validate_session_id(session_id)?;
    let mut workspace = load(state_dir);
    if !workspace
        .deleted_sessions
        .iter()
        .any(|id| id == &session_id)
    {
        workspace.deleted_sessions.push(session_id.clone());
    }
    workspace.pinned_sessions.retain(|id| id != &session_id);
    workspace.archived_sessions.retain(|id| id != &session_id);
    workspace.session_titles.remove(&session_id);
    workspace.session_goals.remove(&session_id);
    save(state_dir, &workspace)
}

/// 重命名项目：本地目录直接更新名称，旧版 PiDeck 项目只写 NSH 名称覆盖。
pub fn rename_project(state_dir: &Path, project_id: &str, name: &str) -> Result<String, String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Err("项目 id 不能为空".to_owned());
    }
    let name = name.trim();
    if name.is_empty() {
        return Err("项目名称不能为空".to_owned());
    }
    if name.chars().count() > 100 {
        return Err("项目名称过长（最多 100 个字符）".to_owned());
    }
    let mut workspace = load(state_dir);
    if let Some(local) = workspace
        .local_projects
        .iter_mut()
        .find(|project| project.id == project_id)
    {
        local.name = name.to_owned();
        workspace.project_names.remove(project_id);
    } else {
        workspace
            .project_names
            .insert(project_id.to_owned(), name.to_owned());
    }
    save(state_dir, &workspace)?;
    Ok(name.to_owned())
}

/// 固定 / 取消固定项目；固定后项目列表会把它排到前面。
pub fn set_project_pinned(
    state_dir: &Path,
    project_id: &str,
    pinned: bool,
) -> Result<bool, String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let project_id = project_id.trim();
    if project_id.is_empty() {
        return Ok(false);
    }
    let mut workspace = load(state_dir);
    workspace.project_pins.insert(project_id.to_owned(), pinned);
    if let Some(project) = workspace
        .local_projects
        .iter_mut()
        .find(|project| project.id == project_id)
    {
        project.pinned = pinned;
    }
    save(state_dir, &workspace)?;
    Ok(true)
}

/// 持久化侧边栏记忆（上次选中的项目与展开的项目列表）。
pub fn set_sidebar_state(
    state_dir: &Path,
    selected_project_id: Option<Option<&str>>,
    expanded_project_ids: Option<&[String]>,
) -> Result<(), String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut workspace = load(state_dir);
    let mut changed = false;
    if let Some(selected) = selected_project_id {
        let next = selected
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(str::to_owned);
        if workspace.last_selected_project_id != next {
            workspace.last_selected_project_id = next;
            changed = true;
        }
    }
    if let Some(expanded) = expanded_project_ids {
        let mut deduped: Vec<String> = Vec::new();
        for id in expanded {
            let trimmed = id.trim();
            if !trimmed.is_empty() && !deduped.iter().any(|existing| existing == trimmed) {
                deduped.push(trimmed.to_owned());
            }
        }
        if workspace.expanded_project_ids != deduped {
            workspace.expanded_project_ids = deduped;
            changed = true;
        }
    }
    if changed {
        save(state_dir, &workspace)?;
    }
    Ok(())
}

const MAX_GOAL_PAYLOAD_BYTES: usize = 32 * 1024;

/// 读取全部已持久化的会话目标状态。
pub fn list_session_goals(state_dir: &Path) -> HashMap<String, serde_json::Value> {
    load(state_dir).session_goals
}

/// 写入或更新某条会话的目标状态（仅保存在 NSH 工作区，不改写 pi 会话 JSONL）。
pub fn set_session_goal(
    state_dir: &Path,
    session_id: &str,
    goal: serde_json::Value,
) -> Result<(), String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let session_id = validate_session_id(session_id)?;
    let goal_text = goal
        .get("goal")
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .unwrap_or_default();
    if goal_text.is_empty() {
        return Err("目标内容不能为空".to_owned());
    }
    let serialized = serde_json::to_vec(&goal).map_err(|e| format!("序列化目标状态失败: {e}"))?;
    if serialized.len() > MAX_GOAL_PAYLOAD_BYTES {
        return Err("目标状态数据过大，无法保存".to_owned());
    }
    let mut workspace = load(state_dir);
    if workspace
        .deleted_sessions
        .iter()
        .any(|id| id == &session_id)
    {
        return Err("该会话已被删除".to_owned());
    }
    workspace.session_goals.insert(session_id, goal);
    save(state_dir, &workspace)
}

/// 清除某条会话的目标状态。
pub fn delete_session_goal(state_dir: &Path, session_id: &str) -> Result<(), String> {
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let session_id = validate_session_id(session_id)?;
    let mut workspace = load(state_dir);
    if workspace.session_goals.remove(&session_id).is_some() {
        save(state_dir, &workspace)?;
    }
    Ok(())
}

#[cfg(test)]
mod goal_tests {
    use super::*;
    use serde_json::json;

    fn temp_state_dir(tag: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("pideck-ws-goal-{}-{}", tag, std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp state dir");
        dir
    }

    #[test]
    fn session_goal_crud_and_delete_session_cleanup() {
        let dir = temp_state_dir("crud");

        // 空目标应被拒绝
        assert!(set_session_goal(&dir, "s-1", json!({ "goal": "   " })).is_err());

        // 写入并读回
        let payload = json!({
            "id": "g-1",
            "goal": "补齐目标模式持久化测试",
            "status": "active",
            "turns": 1,
            "maxTurns": 12
        });
        set_session_goal(&dir, "s-1", payload.clone()).expect("save goal");
        let goals = list_session_goals(&dir);
        assert_eq!(goals.get("s-1"), Some(&payload));

        // 清除单个目标
        delete_session_goal(&dir, "s-1").expect("delete goal");
        assert!(list_session_goals(&dir).is_empty());

        // 删除会话时自动清理关联目标，且拒绝给已删除会话写入目标
        set_session_goal(&dir, "s-2", payload.clone()).expect("save s-2 goal");
        delete_session(&dir, "s-2").expect("delete session");
        assert!(list_session_goals(&dir).get("s-2").is_none());
        assert!(set_session_goal(&dir, "s-2", payload).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
