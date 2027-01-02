//! Desktop-only computer use. Never route approvals through chat.answer or the remote poll.
use super::{Engine, SharedState, cua_driver::Driver, resolve_target};
use base64::{Engine as _, prelude::BASE64_STANDARD};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::path::Path;
use std::process::ChildStdin;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicU64, Ordering},
    mpsc,
};
use std::time::{Duration, Instant};

mod apps;
mod controls;
mod geometry;
mod hotkey;
mod overlay;
mod overlay_state;
mod policy;
mod preference;
mod submission;
pub use apps::computer_apps;
use overlay_state::OverlayPalette;
#[cfg(any(test, windows))]
use overlay_state::{disable_runtime, overlay_snapshot};
use policy::{Policy, Rule};
pub use preference::computer_settings;
#[cfg(windows)]
use preference::emergency_stop;
pub(super) use preference::{SUPPORTED, permit};

// Never hold the registry lock while cancelling jobs or releasing the last hotkey lease.
fn retire_expired() {
    let engines = super::runtime_slot().lock().unwrap().runtimes.clone();
    let mut retired = Vec::new();
    for engine in engines {
        if let Ok(mut shared) = engine.shared.lock()
            && let Some(session) = shared.computer.as_mut()
            && session.expired()
        {
            retired.push(std::mem::take(session));
        }
    }
    // Reap idle drivers only after detaching all sessions, outside their locks.
    drop(retired);
}

static NEXT: AtomicU64 = AtomicU64::new(1);
static EMERGENCY_EPOCH: AtomicU64 = AtomicU64::new(0);
static DESKTOP: Mutex<()> = Mutex::new(());
const NEW_WINDOW: &str = "应用出现新窗口，未执行操作。请重新列出窗口并确认目标。";
const OFFSCREEN: &str =
    "窗口已最小化或不在屏幕上，未执行操作。请手动恢复窗口后重新列出并确认目标。";
const WINDOW_CHANGED: &str = "目标窗口已变化，请重新获取应用列表";

#[derive(Clone, PartialEq, Debug)]
struct ScrollStep {
    window: Value,
    dy: i64,
}

struct ScrollGrant {
    step: ScrollStep,
    flexible: bool,
    remaining: u8,
}

impl ScrollGrant {
    fn consume(&mut self, step: &ScrollStep) -> bool {
        if self.remaining == 0
            || self.step.window != step.window
            || (!self.flexible && self.step.dy != step.dy)
        {
            return false;
        }
        self.remaining -= 1;
        true
    }
}

struct Job {
    id: String,
    highlight: Option<overlay::Target>,
    call: String,
    prompt: Value,
    decision: Option<mpsc::Sender<bool>>,
    read_target: Option<Value>,
    scroll_step: Option<ScrollStep>,
    automatic: bool,
    bundle: Option<String>,
    progress: Option<String>,
    cancelled: Arc<AtomicBool>,
}

impl Drop for Job {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release);
    }
}

#[derive(Default)]
pub(super) struct Session {
    pub(super) enabled: bool,
    epoch: u64,
    generation: u64,
    pause_id: u64,
    paused: bool,
    dispatched: bool,
    local_turn: bool,
    policy: Arc<Policy>,
    auto_scrolls: u8,
    job: Option<Job>,
    driver: Option<Driver>,
    apps: Value,
    slow_window: Option<u64>,
    // Turn-scoped: refreshing the app list must not permit a second submission.
    submitted: Option<submission::Submission>,
    controls: Option<controls::Snapshot>,
    replacement: Option<controls::Replacement>,
    // Only a matching read can lift this restriction. Relisting must not reset it.
    input_unverified: bool,
    scroll_check: controls::ScrollCheck,
    shot: Option<geometry::Shot>,
    preview: Option<(String, String)>,
    hotkey: bool,
    overlay: Option<overlay::Lease>,
    palette: OverlayPalette,
    grant: Vec<Value>,
    browse_remaining: Option<u8>,
    scroll: Option<ScrollGrant>,
    session_auto: bool,
    dir: std::path::PathBuf,
    recent: std::collections::VecDeque<Value>,
}

impl Session {
    // Bind permission to the local turn, not request time: a queued request must not
    // inherit a new epoch while emergency_stop is waiting for another session.
    fn expired(&self) -> bool {
        self.enabled && self.epoch != EMERGENCY_EPOCH.load(Ordering::Acquire)
    }

    fn record(&mut self, job: &Job, outcome: &str, hint: Option<&str>) {
        // Only explicit local metadata, never typed text, key values, control contents or images.
        self.recent
            .push_front(json!({"id":job.id, "title":job.prompt["title"],
            "target":job.prompt["target"], "point":job.prompt["point"], "outcome":outcome, "hint":hint}));
        self.recent.truncate(6);
    }

    pub(super) fn begin(&mut self, permit: Option<preference::Permit>) {
        // Session-level auto-approval survives turn boundaries in the same runtime,
        // but never survives emergency stop, global toggle-off or policy edits.
        let keep_auto = self.session_auto && self.enabled && !self.expired();
        *self = Self::default();
        if let Some(permit) = permit {
            self.epoch = permit.epoch;
            self.dir = permit.dir;
            self.session_auto = keep_auto;
            self.palette = permit.palette;
            self.hotkey = permit.hotkey;
            self.policy = permit.policy;
            self.auto_scrolls = 3;
            self.generation = NEXT.fetch_add(1, Ordering::Relaxed);
            self.pause_id = self.generation;
            self.enabled = true;
            self.local_turn = true;
        }
    }

    fn authorize(
        &mut self,
        action: &Action,
    ) -> Result<(bool, Option<Value>, Option<ScrollStep>), String> {
        let rule = action
            .identity
            .as_ref()
            .and_then(|app| self.policy.rule(app));
        if rule == Some(Rule::Block) {
            return Err("目标应用不可用".into());
        }
        // Ask-only listings hide even the window's display state until approval.
        if rule.is_none()
            && let Some(identity) = &action.identity
        {
            action.check_visibility(identity, &self.apps)?;
        }
        if (rule == Some(Rule::Allow) && action.identity.is_some())
            || (self.session_auto && rule.is_none())
        {
            return Ok((true, None, None));
        }
        let repeat = self.hotkey && rule.is_none();
        let read = action.read_target().filter(|_| repeat);
        let step = action.scroll_step().filter(|_| repeat);
        let mut automatic = self.automatic(read.as_ref(), step.as_ref());
        if !automatic && repeat && self.policy.auto_read {
            automatic = match action.command["do"].as_str() {
                Some("apps") => true,
                Some("tree") => action.identity.as_ref().is_some_and(valid_caption),
                Some("scroll") if step.is_some() && self.auto_scrolls > 0 => {
                    self.auto_scrolls -= 1;
                    true
                }
                _ => false,
            };
        }
        Ok((automatic, read, step))
    }

    fn automatic(&mut self, read: Option<&Value>, step: Option<&ScrollStep>) -> bool {
        let granted_read = read.is_some_and(|w| self.grant.contains(w));
        if let Some(remaining) = &mut self.browse_remaining {
            if granted_read {
                return true;
            }
            if *remaining > 0 && step.is_some_and(|s| self.grant.contains(&s.window)) {
                *remaining -= 1;
                return true;
            }
            // Leaving the selected windows or requesting any other operation ends browsing.
            self.browse_remaining = None;
        }
        if let Some(grant) = &mut self.scroll {
            if step.is_some_and(|s| grant.consume(s)) {
                return true;
            }
            if read != Some(&grant.step.window) {
                self.scroll = None;
            }
        }
        granted_read
    }

    fn clear_targets(&mut self) {
        self.grant.clear();
        self.browse_remaining = None;
        self.scroll = None;
        self.apps = Value::Null;
        self.shot = None;
        self.controls = None;
        self.replacement = None;
        self.scroll_check = controls::ScrollCheck::Idle;
        self.slow_window = None;
    }

    pub(super) fn stop(&mut self) {
        self.local_turn = false;
        self.paused = false;
        self.overlay = None;
        self.job = None;
        self.clear_targets();
        self.driver = None;
    }

    pub(super) fn observe(&mut self, event: &Value) {
        match event["kind"].as_str() {
            Some("settled") => self.stop(),
            Some("planning") if event["enabled"] == true => self.stop(),
            Some("tool_end")
                if self
                    .job
                    .as_ref()
                    .is_some_and(|j| j.call == event["toolCallId"]) =>
            {
                self.stop()
            }
            _ => {}
        }
    }

    pub(super) fn snapshot(&self) -> Value {
        if self.expired() {
            return json!({"enabled":false});
        }
        json!({"enabled":self.enabled, "hotkey":self.hotkey, "recent":self.recent,
            "sessionAuto":self.session_auto,
            "overlay":self.local_turn.then_some(self.overlay.is_some()),
            "pauseId":self.local_turn.then_some(self.pause_id),
            "paused":self.paused,
            "finishing":self.paused && self.dispatched && self.job.is_some(),
            "point":self.job.as_ref().map(|j| &j.prompt["point"]),
            "grant":self.grant.first().map(window_label),
            "browseRemaining":self.browse_remaining,
            "grantedWindows":self.grant.iter().map(window_option).collect::<Vec<_>>(),
            "scroll":self.scroll.as_ref().map(|g|json!({"target":window_label(&g.step.window),
                "window":g.step.window["window"],"remaining":g.remaining,
                "step":if g.flexible { "上下小步滚动".to_owned() } else { scroll_label(g.step.dy) }})),
            "operationTarget": self.job.as_ref().filter(|j| j.decision.is_none()).map(|j| &j.prompt["target"]),
            "operation": self.job.as_ref().filter(|j| j.decision.is_none()).map(|j| &j.prompt["title"]),
            "progress": self.job.as_ref().and_then(|j| j.progress.as_ref()),
            "running":!self.paused && self.job.as_ref().is_some_and(|j| j.decision.is_none()),
            "pending":self.job.as_ref().filter(|j| j.decision.is_some()).map(|j| &j.prompt),
            "previewId":self.preview.as_ref().map(|(id,_)|id)})
    }

