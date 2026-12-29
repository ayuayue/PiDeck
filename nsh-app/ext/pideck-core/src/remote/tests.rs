use super::*;
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::TcpStream,
    process::{Command, Stdio},
};

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("pideck-remote-{}", access::secret().unwrap()));
        let project = root.join("project");
        let history = root.join("imported-sessions/one.jsonl");
        fs::create_dir_all(&project).unwrap();
        fs::create_dir_all(history.parent().unwrap()).unwrap();
        fs::write(project.join("note.txt"), "LAN fixture content").unwrap();
        fs::write(
            &history,
            concat!(
                r#"{"type":"session","id":"one","version":3}"#,
                "\n",
                r#"{"type":"message","id":"m1","message":{"role":"user","content":"Message from the fixture"}}"#,
                "\n"
            ),
        )
        .unwrap();
        fs::write(
            root.join("projects.json"),
            json!({"projects":[{"id":"p","name":"Mobile lab","locator":{"localPath":project}}]}).to_string(),
        )
        .unwrap();
        fs::write(root.join("session-catalog.json"),json!({"sessions":[{"id":"one","projectId":"p","title":"Sample session","backend":"pi","filePath":history}]}).to_string()).unwrap();
        Self(root)
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn status(auth: &mut Access) -> Value {
    let mut view = json!({});
    auth.status(&mut view);
    view
}

#[test]
fn one_use_approval_and_origin_scoped_persistence() {
    let f = Fixture::new();
    let file = f.0.join("devices.json");
    let origin = "https://device.example.ts.net:18443";
    let mut auth = Access::load(file.clone()).unwrap();
    auth.start(origin).unwrap();
    let invitation = status(&mut auth);
    assert!(
        invitation["qr"]
            .as_str()
            .unwrap()
            .starts_with("data:image/png;base64,iVBOR")
    );
    let pair = auth.pair(&invitation).unwrap();
    assert!(auth.pair(&invitation).is_err());
    let pending = status(&mut auth)["pending"].clone();
    assert_eq!(pending["number"], pair["number"]);
    assert!(auth.confirm(&pending).is_err());
    assert!(auth.confirm(&pair).unwrap().is_none());
    let id = pending["id"].as_str().unwrap();
    auth.decide(id, true, false).unwrap();
    assert!(auth.decide(id, true, true).is_err());
    let token = auth.confirm(&pair).unwrap().unwrap();
    assert!(auth.confirm(&pair).is_err());
    assert!(!fs::read_to_string(&file).unwrap().contains(&token));
    auth.stop();
    assert!(auth.identify(&token).is_err());
    let mut auth = Access::load(file.clone()).unwrap();
    auth.start("https://other.example.ts.net:18443").unwrap();
    assert!(auth.identify(&token).is_err());
    auth.start(origin).unwrap();
    assert_eq!(auth.identify(&token).unwrap(), (id.to_owned(), false));
    auth.revoke(id).unwrap();
    assert!(auth.identify(&token).is_err());
    assert_eq!(status(&mut Access::load(file).unwrap())["devices"], json!([]));
}

#[test]
fn reject_rotate_and_throttle() {
    let f = Fixture::new();
    let mut auth = Access::load(f.0.join("devices.json")).unwrap();
    auth.start("http://127.0.0.1:1234").unwrap();
    let invitation = status(&mut auth);
    let pair = auth.pair(&invitation).unwrap();
    let pending = status(&mut auth);
    auth.decide(pending["pending"]["id"].as_str().unwrap(), false, false)
        .unwrap();
    assert!(auth.confirm(&pair).is_err());
    auth.refresh().unwrap();
    let invitation = status(&mut auth);
    let pair = auth.pair(&invitation).unwrap();
    auth.refresh().unwrap();
    assert!(auth.confirm(&pair).is_err());
    for _ in 0..6 {
        assert_eq!(auth.pair(&json!({})).unwrap_err().0, 403);
    }
    assert!(status(&mut auth)["code"].is_null());
    auth.refresh().unwrap();
    for _ in 0..4 {
        assert_eq!(auth.pair(&json!({})).unwrap_err().0, 403);
    }
    assert_eq!(auth.pair(&json!({})).unwrap_err().0, 429);
}

