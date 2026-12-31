//! Bounded receipts live exactly as long as the grant. Never evict a request ID
//! and silently execute an expensive retry a second time.
use super::{
    Grant, Host, nonce,
    query::{INVALID, NO_HISTORY},
};
use crate::chat::text::{self, State};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use tokio::sync::watch;

pub(super) const DENIED: &str = "Messaging not granted";
pub(super) const CONFLICT: &str = "Request ID already used or session busy";
pub(super) const CLOSED: &str = "Session closed; create another session";
pub(super) const LIMIT: &str = "Grant session or message limit reached";
const BUSY: &str = "Text runtime unavailable";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Args {
    pub project_id: String,
    pub request_id: String,
    session_id: Option<String>,
    pub message: Option<String>,
}

impl Args {
    pub(super) fn parse(op: &str, value: Value) -> Result<Self, &'static str> {
        if !value
            .as_object()
            .is_some_and(|o| o.values().all(|v| !v.is_null()))
        {
            return Err(INVALID);
        }
        let a: Self = serde_json::from_value(value).map_err(|_| INVALID)?;
        if a.project_id.trim().is_empty()
            || !(1..=64).contains(&a.request_id.len())
            || !a
                .request_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
            || matches!(op, "send" | "reply" | "cancel") != a.session_id.is_some()
            || a.session_id.as_ref().is_some_and(|s| s.trim().is_empty())
            || matches!(op, "send" | "delegate") != a.message.is_some()
            || a.message.as_ref().is_some_and(|s| {
                s.len() > 8192
                    || s.trim().is_empty()
                    || s.trim_start().starts_with(['/', '!'])
                    || s.contains('\0')
            })
        {
            return Err(INVALID);
        }
        Ok(a)
    }
}

pub(super) struct Book {
    pub limit: usize,
    sessions: Vec<Session>,
}

impl Book {
    pub(super) fn new(limit: Option<&Value>) -> Result<Self, &'static str> {
        let limit = match limit {
            None => 64,
            Some(n) => n
                .as_u64()
                .filter(|n| (1..=64).contains(n))
                .ok_or("发送上限须为 1–64 的整数")?,
        };
        Ok(Self {
            limit: limit as usize,
            sessions: Vec::new(),
        })
    }

    pub(super) fn count(&self) -> usize {
        self.sessions.iter().map(|s| s.turns.len()).sum()
    }

    pub(super) fn activity(&self, grant: &Grant) -> Result<Value, &'static str> {
        let mut rows = Vec::with_capacity(self.count());
        for session in &self.sessions {
            let (project, _) = grant.binding(&session.project)?;
            for turn in &session.turns {
                let state = turn.progress.state();
                rows.push((
                    turn.progress.started,
                    json!({
                        "projectId":project, "requestId":turn.request,
                        "status":status(&state), "elapsedMs":turn.progress.elapsed().as_millis()
                    }),
                ));
            }
        }
        rows.sort_by_key(|row| std::cmp::Reverse(row.0));
        Ok(Value::Array(rows.into_iter().map(|(_, row)| row).collect()))
    }

    // A request ID is unique across the entire grant, including closed sessions.
    pub(super) fn cancel(&mut self, request: &str) -> Result<(), &'static str> {
        self.sessions
            .iter_mut()
            .find_map(|s| s.receipt(request, true))
            .ok_or(NO_HISTORY)?;
        Ok(())
    }

    #[cfg(test)]
    pub(super) fn last_failed(&self) -> bool {
        matches!(*self.sessions[0].turns[0].progress.state(), State::Failed)
    }
}

struct Session {
    project: String,
    id: String,
    created_by: String,
    runtime: Option<text::Session>,
    turns: Vec<Turn>,
}

struct Turn {
    request: String,
    digest: [u8; 32],
    progress: text::Progress,
}

impl Session {
    fn receipt(&mut self, request: &str, cancel: bool) -> Option<watch::Receiver<State>> {
        let turn = self.turns.iter().find(|t| t.request == request)?;
        if cancel && turn.progress.cancel() {
            // Never reuse an uncertain model context after cancelling a turn.
            self.runtime = None;
        }
        Some(turn.progress.subscribe())
    }
}

pub(super) fn status(state: &State) -> &'static str {
    match state {
        State::Running => "running",
        State::Failed => "failed",
        State::Cancelled => "cancelled",
        State::Done(_) => "done",
    }
}

