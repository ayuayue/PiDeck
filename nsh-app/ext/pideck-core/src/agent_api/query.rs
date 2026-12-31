//! REST and MCP share validation, scope resolution, pagination and explicit output fields.
use super::{Binding, Grant, Host};
use crate::store::shared_catalog::{Catalog, ReadError};
use base64::prelude::*;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::Path;

pub(super) const INVALID: &str = "Invalid query";
pub(super) const MISSING: &str = "Project not available";
pub(super) const FORBIDDEN: &str = "History access not granted";
pub(super) const NO_HISTORY: &str = "Session not available";
const UNAVAILABLE: &str = "Catalog unavailable";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Params {
    project_id: Option<String>,
    session_id: Option<String>,
    before_index: Option<usize>,
    query: Option<String>,
    offset: Option<usize>,
    limit: Option<usize>,
}

impl Params {
    fn parse(op: &str, args: Value) -> Result<Self, &'static str> {
        if !args
            .as_object()
            .is_some_and(|obj| obj.values().all(|v| !v.is_null()))
        {
            return Err(INVALID);
        }
        let params: Self = serde_json::from_value(args).map_err(|_| INVALID)?;
        if !matches!(params.limit, None | Some(1..=100))
            || (matches!(op, "sessions" | "history") && params.project_id.is_none())
            || (op == "history") != params.session_id.is_some()
            || params
                .session_id
                .as_ref()
                .is_some_and(|id| id.trim().is_empty())
            || (op != "history" && params.before_index.is_some())
            || (op == "history" && params.offset.is_some())
            || (op == "projects" && params.project_id.is_some())
            || params
                .project_id
                .as_ref()
                .is_some_and(|id| id.trim().is_empty())
            || params.query.as_ref().is_some_and(|q| {
                op != "sessions" || q.len() > 2048 || q.split_whitespace().count() > 32
            })
        {
            return Err(INVALID);
        }
        Ok(params)
    }
}

// Native session IDs can contain backend-specific locators. Expose only grant-local IDs.
fn session_id(project: &str, session: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(project.as_bytes());
    hash.update(session.as_bytes());
    BASE64_URL_SAFE_NO_PAD.encode(hash.finalize())
}

fn join_bounded<'a>(
    parts: impl Iterator<Item = &'a str>,
    limit: usize,
    truncated: &mut bool,
) -> String {
    let mut text = String::new();
    for part in parts.filter(|s| !s.is_empty()) {
        let remaining = limit - text.len();
        let separator = usize::from(!text.is_empty());
        let end = part.floor_char_boundary(remaining.saturating_sub(separator));
        if end != 0 {
            if separator != 0 {
                text.push('\n');
            }
            text.push_str(&part[..end]);
        }
        if end < part.len() {
            *truncated = true;
            break;
        }
    }
    text
}

// Never serialize a timeline block: even text-adjacent fields can contain private data.
fn visible_message(item: &Value, tools: bool) -> Option<Value> {
    let mut truncated = false;
    let role = item["kind"].as_str()?;
    let blocks = || item["blocks"].as_array().into_iter().flatten();
    let text = match role {
        "user" => join_bounded(item["text"].as_str().into_iter(), 8192, &mut truncated),
        "assistant" => join_bounded(
            blocks()
                .filter(|b| b["type"] == "text")
                .filter_map(|b| b["text"].as_str()),
            8192,
            &mut truncated,
        ),
        _ => return None,
    };
    let mut message = json!({"role":role,"text":text});
    if tools && role == "assistant" {
        let output = join_bounded(
            blocks()
                .filter(|b| b["type"] == "tool")
                .filter_map(|b| b["result"].as_str()),
            3072,
            &mut truncated,
        );
        if !output.is_empty() {
            message["toolOutput"] = json!(output);
        }
    }
    if text.is_empty() && message["toolOutput"].is_null() {
        return None;
    }
    message["truncated"] = json!(truncated);
    Some(message)
}

#[test]
fn history_truncates_at_utf8_boundaries_without_counting_hidden_blocks() {
    let item = json!({"kind":"assistant","blocks":[
        {"type":"thinking","text":"private".repeat(2000)},
        {"type":"text","text":"x".repeat(8189)},
        {"type":"text","text":"中"},
        {"type":"tool","result":"y".repeat(3071)},
        {"type":"tool","result":"🦀"}
    ]});
    assert_eq!(
        visible_message(&item, true).unwrap(),
        json!({"role":"assistant",
        "text":"x".repeat(8189),"toolOutput":"y".repeat(3071),"truncated":true})
    );
    let only_tool =
        json!({"kind":"assistant","blocks":[{"type":"tool","result":"中".repeat(1025)}]});
    assert!(visible_message(&only_tool, false).is_none());
    assert_eq!(
        visible_message(&only_tool, true).unwrap(),
        json!({"role":"assistant",
        "text":"","toolOutput":"中".repeat(1024),"truncated":true})
    );
    assert_eq!(
        visible_message(&json!({"kind":"user","text":"x".repeat(8192)}), false).unwrap()["truncated"],
        false
    );
}