    fn detach(&mut self) -> Self {
        // Cancel before handing the (potentially blocking) driver cleanup to the caller.
        self.job = None;
        std::mem::take(self)
    }

    fn set_paused(&mut self, id: u64, paused: bool) -> Result<(), String> {
        if !self.local_turn || self.expired() || self.pause_id != id || self.paused == paused {
            return Err("操作已过期".into());
        }
        self.paused = paused;
        self.pause_id = NEXT.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }

    fn control(&mut self, body: &Value) -> Result<Value, String> {
        if self.expired() {
            *self = Self::default();
            return Err("电脑操作已紧急停止".into());
        }
        match body["action"].as_str() {
            Some("pause" | "resume") => {
                self.set_paused(
                    body["id"].as_u64().ok_or("操作已过期")?,
                    body["action"] == "pause",
                )?;
            }
            Some("revoke") => {
                let grant = std::mem::take(&mut self.grant);
                let browsing = self.browse_remaining.take().is_some();
                let cancelled = self.job.as_ref().is_some_and(|job| {
                    let reading = job.read_target.as_ref().is_some_and(|w| grant.contains(w));
                    let scrolling = browsing && job.automatic && job.scroll_step.is_some();
                    job.decision.is_none() && (reading || scrolling)
                });
                if cancelled && let Some(job) = self.job.take() {
                    self.record(&job, "已取消", None);
                }
            }
            Some("revokeScroll") => {
                if self.scroll.take().is_some()
                    && self
                        .job
                        .as_ref()
                        .is_some_and(|j| j.decision.is_none() && j.scroll_step.is_some())
                    && let Some(job) = self.job.take()
                {
                    self.record(&job, "已取消", None);
                }
            }
            Some("revokeSession") => {
                self.session_auto = false;
            }
            Some(
                "allow" | "allowTree" | "allowBrowse" | "allowScroll" | "allowSession" | "allowAlways"
                | "deny",
            ) => {
                let job = self
                    .job
                    .as_mut()
                    .filter(|j| j.id == body["id"])
                    .ok_or("操作已过期")?;
                if self.paused && body["action"] != "deny" {
                    return Err("电脑操作已暂停".into());
                }
                let mut next_policy = None;
                if body["action"] == "allowAlways" {
                    let bundle = job
                        .bundle
                        .as_deref()
                        .ok_or("此操作没有指定应用，请使用当前会话不再授权")?;
                    next_policy = Some(preference::allow_app(&self.dir, bundle)?);
                }
                let browse = body["action"] == "allowBrowse";
                let grant = if browse || body["action"] == "allowTree" {
                    if !self.hotkey {
                        return Err("紧急停止快捷键不可用".into());
                    }
                    let current = job
                        .read_target
                        .as_ref()
                        .ok_or("只能持续读取指定窗口的控件")?;
                    Some(read_grant(current, &self.apps, body.get("extraWindows"))?)
                } else {
                    None
                };
                let scroll = if body["action"] == "allowScroll" {
                    if !self.hotkey {
                        return Err("紧急停止快捷键不可用".into());
                    }
                    let flexible = body["flexible"] == true;
                    Some(ScrollGrant {
                        step: job.scroll_step.clone().ok_or("只能重复小步纵向滚动")?,
                        flexible,
                        remaining: if flexible { 5 } else { 2 },
                    })
                } else {
                    None
                };
                job.decision
                    .take()
                    .ok_or("操作已处理")?
                    .send(body["action"] != "deny")
                    .map_err(|_| "操作已取消")?;
                if let Some(policy) = next_policy {
                    self.policy = policy;
                }
                if body["action"] == "allowSession" {
                    self.session_auto = true;
                }
                if let Some(grant) = grant {
                    self.grant = grant;
                    self.browse_remaining = browse.then_some(3);
                    if browse {
                        self.scroll = None;
                    }
                }
                if scroll.is_some() {
                    self.scroll = scroll;
                }
            }
            Some("preview") => {
                let (_, png) = self
                    .preview
                    .as_ref()
                    .filter(|(id, _)| body["id"] == *id)
                    .ok_or("截图已过期")?;
                return Ok(json!({"ok":true,"image":format!("data:image/png;base64,{png}")}));
            }
            _ => return Err("不支持的电脑操作".into()),
        }
        Ok(json!({"ok":true}))
    }
}

pub fn computer(body: &Value) -> Result<Value, String> {
    body["runtimeId"]
        .as_u64()
        .ok_or("未指定电脑操作所属运行时")?;
    let engine = resolve_target(body)?.ok_or("运行时已关闭")?;
    let mut shared = engine.shared.lock().unwrap();
    let session = shared.computer.as_mut().ok_or("当前运行时不支持电脑操作")?;
    if body["action"] == "disable" {
        let retired = session.detach();
        drop(shared);
        drop(retired);
        return Ok(json!({"ok":true}));
    }
    session.control(body)
}

// Do not let a title, app name or partial match redirect an approved operation.
fn eligible(app: &Value) -> bool {
    app["pid"]
        .as_u64()
        .is_some_and(|pid| pid > 0 && pid != u64::from(std::process::id()))
        && app["administrator"] != true
        && ["app", "bundle"].iter().all(|key| {
            !app[key]
                .as_str()
                .unwrap_or("")
                .to_lowercase()
                .contains("pideck")
        })
}

fn target(apps: &Value, window: u64) -> Option<Value> {
    for app in apps["apps"].as_array()?.iter().filter(|app| eligible(app)) {
        if let Some(w) = app["windows"]
            .as_array()?
            .iter()
            .find(|w| w["window"] == window && w["unavailable"] != true)
        {
            return Some(
                json!({"window":window,"pid":app["pid"],"app":app["app"],"bundle":app["bundle"],"title":w["title"]}),
            );
        }
    }
    None
}

fn window_label(identity: &Value) -> String {
    let app = identity["app"].as_str().unwrap_or("应用");
    let title = identity["title"].as_str().unwrap_or("无标题");
    format!("{app} · {title}")
        .replace(['\r', '\n'], " ")
        .chars()
        .take(120)
        .collect()
}

fn window_option(identity: &Value) -> Value {
    json!({"window":identity["window"], "title":identity["title"]})
}

