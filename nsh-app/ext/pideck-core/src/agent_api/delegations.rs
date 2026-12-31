//! A submission is an immutable proposal, not a command. Only the desktop can
//! consume a pending message and hand it to a fresh project session.
use super::{
    Catalog, Grant, Host,
    conversations::{self, Args, CONFLICT},
    query::{INVALID, MISSING as PROJECT},
};
use crate::chat::{
    scheduled,
    text::{Progress, Reply, State},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, sync::Arc};
use tokio::sync::{Semaphore, watch};

static SLOTS: Semaphore = Semaphore::const_new(4);

pub(super) const DENIED: &str = "Task delegation not granted";
pub(super) const LIMIT: &str = "Delegation limit reached";
pub(super) const MISSING: &str = "Delegation not available";
const BUSY: &str = "Delegation queue unavailable";

#[derive(Default)]
pub(super) struct Book(Vec<Task>);

struct Task {
    request: String,
    project: String,
    name: String,
    path: String,
    digest: [u8; 32],
    phase: Phase,
}

pub(super) enum Change {
    Decision(watch::Receiver<()>),
    Progress(watch::Receiver<State>),
}

impl Change {
    pub(super) async fn wait(&mut self) {
        // Replacing the pending phase drops its only sender, waking all subscribers.
        match self {
            Self::Decision(rx) => {
                let _ = rx.changed().await;
            }
            Self::Progress(rx) => {
                let _ = rx.changed().await;
            }
        }
    }
}

enum Phase {
    Pending(String, watch::Sender<()>),
    Rejected,
    Cancelled,
    Started(Progress),
}

impl Phase {
    fn status(&self) -> &'static str {
        match self {
            Self::Pending(..) => "pending",
            Self::Rejected => "rejected",
            Self::Cancelled => "cancelled",
            Self::Started(progress) => conversations::status(&progress.state()),
        }
    }

    fn cancel(&mut self) {
        match self {
            Self::Pending(..) => *self = Self::Cancelled,
            Self::Started(progress) => {
                progress.cancel();
            }
            _ => (),
        }
    }
}

impl Book {
    pub(super) fn pending(&self) -> usize {
        self.0
            .iter()
            .filter(|t| matches!(t.phase, Phase::Pending(..)))
            .count()
    }

    pub(super) fn activity(&self) -> Value {
        Value::Array(
            self.0
                .iter()
                .rev()
                .map(|t| {
                    let mut row = json!({"requestId":t.request, "projectId":t.project,
                "projectName":t.name, "projectPath":t.path, "status":t.phase.status()});
                    if let Phase::Pending(message, _) = &t.phase {
                        row["message"] = json!(message);
                    }
                    row
                })
                .collect(),
        )
    }
}

impl Grant {
    pub(super) fn cancel_delegations(&self) {
        if let Some(book) = &self.delegations {
            for t in &mut book.lock().unwrap_or_else(|e| e.into_inner()).0 {
                t.phase.cancel();
            }
        }
    }
}

impl Host {
    // Never pass through request IDs, grant-local identifiers or user-provided text.
    pub(super) fn device_tasks(&self, catalog: &Catalog<'_>) -> Vec<Value> {
        let Ok(grants) = self.grants.lock().map(|g| g.clone()) else {
            return vec![];
        };
        let mut snapshots = Vec::new();
        for grant in grants {
            let Some(book) = &grant.delegations else {
                continue;
            };
            let Ok(mut rows) = book.lock().map(|b| {
                b.0.iter()
                    .map(|t| (t.project.clone(), t.phase.status()))
                    .collect::<Vec<_>>()
            }) else {
                continue;
            };
            // Path checks may hit disk. Do them outside both locks.
            let mut visible = BTreeMap::new();
            rows.retain(|(project, _)| {
                *visible
                    .entry(project.clone())
                    .or_insert_with(|| catalog.project(project).is_ok_and(|p| grant.allows(p)))
            });
            if !rows.is_empty() {
                snapshots.push((grant.digest, rows));
            }
        }
        // A grant can be revoked while another project's directory is being checked.
        let mut counts = BTreeMap::new();
        for (digest, rows) in snapshots {
            if self.identify(&digest).is_some() {
                for key in rows {
                    *counts.entry(key).or_insert(0usize) += 1;
                }
            }
        }
        counts.into_iter().map(|((project, status), count)| {
            json!({"projectId":project,"source":"agent","status":status,"count":count})
        }).collect()
    }

