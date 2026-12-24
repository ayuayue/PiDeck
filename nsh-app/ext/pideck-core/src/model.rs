use serde::{Deserialize, Serialize};

/// TSX 展示用的项目视图。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectView {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub path: String,
    pub environment: String,
    pub pinned: bool,
    pub sort_order: i64,
    pub last_opened_at: Option<f64>,
    pub exists: bool,
    pub session_count: usize,
    pub active_session_count: usize,
    /// 来源：`legacy`（旧版 PiDeck projects.json）或 `local`（NSH 工作区新增目录）。
    pub origin: String,
    /// 所属项目分组 id（未分组为空）。
    pub group_id: Option<String>,
}

/// TSX 展示用的会话视图。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub source: String,
    pub status: String,
    pub updated_at: f64,
    pub model: String,
    pub provider: String,
    pub file_path: String,
    /// 会话后端：`pi`（JSONL 会话文件）、`acp`（归档 JSON）、`dsh` 等。
    pub backend: String,
    /// ACP 归档文件路径（只有 backend == acp 且归档存在时非空）。
    pub archive_path: String,
    /// ACP 会话 id（NSH 自管会话用于 session/load，旧版归档仅用于索引）。
    pub acp_session_id: String,
    /// NSH ACP 会话实际使用的工具 id。
    pub acp_tool_id: String,
    /// 是否可由 NSH ACP 运行时继续对话（旧版只读归档为 false）。
    pub acp_resumable: bool,
    /// 是否在聊天区固定。
    pub pinned: bool,
}

/// `projects.json` 的顶层结构（只关心 v2 字段，未知字段忽略）。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectsFile {
    #[serde(default)]
    pub schema_version: Option<u32>,
    #[serde(default)]
    pub revision: Option<u64>,
    #[serde(default)]
    pub projects: Vec<RawProject>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawProject {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub pinned: Option<bool>,
    #[serde(default)]
    pub sort_order: Option<i64>,
    #[serde(default)]
    pub last_opened_at: Option<f64>,
    #[serde(default)]
    pub locator: Option<RawLocator>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawLocator {
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub environment: Option<String>,
    #[serde(default)]
    pub local_path: Option<String>,
    #[serde(default)]
    pub remote_path: Option<String>,
}

/// `session-catalog.json` 的顶层结构。
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionCatalogFile {
    #[serde(default)]
    pub sessions: Vec<RawSession>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawSession {
    pub id: String,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub updated_at: Option<f64>,
    #[serde(default)]
    pub file_path: Option<String>,
    #[serde(default)]
    pub backend: Option<String>,
    #[serde(default)]
    pub acp_session_id: Option<String>,
    #[serde(default)]
    pub model: Option<RawModel>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawModel {
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub model_id: Option<String>,
    #[serde(default)]
    pub model_name: Option<String>,
}

impl RawProject {
    #[allow(dead_code)]
    pub fn sort_key(&self) -> (bool, i64) {
        (!self.pinned.unwrap_or(false), self.sort_order.unwrap_or(i64::MAX))
    }

    pub fn display_path(&self) -> String {
        let locator = self.locator.as_ref();
        locator
            .and_then(|l| l.local_path.clone().or_else(|| l.remote_path.clone()))
            .unwrap_or_default()
    }
}

impl RawSession {
    pub fn into_view(self) -> SessionView {
        let model = self.model.unwrap_or(RawModel {
            provider: None,
            model_id: None,
            model_name: None,
        });
        SessionView {
            id: self.id,
            project_id: self.project_id.unwrap_or_default(),
            title: self
                .title
                .filter(|t| !t.trim().is_empty())
                .unwrap_or_else(|| "未命名会话".to_owned()),
            source: self.source.unwrap_or_else(|| "pi".to_owned()),
            status: self.status.unwrap_or_else(|| "active".to_owned()),
            updated_at: self.updated_at.unwrap_or(0.0),
            model: model
                .model_name
                .or(model.model_id)
                .unwrap_or_default(),
            provider: model.provider.unwrap_or_default(),
            file_path: self.file_path.unwrap_or_default(),
            backend: self.backend.unwrap_or_else(|| "pi".to_owned()),
            archive_path: String::new(),
            acp_session_id: self.acp_session_id.unwrap_or_default(),
            acp_tool_id: String::new(),
            acp_resumable: false,
            pinned: false,
        }
    }
}