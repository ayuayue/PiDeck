//! Request-scoped reads for non-desktop callers. Transport credentials, bookmark keys and
//! response formats stay in the adapters. Never serialize the internal SessionView directly.
use super::{
    ProjectEntry, collect_selected_sessions, normalize_path_key, placeholder_title, visible_entries,
};
use crate::{
    acp, chat,
    model::{RuntimeTask, SessionView},
    workspace::{self, WorkspaceFile},
};
use std::{collections::HashSet, path::Path};

#[derive(Debug)]
pub(super) enum ReadError {
    Gone,
    Unavailable,
}

pub(super) struct Catalog<'a> {
    root: &'a Path,
    state: &'a Path,
    ws: WorkspaceFile,
    // ACP ownership resolution must see the original desktop entries, not a filtered subset.
    entries: Vec<ProjectEntry>,
    allowed: HashSet<String>,
}

pub(super) struct TaskSummary {
    pub project_id: String,
    pub id: String,
    pub title: String,
    pub backend: &'static str,
    pub read_only: bool,
    pub status: &'static str,
    pub updated_at: f64,
    pub elapsed_ms: Option<u64>,
}

impl<'a> Catalog<'a> {
    pub(super) fn load(
        root: &'a Path,
        state: &'a Path,
        allows: impl Fn(&ProjectEntry) -> bool,
    ) -> Result<Self, ReadError> {
        // Treating a corrupt workspace as empty would silently unhide projects.
        let ws = match std::fs::read(workspace::state_file(state)) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| ReadError::Gone)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => WorkspaceFile::default(),
            Err(_) => return Err(ReadError::Gone),
        };
        let entries = visible_entries(root, &ws).map_err(|_| ReadError::Unavailable)?;
        let mut seen = HashSet::new();
        let mut allowed = HashSet::new();
        for p in &entries {
            if !seen.insert(&p.id) {
                // Sessions are keyed by project ID; ambiguous ownership cannot be scoped.
                allowed.remove(&p.id);
            } else if p.kind != "ssh" && Path::new(&p.path).is_absolute() && allows(p) {
                allowed.insert(p.id.clone());
            }
        }
        Ok(Self {
            root,
            state,
            ws,
            entries,
            allowed,
        })
    }

    pub(super) fn device_name(&self) -> &str {
        &self.ws.device.name
    }

    pub(super) fn projects(&self) -> Vec<&ProjectEntry> {
        let mut projects: Vec<_> = self
            .entries
            .iter()
            .filter(|p| self.allowed.contains(&p.id))
            .collect();
        projects.sort_by_key(|p| (!p.pinned, p.sort_order));
        projects
    }

    pub(super) fn project(&self, id: &str) -> Result<&ProjectEntry, ReadError> {
        self.entries
            .iter()
            .find(|p| p.id == id && self.allowed.contains(id))
            .ok_or(ReadError::Gone)
    }

    fn selected(&self, include: impl Fn(&str) -> bool) -> Result<Vec<SessionView>, ReadError> {
        collect_selected_sessions(
            self.root,
            self.state,
            &self.ws,
            &self.entries,
            Some(false),
            false,
            |id| self.allowed.contains(id) && include(id),
        )
        .map_err(|_| ReadError::Unavailable)
    }

    pub(super) fn sessions(
        &self,
        project: &str,
        query: &str,
    ) -> Result<Vec<SessionView>, ReadError> {
        self.project(project)?;
        let mut list = self.selected(|id| id == project)?;
        if !query.is_empty() {
            let query = query.to_lowercase();
            list.retain(|s| {
                let fields = format!("{} {} {}", s.title, s.model, s.backend).to_lowercase();
                query.split_whitespace().all(|term| fields.contains(term))
            });
        }
        Ok(list)
    }

    pub(super) fn tasks(&self) -> Result<Vec<TaskSummary>, ReadError> {
        let mut live = chat::remote::tasks();
        live.extend(acp::remote::tasks());
        self.tasks_from(live)
    }

    pub(super) fn tasks_from(
        &self,
        mut live: Vec<RuntimeTask>,
    ) -> Result<Vec<TaskSummary>, ReadError> {
        live.retain(|t| {
            self.project(&t.project)
                .is_ok_and(|p| normalize_path_key(&p.path) == normalize_path_key(&t.cwd))
        });
        if live.is_empty() {
            return Ok(Vec::new());
        }
        live.sort_by(|a, b| b.updated.total_cmp(&a.updated));
        let active: HashSet<_> = live.iter().map(|t| t.project.as_str()).collect();
        let catalog = self.selected(|id| active.contains(id))?;
        let mut result = Vec::new();
        for t in live {
            let Some(s) = catalog
                .iter()
                .find(|s| s.project_id == t.project && s.backend == t.backend && s.id == t.session)
            else {
                continue;
            };
            let title = task_title(
                &s.title,
                &t.title,
                self.ws.session_titles.contains_key(&s.id),
            );
            result.push(TaskSummary {
                project_id: t.project,
                id: t.session,
                title: title.to_owned(),
                backend: t.backend,
                read_only: !writable(s),
                status: t.status,
                updated_at: t.updated,
                elapsed_ms: t.elapsed_ms,
            });
        }
        Ok(result)
    }
}

pub(super) fn writable(s: &SessionView) -> bool {
    match s.backend.as_str() {
        "pi" => !s.file_path.is_empty(),
        "acp" => s.acp_resumable,
        _ => false,
    }
}

fn task_title<'a>(catalog: &'a str, runtime: &'a str, renamed: bool) -> &'a str {
    if !renamed && placeholder_title(catalog) && !placeholder_title(runtime) {
        runtime
    } else {
        catalog
    }
}

#[test]
fn task_title_only_fills_catalog_placeholders() {
    assert_eq!(task_title("新会话", "首问", false), "首问");
    assert_eq!(task_title("未命名会话", "新 ACP 会话", false), "未命名会话");
    assert_eq!(task_title("目录名称", "首问", false), "目录名称");
    assert_eq!(task_title("新会话", "首问", true), "新会话");
}
