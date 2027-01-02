//! Grant-private pi RPC, never attached to the desktop runtime or session catalog.
use super::{build_pi_command, locate_pi_for};
use crate::{network, settings};
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{ChildStdin, ChildStdout, Stdio},
    sync::{
        Arc, OnceLock,
        mpsc::{self, Receiver, Sender},
    },
    thread,
    time::{Duration, Instant},
};
use tokio::sync::{Semaphore, watch};

const TURN: Duration = Duration::from_secs(180);
const IDLE: Duration = Duration::from_secs(300);
static SLOTS: Semaphore = Semaphore::const_new(4);

pub(crate) struct Reply {
    pub text: String,
    pub truncated: bool,
}

pub(crate) enum State {
    Running,
    Done(Reply),
    Failed,
    Cancelled,
}

#[derive(Clone)]
pub(crate) struct Progress {
    tx: watch::Sender<State>,
    pub started: Instant,
    elapsed: Arc<OnceLock<Duration>>,
}

impl Progress {
    pub(crate) fn new() -> Self {
        Self {
            tx: watch::Sender::new(State::Running),
            started: Instant::now(),
            elapsed: Arc::default(),
        }
    }

    pub fn subscribe(&self) -> watch::Receiver<State> {
        self.tx.subscribe()
    }

    pub fn state(&self) -> watch::Ref<'_, State> {
        self.tx.borrow()
    }

    pub fn elapsed(&self) -> Duration {
        self.elapsed
            .get()
            .copied()
            .unwrap_or_else(|| self.started.elapsed())
    }

    // The first terminal transition wins, including a reply racing cancellation.
    pub(crate) fn finish(&self, next: State) -> bool {
        self.tx.send_if_modified(|state| {
            if !matches!(state, State::Running) {
                return false;
            }
            self.elapsed.get_or_init(|| self.started.elapsed());
            *state = next;
            true
        })
    }

    pub fn cancel(&self) -> bool {
        self.finish(State::Cancelled)
    }
}

struct Job {
    message: String,
    progress: Progress,
}

impl Drop for Job {
    fn drop(&mut self) {
        self.progress.finish(State::Failed);
    }
}

pub(crate) struct Session {
    queue: Sender<Job>,
    timer: Sender<Option<Duration>>,
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.timer.send(None);
    }
}

impl Session {
    pub fn start(state: PathBuf, allowed: impl Fn() -> bool + Send + 'static) -> Option<Self> {
        Self::start_with_model(state, allowed, None)
    }

    pub(crate) fn start_with_model(
        state: PathBuf,
        allowed: impl Fn() -> bool + Send + 'static,
        model: Option<crate::settings::ai_plugins::Model>,
    ) -> Option<Self> {
        let slot = SLOTS.try_acquire().ok()?;
        let (queue, jobs) = mpsc::channel();
        let (timer, deadlines) = mpsc::channel();
        let clock = timer.clone();
        thread::Builder::new()
            .name("agent-text".into())
            .spawn(move || {
                let _slot = slot;
                let Some((mut child, route)) = launch(&state, model.as_ref()) else {
                    return;
                };
                #[cfg(windows)]
                let _job = super::win_job::JobHandle::for_child(&child);
                // Keep the process owner off both pipes so revocation and timeouts also
                // interrupt a stuck handshake, writer or unterminated RPC frame.
                let input = child.stdin.take().unwrap();
                let output = child.stdout.take().unwrap();
                if thread::Builder::new()
                    .name("agent-text-rpc".into())
                    .spawn(move || {
                        let mut rpc = Rpc {
                            input,
                            output: BufReader::new(output),
                        };
                        rpc.run(jobs, &state, route, allowed, &clock, model.as_ref());
                        let _ = clock.send(None);
                    })
                    .is_ok()
                {
                    let mut timeout = TURN;
                    while let Ok(Some(next)) = deadlines.recv_timeout(timeout) {
                        timeout = next;
                    }
                }
                let _ = child.kill();
                let _ = child.wait();
            })
            .ok()?;
        Some(Self { queue, timer })
    }

    pub fn send(&self, message: String) -> Option<Progress> {
        let progress = Progress::new();
        self.queue
            .send(Job {
                message,
                progress: progress.clone(),
            })
            .ok()?;
        Some(progress)
    }
}