fn request(host: &Host, origin: &str, op: &str, body: &Value, cookie: &str) -> (u16, String, Value) {
    let addr = host.origin.strip_prefix("http://").unwrap();
    let mut sock = TcpStream::connect(addr).unwrap();
    sock.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let data = body.to_string();
    write!(sock,"POST /api/{op} HTTP/1.1\r\nHost: {addr}\r\nOrigin: {origin}\r\nConnection: close\r\nCookie: {cookie}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{data}",data.len()).unwrap();
    let mut reply = String::new();
    sock.read_to_string(&mut reply).unwrap();
    let (head, body) = reply.split_once("\r\n\r\n").unwrap();
    let code = head.split_whitespace().nth(1).unwrap().parse().unwrap();
    let set = head
        .lines()
        .find_map(|l| l.strip_prefix("set-cookie: "))
        .unwrap_or_default();
    (code, set.into(), serde_json::from_str(body).unwrap())
}

#[test]
fn http_enforces_read_only_and_revocation() {
    let f = Fixture::new();
    let service = Service::start(&f.0, &f.0, Some(Ipv4Addr::LOCALHOST)).unwrap();
    let h = &service.host;
    let req = |op: &str, data: &Value, cookie: &str| request(h, &h.origin, op, data, cookie);
    let invite = status(&mut h.access().unwrap());
    assert_eq!(request(h, "https://other.invalid", "pair", &invite, "").0, 403);
    assert_eq!(req("projects", &json!({}), "").0, 401);
    let pair = req("pair", &invite, "").2;
    let pending = status(&mut h.access().unwrap());
    let id = pending["pending"]["id"].as_str().unwrap();
    h.access().unwrap().decide(id, true, true).unwrap();
    let (code, set, _) = req("confirm", &pair, "");
    assert_eq!(code, 200);
    assert!(set.contains("HttpOnly; SameSite=Strict; Path=/api/; Max-Age=3600"));
    let cookie = set.split(';').next().unwrap();
    assert!(!f.0.join("remote-devices.json").exists());
    let data = json!({"projectId":"p","sessionId":"one","path":"note.txt"});
    let projects = req("projects", &data, cookie).2;
    assert_eq!(projects["readOnly"], true);
    assert_eq!(projects["projects"], json!([{"id":"p","name":"Mobile lab"}]));
    assert_eq!(projects["scope"], req("ping", &data, cookie).2["scope"]);
    let page = req("sessions", &data, cookie).2;
    assert_eq!(page["sessions"][0]["id"], "one");
    let key = page["sessions"][0]["ref"].as_str().unwrap();
    assert_eq!(key.len(), 43);
    let search = |selected: Value| {
        req(
            "sessions",
            &json!({"projectId":"p", "query":"pI  SAMPLE", "selected":selected}),
            cookie,
        )
    };
    assert_eq!(search(json!([key])).2["total"], 1);
    assert_eq!(search(json!(["one"])).2["total"], 0);
    assert_eq!(search(json!([])).2["total"], 0);
    assert_eq!(search(json!(vec![key; 101])).0, 400);
    h.paused.store(true, std::sync::atomic::Ordering::Release);
    for op in ["pair", "ping", "history"] {
        assert_eq!(req(op, &data, cookie).0, 503);
    }
    h.paused.store(false, std::sync::atomic::Ordering::Release);
    assert_eq!(
        req("history", &data, cookie).2["items"][0]["text"],
        "Message from the fixture"
    );
    assert_eq!(req("read", &data, cookie).2["content"], "LAN fixture content");
    for op in [
        "open",
        "poll",
        "send",
        "answer",
        "abort",
        "permission",
        "model",
        "thinking",
        "remote.decide",
        "terminal.open",
    ] {
        assert_eq!(req(op, &data, cookie).0, 403, "{op}");
    }
    for path in ["../projects.json", ".git/config", "/note.txt", "C:/note.txt"] {
        let bad = json!({"projectId":"p","path":path});
        assert_eq!(req("read", &bad, cookie).0, 400);
    }
    fs::write(crate::workspace::state_file(&f.0), b"{").unwrap();
    assert_eq!(req("projects", &data, cookie).0, 410);
    assert_eq!(req("history", &data, cookie).0, 410);
    h.access().unwrap().revoke(id).unwrap();
    assert_eq!(req("read", &data, cookie).0, 401);
    let addr = h.origin[7..].to_owned();
    drop(service);
    assert!(TcpListener::bind(addr).is_ok());
}

