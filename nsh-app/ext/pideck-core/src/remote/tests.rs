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
        let root =
            std::env::temp_dir().join(format!("pideck-remote-{}", access::secret().unwrap()));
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
            json!({"projects":[{"id":"p","name":"Mobile lab","locator":{"localPath":project}}]})
                .to_string(),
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
    let (device, rights) = auth.identify(&token).unwrap();
    assert_eq!(device, id);
    assert!(!rights.read_only && !rights.upload && !rights.git_write);
    let change = json!({"note":"手机", "readOnly":false, "upload":true, "gitWrite":true});
    auth.update(id, &change).unwrap();
    let mut auth = Access::load(file.clone()).unwrap();
    auth.start(origin).unwrap();
    let rights = auth.identify(&token).unwrap().1;
    assert!(rights.upload && rights.git_write);
    assert_eq!(status(&mut auth)["devices"][0]["note"], "手机");
    let mut saved: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    saved[0]["lastSeen"] = json!(1);
    fs::write(&file, saved.to_string()).unwrap();
    auth.stop();
    let mut auth = Access::load(file.clone()).unwrap();
    let restored = status(&mut auth);
    assert!(restored["devices"][0]["lastSeen"].as_u64().unwrap() > 1);
    assert_eq!(restored["devices"][0]["online"], false);
    auth.start(origin).unwrap();
    auth.revoke(id).unwrap();
    assert!(auth.identify(&token).is_err());
    assert_eq!(
        status(&mut Access::load(file).unwrap())["devices"],
        json!([])
    );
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

fn request(
    host: &Host,
    origin: &str,
    op: &str,
    body: &Value,
    cookie: &str,
) -> (u16, String, Value) {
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
fn selected_projects_limit_catalog_and_local_discovery() {
    let f = Fixture::new();
    let mut ws = crate::workspace::WorkspaceFile::default();
    let mut projects = Vec::new();
    for id in ["p", "busy", "idle", "hidden"] {
        let path = f.0.join(id);
        let dir = path.join(".pi/sessions");
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("chat.jsonl"),
            json!({"type":"session","id":id}).to_string(),
        )
        .unwrap();
        projects.push(json!({"id":id,"name":id,"locator":{"localPath":path}}));
    }
    fs::write(
        f.0.join("projects.json"),
        json!({"projects":projects}).to_string(),
    )
    .unwrap();
    ws.hidden_project_ids.push("hidden".into());
    ws.archived_sessions.push("p".into());
    let entries = super::super::visible_entries(&f.0, &ws).unwrap();
    let selected = |ids: &[&str]| {
        let mut sessions: Vec<_> = super::super::collect_selected_sessions(
            &f.0,
            &f.0,
            &ws,
            &entries,
            Some(false),
            false,
            |id| ids.contains(&id),
        )
        .unwrap()
        .into_iter()
        .map(|s| s.id)
        .collect();
        sessions.sort();
        sessions
    };
    assert_eq!(selected(&["p", "busy", "hidden"]), ["busy", "one"]);
    assert_eq!(selected(&["idle"]), ["idle"]);
    assert!(selected(&[]).is_empty());
}