pub(super) fn snapshot(mut out: Value, state: &State) -> Value {
    out["status"] = json!(status(state));
    if let State::Done(result) = state {
        out["text"] = json!(result.text);
        out["truncated"] = json!(result.truncated);
    }
    out
}

impl Host {
    pub(super) fn receipt(
        &self,
        grant: &Grant,
        args: &Value,
        cancel: bool,
    ) -> Result<watch::Receiver<State>, &'static str> {
        let book = grant.conversations.as_ref().ok_or(DENIED)?;
        let a = Args::parse("reply", args.clone())?;
        self.check_project(grant, &a.project_id)?;
        let mut book = book.lock().map_err(|_| BUSY)?;
        book.sessions
            .iter_mut()
            .find(|s| s.project == a.project_id && Some(&s.id) == a.session_id.as_ref())
            .and_then(|s| s.receipt(&a.request_id, cancel))
            .ok_or(NO_HISTORY)
    }

    pub(super) fn conversation(
        self: &Arc<Self>,
        grant: &Grant,
        op: &str,
        args: Value,
    ) -> Result<Value, &'static str> {
        if matches!(op, "reply" | "cancel") {
            let rx = self.receipt(grant, &args, op == "cancel")?;
            return Ok(snapshot(args, &rx.borrow()));
        }
        let book = grant.conversations.as_ref().ok_or(DENIED)?;
        let a = Args::parse(op, args)?;
        let project = &a.project_id;
        self.check_project(grant, project)?;
        let mut book = book.lock().map_err(|_| BUSY)?;
        let sessions = &book.sessions;
        let request = &a.request_id;
        let mut out = json!({"projectId":project,"requestId":request,"sessionId":a.session_id});
        let hash = a
            .message
            .as_ref()
            .map(|s| <[u8; 32]>::from(Sha256::digest(s.as_bytes())));
        for s in sessions.iter() {
            let same = s.project == *project && a.session_id.as_ref() == Some(&s.id);
            if s.created_by == *request {
                if op != "create" || s.project != *project {
                    return Err(CONFLICT);
                }
                out["sessionId"] = json!(s.id);
                return Ok(out);
            }
            if let Some(t) = s.turns.iter().find(|t| t.request == *request) {
                if !same || hash != Some(t.digest) {
                    return Err(CONFLICT);
                }
                return Ok(snapshot(out, &t.progress.state()));
            }
        }
        if op == "create" {
            if sessions.len() >= 8 {
                return Err(LIMIT);
            }
            let id = nonce().map_err(|_| BUSY)?;
            out["sessionId"] = json!(id);
            book.sessions.push(Session {
                project: a.project_id,
                id,
                created_by: a.request_id,
                runtime: None,
                turns: Vec::new(),
            });
            return Ok(out);
        }
        if book.count() >= book.limit {
            return Err(LIMIT);
        }
        let s = book
            .sessions
            .iter_mut()
            .find(|s| s.project == *project && Some(&s.id) == a.session_id.as_ref())
            .ok_or(NO_HISTORY)?;
        if let Some(last) = s.turns.last() {
            match &*last.progress.state() {
                State::Running => return Err(CONFLICT),
                State::Failed | State::Cancelled => return Err(CLOSED),
                State::Done(_) => (),
            }
        }
        if s.runtime.is_none() {
            let host = Arc::downgrade(self);
            let digest = grant.digest;
            let project = s.project.clone();
            s.runtime = text::Session::start(self.state.clone(), move || {
                let Some(host) = host.upgrade() else {
                    return false;
                };
                let Some(grant) = host.identify(&digest) else {
                    return false;
                };
                host.check_project(&grant, &project).is_ok() && host.identify(&digest).is_some()
            });
        }
        let progress = s
            .runtime
            .as_ref()
            .ok_or(BUSY)?
            .send(a.message.ok_or(INVALID)?)
            .ok_or(CLOSED)?;
        s.turns.push(Turn {
            request: a.request_id,
            digest: hash.ok_or(INVALID)?,
            progress,
        });
        out["status"] = json!("running");
        Ok(out)
    }

    fn check_project(&self, grant: &Grant, project: &str) -> Result<(), &'static str> {
        let (id, _) = grant.binding(project)?;
        grant.catalog(self, Some(id))?;
        Ok(())
    }
}