fn history_page(
    catalog: &Catalog<'_>,
    project: &str,
    binding: &Binding,
    params: &Params,
    tools: bool,
) -> Result<Value, &'static str> {
    let id = params.session_id.as_deref().ok_or(INVALID)?;
    let mut matches = catalog
        .sessions(project, "")
        .map_err(|_| UNAVAILABLE)?
        .into_iter()
        .filter(|s| s.project_id == project && session_id(&binding.public_id, &s.id) == id);
    let s = matches.next().ok_or(NO_HISTORY)?;
    if matches.next().is_some() || s.id.is_empty() {
        return Err(NO_HISTORY);
    }
    let (page, origin) = catalog
        .history(&s, params.limit.unwrap_or(50), params.before_index)
        .map_err(|e| match e {
            ReadError::Gone => NO_HISTORY,
            ReadError::Unavailable => UNAVAILABLE,
        })?;
    let expected = match s.backend.as_str() {
        "pi" if origin.is_none() => &s.id,
        "acp" => &s.acp_session_id,
        _ => return Err(NO_HISTORY),
    };
    if expected.is_empty() || page["sessionId"].as_str() != Some(expected.as_str()) {
        return Err(NO_HISTORY);
    }
    let cwd = if let Some(owner) = origin.as_ref() {
        if owner.project_id.as_ref().is_some_and(|p| p != project)
            || owner.session_id.as_ref().is_some_and(|sid| sid != &s.id)
            || (owner.project_id.is_none() && owner.cwd.is_none())
        {
            return Err(NO_HISTORY);
        }
        owner.cwd.as_deref()
    } else {
        page["cwd"].as_str().filter(|s| !s.is_empty())
    };
    if let Some(cwd) = cwd {
        let path = Path::new(cwd);
        if !path.is_absolute()
            || !path
                .canonicalize()
                .is_ok_and(|p| p.starts_with(&binding.target))
        {
            return Err(NO_HISTORY);
        }
    }
    let items: Vec<_> = page["items"]
        .as_array()
        .ok_or(UNAVAILABLE)?
        .iter()
        .filter_map(|item| visible_message(item, tools))
        .collect();
    // Advance over filtered items too, including pages containing only notices or thinking.
    let next = (page["hasMore"] == true).then_some(&page["start"]);
    Ok(json!({"projectId":binding.public_id,"sessionId":id,"items":items,"nextBeforeIndex":next}))
}

impl Grant {
    pub(super) fn binding(&self, public_id: &str) -> Result<(&String, &Binding), &'static str> {
        self.projects
            .iter()
            .find(|(_, b)| b.public_id == public_id)
            .ok_or(MISSING)
    }

    pub(super) fn catalog<'a>(
        &self,
        host: &'a Host,
        project: Option<&str>,
    ) -> Result<Catalog<'a>, &'static str> {
        let catalog = Catalog::load(&host.root, &host.state, |p| {
            project.is_none_or(|id| id == p.id) && self.allows(p)
        })
        .map_err(|_| UNAVAILABLE)?;
        if let Some(id) = project {
            catalog.project(id).map_err(|_| MISSING)?;
        }
        Ok(catalog)
    }
}

impl Host {
    pub(super) fn query(
        self: &std::sync::Arc<Self>,
        grant: &Grant,
        op: &str,
        args: Value,
    ) -> Result<Value, &'static str> {
        if matches!(op, "create" | "send" | "reply" | "cancel") {
            return self.conversation(grant, op, args);
        }
        if matches!(op, "delegate" | "delegation" | "cancel_delegation") {
            return self.delegation(grant, op, args);
        }
        if op == "history" && !grant.read_history {
            return Err(FORBIDDEN);
        }
        let params = Params::parse(op, args)?;
        let offset = params.offset.unwrap_or(0);
        let limit = params.limit.unwrap_or(50);
        let q = params.query.as_deref().unwrap_or("").trim();
        let project = params
            .project_id
            .as_deref()
            .map(|id| grant.binding(id))
            .transpose()?;
        let catalog = grant.catalog(self, project.map(|(id, _)| id.as_str()))?;
        let (total, items): (usize, Vec<Value>) = match op {
            "projects" => {
                let rows = catalog.projects();
                (
                    rows.len(),
                    rows.into_iter()
                        .skip(offset)
                        .take(limit)
                        .map(|p| json!({"id":grant.projects[&p.id].public_id,"name":p.name}))
                        .collect(),
                )
            }
            "sessions" => {
                let (id, binding) = project.ok_or(INVALID)?;
                let rows = catalog.sessions(id, q).map_err(|_| UNAVAILABLE)?;
                (rows.len(), rows.into_iter().skip(offset).take(limit).map(|s| {
                    json!({"id":session_id(&binding.public_id,&s.id),"projectId":binding.public_id,
                        "title":s.title,"backend":s.backend,"updatedAt":s.updated_at})
                }).collect())
            }
            "history" => {
                let (id, binding) = project.ok_or(INVALID)?;
                return history_page(&catalog, id, binding, &params, grant.include_tool_output);
            }
            "tasks" => {
                let rows = catalog.tasks().map_err(|_| UNAVAILABLE)?;
                (rows.len(), rows.into_iter().skip(offset).take(limit).map(|t| {
                    let project = &grant.projects[&t.project_id].public_id;
                    json!({"sessionId":session_id(project,&t.id),"projectId":project,"title":t.title,
                        "backend":t.backend,"status":t.status,"updatedAt":t.updated_at,"elapsedMs":t.elapsed_ms})
                }).collect())
            }
            _ => return Err(INVALID),
        };
        Ok(json!({"items":items,"total":total,"offset":offset,"limit":limit}))
    }
}