#[test]
fn shared_catalog_scopes_projects_sessions_and_live_tasks_together() {
    use crate::{
        model::RuntimeTask,
        store::shared_catalog::{Catalog, ReadError},
        workspace,
    };
    let f = Fixture::new();
    let root = &f.0;
    let mut projects = Vec::new();
    let mut sessions = Vec::new();
    for id in [
        "p",
        "other",
        "hidden",
        "ssh",
        "relative",
        "duplicate",
        "duplicate",
    ] {
        let path = if id == "relative" {
            PathBuf::from(id)
        } else {
            root.join(id)
        };
        projects.push(json!({"id":id,"name":id,"locator":{"localPath":path},
            "kind":if id == "ssh" { "ssh" } else { "local" }}));
        sessions.push(json!({"id":id,"projectId":id,"title":"Sample session","backend":"pi"}));
    }
    fs::write(
        root.join("projects.json"),
        json!({"projects":projects}).to_string(),
    )
    .unwrap();
    fs::write(
        root.join("session-catalog.json"),
        json!({"sessions":sessions}).to_string(),
    )
    .unwrap();
    let state = workspace::state_file(root);
    fs::write(&state, r#"{"hiddenProjectIds":["hidden"]}"#).unwrap();
    let catalog = Catalog::load(root, root, |p| p.id != "other").unwrap();
    let visible: Vec<_> = catalog
        .projects()
        .into_iter()
        .map(|p| p.id.as_str())
        .collect();
    assert_eq!(visible, ["p"]);
    for id in ["other", "hidden", "ssh", "relative", "duplicate", "unknown"] {
        assert!(matches!(catalog.sessions(id, ""), Err(ReadError::Gone)));
    }
    assert_eq!(catalog.sessions("p", "PI sample").unwrap().len(), 1);
    assert!(catalog.sessions("p", "not-found").unwrap().is_empty());
    let task = |id: &str, cwd: &str| RuntimeTask {
        project: id.into(),
        cwd: root.join(cwd).to_string_lossy().into_owned(),
        session: id.into(),
        title: "Runtime title".into(),
        backend: "pi",
        status: "running",
        updated: 123.0,
        elapsed_ms: Some(30),
    };
    let tasks = catalog
        .tasks_from(vec![
            task("p", "p"),
            task("p", "other"),
            task("other", "other"),
            task("hidden", "hidden"),
            RuntimeTask {
                backend: "acp",
                ..task("p", "p")
            },
        ])
        .unwrap();
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0].project_id, "p");
    assert_eq!(tasks[0].title, "Sample session");
    let denied = Catalog::load(root, root, |_| false).unwrap();
    assert!(denied.projects().is_empty());
    assert!(denied.tasks_from(vec![task("p", "p")]).unwrap().is_empty());
    fs::write(state, "{").unwrap();
    assert!(matches!(
        Catalog::load(root, root, |_| true),
        Err(ReadError::Gone)
    ));
}

