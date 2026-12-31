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
struct Args {
    project_id: String,
    request_id: String,
    session_id: Option<String>,
    message: Option<String>,
}

impl Args {
    fn parse(op: &str, value: Value) -> Result<Self, &'static str> {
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
            || (op != "create") != a.session_id.is_some()
            || a.session_id.as_ref().is_some_and(|s| s.trim().is_empty())
            || (op == "send") != a.message.is_some()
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

#[derive(Default)]
pub(super) struct Book(Vec<Session>);

#[cfg(test)]
impl Book {
    pub(super) fn last_failed(&mut self) -> bool {
        matches!(*self.0[0].turns[0].progress.state(), State::Failed)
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

pub(super) fn snapshot(mut out: Value, state: &State) -> Value {
    out["status"] = match state {
        State::Running => json!("running"),
        State::Failed => json!("failed"),
        State::Cancelled => json!("cancelled"),
        State::Done(result) => {
            out["text"] = json!(result.text);
            out["truncated"] = json!(result.truncated);
            json!("done")
        }
    };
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
        let session = book
            .0
            .iter_mut()
            .find(|s| s.project == a.project_id && Some(&s.id) == a.session_id.as_ref())
            .ok_or(NO_HISTORY)?;
        let turn = session
            .turns
            .iter()
            .find(|t| t.request == a.request_id)
            .ok_or(NO_HISTORY)?;
        if cancel && turn.progress.cancel() {
            // Discard this private process rather than reuse an uncertain model context.
            session.runtime = None;
        }
        Ok(turn.progress.subscribe())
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
        let sessions = &mut book.0;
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
            sessions.push(Session {
                project: a.project_id,
                id,
                created_by: a.request_id,
                runtime: None,
                turns: Vec::new(),
            });
            return Ok(out);
        }
        if sessions.iter().map(|s| s.turns.len()).sum::<usize>() >= 64 {
            return Err(LIMIT);
        }
        let s = sessions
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