fn launch(
    state: &Path,
    model: Option<&crate::settings::ai_plugins::Model>,
) -> Option<(std::process::Child, network::Snapshot)> {
    let cli = locate_pi_for(&settings::load(state)).ok()?;
    if cli.wsl {
        return None;
    }
    // pi includes its cwd in the model context even with a custom system prompt.
    // Use the volume root, never the authorized project or private state directory.
    let executable = std::env::current_exe().ok()?;
    let cwd = executable.ancestors().last()?;
    let mut args = vec![
        "--mode",
        "rpc",
        "--no-session",
        "--no-tools",
        "--no-extensions",
        "--no-mcp",
        "--no-skills",
        "--no-themes",
        "--no-prompt-templates",
        "--no-context-files",
        "--system-prompt",
        "You are a text-only assistant.",
        "--append-system-prompt",
        "Answer using only this conversation; no files or tools are available.",
        "--offline",
    ];
    if let Some(model) = model {
        args.extend(["--provider", &model.provider, "--model", &model.id]);
    }
    let mut cmd = build_pi_command(&cli, Some(cwd), None, &args, false);
    let cfg = network::load(state).ok()?;
    let route = cfg
        .launch(
            &mut cmd,
            &cfg.pi_scope(model.map(|m| m.provider.as_str()), None),
            false,
        )
        .ok()?;
    let child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    Some((child, route))
}

struct Rpc {
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

impl Rpc {
    fn write(&mut self, command: Value) -> Option<()> {
        writeln!(self.input, "{command}").ok()?;
        self.input.flush().ok()
    }

    fn event(&mut self) -> Option<Value> {
        let mut line = Vec::new();
        self.output
            .by_ref()
            .take(2 * 1024 * 1024)
            .read_until(b'\n', &mut line)
            .ok()?;
        if line.last() != Some(&b'\n') {
            return None;
        }
        serde_json::from_slice(&line).ok()
    }

    fn run(
        &mut self,
        jobs: Receiver<Job>,
        state: &Path,
        route: network::Snapshot,
        allowed: impl Fn() -> bool,
        clock: &Sender<Option<Duration>>,
        expected_model: Option<&crate::settings::ai_plugins::Model>,
    ) -> Option<()> {
        self.write(json!({"type":"get_state","id":"init"}))?;
        let init = self.event()?;
        if init["type"] != "response"
            || init["command"] != "get_state"
            || init["id"] != "init"
            || init["success"] != true
            || init["data"]["messageCount"] != 0
            || !init["data"]["sessionFile"].is_null()
        {
            return None;
        }
        let provider = init["data"]["model"]["provider"].as_str();
        if let Some(expected) = expected_model
            && (init["data"]["model"]["provider"] != expected.provider
                || init["data"]["model"]["id"] != expected.id)
        {
            return None;
        }
        for sequence in 1u64.. {
            let job = jobs.recv_timeout(IDLE).ok()?;
            clock.send(Some(TURN)).ok()?;
            let cfg = network::load(state).ok()?;
            if route.stale(&cfg, &cfg.pi_scope(provider, None))
                || !allowed()
                || !matches!(*job.progress.state(), State::Running)
            {
                return None;
            }
            let id = sequence.to_string();
            self.write(json!({"type":"prompt","id":id,"message":job.message}))?;
            let mut accepted = false;
            let mut reply = None;
            loop {
                let event = self.event()?;
                match event["type"].as_str()? {
                    "response"
                        if event["id"] == id
                            && event["command"] == "prompt"
                            && event["success"] == true
                            && event["data"]["disposition"] == "started" =>
                    {
                        accepted = true
                    }
                    "response" | "tool_execution_start" | "extension_ui_request" => return None,
                    "message_end" if accepted && event["message"]["role"] == "assistant" => {
                        reply = assistant_text(&event["message"]);
                    }
                    "agent_settled" if event["aborted"] == false => break,
                    "agent_settled" => return None,
                    _ => (),
                }
            }
            clock.send(Some(IDLE)).ok()?;
            job.progress.finish(State::Done(reply?));
        }
        None
    }
}

fn assistant_text(message: &Value) -> Option<Reply> {
    if !matches!(message["stopReason"].as_str(), Some("stop" | "length")) {
        return None;
    }
    let mut text = String::new();
    let mut truncated = message["stopReason"] == "length";
    for block in message["content"]
        .as_array()?
        .iter()
        .filter(|b| b["type"] == "text")
    {
        let part = block["text"].as_str()?;
        let end = part.floor_char_boundary(16384 - text.len());
        text.push_str(&part[..end]);
        if end < part.len() {
            truncated = true;
            break;
        }
    }
    (!text.is_empty()).then_some(Reply { text, truncated })
}
