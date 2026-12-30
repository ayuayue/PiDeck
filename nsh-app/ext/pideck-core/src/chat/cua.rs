//! Desktop-only computer use. Never route approvals through chat.answer or the remote poll.
use super::{Engine, SharedState, cua_driver::Driver, resolve_target};
use base64::{Engine as _, prelude::BASE64_STANDARD};
use serde_json::{Value, json};
use std::path::Path;
use std::process::ChildStdin;
use std::sync::{Arc, Mutex, atomic::{AtomicBool, AtomicU64, Ordering}, mpsc};
use std::time::Duration;

static NEXT: AtomicU64 = AtomicU64::new(1);
static DESKTOP: Mutex<()> = Mutex::new(());

struct Job {
    id: String,
    call: String,
    prompt: Value,
    decision: Option<mpsc::Sender<bool>>,
    cancelled: Arc<AtomicBool>,
}

impl Drop for Job {
    fn drop(&mut self) { self.cancelled.store(true, Ordering::Release); }
}

#[derive(Default)]
pub(super) struct Session {
    pub(super) enabled: bool,
    local_turn: bool,
    job: Option<Job>,
    driver: Option<Driver>,
    apps: Value,
    preview: Option<(String, String)>,
}

impl Session {
    pub(super) fn begin(&mut self, desktop: bool) {
        self.stop();
        self.local_turn = desktop && self.enabled;
    }

    pub(super) fn stop(&mut self) {
        self.local_turn = false;
        self.job = None;
        self.apps = Value::Null;
        self.driver = None;
    }

    pub(super) fn observe(&mut self, event: &Value) {
        match event["kind"].as_str() {
            Some("settled") => self.stop(),
            Some("planning") if event["enabled"] == true => self.stop(),
            Some("tool_end") if self.job.as_ref().is_some_and(|j| j.call == event["toolCallId"]) => self.stop(),
            _ => {}
        }
    }

    pub(super) fn snapshot(&self) -> Value {
        json!({"enabled":self.enabled,
            "running":self.job.as_ref().is_some_and(|j| j.decision.is_none()),
            "pending":self.job.as_ref().filter(|j| j.decision.is_some()).map(|j| &j.prompt),
            "previewId":self.preview.as_ref().map(|(id,_)|id)})
    }

    fn control(&mut self, body: &Value) -> Result<Value, String> {
        match body["action"].as_str() {
            Some("enable") => self.enabled = true,
            Some("disable") => *self = Self::default(),
            Some("allow" | "deny") => {
                let job = self.job.as_mut().filter(|j| j.id == body["id"]).ok_or("操作已过期")?;
                job.decision.take().ok_or("操作已处理")?.send(body["action"] == "allow").map_err(|_| "操作已取消")?;
            }
            Some("preview") => {
                let (_, png) = self.preview.as_ref().filter(|(id,_)| body["id"] == *id).ok_or("截图已过期")?;
                return Ok(json!({"ok":true,"image":format!("data:image/png;base64,{png}")}));
            }
            _ => return Err("不支持的电脑操作".into()),
        }
        Ok(json!({"ok":true}))
    }
}

pub fn computer(body: &Value) -> Result<Value, String> {
    body["runtimeId"].as_u64().ok_or("未指定电脑操作所属运行时")?;
    let engine = resolve_target(body)?.ok_or("运行时已关闭")?;
    let mut shared = engine.shared.lock().unwrap();
    shared.computer.as_mut().ok_or("当前运行时不支持电脑操作")?.control(body)
}

// Do not let a title, app name or partial match redirect an approved operation.
fn eligible(app: &Value) -> bool {
    app["pid"].as_u64().is_some_and(|pid| pid > 0 && pid != u64::from(std::process::id()))
        && app["administrator"] != true
        && ["app", "bundle"].iter().all(|key| !app[key].as_str().unwrap_or("").to_lowercase().contains("pideck"))
}

fn target(apps: &Value, window: u64) -> Option<Value> {
    for app in apps["apps"].as_array()?.iter().filter(|app| eligible(app)) {
        if let Some(w) = app["windows"].as_array()?.iter().find(|w| w["window"] == window) {
            return Some(json!({"pid":app["pid"],"app":app["app"],"bundle":app["bundle"],"title":w["title"]}));
        }
    }
    None
}

struct Action { command: Value, prompt: Value, identity: Option<Value> }

