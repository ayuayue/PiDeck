//! Bounded receipts live exactly as long as the grant. Never evict a request ID
//! and silently execute an expensive retry a second time.
use super::{
    Grant, Host, nonce,
    query::{INVALID, NO_HISTORY},
};
use crate::chat::text;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::sync::{
    Arc,
    mpsc::{Receiver, TryRecvError},
};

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
        matches!(self.0[0].turns[0].poll(), State::Failed)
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
    state: State,
}

enum State {
    Running(Receiver<text::Reply>),
    Done(text::Reply),
    Failed,
}

impl Turn {
    fn poll(&mut self) -> &State {
        if let State::Running(rx) = &self.state {
            match rx.try_recv() {
                Ok(reply) => self.state = State::Done(reply),
                Err(TryRecvError::Disconnected) => self.state = State::Failed,
                Err(TryRecvError::Empty) => (),
            }
        }
        &self.state
    }
}

impl Host {
    pub(super) fn conversation(
        self: &Arc<Self>,
        grant: &Grant,
        op: &str,
        args: Value,
    ) -> Result<Value, &'static str> {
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
        for s in sessions.iter_mut() {
            let same = s.project == *project && a.session_id.as_ref() == Some(&s.id);
            if s.created_by == *request && op != "reply" {
                if op != "create" || s.project != *project {
                    return Err(CONFLICT);
                }
                out["sessionId"] = json!(s.id);
                return Ok(out);
            }
            if let Some(t) = s.turns.iter_mut().find(|t| t.request == *request) {
                if !same || hash.is_some_and(|h| h != t.digest) {
                    return Err(if op == "reply" { NO_HISTORY } else { CONFLICT });
                }
                out["status"] = match t.poll() {
                    State::Running(_) => json!("running"),
                    State::Failed => json!("failed"),
                    State::Done(result) => {
                        out["text"] = json!(result.text);
                        out["truncated"] = json!(result.truncated);
                        json!("done")
                    }
                };
                return Ok(out);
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
        if op == "reply" {
            return Err(NO_HISTORY);
        }
        if sessions.iter().map(|s| s.turns.len()).sum::<usize>() >= 64 {
            return Err(LIMIT);
        }
        let s = sessions
            .iter_mut()
            .find(|s| s.project == *project && Some(&s.id) == a.session_id.as_ref())
            .ok_or(NO_HISTORY)?;
        if let Some(last) = s.turns.last_mut() {
            match last.poll() {
                State::Running(_) => return Err(CONFLICT),
                State::Failed => return Err(CLOSED),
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
        let reply = s
            .runtime
            .as_ref()
            .ok_or(BUSY)?
            .send(a.message.ok_or(INVALID)?)
            .ok_or(CLOSED)?;
        s.turns.push(Turn {
            request: a.request_id,
            digest: hash.ok_or(INVALID)?,
            state: State::Running(reply),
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
