//! Desktop-only scheduler. Claim before starting pi; never replay an interrupted turn.
mod calendar;
#[cfg(test)]
mod tests;

use super::{chat, settings, visible_entries, workspace};
use calendar::Schedule;

pub(crate) fn daily_next(time: &str, at: i64) -> Result<i64, String> {
    Schedule::Weekly {
        days: (0..=6).collect(),
        time: time.to_owned(),
    }
    .next(at)
}
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Definition {
    name: String,
    project_id: String,
    provider: String,
    model_id: String,
    prompt: String,
    schedule: Schedule,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Task {
    id: String,
    #[serde(flatten)]
    spec: Definition,
    project_path: String,
    next_at: Option<i64>,
    queued: bool,
    running: bool,
    history: Vec<Run>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Run {
    started_at: i64,
    manual: bool,
    ok: bool,
    message: String,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
enum Action {
    List,
    Save {
        id: Option<String>,
        task: Definition,
        enabled: bool,
    },
    Enable {
        id: String,
        enabled: bool,
    },
    Run {
        id: String,
    },
    Delete {
        id: String,
    },
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

impl Definition {
    fn project(&self, root: &Path, state: &Path) -> Result<String, String> {
        let project = visible_entries(root, &workspace::load(state))?
            .into_iter()
            .find(|p| {
                p.id == self.project_id
                    && p.kind != "chat"
                    && Path::new(&p.path).is_absolute()
                    && Path::new(&p.path).is_dir()
            })
            .ok_or("项目已移除或目录不可用，请重新选择项目")?;
        Ok(project.path)
    }

    fn validate(&self) -> Result<(), String> {
        for (text, limit) in [
            (&self.name, 100),
            (&self.prompt, 16000),
            (&self.provider, 256),
            (&self.model_id, 512),
            (&self.project_id, 1024),
        ] {
            if text.trim().is_empty() || text.chars().count() > limit || text.contains('\0') {
                return Err("任务名称、指令、项目或模型为空或过长".into());
            }
        }
        Ok(())
    }
}

fn editable<'a>(tasks: &'a mut [Task], id: &str) -> Result<&'a mut Task, String> {
    let task = tasks.iter_mut().find(|t| t.id == id).ok_or("任务不存在")?;
    if task.running || task.queued {
        return Err("任务正在执行或排队，请稍后再试".into());
    }
    Ok(task)
}

fn change(
    root: &Path,
    state: &Path,
    tasks: &mut Vec<Task>,
    action: Action,
    at: i64,
) -> Result<(), String> {
    match action {
        Action::List => (),
        Action::Save {
            id,
            task: spec,
            enabled,
        } => {
            spec.validate()?;
            let project_path = spec.project(root, state)?;
            let next = spec.schedule.next(at)?;
            if let Some(id) = id {
                let t = editable(tasks, &id)?;
                t.next_at = if !enabled {
                    None
                } else if t.spec.schedule == spec.schedule {
                    Some(t.next_at.unwrap_or(next))
                } else {
                    Some(next)
                };
                t.spec = spec;
                t.project_path = project_path;
            } else {
                if tasks.len() >= 100 {
                    return Err("最多可创建 100 个任务".into());
                }
                tasks.insert(
                    0,
                    Task {
                        id: format!("{:016x}", getrandom::u64().map_err(|e| e.to_string())?),
                        spec,
                        project_path,
                        next_at: enabled.then_some(next),
                        queued: false,
                        running: false,
                        history: vec![],
                    },
                );
            }
        }
        Action::Enable { id, enabled } => {
            let t = editable(tasks, &id)?;
            t.next_at = if enabled {
                Some(t.spec.schedule.next(at)?)
            } else {
                None
            };
        }
        Action::Run { id } => editable(tasks, &id)?.queued = true,
        Action::Delete { id } => {
            editable(tasks, &id)?;
            tasks.retain(|t| t.id != id);
        }
    }
    Ok(())
}

fn claim(tasks: &mut [Task], at: i64) -> Result<Option<(String, Definition, String)>, String> {
    let Some(t) = tasks
        .iter_mut()
        .filter(|t| !t.running && (t.queued || t.next_at.is_some_and(|n| n <= at)))
        .min_by_key(|t| {
            if t.queued {
                0
            } else {
                t.next_at.unwrap_or_default()
            }
        })
    else {
        return Ok(None);
    };
    let manual = t.queued;
    if !manual {
        t.next_at = match t.spec.schedule {
            Schedule::Once { .. } => None,
            _ => Some(t.spec.schedule.next(at)?),
        };
    }
    t.queued = false;
    t.running = true;
    t.history.insert(
        0,
        Run {
            started_at: at,
            manual,
            ok: false,
            message: "运行中".into(),
        },
    );
    t.history.truncate(10);
    Ok(Some((t.id.clone(), t.spec.clone(), t.project_path.clone())))
}

fn finish(t: &mut Task, result: Result<String, String>, at: i64) -> Result<(), String> {
    t.running = false;
    let run = t.history.first_mut().ok_or("缺少执行记录")?;
    run.ok = result.is_ok();
    run.message = result.unwrap_or_else(|e| e).chars().take(500).collect();
    // Skip ticks that overlapped this automatic run, not the next slot after a manual test.
    if !run.manual && t.next_at.is_some_and(|n| n <= at) {
        t.next_at = Some(t.spec.schedule.next(at)?);
    }
    Ok(())
}

struct Store {
    root: PathBuf,
    state: PathBuf,
    _owner: fs::File,
    tasks: Mutex<Vec<Task>>,
}

const FILE: &str = "scheduled-tasks.json";
impl Store {
    fn open(root: &Path, state: &Path) -> Result<Self, String> {
        fs::create_dir_all(state).map_err(|e| e.to_string())?;
        let owner = fs::File::options()
            .create(true)
            .truncate(false)
            .write(true)
            .read(true)
            .open(state.join("scheduled-tasks.lock"))
            .map_err(|e| e.to_string())?;
        owner.try_lock().map_err(|_| "另一实例正在管理定时任务")?;
        let mut tasks: Vec<Task> = super::read_json(&state.join(FILE))?.unwrap_or_default();
        let mut interrupted = false;
        for t in &mut tasks {
            if t.running || t.queued {
                interrupted = true;
                if t.queued {
                    t.history.insert(
                        0,
                        Run {
                            started_at: now(),
                            manual: true,
                            ok: false,
                            message: String::new(),
                        },
                    );
                    t.history.truncate(10);
                }
                t.queued = false;
                finish(t, Err("应用退出，任务中断".into()), now())?;
            }
        }
        let store = Self {
            root: root.into(),
            state: state.into(),
            _owner: owner,
            tasks: Mutex::new(tasks),
        };
        if interrupted {
            store.update(|_| Ok(true))?;
        }
        Ok(store)
    }

    fn update(
        &self,
        apply: impl FnOnce(&mut Vec<Task>) -> Result<bool, String>,
    ) -> Result<(), String> {
        let mut tasks = self.tasks.lock().map_err(|_| "定时任务不可用")?;
        let before = tasks.clone();
        let result = apply(&mut tasks).and_then(|changed| {
            if !changed {
                return Ok(());
            }
            let tmp = self.state.join("scheduled-tasks.json.tmp");
            let bytes = serde_json::to_vec(&*tasks).map_err(|e| e.to_string())?;
            fs::write(&tmp, bytes)
                .and_then(|_| fs::rename(tmp, self.state.join(FILE)))
                .map_err(|e| format!("保存定时任务失败：{e}"))
        });
        if result.is_err() {
            *tasks = before;
        }
        result
    }

    fn execute(&self, spec: Definition, path: &str) -> Result<String, String> {
        spec.validate()?;
        if spec.project(&self.root, &self.state)? != path {
            return Err("项目路径已变更，请重新编辑任务".into());
        }
        chat::scheduled::run(
            &settings::load(&self.state),
            &spec.project_id,
            path,
            &spec.provider,
            &spec.model_id,
            &spec.prompt,
        )
    }

    fn work(&self) {
        loop {
            let at = now();
            let due = self.tasks.lock().is_ok_and(|tasks| {
                tasks
                    .iter()
                    .any(|t| t.queued || t.next_at.is_some_and(|n| n <= at))
            });
            let mut job = None;
            if !due
                || self
                    .update(|tasks| {
                        job = claim(tasks, at)?;
                        Ok(job.is_some())
                    })
                    .is_err()
            {
                thread::park_timeout(Duration::from_secs(5));
                continue;
            }
            if let Some((id, spec, path)) = job {
                let result = std::panic::catch_unwind(|| self.execute(spec, &path))
                    .unwrap_or_else(|_| Err("执行器异常退出".into()));
                // Retry persistence only; never submit a second prompt on an I/O failure.
                while self
                    .update(|tasks| {
                        let t = tasks
                            .iter_mut()
                            .find(|t| t.id == id)
                            .ok_or("找不到执行中的任务")?;
                        finish(t, result.clone(), now())?;
                        Ok(true)
                    })
                    .is_err()
                {
                    thread::sleep(Duration::from_secs(5));
                }
            }
        }
    }
}

pub(super) struct Scheduler {
    store: std::sync::Arc<Store>,
    worker: thread::Thread,
}
static INSTANCE: OnceLock<Scheduler> = OnceLock::new();

// Only cache a successful start: after a second instance exits, Retry can take over.
pub(super) fn start(root: &Path, state: &Path) -> Result<&'static Scheduler, String> {
    static INIT: Mutex<()> = Mutex::new(());
    let _guard = INIT.lock().map_err(|_| "定时任务不可用")?;
    if let Some(scheduler) = INSTANCE.get() {
        return Ok(scheduler);
    }
    let store = std::sync::Arc::new(Store::open(root, state)?);
    let runner = store.clone();
    let worker = thread::Builder::new()
        .name("pideck-schedules".into())
        .spawn(move || runner.work())
        .map_err(|e| e.to_string())?;
    Ok(INSTANCE.get_or_init(|| Scheduler {
        store,
        worker: worker.thread().clone(),
    }))
}

pub(super) fn dispatch(root: &Path, state: &Path, body: Value) -> Result<String, String> {
    let scheduler = start(root, state)?;
    let action: Action = serde_json::from_value(body).map_err(|e| format!("任务参数无效：{e}"))?;
    if !matches!(action, Action::List) {
        scheduler.store.update(|tasks| {
            change(root, state, tasks, action, now())?;
            Ok(true)
        })?;
        scheduler.worker.unpark();
    }
    let tasks = scheduler.store.tasks.lock().map_err(|_| "定时任务不可用")?;
    serde_json::to_string(&*tasks).map_err(|e| e.to_string())
}