fn prepare(request: &Value, apps: &Value) -> Result<Action, String> {
    let verb = request["verb"].as_str().ok_or("缺少操作")?;
    let (title, fields) = match verb {
        "status" => ("检查桌面与锁屏状态", ""),
        "apps" => ("读取应用列表和窗口标题", ""),
        "tree" => ("读取控件和文本", "window role label"),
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
        if !fields.split_ascii_whitespace().any(|field| field == key) || !match key.as_str() {
            "window" => val.as_u64().is_some_and(|n| n > 0),
            "replace" | "mayDisturb" => val.is_boolean(),
            "x" | "y" => val.as_f64().is_some_and(|n| (0.0..=100000.0).contains(&n)),
            "dx" | "dy" => val.as_f64().is_some_and(|n| n.abs() <= 10000.0),
            _ => val.as_str().is_some_and(|s| !s.is_empty() && !s.contains('\0') && s.chars().count() <= if key == "text" {2000} else {256}),
        } { return Err("无效的电脑操作参数".into()); }
    }
    let has = |key: &str| args.contains_key(key);
    let element = has("ref") || has("role") || has("label");
    if !match verb {
        "press" => element || has("menu"), "type" => element && has("text"),
        "key" => has("key"), "click" => has("x") && has("y"), "scroll" => has("dx") || has("dy"),
        _ => true,
    } { return Err("操作参数不完整，请先读取控件树".into()); }
    let mut command = request["args"].clone();
    command["do"] = json!(verb);
    if verb == "screenshot" { command["size"] = json!(960); }
    let (identity, detail) = if fields.is_empty() {
        (None, "结果将发送给模型并保留在对话中。".to_string())
    } else {
        let window = command["window"].as_u64().ok_or("请指定窗口编号")?;
        let identity = target(apps, window).ok_or("请先调用 cua_apps 确认目标，不能操作 PiDeck 或管理员窗口")?;
        command["app"] = json!(identity["pid"].to_string());
        let detail = format!("{} · {} (PID {})\n{}", identity["app"], identity["title"], identity["pid"], request["args"]);
        (Some(identity), detail)
    };
    let prompt = json!({"title":title, "detail":detail,"disturb":command["mayDisturb"]==true || verb=="click"});
    Ok(Action {command, prompt, identity})
}

fn run(driver: &mut Option<Driver>, dir: &Path, action: Action, stopped: &dyn Fn()->bool) -> Result<(Value, Option<Vec<u8>>), String> {
    let _guard = DESKTOP.try_lock().map_err(|_| "其他会话正在操作电脑，请稍后重试")?;
    if stopped() { return Err("操作已停止".into()); }
    if driver.is_none() { *driver = Some(super::cua_driver::start(dir, stopped)?); }
    let driver = driver.as_mut().unwrap();
    if let Some(identity) = action.identity {
        let (apps, _) = driver.call(&json!({"do":"apps"}), stopped)?;
        if target(&apps, action.command["window"].as_u64().unwrap()).as_ref() != Some(&identity) {
            return Err("目标窗口已变化，请重新获取应用列表".into());
        }
    }
    if stopped() { return Err("操作已停止".into()); }
    let (mut result, bytes) = driver.call(&action.command, stopped)?;
    if action.command["do"] == "apps" {
        result["apps"].as_array_mut().ok_or("驱动没有返回窗口列表")?.retain(eligible);
    }
    Ok((result, bytes))
}

fn reply(pipe: &Mutex<Option<ChildStdin>>, id: &Value, value: String) {
    let _ = Engine::write_to(pipe, &json!({"type":"extension_ui_response","id":id,"value":value}));
}

