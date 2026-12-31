//! REST and MCP share validation, scope resolution, pagination and explicit output fields.
use super::{Grant, Host};
use crate::store::shared_catalog::Catalog;
use base64::prelude::*;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub(super) const INVALID: &str = "Invalid query";
pub(super) const MISSING: &str = "Project not available";
const UNAVAILABLE: &str = "Catalog unavailable";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Params {
    project_id: Option<String>,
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
            || (op == "sessions" && params.project_id.is_none())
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

impl Host {
    pub(super) fn query(
        &self,
        grant: &Grant,
        op: &str,
        args: Value,
    ) -> Result<Value, &'static str> {
        let params = Params::parse(op, args)?;
        let offset = params.offset.unwrap_or(0);
        let limit = params.limit.unwrap_or(50);
        let q = params.query.as_deref().unwrap_or("").trim();
        let project = match params.project_id.as_deref() {
            Some(id) => Some(
                grant
                    .projects
                    .iter()
                    .find(|(_, b)| b.public_id == id)
                    .ok_or(MISSING)?,
            ),
            None => None,
        };
        let catalog = Catalog::load(&self.root, &self.state, |p| {
            project.is_none_or(|(id, _)| *id == p.id) && grant.allows(p)
        })
        .map_err(|_| UNAVAILABLE)?;
        if let Some((id, _)) = project {
            catalog.project(id).map_err(|_| MISSING)?;
        }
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