fn process_windows<'a>(current: &'a Value, apps: &'a Value) -> impl Iterator<Item = &'a Value> {
    apps["apps"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(move |a| {
            eligible(a)
                && ["pid", "app", "bundle"]
                    .iter()
                    .all(|key| a[key] == current[key])
        })
        .flat_map(|app| app["windows"].as_array().into_iter().flatten())
}

// The approved apps snapshot is immutable while a job is pending. Never accept an
// identity from the UI, or extend the selection to windows discovered later.
fn siblings(current: &Value, apps: &Value) -> Vec<Value> {
    let mut options = Vec::new();
    for w in process_windows(current, apps) {
        let Some(id) = w["window"]
            .as_u64()
            .filter(|&id| id > 0 && id <= 9_007_199_254_740_991)
        else {
            continue;
        };
        if current["window"] == id
            || w["unavailable"] == true
            || !valid_caption(w)
            || options.iter().any(|v: &Value| v["window"] == id)
        {
            continue;
        }
        let mut identity = current.clone();
        identity["window"] = json!(id);
        identity["title"] = w["title"].clone();
        options.push(identity);
        if options.len() == 32 {
            break;
        }
    }
    options
}

fn read_grant(current: &Value, apps: &Value, extra: Option<&Value>) -> Result<Vec<Value>, String> {
    let mut grant = vec![current.clone()];
    let Some(extra) = extra else { return Ok(grant) };
    let mut offered = siblings(current, apps);
    let invalid = "请选择列表中的同一应用窗口";
    for id in extra.as_array().ok_or(invalid)? {
        let index = offered
            .iter()
            .position(|w| w["window"] == *id)
            .ok_or(invalid)?;
        grant.push(offered.swap_remove(index));
    }
    Ok(grant)
}

fn valid_caption(identity: &Value) -> bool {
    // Windows driver captions may be truncated at 511 UTF-16 units.
    identity["title"]
        .as_str()
        .is_some_and(|title| !title.trim().is_empty() && title.encode_utf16().count() < 511)
}

#[derive(Default)]
struct Action {
    known_windows: HashSet<u64>,
    wait: Option<controls::Wait>,
    submission: Option<submission::Submission>,
    repeat_tree: bool,
    command: Value,
    prompt: Value,
    identity: Option<Value>,
    check: Option<controls::Check>,
    shot: Option<geometry::Shot>,
}

impl Action {
    fn check_visibility(&self, identity: &Value, apps: &Value) -> Result<(), String> {
        // v3 can still expose controls at invalid coordinates when minimized.
        if self.command["do"] != "tree"
            && process_windows(identity, apps)
                .any(|w| w["window"] == identity["window"] && w["onScreen"] == false)
        {
            return Err(OFFSCREEN.into());
        }
        Ok(())
    }

    fn verify_window(&self, identity: &Value, apps: &Value, policy: &Policy) -> Result<(), String> {
        if policy.rule(identity) == Some(Rule::Block)
            || target(apps, self.command["window"].as_u64().unwrap()).as_ref() != Some(identity)
        {
            return Err(WINDOW_CHANGED.into());
        }
        // A modal can leave its parent unchanged. Compare all handles, including untitled
        // windows and those outside the approval picker's 32-item limit. Reveal no new IDs.
        if process_windows(identity, apps)
            .filter_map(|w| w["window"].as_u64())
            .any(|id| id != 0 && !self.known_windows.contains(&id))
        {
            return Err(NEW_WINDOW.into());
        }
        self.check_visibility(identity, apps)?;
        self.verify_native(identity)
    }

    fn verify_native(&self, identity: &Value) -> Result<(), String> {
        if !apps::available(&identity["pid"], identity) {
            return Err(WINDOW_CHANGED.into());
        }
        #[cfg(all(windows, target_arch = "x86_64", not(test)))]
        if self.command["do"] != "tree" && apps::minimized(identity["window"].as_u64().unwrap()) {
            return Err(OFFSCREEN.into());
        }
        Ok(())
    }

    fn highlight(&self) -> Option<overlay::Target> {
        let identity = self.identity.as_ref().filter(|w| valid_caption(w))?;
        let title = identity["title"].as_str()?;
        let point = if self.command["do"] == "click" {
            Some((self.command["x"].as_f64()?, self.command["y"].as_f64()?))
        } else {
            None
        };
        Some(overlay::Target {
            hwnd: identity["window"].as_u64()?.try_into().ok()?,
            pid: identity["pid"].as_u64()?.try_into().ok()?,
            title: title.into(),
            frame: self.shot.map(|shot| shot.frame),
            point,
        })
    }

    fn scroll_step(&self) -> Option<ScrollStep> {
        let dy = self.command["dy"].as_i64()?;
        if self.command["do"] != "scroll"
            || self.command["mayDisturb"] == true
            || self.command.get("dx").is_some_and(|dx| dx != 0)
            // v3 takes logical points, not wheel ticks. Tiny deltas can round to zero lines.
            || !matches!(dy.unsigned_abs(), 48 | 96 | 144)
        {
            return None;
        }
        Some(ScrollStep {
            window: self.identity.clone().filter(valid_caption)?,
            dy,
        })
    }

    // A filtered query must never silently become consent to read the entire window.
    fn read_target(&self) -> Option<Value> {
        if self.command["do"] == "tree"
            && self.command.get("role").is_none()
            && self.command.get("label").is_none()
        {
            self.identity.clone().filter(valid_caption)
        } else {
            None
        }
    }
}

fn scroll_label(dy: i64) -> String {
    format!(
        "向{}滚动 {} 逻辑点",
        if dy > 0 { "下" } else { "上" },
        dy.unsigned_abs()
    )
}

fn details(command: &Value, identity: &Value) -> String {
    let mut lines = vec![format!(
        "窗口 #{} · PID {}\n{} · {}",
        identity["window"],
        identity["pid"],
        identity["app"].as_str().unwrap_or("应用"),
        identity["title"].as_str().unwrap_or("无标题")
    )];
    for (key, label) in [
        ("ref", "控件编号"),
        ("role", "类型"),
        ("label", "名称"),
        ("menu", "菜单路径"),
        ("key", "按键"),
    ] {
        if let Some(value) = command.get(key) {
            lines.push(format!("{label}：{value}"));
        }
    }
    match command["do"].as_str() {
        Some("type") => {
            let mode = if command["replace"] == true {
                "替换已有内容"
            } else {
                "输入内容"
            };
            lines.push(format!("{mode}：{}", command["text"]));
        }
        Some("click") => lines.push(format!(
            "相对窗口左上角：横坐标 {}，纵坐标 {}",
            command["x"], command["y"]
        )),
        Some("scroll") => {
            for (key, positive, negative) in [("dy", "下", "上"), ("dx", "右", "左")] {
                if let Some(n) = command[key].as_f64().filter(|n| *n != 0.0) {
                    lines.push(format!(
                        "向{}滚动 {} 逻辑点",
                        if n < 0.0 { negative } else { positive },
                        n.abs()
                    ));
                }
            }
        }
        Some("screenshot") => lines.push("截图将发送给模型并保留在对话中。".into()),
        _ => {}
    }
    lines.join("\n")
}

// Keep the AT-SPI boundary independent of model-facing tool registration.
fn linux_command(cmd: &Value) -> bool {
    match cmd["do"].as_str() {
        Some("apps" | "status" | "tree") => true,
        Some("press" | "type") => {
            cmd["ref"].is_string()
                && cmd.get("menu").is_none()
                && cmd["mayDisturb"] != true
                && (cmd["do"] == "press" || cmd["replace"] == true)
        }
        _ => false,
    }
}

fn prepare(request: &Value, apps: &Value) -> Result<Action, String> {
    let verb = request["verb"].as_str().ok_or("缺少操作")?;
    let (title, fields) = match verb {
        "status" => ("检查桌面与锁屏状态", ""),
        "apps" => ("读取应用列表和窗口标题", ""),
        "tree" => (
            "读取控件和文本",
            "window role label waitForLabel waitUntilGone waitForTextChange",
        ),
        "screenshot" => ("截取窗口并发送给模型", "window"),
        "press" => ("按下控件或菜单", "window ref role label menu mayDisturb"),
        "type" => ("输入文字", "window ref role label text replace mayDisturb"),
        "key" => ("发送按键", "window ref role label key mayDisturb"),
        "scroll" => ("滚动窗口", "window dx dy mayDisturb"),
        "click" => ("点击坐标", "window x y mayDisturb"),
        "close_menu" => ("关闭菜单", "window"),
        _ => return Err("不支持此电脑操作".into()),
    };
    let args = request["args"].as_object().ok_or("缺少操作参数")?;
    for (key, val) in args {
        if !fields.split_ascii_whitespace().any(|field| field == key)
            || !match key.as_str() {
                "window" => val.as_u64().is_some_and(|n| n > 0),
                "replace" | "mayDisturb" => val.is_boolean(),
                "x" | "y" => val.as_f64().is_some_and(|n| (0.0..=100000.0).contains(&n)),
                "dx" | "dy" => val.as_f64().is_some_and(|n| n.abs() <= 10000.0),
                _ => val.as_str().is_some_and(|s| {
                    !s.is_empty()
                        && !s.contains('\0')
                        && s.chars().count() <= if key == "text" { 2000 } else { 256 }
                }),
            }
        {
            return Err("无效的电脑操作参数".into());
        }
    }
    let has = |key: &str| args.contains_key(key);
    let element = has("ref") || has("role") || has("label");
    if !match verb {
        "press" => element || has("menu"),
        "type" => element && has("text"),
        "key" => has("key"),
        "click" => has("x") && has("y"),
        "scroll" => ["dx", "dy"].iter().any(|k| {
            args.get(*k)
                .and_then(Value::as_f64)
                .is_some_and(|n| n != 0.0)
        }),
        _ => true,
    } {
        return Err("操作参数不完整，请先读取控件树".into());
    }
    let mut command = request["args"].clone();
    // Wait predicates are local metadata, never driver parameters or part of a ref query.
    if verb == "tree" {
        let params = command.as_object_mut().unwrap();
        let count = ["waitForLabel", "waitUntilGone", "waitForTextChange"]
            .into_iter()
            .filter(|k| params.remove(*k).is_some())
            .count();
        if count > 1 || (count == 1 && element) {
            return Err("仅完整读取可指定一个等待条件，不能与筛选同时使用".into());
        }
    }
    command["do"] = json!(verb);
    if verb == "screenshot" {
        command["size"] = json!(960);
    }
    let (identity, detail) = if fields.is_empty() {
        (None, "结果将发送给模型并保留在对话中。".to_string())
    } else {
        let window = command["window"].as_u64().ok_or("请指定窗口编号")?;
        let identity = target(apps, window)
            .ok_or("请先调用 cua_apps 确认目标，不能操作 PiDeck 或管理员窗口")?;
        command["app"] = json!(identity["pid"].to_string());
        let detail = details(&command, &identity);
        (Some(identity), detail)
    };
    let title = match verb {
        "type" if command["replace"] == true => "替换控件内容",
        "press" if has("menu") => "选择菜单项",
        "press" => "按下控件",
        "tree" if element => "筛选控件和文本",
        "scroll" if command["dx"].as_f64().unwrap_or_default() == 0.0 => {
            if command["dy"].as_f64().unwrap_or_default() > 0.0 {
                "向下滚动"
            } else {
                "向上滚动"
            }
        }
        _ => title,
    };
    let level = match verb {
        "apps" | "tree" | "status" => "只读",
        "scroll" if command["mayDisturb"] != true => "滚动",
        _ => "逐次确认",
    };
    let prompt = json!({"title":title, "level":level, "detail":detail, "target":identity.as_ref().map(window_label),
        "point":(verb=="click").then(|| json!({"x":command["x"],"y":command["y"]})),
        "disturb":command["mayDisturb"]==true,
        "background":fields.contains("mayDisturb") && command["mayDisturb"]!=true});
    let known_windows = identity
        .iter()
        .flat_map(|w| process_windows(w, apps))
        .filter_map(|w| w["window"].as_u64())
        .collect();
    Ok(Action {
        command,
        prompt,
        identity,
        known_windows,
        ..Action::default()
    })
}

fn run(
    driver: &mut Option<Driver>,
    dir: &Path,
    action: &mut Action,
    policy: &Policy,
    started: Instant,
    checkpoint: &dyn Fn(Option<u64>) -> Result<Option<u64>, String>,
    stopped: &dyn Fn() -> bool,
    progress: &dyn Fn(String),
) -> Result<(Value, Option<Vec<u8>>), String> {
    let mut waited = Duration::ZERO;
    let (max_retries, budget) = if action.wait.is_some() {
        (8, Duration::from_secs(5))
    } else {
        (2, Duration::from_secs(2))
    };
    let mut retries =
        (0..max_retries).map(|i| Duration::from_millis(if i == 0 { 250 } else { 500 }));
    let mut previous_absence = false;
    let mut first_read = None;
    loop {
        // Leave room for the last 45 s driver call before pi's 310 s RPC timeout.
        if started.elapsed() >= Duration::from_secs(255) || waited >= Duration::from_secs(90) {
            return Err("电脑操作等待超时，请重新发起任务".into());
        }
        let Some(revision) = checkpoint(None)? else {
            // Never hold DESKTOP or the session lock while paused.
            if waited.is_zero() {
                progress(String::new());
            }
            let since = Instant::now();
            std::thread::sleep(Duration::from_millis(50));
            waited += since.elapsed();
            continue;
        };
        let _guard = DESKTOP
            .try_lock()
            .map_err(|_| "其他会话正在操作电脑，请稍后重试")?;
        if stopped() {
            return Err("操作已停止".into());
        }
        if driver.is_none() {
            *driver = Some(super::cua_driver::start(dir, stopped, progress)?);
            progress(String::new());
        }
        let driver = driver.as_mut().unwrap();
        if checkpoint(None)? != Some(revision) {
            continue;
        }
        if let Some(identity) = &action.identity {
            progress("正在核对窗口身份和标题".into());
            let (apps, _) = driver.call(&json!({"do":"apps"}), stopped)?;
            action.verify_window(identity, &apps, policy)?;
            if matches!(action.command["do"].as_str(), Some("screenshot" | "click")) {
                let window = process_windows(identity, &apps)
                    .find(|w| w["window"] == identity["window"])
                    .ok_or(WINDOW_CHANGED)?;
                let current = geometry::Shot::capture(identity, window)?;
                if action.command["do"] == "click" {
                    if action.shot != Some(current) {
                        return Err(WINDOW_CHANGED.into());
                    }
                } else {
                    action.shot = Some(current);
                }
            }
            if let Some(check) = &action.check {
                if checkpoint(None)? != Some(revision) {
                    continue;
                }
                progress("正在核对控件是否变化".into());
                let (tree, _) = driver.call(&check.query, stopped)?;
                // The window can be minimized or disabled while controls are being read.
                action.verify_native(identity)?;
                check.verify(&action.command, &identity["title"], &tree)?;
                action.submission = check.submission(&action.command, identity, &tree);
            }
        }

        // A pause/resume during validation invalidates *all* checks, even if already resumed.
        if checkpoint(Some(revision))? != Some(revision) {
            continue;
        }
        #[cfg(all(windows, not(test)))]
        if action.command["do"] == "click" {
            action
                .shot
                .ok_or(WINDOW_CHANGED)?
                .verify_dispatch(&action.command)?;
        }
        let since = first_read.get_or_insert_with(Instant::now);
        let (mut result, bytes) = driver.call(&action.command, stopped)?;
        if action.command["do"] == "screenshot" {
            let identity = action.identity.as_ref().ok_or(WINDOW_CHANGED)?;
            action.verify_native(identity)?;
            action
                .shot
                .ok_or(WINDOW_CHANGED)?
                .verify_image(identity, &result)?;
        }
        if action.command["do"] == "tree"
            && let Some(identity) = &action.identity
        {
            if result["window"]["window"] != identity["window"]
                || result["window"]["title"] != identity["title"]
            {
                return Err(WINDOW_CHANGED.into());
            }
            if let Some(obj) = result.as_object_mut() {
                obj.remove("formObservation");
            }
            let observation = action
                .submission
                .as_ref()
                .map(|form| form.observe(identity, &action.command, &result));
            if let Some(hint) = observation {
                result["formObservation"] = json!(hint);
            }
            let interrupted = observation == Some("errorHint");
            // Only a repeat-authorized read can wait for loading. Never replay an action.
            let pending = match &action.wait {
                Some(wait) => !wait.matched(&result, &mut previous_absence),
                None => result["elements"].as_array().is_some_and(Vec::is_empty),
            };
            if pending
                && !interrupted
                && action.repeat_tree
                && let Some(delay) = retries.next()
                && since.elapsed() + delay <= budget
            {
                drop(_guard);
                progress("正在等待应用加载控件".into());
                std::thread::sleep(delay);
                continue;
            }
            if action.wait.is_some() {
                result["waitStatus"] = json!(if interrupted {
                    "interrupted"
                } else if !pending {
                    "matched"
                } else if action.repeat_tree {
                    "timedOut"
                } else {
                    "singleRead"
                });
            }
        }
        return model_reply(
            action.command["do"].as_str().unwrap_or_default(),
            result,
            bytes,
        );
    }
}

// A v3 action can include field values, focus, other windows and even a screenshot.
// Approval covers the action, not a new read. Construct receipts from known values only.
fn model_reply(
    verb: &str,
    result: Value,
    bytes: Option<Vec<u8>>,
) -> Result<(Value, Option<Vec<u8>>), String> {
    let did = result["did"].as_str().unwrap_or_default();
    let receipt = match verb {
        "screenshot" if bytes.is_some() => return Ok((result, bytes)),
        "apps" | "tree" => result,
        // A missing desktop or dependency is not evidence of an unlocked screen.
        "status" if result["ready"].is_boolean() => json!({"system":"linux",
            "ready":result["ready"],"locked":if result["ready"]==true || result["locked"]==true {
                result["locked"].as_bool()
            } else {None}}),
        // macOS includes the full path of the responsible TCC holder. Never forward it.
        "status" => json!({"system":result["system"],"locked":result["locked"],
            "permissions":result["permissions"].as_array().into_iter().flatten().map(|p|
                json!({"id":p["id"],"granted":p["granted"]})).collect::<Vec<_>>() }),
        "scroll" if did == "scrolled" => json!({"did":"scrolled"}),
        "click" if did == "clicked" => json!({"did":"clicked"}),
        "type" if matches!(did, "replaced" | "typed" | "added at the end") => {
            let arrived = match result["arrived"].as_str() {
                Some("yes") => "yes",
                Some("changed") => "changed",
                _ => "unknown",
            };
            json!({"did":did, "arrived":arrived})
        }
        "press" | "key" | "close_menu" if !did.is_empty() => {
            let status = match did {
                "pressed" | "opened" | "closed" | "selected" => did,
                "nothing: no menu is open in a window of its own" => "no open menu",
                _ if did.starts_with("sent ") => "sent",
                _ => "handled",
            };
            let mut receipt = json!({"did":status});
            if result["slow"] == true {
                receipt["slow"] = json!(true);
            }
            receipt
        }
        _ => return Err("无法确认驱动结果，请先核对窗口，不要重复操作".into()),
    };
    Ok((receipt, None))
}

fn reply(pipe: &Mutex<Option<ChildStdin>>, id: &Value, value: String) {
    let _ = Engine::write_to(
        pipe,
        &json!({"type":"extension_ui_response","id":id,"value":value}),
    );
}

pub(super) fn handle(
    msg: &Value,
    state: &Arc<Mutex<SharedState>>,
    pipe: &Arc<Mutex<Option<ChildStdin>>>,
    dir: &Path,
) -> bool {
    if msg["type"] != "extension_ui_request"
        || msg["method"] != "input"
        || msg["title"] != "nsh.computer.v1"
    {
        return false;
    }
    let id = msg["id"].clone();
    let raw = msg["placeholder"].as_str().unwrap_or_default();
    let mut shared = state.lock().unwrap();
    let allowed = shared.streaming
        && !shared.planning
        && shared
            .computer
            .as_ref()
            .is_some_and(|s| s.local_turn && s.enabled && !s.expired());
    if raw == "enabled" {
        drop(shared);
        reply(pipe, &id, if allowed { "yes" } else { "no" }.into());
        return true;
    }
    let (tx, rx) = mpsc::channel();
    let token = NEXT.fetch_add(1, Ordering::Relaxed).to_string();
    let cancelled = Arc::new(AtomicBool::new(false));
    let setup = (|| -> Result<_, String> {
        if !allowed {
            return Err("请在「设置 → 通用」开启电脑操作后重新发送消息".into());
        }
        if raw.len() > 16384 {
            return Err("请求过长".into());
        }
        let request: Value = serde_json::from_str(raw).map_err(|_| "无效操作")?;
        if request["verb"] == "screenshot"
            && shared
                .model
                .as_ref()
                .is_some_and(|m| m["supportsImages"] == false)
        {
            return Err("当前模型不支持截图，请使用控件树".into());
        }
        let session = shared.computer.as_mut().unwrap();
        if session.job.is_some() {
            return Err("请等待上一项电脑操作结束".into());
        }
        if session.submitted.is_some()
            && !matches!(
                request["verb"].as_str(),
                Some("tree" | "apps" | "status" | "screenshot")
            )
        {
            return Err("已发出表单操作，本轮只能查看结果。不要重复提交，请核对后告知用户".into());
        }
        if session.input_unverified && request["verb"] != "tree" {
            if session.replacement.is_some() {
                return Err("请先重新读取原窗口，使用相同筛选条件核对输入，不要重复输入".into());
            }
            if !matches!(
                request["verb"].as_str(),
                Some("apps" | "status" | "screenshot")
            ) {
                return Err("输入未通过核对，本轮只能查看，请停止操作并告知用户".into());
            }
        }
        // A preview may outlive a turn, but targeting data is single-use, even on rejection.
        let shot = session.shot.take();
        let mut action = prepare(&request, &session.apps)?;
        if action.command["do"] == "tree" {
            action.submission = session.submitted.clone();
        }
        if action.command["do"] == "click" {
            let shot = shot.ok_or("请先获取同一窗口的新截图，再确认点击位置")?;
            let (preview_id, _) = session.preview.as_ref().ok_or(WINDOW_CHANGED)?;
            action.prompt["clickPreview"] = shot.click_preview(&action.command, preview_id)?;
            action.shot = Some(shot);
        }
        action.wait =
            controls::Wait::bind(&request["args"], &action.command, session.controls.as_ref())?;
        let replacement = action.bind_control(session.controls.as_ref())?;
        if cfg!(target_os = "linux") && !linux_command(&action.command) {
            return Err("Linux 仅支持读取、按下控件或替换字段文字".into());
        }
        let call = request["call"].as_str().ok_or("缺少调用编号")?.into();
        let (automatic, read_target, scroll_step) = session.authorize(&action)?;
        action.repeat_tree = automatic
            && read_target.is_some()
            && (action.wait.is_some()
                || session
                    .slow_window
                    .is_some_and(|id| action.command["window"] == id));
        action.prompt["canAllowScroll"] = json!(scroll_step.is_some());
        if !automatic && let Some(current) = &read_target {
            action.prompt["otherWindows"] = json!(
                siblings(current, &session.apps)
                    .iter()
                    .map(window_option)
                    .collect::<Vec<_>>()
            );
        }
        action.prompt["id"] = json!(token);
        let bundle = action
            .identity
            .as_ref()
            .and_then(|i| i["bundle"].as_str())
            .and_then(policy::executable);
        action.prompt["appBundle"] = json!(bundle);
        action.prompt["canAllowTree"] = json!(read_target.is_some());
        let decision = if automatic {
            let _ = tx.send(true);
            None
        } else {
            Some(tx)
        };
        if session.overlay.is_none() {
            session.overlay = overlay::acquire().ok();
        }
        session.dispatched = false;
        session.job = Some(Job {
            id: token.clone(),
            highlight: (!automatic).then(|| action.highlight()).flatten(),
            call,
            scroll_step,
            prompt: action.prompt.take(),
            decision,
            read_target,
            automatic,
            bundle,
            progress: None,
            cancelled: cancelled.clone(),
        });
        let prior = session
            .replacement
            .take()
            .or_else(|| session.controls.as_ref()?.refresh(&action.command));
        Ok((
            action,
            replacement,
            prior,
            std::mem::take(&mut session.scroll_check),
            session.driver.take(),
            session.epoch,
            session.policy.clone(),
        ))
    })();
    drop(shared);
    let (mut action, replacement, previous, mut scroll_check, mut driver, emergency_epoch, policy) =
        match setup {
            Ok(pair) => pair,
            Err(error) => {
                reply(pipe, &id, json!({"error":error}).to_string());
                return true;
            }
        };
    let (state, pipe, dir) = (state.clone(), pipe.clone(), dir.to_owned());
    // Waiting for approval must never block pi's stdout reader or hold a session lock.
    std::thread::spawn(move || {
        let stopped = || {
            cancelled.load(Ordering::Acquire)
                || EMERGENCY_EPOCH.load(Ordering::Acquire) != emergency_epoch
        };
        let started = Instant::now();
        let checkpoint = |dispatch: Option<u64>| {
            let mut shared = state.lock().unwrap();
            let session = shared
                .computer
                .as_mut()
                .filter(|s| !s.expired() && s.job.as_ref().is_some_and(|j| j.id == token))
                .ok_or("操作已停止")?;
            if session.paused {
                return Ok(None);
            }
            if dispatch == Some(session.pause_id) {
                if started.elapsed() >= Duration::from_secs(255) {
                    return Err("电脑操作等待超时，请重新发起任务".into());
                }
                session.dispatched = true;
                session.job.as_mut().unwrap().progress = Some("正在等待应用响应".into());
            }
            Ok(Some(session.pause_id))
        };
        let decision = rx.recv_timeout(Duration::from_secs(90));
        let mut result = match decision {
            Ok(true) => run(
                &mut driver,
                &dir,
                &mut action,
                &policy,
                started,
                &checkpoint,
                &stopped,
                &|message| {
                    if let Some(session) = state.lock().unwrap().computer.as_mut()
                        && let Some(job) = session.job.as_mut().filter(|j| j.id == token)
                    {
                        // Progress outside dispatch also covers the gap between two reads.
                        session.dispatched = false;
                        job.progress = (!message.is_empty()).then_some(message);
                    }
                },
            ),
            Ok(false) => Err("用户拒绝了操作，请停止，不要重试".into()),
            Err(mpsc::RecvTimeoutError::Timeout) => Err("操作已取消或审批超时".into()),
            Err(mpsc::RecvTimeoutError::Disconnected) => Err("操作已取消".into()),
        };
        let verb = action.command["do"].as_str().unwrap_or_default();
        let query = (verb == "tree").then(|| action.command.clone());
        let mut local_apps = None;
        if verb == "apps" {
            result = result.and_then(|(mut raw, _)| {
                let visible = policy.list(&mut raw)?;
                local_apps = Some(raw);
                Ok((visible, None))
            });
        }
        if let Ok((value, _)) = &mut result {
            scroll_check.observe(&action.command, value);
        }
        // Compare raw refs before the new snapshot replaces them with scoped aliases.
        let checking_form = previous.is_some();
        let readback = previous
            .as_ref()
            .and_then(|p| p.compare(query.as_ref()?, &result.as_ref().ok()?.0));
        let controls = match (query, &mut result) {
            (Some(query), Ok((tree, _))) => {
                let mut snapshot = controls::Snapshot::capture(query, &token, tree);
                if readback == Some(true) {
                    snapshot.verified = previous;
                }
                Some(snapshot)
            }
            _ => None,
        };
        let mut shared = state.lock().unwrap();
        let session = shared
            .computer
            .as_mut()
            .filter(|s| !s.expired() && s.job.as_ref().is_some_and(|j| j.id == token));
        let response = if let Some(session) = session {
            let job = session.job.take().unwrap();
            let pending_input = session.input_unverified;
            if checking_form {
                session.input_unverified = readback != Some(true);
            }
            if pending_input
                && let (Some(matches), Some(input)) = (readback, session.recent.front_mut())
            {
                input["outcome"] = json!(if matches {
                    "读回一致"
                } else {
                    "读回不同"
                });
                input["hint"] = if matches {
                    Value::Null
                } else {
                    json!("文字与输入不符，请核对，不要重复输入。")
                };
            }
            let receipt = result.as_ref().ok().map(|r| &r.0).unwrap_or(&Value::Null);
            if verb == "type" && receipt["did"] == "replaced" {
                session.input_unverified = replacement.is_some();
                session.replacement = replacement;
            }
            let outcome = match decision {
                Ok(false) => "已拒绝",
                Err(mpsc::RecvTimeoutError::Timeout) => "已超时",
                Err(mpsc::RecvTimeoutError::Disconnected) => "已取消",
                Ok(true) if result.is_err() => "失败",
                Ok(true) if action.wait.is_some() && receipt["waitStatus"] == "timedOut" => {
                    "已超时"
                }
                Ok(true) if job.automatic && job.scroll_step.is_some() => "自动滚动",
                Ok(true) if job.automatic => "自动读取",
                Ok(true) if verb == "type" && receipt["arrived"] != "yes" => "待核对",
                Ok(true) if matches!(verb, "click" | "key" | "press" | "scroll") => "已发出",
                Ok(true) => "已完成",
            };
            let hint = result
                .as_ref()
                .err()
                .filter(|e| {
                    e.starts_with("电脑操作驱动")
                        || matches!(
                            e.as_str(),
                            controls::CHANGED
                                | "电脑操作等待超时，请重新发起任务"
                                | WINDOW_CHANGED
                                | NEW_WINDOW
                                | OFFSCREEN
                                | "其他会话正在操作电脑，请稍后重试"
                                | "无法确认驱动结果，请先核对窗口，不要重复操作"
                        )
                })
                .map(String::as_str)
                .or(match outcome {
                    "待核对" => Some("暂时无法确认输入内容，请先核对，不要重复输入。"),
                    "已发出" if receipt["slow"] == true => {
                        Some("应用响应较慢，请等待并核对结果，不要重复操作。")
                    }
                    _ => None,
                });
            session.record(&job, outcome, hint);
            // Keep the final step revocable until the driver has returned.
            if session.browse_remaining == Some(0) {
                session.browse_remaining = None;
            }
            if session.scroll.as_ref().is_some_and(|g| g.remaining == 0) {
                session.scroll = None;
            }
            match result {
                Ok((value, bytes)) => {
                    if let Some(local_apps) = local_apps {
                        session.clear_targets();
                        session.apps = local_apps;
                    }
                    if verb == "press" && action.submission.is_some() {
                        session.submitted = action.submission;
                    }
                    session.scroll_check = scroll_check;
                    session.slow_window =
                        if matches!(verb, "press" | "key") && value["slow"] == true {
                            action.command["window"].as_u64()
                        } else {
                            None
                        };
                    // Scrolling changes field positions; a new view needs a fresh baseline.
                    if controls.is_some()
                        || (matches!(verb, "press" | "click" | "key" | "scroll")
                            && session
                                .controls
                                .as_ref()
                                .is_some_and(|s| s.verified.is_some()))
                    {
                        session.controls = controls;
                    }
                    session.driver = driver;
                    let png = bytes.map(|data| BASE64_STANDARD.encode(data));
                    if let Some(image) = &png {
                        session.shot = action.shot;
                        session.preview = Some((token, image.clone()));
                    }
                    json!({"result":value, "png":png})
                }
                Err(error) => {
                    if matches!(error.as_str(), NEW_WINDOW | WINDOW_CHANGED | OFFSCREEN) {
                        if error == NEW_WINDOW
                            && let Some(form) = &mut session.submitted
                        {
                            form.interrupt();
                        }
                        // No action was sent. Require a fresh apps request; do not transfer grants.
                        session.clear_targets();
                        session.driver = driver;
                    } else {
                        session.stop();
                    }
                    json!({"error":error})
                }
            }
        } else {
            json!({"error":"操作已停止"})
        };
        drop(shared);
        reply(&pipe, &id, response.to_string());
    });
    true
}

#[cfg(all(test, windows, target_arch = "x86_64"))]
mod smoke;

#[cfg(test)]
mod tests {
    #[test]
    fn atspi_limits_actions_to_control_refs() {
        for command in [
            json!({"do":"press","ref":"b1"}),
            json!({"do":"type","replace":true,"ref":"f1"}),
            json!({"do":"tree"}),
        ] {
            assert!(linux_command(&command));
        }
        for command in [
            json!({"do":"press","menu":"File"}),
            json!({"do":"type","ref":"f1"}),
            json!({"do":"type","replace":true}),
            json!({"do":"key"}),
            json!({"do":"click"}),
            json!({"do":"screenshot"}),
            json!({"do":"scroll"}),
            json!({"do":"press","ref":"b1","mayDisturb":true}),
        ] {
            assert!(!linux_command(&command));
        }
    }
    use super::*;

    #[test]
    fn actions_never_grant_a_read_or_screenshot() {
        for (verb, did, expected) in [
            ("press", "opened", json!({"did":"opened"})),
            ("key", "sent Private", json!({"did":"sent"})),
            ("click", "clicked", json!({"did":"clicked"})),
            ("scroll", "scrolled", json!({"did":"scrolled"})),
            ("close_menu", "Private", json!({"did":"handled"})),
            ("type", "typed", json!({"did":"typed","arrived":"unknown"})),
        ] {
            let raw = json!({"did":did,"element":{"value":"Private"},"focus":"Private",
                "arrived":"Private","surroundings":"Private","screenshot":{"mimeType":"image/png"}});
            assert_eq!(
                model_reply(verb, raw, Some(vec![1])).unwrap(),
                (expected, None)
            );
            assert!(model_reply(verb, json!({}), None).is_err());
        }
        let unavailable = json!({"ready":false,"locked":false,"reason":"Private"});
        assert_eq!(
            model_reply("status", unavailable, None).unwrap().0,
            json!({"system":"linux","ready":false,"locked":null})
        );
        let tree = json!({"elements":[{"value":"authorized"}]});
        assert_eq!(
            model_reply("tree", tree.clone(), Some(vec![1])).unwrap(),
            (tree, None)
        );
        assert!(model_reply("screenshot", json!({}), None).is_err());
    }

    #[test]
    fn disabled_parents_are_not_targets_but_still_count_as_known_windows() {
        let mut apps = json!({"apps":[
            {"pid":999999999,"app":"Demo","bundle":"demo.exe","windows":[
                {"window":1,"title":"Document","disabled":true},
                {"window":2,"title":"Confirm"},
                {"window":3,"title":"","disabled":true}
            ]}
        ]});
        let policy = Policy::default();
        let mut current = apps.clone();
        let visible = policy.list(&mut apps).unwrap();
        assert_eq!(
            visible["apps"][0]["windows"],
            json!([{"window":2,"title":"Confirm"}])
        );
        let read = |id: u64| prepare(&json!({"verb":"tree","args":{"window":id}}), &apps);
        assert!(read(1).is_err() && read(3).is_err());
        let action = read(2).unwrap();
        let dialog = action.identity.as_ref().unwrap();
        assert!(siblings(dialog, &apps).is_empty());
        assert!(read_grant(dialog, &apps, Some(&json!([1]))).is_err());
        action.verify_window(dialog, &current, &policy).unwrap();
        // A disabled parent becoming enabled must not revive a handle hidden at listing.
        current["apps"][0]["windows"][0]["disabled"] = json!(false);
        action.verify_window(dialog, &current, &policy).unwrap();
        assert!(read(1).is_err());
    }

    #[test]
    fn offscreen_windows_are_read_only_even_with_permission_to_interrupt() {
        let apps = json!({"apps":[{"pid":999999999,"app":"Demo","bundle":"demo.exe","windows":[
            {"window":1,"title":"Background","onScreen":true},
            {"window":2,"title":"Minimized","onScreen":false}
        ]}]});
        let mut minimized = apps.clone();
        minimized["apps"][0]["windows"][0]["onScreen"] = json!(false);
        let mut session = Session {
            apps: minimized.clone(),
            ..Session::default()
        };
        for (verb, args) in [
            ("tree", json!({"window":1})),
            ("screenshot", json!({"window":1})),
            ("scroll", json!({"window":1,"dy":96})),
            ("type", json!({"window":1,"label":"Name","text":"Test"})),
            ("press", json!({"window":1,"label":"OK"})),
            ("click", json!({"window":1,"x":1,"y":2,"mayDisturb":true})),
            ("key", json!({"window":1,"key":"Enter"})),
            ("close_menu", json!({"window":1})),
        ] {
            let action = prepare(&json!({"verb":verb,"args":args}), &apps).unwrap();
            let verify = |list| {
                action.verify_window(action.identity.as_ref().unwrap(), list, &session.policy)
            };
            verify(&apps).unwrap();
            let late = verify(&minimized);
            let early = session.authorize(&action);
            if verb == "tree" {
                late.unwrap();
                early.unwrap();
            } else {
                assert_eq!(late.unwrap_err(), OFFSCREEN);
                assert_eq!(early.err().as_deref(), Some(OFFSCREEN));
                let mut ask = Session {
                    apps: minimized.clone(),
                    policy: Policy::parse(json!({"autoRead":true,"rules":{"demo.exe":"ask"}}))
                        .unwrap()
                        .into(),
                    ..Session::default()
                };
                assert!(!ask.authorize(&action).unwrap().0);
                assert_eq!(
                    action
                        .verify_window(action.identity.as_ref().unwrap(), &minimized, &ask.policy)
                        .unwrap_err(),
                    OFFSCREEN
                );
            }
        }
    }

    #[test]
    fn new_windows_are_scoped_to_the_process_not_the_picker() {
        let windows: Vec<_> = (1..=35)
            .map(|id| json!({"window":id,"title":"Doc"}))
            .collect();
        let mut apps = json!({"apps":[
            {"pid":999999999,"app":"Demo","bundle":"demo.exe","windows":windows},
            {"pid":999999998,"app":"Demo","bundle":"demo.exe","windows":[]}
        ]});
        let request = json!({"verb":"click","args":{"window":1,"x":5,"y":5}});
        let action = prepare(&request, &apps).unwrap();
        let verify = |list: &Value| {
            action.verify_window(action.identity.as_ref().unwrap(), list, &Policy::default())
        };
        apps["apps"][1]["windows"] = json!([{"window":42,"title":"Other"}]);
        apps["apps"][0]["windows"].as_array_mut().unwrap().reverse();
        verify(&apps).unwrap();
        apps["apps"][0]["windows"][0] = json!({"window":36,"title":""});
        assert_eq!(verify(&apps).unwrap_err(), NEW_WINDOW);
        apps["apps"][0]["windows"][34]["title"] = json!("Changed");
        assert_eq!(verify(&apps).unwrap_err(), WINDOW_CHANGED);
    }

    #[test]
    fn only_listed_windows_and_exact_action_fields() {
        let apps = json!({"apps":[
            {"pid":999999999,"app":"Demo", "windows":[{"window":1,"title":"Demo"}]},
            {"pid":2,"app":"PiDeck", "windows":[{"window":2}]},
            {"pid":3,"administrator":true,"windows":[{"window":3}]}
        ]});
        let check = |verb: &str, args: Value| prepare(&json!({"verb":verb,"args":args}), &apps);
        for n in [0, 2, 3, 4] {
            assert!(check("tree", json!({"window":n})).is_err());
        }
        assert!(check("view", json!({})).is_err());
        for args in [
            json!({"window":1,"waitForLabel":"Save","role":"Button"}),
            json!({"window":1,"waitUntilGone":"Save","label":"Save"}),
            json!({"window":1,"waitForLabel":"Save","waitUntilGone":"Load"}),
            json!({"window":1,"waitForTextChange":""}),
        ] {
            assert!(check("tree", args).is_err());
        }
        let waiting = check("tree", json!({"window":1,"waitForLabel":"Save"})).unwrap();
        assert_eq!(
            waiting.command,
            json!({"do":"tree","app":"999999999","window":1})
        );
        assert!(
            check(
                "press",
                json!({"window":1,"label":"Save","waitForLabel":"Save"})
            )
            .is_err()
        );
        assert!(check("tree", json!({"window":1,"see":"screenshot"})).is_err());
        assert!(check("click", json!({"window":1,"x":0})).is_err());
        assert!(check("type", json!({"window":1,"text":"秘密"})).is_err());
        let action = check(
            "type",
            json!({"window":1,"text":"测试","ref":"e1","mayDisturb":true}),
        )
        .unwrap();
        assert_eq!(action.command["app"], "999999999");
        assert!(action.prompt["detail"].as_str().unwrap().contains("测试"));
        assert_eq!(action.prompt["disturb"], true);
        assert_eq!(action.prompt["background"], false);
        let click = check("click", json!({"window":1,"x":0,"y":10,"mayDisturb":true})).unwrap();
        assert_eq!(click.prompt["disturb"], true);
        assert_eq!(click.prompt["background"], false);
        assert_eq!(
            check("tree", json!({"window":1})).unwrap().prompt["background"],
            false
        );
        assert_eq!(
            check("screenshot", json!({"window":1})).unwrap().command["size"],
            960
        );
    }

    #[test]
    fn automatic_policy_requires_hotkey_and_never_approves_sensitive_actions() {
        let apps = json!({"apps":[{"pid":999999999,"app":"Demo","bundle":"DEMO.EXE","windows":[{"window":1,"title":"Demo"}]}]});
        let mut session = Session::default();
        session.begin(Some(preference::Permit {
            policy: Arc::new(Policy::parse(json!({"autoRead":true,"rules":{}})).unwrap()),
            hotkey: true,
            ..Default::default()
        }));
        for (verb, args, expected) in [
            ("apps", json!({}), true),
            ("tree", json!({"window":1,"role":"Button"}), true),
            ("screenshot", json!({"window":1}), false),
            (
                "type",
                json!({"window":1,"label":"Name","text":"abc"}),
                false,
            ),
            ("key", json!({"window":1,"key":"End"}), false),
            ("press", json!({"window":1,"label":"Save"}), false),
            ("click", json!({"window":1,"x":2,"y":3}), false),
            (
                "scroll",
                json!({"window":1,"dy":96,"mayDisturb":true}),
                false,
            ),
            ("scroll", json!({"window":1,"dx":96}), false),
        ] {
            let action = prepare(&json!({"verb":verb,"args":args}), &apps).unwrap();
            assert_eq!(session.authorize(&action).unwrap().0, expected);
            session.hotkey = false;
            assert_eq!(session.authorize(&action).unwrap(), (false, None, None));
            session.hotkey = true;
        }
        let scroll = prepare(&json!({"verb":"scroll","args":{"window":1,"dy":96}}), &apps).unwrap();
        for allowed in [true, true, true, false] {
            assert_eq!(session.authorize(&scroll).unwrap().0, allowed);
        }
        for rule in ["ask", "block"] {
            session.policy = Arc::new(
                Policy::parse(json!({"autoRead":true,"rules":{"DEMO.EXE":rule}})).unwrap(),
            );
            if rule == "ask" {
                assert_eq!(session.authorize(&scroll).unwrap(), (false, None, None));
            } else {
                assert!(session.authorize(&scroll).is_err());
            }
        }
    }

    #[test]
    fn only_repeat_the_approved_vertical_step_twice() {
        let apps = json!({"apps":[{"pid":999999999,"app":"Demo","windows":[
            {"window":1,"title":"Same"},{"window":2,"title":"Same"},{"window":3,"title":" "}]}]});
        let scroll = |args: Value| prepare(&json!({"verb":"scroll","args":args}), &apps);
        let step = |args| scroll(args).ok().and_then(|a| a.scroll_step());
        assert!(scroll(json!({"window":1,"dy":0,"dx":0})).is_err());
        let action = scroll(json!({"window":1,"dy":-96,"dx":0})).unwrap();
        assert_eq!(action.prompt["title"], "向上滚动");
        assert!(
            action.prompt["detail"]
                .as_str()
                .unwrap()
                .ends_with("向上滚动 96 逻辑点")
        );
        assert_eq!(action.command["dy"], -96);
        let approved = step(json!({"window":1,"dy":96})).unwrap();
        assert_eq!(
            step(json!({"window":1,"dy":96,"dx":0})),
            Some(approved.clone())
        );
        let mut grant = ScrollGrant {
            step: approved.clone(),
            flexible: false,
            remaining: 2,
        };
        for args in [
            json!({"window":1,"dy":96,"mayDisturb":true}),
            json!({"window":1,"dy":0}),
            json!({"window":1,"dy":2}),
            json!({"window":1,"dy":145}),
            json!({"window":1,"dy":48.5}),
            json!({"window":1,"dy":96,"dx":1}),
            json!({"window":1,"dx":1}),
            json!({"window":3,"dy":96}),
        ] {
            assert!(step(args).is_none());
        }
        for args in [
            json!({"window":1,"dy":-96}),
            json!({"window":2,"dy":96}),
            json!({"window":1,"dy":48}),
            json!({"window":1,"dy":144}),
        ] {
            assert!(!grant.consume(&step(args).unwrap()));
        }
        assert!(grant.consume(&approved));
        assert!(grant.consume(&approved));
        assert!(!grant.consume(&approved));
    }

    #[test]
    fn flexible_scroll_is_explicit_bounded_and_does_not_grant_reads() {
        let apps = json!({"apps":[{"pid":999999999,"app":"Demo","bundle":"demo.exe","windows":[
            {"window":1,"title":"Document"},{"window":2,"title":"Document"}]}]});
        let approve = || {
            let mut session = last_scroll();
            session.grant.clear();
            session.scroll = None;
            let (tx, rx) = mpsc::channel();
            let job = session.job.as_mut().unwrap();
            job.decision = Some(tx);
            job.scroll_step.as_mut().unwrap().window = target(&apps, 1).unwrap();
            let request = json!({"action":"allowScroll","id":"last","flexible":true});
            assert!(session.control(&request).is_err());
            session.hotkey = true;
            session.control(&request).unwrap();
            assert!(rx.recv().unwrap());
            assert!(session.control(&request).is_err());
            session
        };
        let allowed = |s: &mut Session, verb: &str, args: Value| {
            let action = prepare(&json!({"verb":verb,"args":args}), &apps).unwrap();
            s.authorize(&action).unwrap().0
        };
        let mut s = approve();
        assert_eq!(s.snapshot()["scroll"]["remaining"], 5);
        assert!(!allowed(&mut s, "tree", json!({"window":1})));
        for dy in [-48, 96, -144, 48, 144] {
            assert!(allowed(&mut s, "scroll", json!({"window":1,"dy":dy})));
        }
        assert!(!allowed(&mut s, "scroll", json!({"window":1,"dy":96})));
        for (verb, args) in [
            ("scroll", json!({"window":2,"dy":96})),
            ("scroll", json!({"window":1,"dy":96,"mayDisturb":true})),
            ("scroll", json!({"window":1,"dy":96,"dx":1})),
            ("scroll", json!({"window":1,"dy":192})),
            ("tree", json!({"window":1,"role":"Button"})),
            ("screenshot", json!({"window":1})),
            ("key", json!({"window":1,"key":"Enter"})),
        ] {
            let mut s = approve();
            assert!(!allowed(&mut s, verb, args));
            assert!(s.scroll.is_none());
        }
    }

    #[test]
    fn browsing_stops_at_unselected_windows_or_other_operations() {
        let apps = json!({"apps":[{"pid":999999999,"app":"Demo","windows":[
            {"window":1,"title":"Same"},{"window":2,"title":"Same"}]}]});
        let window = target(&apps, 1).unwrap();
        let step = ScrollStep {
            window: window.clone(),
            dy: 96,
        };
        for (verb, args) in [
            ("tree", json!({"window":2})),
            ("tree", json!({"window":1,"role":"Button"})),
            ("scroll", json!({"window":2,"dy":96})),
            ("scroll", json!({"window":1,"dy":96,"mayDisturb":true})),
            ("screenshot", json!({"window":1})),
            ("click", json!({"window":1,"x":2,"y":3})),
            ("key", json!({"window":1,"key":"Enter"})),
            ("type", json!({"window":1,"label":"Name","text":"Test"})),
        ] {
            let mut session = Session {
                grant: vec![window.clone()],
                browse_remaining: Some(3),
                ..Session::default()
            };
            let action = prepare(&json!({"verb":verb,"args":args}), &apps).unwrap();
            assert!(
                !session.automatic(action.read_target().as_ref(), action.scroll_step().as_ref())
            );
            assert!(session.browse_remaining.is_none());
            assert!(session.automatic(Some(&window), None));
            assert!(!session.automatic(None, Some(&step)));
        }
    }

    fn last_scroll() -> Session {
        let window = json!({"window":1,"pid":999999999,"app":"Demo","title":"Document"});
        let step = ScrollStep {
            window: window.clone(),
            dy: 96,
        };
        Session {
            grant: vec![window],
            scroll: Some(ScrollGrant {
                step: step.clone(),
                flexible: false,
                remaining: 0,
            }),
            job: Some(Job {
                id: "last".into(),
                call: "call".into(),
                highlight: None,
                prompt: json!({"title":"向下滚动"}),
                decision: None,
                read_target: None,
                scroll_step: Some(step),
                automatic: true,
                bundle: None,
                progress: None,
                cancelled: Arc::default(),
            }),
            ..Session::default()
        }
    }

    #[test]
    fn revoking_browsing_cancels_even_the_final_step() {
        let mut session = last_scroll();
        session.scroll = None;
        session.browse_remaining = Some(0);
        let cancelled = session.job.as_ref().unwrap().cancelled.clone();
        session.control(&json!({"action":"revoke"})).unwrap();
        assert!(cancelled.load(Ordering::Acquire));
        assert!(session.job.is_none() && session.browse_remaining.is_none());
        assert!(session.grant.is_empty());
        assert_eq!(session.recent[0]["outcome"], "已取消");
    }

    #[test]
    fn revoking_the_last_scroll_cancels_it_without_revoking_reads() {
        let mut session = last_scroll();
        let window = session.scroll.as_ref().unwrap().step.window.clone();
        let cancelled = session.job.as_ref().unwrap().cancelled.clone();
        session.control(&json!({"action":"revokeScroll"})).unwrap();
        assert!(cancelled.load(Ordering::Acquire));
        assert!(session.job.is_none() && session.scroll.is_none());
        assert_eq!(session.grant, vec![window]);
        assert_eq!(session.recent[0]["outcome"], "已取消");
    }

    #[test]
    fn approval_shows_parameters_but_history_does_not() {
        let apps = json!({"apps":[{"pid":999999999,"app":"Demo","windows":[{"window":1,"title":"Document"}]}]});
        let action = prepare(
            &json!({"verb":"type","args":{"window":1,"ref":"e5","replace":true,"text":"secret"}}),
            &apps,
        )
        .unwrap();
        let detail = action.prompt["detail"].as_str().unwrap();
        assert!(
            detail.contains("窗口 #1")
                && detail.contains("控件编号")
                && detail.contains("替换已有内容")
                && detail.contains("secret")
        );
        assert!(action.scroll_step().is_none());
        let mut session = Session::default();
        session.job = Some(Job {
            id: "j".into(),
            highlight: None,
            call: "c".into(),
            prompt: action.prompt,
            decision: None,
            read_target: None,
            scroll_step: None,
            automatic: false,
            bundle: None,
            progress: None,
            cancelled: Arc::default(),
        });
        assert_eq!(session.snapshot()["operationTarget"], "Demo · Document");
        let job = session.job.take().unwrap();
        session.record(&job, "已完成", None);
        assert!(!session.snapshot().to_string().contains("secret"));
    }

    #[test]
    fn read_scope_is_one_exact_window_for_one_turn() {
        let apps = json!({"apps":[{"pid":999999999,"app":"Demo","windows":[
            {"window":1,"title":"Same"},{"window":2,"title":"Same"}]}]});
        let scope = |verb: &str, args: Value| {
            prepare(&json!({"verb":verb,"args":args}), &apps)
                .unwrap()
                .read_target()
        };
        let grant = scope("tree", json!({"window":1}));
        assert!(grant.is_some());
        assert_ne!(grant, scope("tree", json!({"window":2})));
        assert!(scope("tree", json!({"window":1,"label":"Name"})).is_none());
        assert!(scope("screenshot", json!({"window":1})).is_none());
        assert!(scope("key", json!({"window":1,"key":"Enter"})).is_none());
        let mut session = Session {
            grant: vec![grant.unwrap()],
            ..Session::default()
        };
        session.observe(&json!({"kind":"settled"}));
        assert!(session.grant.is_empty());
    }

    #[test]
    fn only_offered_siblings_can_join_a_read_grant() {
        let apps = json!({"apps":[
            {"pid":999999999,"app":"Demo","bundle":"demo.exe","windows":[
                {"window":1,"title":"Same"},{"window":2,"title":"Same"},
                {"window":3,"title":"Other"},{"window":4,"title":" "},
                {"window":5,"title":"x".repeat(511)}]},
            {"pid":999999998,"app":"Demo","bundle":"demo.exe","windows":[{"window":6,"title":"Same"}]}
        ]});
        let current = target(&apps, 1).unwrap();
        assert_eq!(
            read_grant(&current, &apps, None).unwrap(),
            vec![current.clone()]
        );
        let grant = read_grant(&current, &apps, Some(&json!([2]))).unwrap();
        assert_eq!(grant, vec![current.clone(), target(&apps, 2).unwrap()]);
        for invalid in [
            json!([1]),
            json!([2, 2]),
            json!([4]),
            json!([5]),
            json!([2, 6]),
            json!([7]),
            json!(["2"]),
            json!(2),
        ] {
            assert!(read_grant(&current, &apps, Some(&invalid)).is_err());
        }
        let mut changed = apps.clone();
        changed["apps"][0]["windows"][1]["title"] = json!("Changed");
        assert!(!grant.contains(&target(&changed, 2).unwrap()));
        let mut session = Session {
            grant,
            ..Session::default()
        };
        session.begin(Some(Default::default()));
        assert!(session.grant.is_empty());
    }

    #[test]
    fn emergency_invalidates_old_permissions_before_session_cleanup() {
        let mut session = Session::default();
        session.begin(Some(Default::default()));
        session.preview = Some(("old".into(), "private".into()));
        // Simulate a session still waiting for cleanup without stopping parallel tests.
        session.epoch = session.epoch.wrapping_sub(1);
        assert_eq!(session.snapshot(), json!({"enabled": false}));
        assert!(
            session
                .control(&json!({"action":"preview","id":"old"}))
                .is_err()
        );
        assert!(session.control(&json!({"action":"enable"})).is_err());
        assert!(!session.expired() && !session.local_turn && session.preview.is_none());
    }

    #[test]
    fn revoke_only_cancels_the_matching_automatic_read_and_records_it() {
        let target_a = json!({"window":1,"pid":10,"app":"A","title":"same"});
        let target_b = json!({"window":2,"pid":10,"app":"A","title":"same"});
        let cancelled = Arc::new(AtomicBool::new(false));
        let mut session = Session {
            grant: vec![target_a.clone()],
            job: Some(Job {
                bundle: None,
                id: "single-b".into(),
                highlight: None,
                call: "call".into(),
                prompt: json!({"title":"读取控件树","target":"A · same"}),
                decision: None,
                read_target: Some(target_b),
                scroll_step: None,
                automatic: false,
                progress: None,
                cancelled: cancelled.clone(),
            }),
            ..Session::default()
        };
        session.control(&json!({"action":"revoke"})).unwrap();
        assert!(
            session.job.is_some(),
            "unrelated one-shot read must continue"
        );
        assert!(session.recent.is_empty());
        assert!(!cancelled.load(Ordering::Acquire));

        let cancelled = Arc::new(AtomicBool::new(false));
        session.grant = vec![json!({"window":3}), target_a.clone()];
        session.job = Some(Job {
            bundle: None,
            id: "auto-a".into(),
            highlight: None,
            call: "call".into(),
            prompt: json!({"title":"读取控件树","target":"A · same"}),
            decision: None,
            read_target: Some(target_a),
            scroll_step: None,
            automatic: true,
            progress: None,
            cancelled: cancelled.clone(),
        });
        session.control(&json!({"action":"revoke"})).unwrap();
        assert!(session.job.is_none());
        assert!(cancelled.load(Ordering::Acquire));
        session.control(&json!({"action":"revoke"})).unwrap();
        assert_eq!(session.recent.len(), 1);
        assert_eq!(session.recent[0]["id"], "auto-a");
        assert_eq!(session.recent[0]["outcome"], "已取消");
    }

    #[test]
    fn approval_is_local_one_shot_and_revocable() {
        let state = Arc::new(Mutex::new(SharedState::new()));
        let mut s = state.lock().unwrap();
        s.streaming = true;
        s.computer = Some(Session::default());
        let pipe = Arc::default();
        let request = json!({"type":"extension_ui_request","title":"nsh.computer.v1","method":"input","id":"rpc",
            "placeholder":json!({"call":"c","verb":"apps","args":{}}).to_string()});
        let offer = || assert!(handle(&request, &state, &pipe, Path::new("")));
        drop(s);
        offer();
        let mut s = state.lock().unwrap();
        let session = s.computer.as_mut().unwrap();
        assert!(session.job.is_none());
        session.begin(None);
        drop(s);
        offer();
        let mut s = state.lock().unwrap();
        let session = s.computer.as_mut().unwrap();
        assert!(session.job.is_none());
        session.begin(Some(Default::default()));
        s.planning = true;
        drop(s);
        offer();
        let mut s = state.lock().unwrap();
        assert!(s.computer.as_ref().unwrap().job.is_none());
        s.planning = false;
        drop(s);
        offer();
        let mut s = state.lock().unwrap();
        assert!(s.to_json().get("computer").is_none());
        let session = s.computer.as_mut().unwrap();
        let id = session.snapshot()["pending"]["id"].clone();
        assert!(id.is_string());
        assert!(
            session
                .control(&json!({"action":"allow","id":"rpc"}))
                .is_err()
        );
        session.control(&json!({"action":"deny","id":id})).unwrap();
        assert!(session.control(&json!({"action":"allow","id":id})).is_err());
        let cancel = session.job.as_ref().unwrap().cancelled.clone();
        session.preview = Some(("image".into(), "data".into()));
        assert!(!session.snapshot().to_string().contains("data"));
        assert!(
            session
                .control(&json!({"action":"preview","id":"stale"}))
                .is_err()
        );
        drop(session.detach());
        assert!(cancel.load(Ordering::Acquire));
        assert!(session.preview.is_none() && session.recent.is_empty() && !session.enabled);
    }

    fn offer_job(session: &mut Session, id: &str, bundle: Option<&str>) -> mpsc::Receiver<bool> {
        let (tx, rx) = mpsc::channel();
        session.job = Some(Job {
            id: id.into(),
            highlight: None,
            call: "call".into(),
            prompt: json!({"id":id,"title":"测试操作"}),
            decision: Some(tx),
            read_target: None,
            scroll_step: None,
            automatic: false,
            bundle: bundle.map(str::to_owned),
            progress: None,
            cancelled: Arc::default(),
        });
        rx
    }

    #[test]
    fn session_auto_spans_turns_respects_exceptions_and_can_be_revoked() {
        let apps = json!({"apps":[
            {"pid":111,"app":"Demo","bundle":"demo.exe","windows":[{"window":1,"title":"Doc"}]},
            {"pid":222,"app":"Ask","bundle":"ask.exe","windows":[{"window":2,"title":"Ask"}]},
            {"pid":333,"app":"Secret","bundle":"secret.exe","windows":[{"window":3,"title":"Secret"}]}
        ]});
        let policy = || Arc::new(Policy::parse(json!({"autoRead":false,
            "rules":{"ask.exe":"ask","secret.exe":"block"}})).unwrap());
        let permit = || Some(preference::Permit {
            policy: policy(), hotkey: false, ..Default::default()
        });
        let click = |window: u64| prepare(&json!({"verb":"click",
            "args":{"window":window,"x":5,"y":6}}), &apps).unwrap();

        let mut session = Session::default();
        session.begin(permit());
        assert!(!session.authorize(&click(1)).unwrap().0);
        let rx = offer_job(&mut session, "s1", Some("demo.exe"));
        session.control(&json!({"action":"allowSession","id":"s1"})).unwrap();
        assert_eq!(rx.try_recv(), Ok(true));
        assert_eq!(session.snapshot()["sessionAuto"], true);
        assert!(session.authorize(&click(1)).unwrap().0);
        assert!(session.authorize(&prepare(&json!({"verb":"apps","args":{}}), &apps).unwrap()).unwrap().0);
        // Explicit Ask and Block rules are never bypassed by session auto-approval.
        assert!(!session.authorize(&click(2)).unwrap().0);
        assert!(session.authorize(&click(3)).is_err());

        session.stop();
        session.begin(permit());
        assert_eq!(session.snapshot()["sessionAuto"], true);
        assert!(session.authorize(&click(1)).unwrap().0);
        session.control(&json!({"action":"revokeSession"})).unwrap();
        assert_eq!(session.snapshot()["sessionAuto"], false);
        assert!(!session.authorize(&click(1)).unwrap().0);

        // Paused approval cannot enable session auto; global disable clears it on next begin.
        session.paused = true;
        let _rx = offer_job(&mut session, "s2", Some("demo.exe"));
        assert!(session.control(&json!({"action":"allowSession","id":"s2"})).is_err());
        assert!(!session.session_auto);
        session.paused = false;
        let rx = offer_job(&mut session, "s3", Some("demo.exe"));
        session.control(&json!({"action":"allowSession","id":"s3"})).unwrap();
        assert_eq!(rx.try_recv(), Ok(true));
        session.begin(None);
        assert!(!session.session_auto);
        session.begin(permit());
        assert!(!session.session_auto);
    }

    #[cfg(all(windows, target_arch = "x86_64"))]
    #[test]
    fn allow_always_persists_only_target_app_without_rotating_emergency_epoch() {
        let dir = std::env::temp_dir().join(format!("cua-allow-{}", getrandom::u64().unwrap()));
        computer_settings(&dir, &json!({"enabled":true,"policy":{"autoRead":false,"rules":{}}})).unwrap();
        let epoch = EMERGENCY_EPOCH.load(Ordering::Acquire);
        let mut session = Session::default();
        session.begin(permit(&dir, true));

        let rx = offer_job(&mut session, "p1", Some("Notepad.EXE"));
        session.control(&json!({"action":"allowAlways","id":"p1"})).unwrap();
        assert_eq!(rx.try_recv(), Ok(true));
        assert_eq!(EMERGENCY_EPOCH.load(Ordering::Acquire), epoch);
        assert!(!session.expired());

        let stored: Value = serde_json::from_slice(
            &std::fs::read(dir.join("computer-use-policy.json")).unwrap()).unwrap();
        assert_eq!(stored["rules"]["notepad.exe"], "allow");
        let apps = json!({"apps":[
            {"pid":111,"app":"Notepad","bundle":"notepad.exe","windows":[{"window":1,"title":"A"}]},
            {"pid":222,"app":"Other","bundle":"other.exe","windows":[{"window":2,"title":"B"}]}
        ]});
        session.policy = preference::permit(&dir, true).unwrap().policy;
        let click = |w: u64| prepare(&json!({"verb":"click","args":{"window":w,"x":1,"y":2}}), &apps).unwrap();
        assert!(session.authorize(&click(1)).unwrap().0);
        assert!(!session.authorize(&click(2)).unwrap().0);

        // Non-app prompts (apps/status) cannot write an app rule.
        let before = std::fs::read(dir.join("computer-use-policy.json")).unwrap();
        offer_job(&mut session, "p2", None);
        assert!(session.control(&json!({"action":"allowAlways","id":"p2"})).is_err());
        assert_eq!(std::fs::read(dir.join("computer-use-policy.json")).unwrap(), before);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