pub(super) fn handle(msg: &Value, state: &Arc<Mutex<SharedState>>, pipe: &Arc<Mutex<Option<ChildStdin>>>, dir: &Path) -> bool {
    if msg["type"] != "extension_ui_request" || msg["method"] != "input" || msg["title"] != "nsh.computer.v1" { return false; }
    let id = msg["id"].clone();
    let raw = msg["placeholder"].as_str().unwrap_or_default();
    let mut shared = state.lock().unwrap();
    let allowed = shared.streaming && !shared.planning && shared.computer.as_ref().is_some_and(|s| s.local_turn && s.enabled);
    if raw == "enabled" {
        drop(shared);
        reply(pipe, &id, if allowed { "yes" } else { "no" }.into());
        return true;
    }
    let (tx, rx) = mpsc::channel();
    let token = NEXT.fetch_add(1, Ordering::Relaxed).to_string();
    let cancelled = Arc::new(AtomicBool::new(false));
    let setup = (|| -> Result<_, String> {
        if !allowed { return Err("请在桌面开启电脑操作后重新发送消息".into()); }
        if raw.len() > 16384 { return Err("请求过长".into()); }
        let request: Value = serde_json::from_str(raw).map_err(|_| "无效操作")?;
        if request["verb"] == "screenshot" && shared.model.as_ref().is_some_and(|m| m["supportsImages"] == false) {
            return Err("当前模型不支持截图，请使用控件树".into());
        }
        let session = shared.computer.as_mut().unwrap();
        if session.job.is_some() { return Err("请等待上一项电脑操作结束".into()); }
        let mut action = prepare(&request, &session.apps)?;
        action.prompt["id"] = json!(token);
        session.job = Some(Job {id:token.clone(), call:request["call"].as_str().ok_or("缺少调用编号")?.into(),
            prompt:action.prompt.take(), decision:Some(tx), cancelled:cancelled.clone()});
        Ok((action, session.driver.take()))
    })();
    drop(shared);
    let (action, mut driver) = match setup {
        Ok(pair) => pair,
        Err(error) => { reply(pipe,&id,json!({"error":error}).to_string()); return true; }
    };
    let (state, pipe, dir) = (state.clone(), pipe.clone(), dir.to_owned());
    // Waiting for approval must never block pi's stdout reader or hold a session lock.
    std::thread::spawn(move || {
        let stopped = || cancelled.load(Ordering::Acquire);
        let apps = action.command["do"] == "apps";
        let decision = rx.recv_timeout(Duration::from_secs(90));
        let result = match decision {
            Ok(true) => run(&mut driver, &dir, action, &stopped),
            Ok(false) => Err("用户拒绝了操作，请停止，不要重试".into()),
            Err(_) => Err("操作已取消或审批超时".into()),
        };
        let mut shared = state.lock().unwrap();
        let session = shared.computer.as_mut().filter(|s| s.job.as_ref().is_some_and(|j| j.id == token));
        let response = if let Some(session) = session {
            session.job = None;
            if decision != Ok(true) { session.stop(); }
            match result {
                Ok((value, bytes)) => {
                    if apps { session.apps = value.clone(); }
                    session.driver = driver;
                    let png = bytes.map(|data| BASE64_STANDARD.encode(data));
                    if let Some(image) = &png { session.preview = Some((token,image.clone())); }
                    json!({"result":value, "png":png})
                }
                Err(error) => json!({"error":error}),
            }
        } else { json!({"error":"操作已停止"}) };
        drop(shared);
        reply(&pipe,&id,response.to_string());
    });
    true
}

#[cfg(all(test, windows, target_arch = "x86_64"))]
mod smoke;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_listed_windows_and_exact_action_fields() {
        let apps = json!({"apps":[
            {"pid":999999999,"app":"Demo", "windows":[{"window":1,"title":"Demo"}]},
            {"pid":2,"app":"PiDeck", "windows":[{"window":2}]},
            {"pid":3,"administrator":true,"windows":[{"window":3}]}
        ]});
        let check = |verb:&str, args:Value| prepare(&json!({"verb":verb,"args":args}), &apps);
        for n in [0,2,3,4] { assert!(check("tree",json!({"window":n})).is_err()); }
        assert!(check("view", json!({})).is_err());
        assert!(check("tree", json!({"window":1,"see":"screenshot"})).is_err());
        assert!(check("click", json!({"window":1,"x":0})).is_err());
        assert!(check("type", json!({"window":1,"text":"秘密"})).is_err());
        let action = check("type",json!({"window":1,"text":"测试","ref":"e1","mayDisturb":true})).unwrap();
        assert_eq!(action.command["app"],"999999999");
        assert!(action.prompt["detail"].as_str().unwrap().contains("测试"));
        assert_eq!(action.prompt["disturb"],true);
        assert_eq!(check("screenshot",json!({"window":1})).unwrap().command["size"],960);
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
        let offer = || assert!(handle(&request,&state,&pipe,Path::new("")));
        drop(s);
        offer();
        let mut s = state.lock().unwrap();
        let session = s.computer.as_mut().unwrap();
        assert!(session.job.is_none());
        session.control(&json!({"action":"enable"})).unwrap();
        session.begin(false);
        drop(s);
        offer();
        let mut s = state.lock().unwrap();
        let session = s.computer.as_mut().unwrap();
        assert!(session.job.is_none());
        session.begin(true);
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
        assert!(session.control(&json!({"action":"allow","id":"rpc"})).is_err());
        session.control(&json!({"action":"deny","id":id})).unwrap();
        assert!(session.control(&json!({"action":"allow","id":id})).is_err());
        let cancel = session.job.as_ref().unwrap().cancelled.clone();
        session.preview = Some(("image".into(),"data".into()));
        assert!(!session.snapshot().to_string().contains("data"));
        assert!(session.control(&json!({"action":"preview","id":"stale"})).is_err());
        session.control(&json!({"action":"disable"})).unwrap();
        assert!(cancel.load(Ordering::Acquire));
        assert!(session.preview.is_none() && !session.enabled);
    }
}