    pub(super) fn delegation(
        &self,
        grant: &Grant,
        op: &str,
        args: Value,
    ) -> Result<Value, &'static str> {
        self.observe_delegation(grant, op, args)
            .map(|(data, _)| data)
    }

    pub(super) fn observe_delegation(
        &self,
        grant: &Grant,
        op: &str,
        args: Value,
    ) -> Result<(Value, Option<Change>), &'static str> {
        let book = grant.delegations.as_ref().ok_or(DENIED)?;
        let a = Args::parse(op, args)?;
        let (id, _) = grant.binding(&a.project_id)?;
        let catalog = grant.catalog(self, Some(id))?;
        let p = catalog.project(id).map_err(|_| PROJECT)?;
        let mut book = book.lock().map_err(|_| BUSY)?;
        let mut out = json!({"projectId":a.project_id,"requestId":a.request_id});
        if let Some(t) = book.0.iter_mut().find(|t| t.request == a.request_id) {
            if let Some(message) = a.message {
                if t.project != *id
                    || t.digest != <[u8; 32]>::from(Sha256::digest(message.as_bytes()))
                {
                    return Err(CONFLICT);
                }
            } else if t.project != *id {
                return Err(MISSING);
            }
            if op == "cancel_delegation" {
                t.phase.cancel();
            }
            let change = match &t.phase {
                Phase::Started(progress) => {
                    let mut rx = progress.subscribe();
                    let data = conversations::snapshot(out, &rx.borrow_and_update());
                    return Ok((data, Some(Change::Progress(rx))));
                }
                Phase::Pending(_, tx) => Some(Change::Decision(tx.subscribe())),
                _ => None,
            };
            out["status"] = json!(t.phase.status());
            return Ok((out, change));
        }
        let message = a.message.ok_or(MISSING)?;
        // Disallow invisible direction overrides and control sequences in review text.
        if message.chars().any(|c| {
            (c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
                || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        }) {
            return Err(INVALID);
        }
        // Keep terminal receipts too: retries can never recreate a consumed approval.
        if book.0.len() >= 32 || book.pending() >= 8 {
            return Err(LIMIT);
        }
        book.0.push(Task {
            request: a.request_id,
            project: id.clone(),
            name: p.name.clone(),
            path: p.path.clone(),
            digest: Sha256::digest(message.as_bytes()).into(),
            phase: Phase::Pending(message, watch::Sender::new(())),
        });
        out["status"] = json!("pending");
        Ok((out, None))
    }

    pub(super) fn review(
        self: &Arc<Self>,
        grant: &Grant,
        op: &str,
        request: &str,
    ) -> Result<(), String> {
        let book = grant.delegations.as_ref().ok_or("该授权不允许委派任务")?;
        let mut book = book.lock().map_err(|_| "委派状态异常")?;
        let t = book
            .0
            .iter_mut()
            .find(|t| t.request == request)
            .ok_or("未找到该授权的委派")?;
        if op == "cancelDelegation" {
            t.phase.cancel();
            return Ok(());
        }
        if !matches!(t.phase, Phase::Pending(..)) {
            return Err("该委派已处理，请刷新".into());
        }
        if op == "rejectDelegation" {
            t.phase = Phase::Rejected;
            return Ok(());
        }
        if op != "approveDelegation" {
            return Err("委派操作无效".into());
        }
        grant
            .catalog(self, Some(&t.project))
            .map_err(|_| "授权的项目已不可用")?;
        let slot = SLOTS
            .try_acquire()
            .map_err(|_| "已有四个委派在运行，请稍后再批准")?;
        let progress = Progress::new();
        let Phase::Pending(message, _) =
            std::mem::replace(&mut t.phase, Phase::Started(progress.clone()))
        else {
            unreachable!()
        };
        let project = t.project.clone();
        let cwd = t.path.clone();
        let digest = grant.digest;
        let host = Arc::downgrade(self);
        let state = self.state.clone();
        drop(book);
        // Dropping the job (including spawn failure or panic) cannot strand a running receipt.
        struct Job(Progress);
        impl Drop for Job {
            fn drop(&mut self) {
                self.0.finish(State::Failed);
            }
        }
        let job = Job(progress);
        std::thread::Builder::new()
            .name("agent-delegation".into())
            .spawn(move || {
                let _slot = slot;
                let allowed = || {
                    let Some(host) = host.upgrade() else {
                        return false;
                    };
                    let Some(grant) = host.identify(&digest) else {
                        return false;
                    };
                    grant.catalog(&host, Some(&project)).is_ok() && host.identify(&digest).is_some()
                };
                let cancelled = || !matches!(*job.0.state(), State::Running);
                if let Ok(mut text) =
                    scheduled::delegated(&state, &project, &cwd, &message, allowed, cancelled)
                {
                    let truncated = text.len() > 16384;
                    text.truncate(text.floor_char_boundary(16384));
                    job.0.finish(State::Done(Reply { text, truncated }));
                }
            })
            .map_err(|_| "无法启动委派任务")?;
        Ok(())
    }
}