#[test]
fn subproject_git_lists_and_reads_only_local_changes() {
    let f = Fixture::new();
    assert!(
        Command::new("git")
            .args(["init", "-q"])
            .current_dir(&f.0)
            .status()
            .unwrap()
            .success()
    );
    let service = Service::start(&f.0, &f.0, Some(Ipv4Addr::LOCALHOST)).unwrap();
    let inspect = |op, path| {
        gateway::dispatch(
            &service.host,
            "test",
            true,
            op,
            &json!({"projectId":"p","path":path}),
            "",
        )
    };
    let status = inspect("git", "").unwrap();
    assert_eq!(status["files"].as_array().unwrap().len(), 1);
    assert_eq!(status["files"][0]["path"], "note.txt");
    assert!(
        inspect("diff", "note.txt").unwrap()["diff"]
            .as_str()
            .unwrap()
            .contains("+LAN fixture content")
    );
    assert!(inspect("diff", "projects.json").is_err());
}

// Opt-in: real LAN socket, temporary catalog only. Never approve a request without matching the browser's digits.
#[test]
#[ignore = "requires an explicitly selected private adapter and Playwright Chromium"]
fn lan_browser() {
    let f = Fixture::new();
    let project = f.0.join("project");
    assert!(
        Command::new("git")
            .args(["init", "-q"])
            .current_dir(project)
            .status()
            .unwrap()
            .success()
    );
    let address = std::env::var("PIDECK_REMOTE_LAN_TEST").unwrap();
    let script = f.0.join("lab.cjs");
    fs::write(&script,r#"
const lines = require('node:readline').createInterface({ input:process.stdin });
const send = obj => console.log(JSON.stringify({jsonrpc:'2.0', ...obj}));
let turn = 0, pending;
lines.on('line', raw => {
    const {method,id,result,type} = JSON.parse(raw);
    if (type) {
        const data = type === 'get_state' ? {sessionId:'one', isStreaming:false} : {};
        send({type:'response',id,success:true,data});
        if (type === 'prompt') {
            send({type:'agent_start'});
            send({type:'message_start',message:{role:'assistant',id:'answer'}});
            send({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'Pi lab reply'}});
            send({type:'agent_settled',aborted:false});
        }
        return;
    }
    if (method === 'initialize') send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});
    if (method === 'session/new') send({id,result:{sessionId:'lab'}});
    if (method === 'session/prompt') {
        pending = id;
        send({id:9000,method:'session/request_permission',params:{sessionId:'lab',toolCall:{title:'Lab check'},
            options:[{optionId:'yes',kind:'allow_once',name:'Approve lab'},{optionId:'no',kind:'reject_once',name:'Reject lab'}]}});
    }
    if (id === 9000 && result?.outcome?.optionId === 'yes') {
        send({method:'session/update',params:{sessionId:'lab',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Lab answer '+ ++turn}}}});
        send({id:pending,result:{stopReason:'end_turn'}});
    }
    if (method === 'session/cancel') send({id:pending,result:{stopReason:'cancelled'}});
});
"#).unwrap();
    let mut settings = crate::settings::SettingsFile::default();
    settings.pi_runtime_mode = "native".into();
    settings.pi_cli_path = script.to_string_lossy().into_owned();
    settings.acp_enabled = true;
    settings.acp_tools.push(serde_json::from_value(json!({"id":"lab","name":"Lab only","command":"node","enabled":true,"args":[script],"permissionLevel":"ask"})).unwrap());
    crate::settings::save(&f.0, &settings).unwrap();
    let mut manager = Manager::default();
    let mut call = |op, data| manager.command(op, &data, &f.0, &f.0).unwrap();
    let view = call("start", json!({"mode":"lan","address":address}));
    assert_eq!(view["running"], true);
    let mut child = Command::new("node")
        .arg("../../mobile-web/tests/lan.mjs")
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut output = BufReader::new(child.stdout.take().unwrap()).lines();
    writeln!(input, "{}", json!({"origin":view["url"],"code":view["code"]})).unwrap();
    let number = output.next().unwrap().unwrap();
    let pending = call("status", json!({}))["pending"].clone();
    assert!(pending["number"] == number && number.len() == 6);
    call("decide", json!({"id":pending["id"],"allow":true,"readOnly":true}));
    assert_eq!(output.next().unwrap().unwrap(), "revoke");
    call("revoke", json!({"id":pending["id"]}));
    let next = call("refresh", json!({}));
    writeln!(input, "{}", next["code"].as_str().unwrap()).unwrap();
    let number = output.next().unwrap().unwrap();
    let pending = call("status", json!({}))["pending"].clone();
    assert!(pending["number"] == number && number.len() == 6);
    call("decide", json!({"id":pending["id"],"allow":true,"readOnly":false}));
    assert!(child.wait().unwrap().success());
    assert_eq!(call("stop", json!({}))["running"], false);
}