#[test]
fn http_enforces_read_only_and_revocation() {
    let f = Fixture::new();
    let service = Service::start(&f.0, &f.0, Some(Ipv4Addr::LOCALHOST)).unwrap();
    let h = &service.host;
    let req = |op: &str, data: &Value, cookie: &str| request(h, &h.origin, op, data, cookie);
    let invite = status(&mut h.access().unwrap());
    assert_eq!(
        request(h, "https://other.invalid", "pair", &invite, "").0,
        403
    );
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
    let tasks = req("tasks", &json!({}), cookie).2;
    assert!(tasks["tasks"].is_array());
    assert_eq!(tasks["delegations"], json!([]));
    let project_ref = projects["projects"][0]["ref"].as_str().unwrap();
    assert_eq!(project_ref.len(), 43);
    assert_eq!(
        projects["projects"],
        json!([{"id":"p","name":"Mobile lab","ref":project_ref}])
    );
    assert_eq!(
        req("projects", &data, cookie).2["projects"][0]["ref"],
        project_ref
    );
    assert_ne!(projects["scope"], project_ref);
    assert_eq!(projects["scope"], req("ping", &data, cookie).2["scope"]);
    let page = req("sessions", &data, cookie).2;
    assert_eq!(page["sessions"][0]["id"], "one");
    let key = page["sessions"][0]["ref"].as_str().unwrap();
    assert_eq!(key.len(), 43);
    assert_ne!(key, project_ref);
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
    let catalog = f.0.join("session-catalog.json");
    let original = fs::read(&catalog).unwrap();
    fs::write(&catalog, b"{").unwrap();
    assert_eq!(search(json!([])).2, json!({"total":0,"sessions":[]}));
    assert_eq!(search(json!([true])).0, 400);
    assert_eq!(search(json!([key])).0, 404);
    fs::write(&catalog, original).unwrap();
    for verified in [0, access::now() - 30_000, access::now() + 60_000] {
        h.verified_at
            .store(verified, std::sync::atomic::Ordering::Release);
        for op in ["pair", "ping", "history"] {
            assert_eq!(req(op, &data, cookie).0, 503);
        }
    }
    h.verified_at
        .store(access::now(), std::sync::atomic::Ordering::Release);
    assert_eq!(
        req("history", &data, cookie).2["items"][0]["text"],
        "Message from the fixture"
    );
    assert_eq!(
        req("read", &data, cookie).2["content"],
        "LAN fixture content"
    );
    for op in [
        "open",
        "poll",
        "send",
        "answer",
        "abort",
        "permission",
        "model",
        "thinking",
        "upload",
        "stage",
        "unstage",
        "commit",
        "remote.update",
        "remote.decide",
        "agentApi.pending",
        "agentApi.activity",
        "agentApi.approveDelegation",
        "terminal.open",
        "editRead",
        "editSave",
        "gitPush",
        "gitPull",
        "termOpen",
        "termPoll",
        "termInput",
        "termClose",
    ] {
        assert_eq!(req(op, &data, cookie).0, 403, "{op}");
    }
    for path in [
        "../projects.json",
        ".git/config",
        "/note.txt",
        "C:/note.txt",
    ] {
        let bad = json!({"projectId":"p","path":path});
        assert_eq!(req("read", &bad, cookie).0, 400);
    }
    let change = |read_only: bool, upload: bool, git_write: bool| {
        h.access().unwrap().update(id, &json!({"note":"移动设备", "readOnly":read_only,"upload":upload,"gitWrite":git_write})).unwrap();
        req("ping", &data, cookie).2["rights"].clone()
    };
    let upload = json!({"projectId":"p","path":"upload.txt","data":"SGVsbG8="});
    assert_eq!(change(false, false, false)["readOnly"], false);
    assert_eq!(req("upload", &upload, cookie).0, 403);
    assert_eq!(change(false, true, false)["upload"], true);
    for op in ["stage", "unstage", "commit"] {
        assert_eq!(req(op, &data, cookie).0, 403);
    }
    assert_eq!(req("upload", &upload, cookie).0, 200);
    assert_eq!(req("upload", &upload, cookie).0, 409);
    assert_eq!(req("download", &upload, cookie).2["data"], upload["data"]);
    assert_eq!(
        req("search", &json!({"projectId":"p","query":"Hello"}), cookie).2["matches"][0]["path"],
        "upload.txt"
    );
    assert_eq!(change(false, false, true)["gitWrite"], true);
    assert_eq!(req("upload", &upload, cookie).0, 403);
    for op in ["termOpen", "editRead", "editSave", "gitPush", "gitPull"] {
        assert_eq!(req(op, &data, cookie).0, 403, "{op}");
    }
    let grant = || {
        h.access().unwrap().update(id, &json!({"note":"Lab","readOnly":false,"upload":false,"gitWrite":false,"terminal":true})).unwrap()
    };
    grant();
    let (code, _, shell) = req("termOpen", &data, cookie);
    assert_eq!(code, 200, "{shell}");
    assert_eq!(shell["running"], true);
    assert_eq!(req("termOpen", &data, cookie).2["handle"], shell["handle"]);
    let mut input =
        json!({"projectId":"p","sequence":0,"handle":shell["handle"],"line":"one\ntwo"});
    assert_eq!(req("termInput", &input, cookie).0, 400);
    input["line"] = json!("echo mobile-fixture");
    assert_eq!(req("termInput", &input, cookie).2["sequence"], 1);
    assert_eq!(req("termInput", &input, cookie).0, 409);
    change(false, false, false);
    assert_eq!(req("termPoll", &input, cookie).0, 403);
    grant();
    assert_eq!(req("termPoll", &input, cookie).0, 410);
    let rights = change(true, true, true);
    assert_eq!(rights["gitWrite"], false);
    assert_eq!(rights["upload"], false);
    assert_eq!(req("open", &data, cookie).0, 403);
    assert!(!f.0.join("remote-devices.json").exists());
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
fn transfer_limits_and_project_boundaries() {
    let f = Fixture::new();
    let root = f.0.join("project");
    let read = |path: &str| transfer::read(&root, "download", &json!({"path":path}));
    let put = |path: &str| transfer::upload(&root, &json!({"path":path,"data":"YQ=="}), || Ok(()));
    fs::create_dir(root.join(".git")).unwrap();
    fs::write(root.join(".git/config"), "private").unwrap();
    fs::hard_link(root.join(".git/config"), root.join("alias")).unwrap();
    for path in [
        "alias",
        "../projects.json",
        ".Git/config",
        "git~1/config",
        "note.txt:stream",
        "a//b",
        "./c",
    ] {
        assert!(read(path).is_err(), "{path}");
        assert!(put(path).is_err(), "{path}");
    }
    let found = transfer::read(&root, "search", &json!({"query":"private"})).unwrap();
    assert_eq!(found["matches"], json!([]));
    let data = json!({"path":"blocked.txt","data":"YQ=="});
    let denied = transfer::upload(&root, &data, || Err(ApiError::unauthorized()));
    assert_eq!(denied.unwrap_err().0, 401);
    assert!(!root.join("blocked.txt").exists());
    assert!(transfer::upload(&root, &json!({"path":"invalid","data":"!"}), || Ok(())).is_err());
    let big = fs::File::create_new(root.join("large.bin")).unwrap();
    big.set_len(8 * 1024 * 1024 + 1).unwrap();
    assert_eq!(read("large.bin").unwrap_err().0, 413);
    fs::write(root.join("test.png"), b"\x89PNG\r\n\x1a\n").unwrap();
    assert_eq!(read("test.png").unwrap()["mime"], "image/png");
    assert_eq!(put("note.txt").unwrap_err().0, 409);
    assert_eq!(
        fs::read_to_string(root.join("note.txt")).unwrap(),
        "LAN fixture content"
    );
    fs::write(root.join("lines"), "match\n".repeat(101)).unwrap();
    let results = transfer::read(&root, "search", &json!({"query":"match"})).unwrap();
    assert_eq!(results["matches"].as_array().unwrap().len(), 100);
    assert_eq!(results["truncated"], true);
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
            access::Rights {
                read_only: true,
                ..Default::default()
            },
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
            .current_dir(&project)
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
    writeln!(
        input,
        "{}",
        json!({"origin":view["url"],"code":view["code"]})
    )
    .unwrap();
    let number = output.next().unwrap().unwrap();
    let pending = call("status", json!({}))["pending"].clone();
    assert!(pending["number"] == number && number.len() == 6);
    call(
        "decide",
        json!({"id":pending["id"],"allow":true,"readOnly":true}),
    );
    assert_eq!(output.next().unwrap().unwrap(), "revoke");
    call("revoke", json!({"id":pending["id"]}));
    let next = call("refresh", json!({}));
    writeln!(input, "{}", next["code"].as_str().unwrap()).unwrap();
    let number = output.next().unwrap().unwrap();
    let pending = call("status", json!({}))["pending"].clone();
    assert!(pending["number"] == number && number.len() == 6);
    call(
        "decide",
        json!({"id":pending["id"],"allow":true,"readOnly":false}),
    );
    for (event, read_only) in [("downgrade", true), ("enable", false)] {
        assert_eq!(output.next().unwrap().unwrap(), event);
        let view = call(
            "update",
            json!({"id":pending["id"],"note":"Lab phone","readOnly":read_only,"upload":!read_only,"gitWrite":!read_only,"terminal":!read_only,"edit":!read_only,"gitSync":!read_only}),
        );
        assert_eq!(view["devices"][0]["readOnly"], read_only);
        writeln!(input, "ready").unwrap();
    }
    assert!(child.wait().unwrap().success());
    let committed = Command::new("git")
        .args(["ls-tree", "--name-only", "HEAD"])
        .current_dir(&project)
        .output()
        .unwrap();
    assert!(committed.status.success());
    assert_eq!(
        String::from_utf8(committed.stdout).unwrap().trim(),
        "phone.txt"
    );
    assert_eq!(call("stop", json!({}))["running"], false);
}
