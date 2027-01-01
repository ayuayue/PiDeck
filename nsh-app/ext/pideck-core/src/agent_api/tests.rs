use super::*;
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::TcpStream,
    time::Duration,
};

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("pideck-agent-api-{}", nonce().unwrap()));
        for id in ["a", "b"] {
            fs::create_dir_all(root.join(id)).unwrap();
        }
        let f = Self(root);
        f.projects("a");
        fs::write(f.0.join("session-catalog.json"),json!({"sessions":[
            {"id":"native-1","projectId":"a","title":"First sample","backend":"pi","filePath":f.0.join("private.jsonl"),"updatedAt":5},
            {"id":"native-2","projectId":"a","title":"Second sample","backend":"pi","updatedAt":2},
            {"id":"native-b","projectId":"b","title":"Not shared","backend":"pi"}
        ]}).to_string()).unwrap();
        f
    }
    fn projects(&self, first: &str) {
        fs::write(
            self.0.join("projects.json"),
            json!({"projects":[
                {"id":"a","name":"Alpha","locator":{"localPath":self.0.join(first)}},
                {"id":"b","name":"Bravo","locator":{"localPath":self.0.join("b")}}
            ]})
            .to_string(),
        )
        .unwrap();
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn connect(addr: &str, target: &str, token: &str, extra: &str, data: &str) -> TcpStream {
    let mut socket = TcpStream::connect(addr).unwrap();
    socket
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let auth = if token.is_empty() {
        String::new()
    } else {
        format!("Authorization: Bearer {token}\r\n")
    };
    write!(socket,"{target} HTTP/1.1\r\nHost: {addr}\r\n{auth}{extra}Connection: close\r\nAccept: application/json, text/event-stream\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{data}",data.len()).unwrap();
    socket
}

fn request(addr: &str, target: &str, token: &str, extra: &str, data: &str) -> (u16, Value) {
    let mut socket = connect(addr, target, token, extra, data);
    let mut reply = String::new();
    socket.read_to_string(&mut reply).unwrap();
    let (head, body) = reply.split_once("\r\n\r\n").unwrap();
    let code = head.split_whitespace().nth(1).unwrap().parse().unwrap();
    (
        code,
        if body.is_empty() {
            Value::Null
        } else {
            serde_json::from_str(body).unwrap()
        },
    )
}

#[test]
fn desktop_controls_and_grant_lifetime() {
    let f = Fixture::new();
    let cmd = |op: &str, b: Value| -> Result<Value, String> {
        let response =
            crate::store::dispatch_in(&f.0, &f.0, &format!("agentApi.{op}"), &b.to_string())?;
        Ok(serde_json::from_str(&response).unwrap())
    };
    let grant = json!({"name":"Reader","projectIds":["a"]});
    assert_eq!(cmd("status", json!({})).unwrap()["running"], false);
    assert!(cmd("grant", grant.clone()).is_err());
    let started = cmd("start", json!({})).unwrap();
    let addr = started["origin"]
        .as_str()
        .unwrap()
        .strip_prefix("http://")
        .unwrap();
    assert!(addr.starts_with("127.0.0.1:"));
    assert_eq!(cmd("start", json!({})).unwrap(), started);
    for ids in [json!([]), json!(["missing"]), json!(["a", false])] {
        assert!(cmd("grant", json!({"name":"Reader","projectIds":ids})).is_err());
    }
    for invalid in [
        json!({"name":"Agent","projectIds":["a"],"includeToolOutput":true}),
        json!({"name":"Agent","projectIds":["a"],"readHistory":"true"}),
        json!({"name":"Agent","projectIds":["a"],"sendMessages":1}),
        json!({"name":"Agent","projectIds":["a"],"messageLimit":1}),
        json!({"name":"Agent","projectIds":["a"],"readHistory":true,"includeToolOutput":null}),
    ] {
        assert!(cmd("grant", invalid).is_err());
    }
    let issued = cmd("grant", grant.clone()).unwrap();
    assert_eq!(issued["grants"][0]["readHistory"], false);
    assert_eq!(issued["grants"][0]["sendMessages"], false);
    assert_eq!(issued["grants"][0]["includeToolOutput"], false);
    let token = issued["token"].as_str().unwrap();
    assert!(
        !cmd("status", json!({}))
            .unwrap()
            .to_string()
            .contains(token)
    );
    let get = |tok, extra| request(addr, "GET /api/v1/projects", tok, extra, "").0;
    assert_eq!(get("", "Cookie: pideck-lan=fixture\r\n"), 401);
    assert_eq!(get("unknown", ""), 401);
    assert_eq!(get(token, "Origin: https://example.invalid\r\n"), 403);
    assert_eq!(get(token, ""), 200);
    assert_eq!(
        request(addr, "GET /api/v1/agentApi.grant", token, "", "").0,
        404
    );
    assert_eq!(
        request(addr, "POST /api/v1/sessions", token, "", "{}").0,
        405
    );
    assert_eq!(request(addr, "GET /mcp", token, "", "").0, 405);
    assert_eq!(
        request(
            addr,
            "POST /mcp",
            token,
            "MCP-Protocol-Version: 2000-01-01\r\n",
            "{}"
        )
        .0,
        400
    );
    assert_eq!(request(addr, "POST /mcp", "", "", "{}").0, 401);
    let revoked = cmd("revoke", json!({"id":issued["grants"][0]["id"]})).unwrap();
    assert_eq!(revoked["grants"], json!([]));
    assert_eq!(get(token, ""), 401);
    assert_eq!(request(addr, "POST /mcp", token, "", "{}").0, 401);
    let issued = cmd("grant", grant).unwrap();
    let token = issued["token"].as_str().unwrap();
    assert_eq!(cmd("stop", json!({})).unwrap()["running"], false);
    assert!(TcpStream::connect_timeout(&addr.parse().unwrap(), Duration::from_secs(1)).is_err());
    let restart = cmd("start", json!({})).unwrap();
    assert_eq!(restart["grants"], json!([]));
    assert_eq!(
        cmd("pending", json!({})).unwrap(),
        json!({"pendingCount":0})
    );
    let second = restart["origin"]
        .as_str()
        .unwrap()
        .strip_prefix("http://")
        .unwrap();
    assert_eq!(
        request(second, "GET /api/v1/projects", token, "", "").0,
        401
    );
    let device = |selected: &str| {
        let catalog = Catalog::load(&f.0, &f.0, |p| p.id == selected).unwrap();
        device_tasks(&f.0, &f.0, &catalog)
    };
    let mut ids = vec![];
    for _ in 0..2 {
        let grant = cmd(
            "grant",
            json!({"name":"private","delegateTasks":true,"projectIds":["a"]}),
        )
        .unwrap();
        let token = grant["token"].as_str().unwrap();
        let project =
            request(second, "GET /api/v1/projects", token, "", "").1["items"][0]["id"].clone();
        ids.push(grant["grants"][ids.len()]["id"].clone());
        let body = json!({"projectId":project,"requestId":"private","message":"private details"});
        assert_eq!(
            request(
                second,
                "POST /api/v1/delegations",
                token,
                "",
                &body.to_string()
            )
            .0,
            200
        );
    }
    let summary = |n| vec![json!({"projectId":"a","status":"pending","source":"agent","count":n})];
    assert_eq!(device("a"), summary(2));
    assert!(device("b").is_empty());
    assert_eq!(
        cmd("pending", json!({})).unwrap(),
        json!({"pendingCount":2,"grantId":ids[0]})
    );
    f.projects("b");
    assert!(device("a").is_empty());
    f.projects("a");
    cmd("revoke", json!({"id":ids[0]})).unwrap();
    assert_eq!(device("a"), summary(1));
    assert_eq!(
        cmd("pending", json!({})).unwrap(),
        json!({"pendingCount":1,"grantId":ids[1]})
    );
    cmd("stop", json!({})).unwrap();
    assert!(device("a").is_empty());
    assert_eq!(
        cmd("pending", json!({})).unwrap(),
        json!({"pendingCount":0})
    );
}

#[test]
fn openapi_operations_match_agent_listener() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples/agent-api");
    let spec: Value = serde_json::from_slice(&fs::read(dir.join("openapi.json")).unwrap()).unwrap();
    let f = Fixture::new();
    let mut manager = Manager::default();
    let mut cmd = |op: &str, body: Value| manager.command(op, &body, &f.0, &f.0).unwrap();
    let started = cmd("start", json!({}));
    let addr = started["origin"]
        .as_str()
        .unwrap()
        .strip_prefix("http://")
        .unwrap();
    let grant = cmd("grant", json!({"name":"Reader","projectIds":["a"]}));
    let token = grant["token"].as_str().unwrap();
    let mut operations = std::collections::HashSet::new();
    for (path, item) in spec["paths"].as_object().unwrap() {
        assert!(path.starts_with("/api/v1/"));
        for method in ["get", "post"] {
            let Some(op) = item.get(method) else { continue };
            assert!(operations.insert(op["operationId"].as_str().unwrap()));
            let target = format!("{} {path}", method.to_uppercase());
            // No write grants or valid mutation parameters. A missing route/method is 404/405.
            let data = if method == "post" { "{}" } else { "" };
            let status = request(addr, &target, token, "", data).0;
            assert!(matches!(status, 200 | 400 | 403), "{target}: {status}");
            let media = if path.ends_with("/events") {
                "text/event-stream"
            } else {
                "application/json"
            };
            let response = &op["responses"]["200"];
            let response = match response["$ref"].as_str() {
                Some(id) => spec.pointer(id.strip_prefix('#').unwrap()).unwrap(),
                None => response,
            };
            assert!(
                response["content"].get(media).is_some(),
                "{target}: {media}"
            );
        }
    }
    assert_eq!(operations.len(), 13);
}

#[test]
#[ignore = "requires Node, Python 3 and the repository MCP SDK; see examples/agent-api"]
fn external_agent_clients() {
    let f = Fixture::new();
    let mut manager = Manager::default();
    let mut cmd = |op: &str, b: Value| manager.command(op, &b, &f.0, &f.0).unwrap();
    let service = cmd("start", json!({}));
    let grant = cmd(
        "grant",
        json!({"name":"Examples","projectIds":["a"],"delegateTasks":true}),
    );
    let reader = cmd("grant", json!({"name":"Reader","projectIds":["b"]}));
    let result = std::process::Command::new("node")
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples/agent-api"))
        .arg("smoke.mjs")
        .env("FIXTURE_ORIGIN", service["origin"].as_str().unwrap())
        .env("FIXTURE_AGENT", grant["token"].as_str().unwrap())
        .env("FIXTURE_READER", reader["token"].as_str().unwrap())
        .status()
        .unwrap();
    assert!(result.success());
    assert_eq!(cmd("pending", json!({}))["pendingCount"], 0);
    cmd("stop", json!({}));
}

#[test]
fn rest_and_mcp_share_project_scope_and_summaries() {
    let f = Fixture::new();
    let mut manager = Manager::default();
    let mut cmd = |op: &str, b: Value| manager.command(op, &b, &f.0, &f.0).unwrap();
    let started = cmd("start", json!({}));
    let addr = started["origin"]
        .as_str()
        .unwrap()
        .strip_prefix("http://")
        .unwrap();
    let a = cmd("grant", json!({"name":"Reader A","projectIds":["a"]}));
    let b = cmd("grant", json!({"name":"Reader B","projectIds":["b"]}));
    let token = a["token"].as_str().unwrap();
    let rest = |target: &str| request(addr, &format!("GET /api/v1/{target}"), token, "", "");
    let mcp = |body: Value| request(addr, "POST /mcp", token, "", &body.to_string());
    let call = |name: &str, args: Value| {
        mcp(json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":name,"arguments":args}})).1
    };
    let init = mcp(
        json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"1"}}}),
    );
    assert_eq!(init.1["result"]["protocolVersion"], "2025-06-18");
    assert_eq!(
        mcp(json!({"jsonrpc":"2.0","method":"notifications/initialized"})),
        (202, Value::Null)
    );
    let mut check_seen = |rest_seen: bool, mcp_seen: bool| {
        let view = cmd("status", json!({}));
        assert_eq!(view["grants"][0]["restProjectsSeen"], rest_seen);
        assert_eq!(view["grants"][0]["mcpToolsSeen"], mcp_seen);
        assert_eq!(view["grants"][1]["restProjectsSeen"], false);
        assert_eq!(view["grants"][1]["mcpToolsSeen"], false);
        assert!(view.get("token").is_none());
    };
    assert_eq!(rest("projects?limit=0").0, 400);
    let bad = mcp(json!({"jsonrpc":"2.0","id":2,"method":"tools/list","params":false}));
    assert!(bad.1.get("error").is_some());
    check_seen(false, false);
    let tools = mcp(json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}));
    assert_eq!(tools.1["result"]["tools"].as_array().unwrap().len(), 3);
    check_seen(false, true);
    let projects = rest("projects").1;
    check_seen(true, true);
    assert_eq!(rest("history?projectId=x&sessionId=y").0, 403);
    let denied = call(
        "pideck_read_history",
        json!({"projectId":"x","sessionId":"y"}),
    );
    assert_eq!(denied["result"]["isError"], true);
    assert_eq!(denied["result"]["content"][0]["text"], query::FORBIDDEN);
    assert_eq!(projects["total"], 1);
    assert_eq!(projects["items"][0]["name"], "Alpha");
    assert_eq!(
        call("pideck_list_projects", json!({}))["result"]["structuredContent"],
        projects
    );
    let id = projects["items"][0]["id"].as_str().unwrap();
    let target = format!("sessions?projectId={id}&query=PI%20sample&limit=1&offset=1");
    let page = rest(&target).1;
    assert_eq!(page["total"], 2);
    assert_eq!(page["items"].as_array().unwrap().len(), 1);
    assert_eq!(page["items"][0]["projectId"], id);
    assert_eq!(page["items"][0].as_object().unwrap().len(), 5);
    for private in ["native-", "filePath", "private.jsonl", "Not shared"] {
        assert!(!page.to_string().contains(private));
    }
    assert_eq!(
        call(
            "pideck_list_sessions",
            json!({"projectId":id,"query":"PI sample","limit":1,"offset":1})
        )["result"]["structuredContent"],
        page
    );
    assert_eq!(
        call("pideck_list_tasks", json!({"projectId":id}))["result"]["structuredContent"],
        rest(&format!("tasks?projectId={id}")).1
    );
    assert_eq!(
        request(
            addr,
            &format!("GET /api/v1/{target}"),
            b["token"].as_str().unwrap(),
            "",
            ""
        )
        .0,
        404
    );
    assert_eq!(rest("sessions?projectId=b").0, 404);
    assert_eq!(
        call("pideck_list_sessions", json!({"projectId":"b"}))["result"]["isError"],
        true
    );
    for path in [
        "sessions",
        "projects?limit=101",
        "projects?offset=-1",
        "projects?limit=2&limit=3",
        "tasks?cwd=x",
        "projects?projectId=a",
        "projects?beforeIndex=1",
        "sessions?projectId=a&sessionId=x",
    ] {
        assert_eq!(rest(path).0, 400, "{path}");
    }
    for (route, args) in [
        ("projects", json!({"projectId":"p"})),
        ("projects", json!({"limit":101})),
        ("tasks", json!({"limit":0})),
        ("tasks", json!({"offset":-1})),
        ("tasks", json!({"query":"x"})),
        ("sessions", json!({})),
        ("sessions", json!({"projectId":" "})),
        (
            "sessions",
            json!({"projectId":"p", "query":"中".repeat(683)}),
        ),
        (
            "sessions",
            json!({"projectId":"p", "query":"x ".repeat(33)}),
        ),
    ] {
        let response = call(&format!("pideck_list_{route}"), args);
        assert_eq!(response["result"]["isError"], true);
        assert_eq!(response["result"]["content"][0]["text"], query::INVALID);
    }
    f.projects("b");
    assert_eq!(rest(&target).0, 404);
    assert_eq!(rest("projects").1["total"], 0);
    f.projects("a");
    fs::write(
        crate::workspace::state_file(&f.0),
        r#"{"hiddenProjectIds":["a"]}"#,
    )
    .unwrap();
    assert_eq!(rest(&target).0, 404);
    assert_eq!(
        call("pideck_list_projects", json!({}))["result"]["structuredContent"]["total"],
        0
    );
}

#[test]
fn history_scopes_both_transports_and_pages_over_filtered_turns() {
    let f = Fixture::new();
    let history = f.0.join("imported-sessions/pi.jsonl");
    fs::create_dir_all(history.parent().unwrap()).unwrap();
    let write_pi = |id: &str, project: &str| {
        let records = [
            json!({"type":"session","id":id,"cwd":f.0.join(project)}),
            json!({"type":"message","id":"u","message":{"role":"user","content":[{"type":"text","text":"Question"},{"type":"image","data":"private-image"}]}}),
            json!({"type":"message","parentId":"u","id":"t","message":{"role":"assistant","content":[{"type":"thinking","thinking":"private-thought"}]}}),
            json!({"type":"message","parentId":"t","id":"a","message":{"role":"assistant","content":[{"type":"text","text":"Answer"},{"type":"toolCall","id":"k","name":"private-name","arguments":{"x":"private-input"}}]}}),
            json!({"type":"message","parentId":"a","id":"r","message":{"role":"toolResult","toolCallId":"k","content":"Tool result"}}),
        ];
        fs::write(&history, records.map(|v| v.to_string()).join("\n")).unwrap();
    };
    write_pi("internal", "a");
    let archive = f.0.join("acp-sessions/record.json");
    fs::create_dir_all(archive.parent().unwrap()).unwrap();
    let write_acp = |project: &str| {
        fs::write(&archive,json!({"acpSessionId":"remote-id","projectId":project,"pideckSessionId":"entry","cwd":f.0.join("a"),"messages":[
            {"role":"system","text":"private-instructions"},
            {"role":"assistant","text":"Answers","thinking":"private-thought"},
            {"role":"tool","meta":{"fullText":"result","args":{"k":"private-arg"}}}
        ]}).to_string()).unwrap();
    };
    write_acp("a");
    let outside = f.0.join("outside.jsonl");
    fs::write(&outside, r#"{"type":"session","id":"bad"}"#).unwrap();
    fs::write(f.0.join("session-catalog.json"), json!({"sessions":[
        {"id":"internal","projectId":"a","title":"First","filePath":history},
        {"id":"entry","projectId":"a","title":"Second","backend":"acp","acpSessionId":"remote-id"},
        {"id":"bad","projectId":"a","title":"Outside","filePath":outside}
    ]}).to_string()).unwrap();
    let mut manager = Manager::default();
    let mut cmd = |op: &str, b: Value| manager.command(op, &b, &f.0, &f.0).unwrap();
    let started = cmd("start", json!({}));
    let addr = started["origin"]
        .as_str()
        .unwrap()
        .strip_prefix("http://")
        .unwrap();
    let mut prior = String::new();
    for tools in [false, true] {
        let grant = cmd(
            "grant",
            json!({"name":"Reader","projectIds":["a","b"],"readHistory":true,"includeToolOutput":tools}),
        );
        let token = grant["token"].as_str().unwrap();
        let rest = |target: &str| request(addr, &format!("GET /api/v1/{target}"), token, "", "");
        let mcp = |method: &str, params: Value| {
            request(
                addr,
                "POST /mcp",
                token,
                "",
                &json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}).to_string(),
            )
            .1
        };
        let tool_list = mcp("tools/list", json!({}));
        let tool = tool_list["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["name"] == "pideck_read_history")
            .unwrap();
        assert_eq!(
            tool["inputSchema"]["required"],
            json!(["projectId", "sessionId"])
        );
        assert!(tool["inputSchema"]["properties"].get("offset").is_none());
        let projects = rest("projects").1;
        let project = |name: &str| {
            projects["items"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["name"] == name)
                .unwrap()["id"]
                .as_str()
                .unwrap()
        };
        let a = project("Alpha");
        let b = project("Bravo");
        let session = |title: &str| {
            rest(&format!("sessions?projectId={a}&query={title}")).1["items"][0]["id"]
                .as_str()
                .unwrap()
                .to_owned()
        };
        let pi = session("First");
        let acp = session("Second");
        let url = |id: &str| format!("history?projectId={a}&sessionId={id}");
        let target = url(&pi);
        let (code, latest) = rest(&format!("{target}&limit=1"));
        assert_eq!(code, 200);
        let mut answer = json!({"role":"assistant","text":"Answer","truncated":false});
        if tools {
            answer["toolOutput"] = json!("Tool result");
        }
        assert_eq!(
            latest,
            json!({"projectId":a,"sessionId":pi,"items":[answer],"nextBeforeIndex":2})
        );
        let call = |args: Value| {
            mcp(
                "tools/call",
                json!({"name":"pideck_read_history","arguments":args}),
            )
        };
        let reply = call(json!({"projectId":a,"sessionId":pi,"limit":1}));
        assert_eq!(reply["result"]["structuredContent"], latest);
        assert_eq!(reply["result"]["content"][0]["text"], latest.to_string());
        let middle = rest(&format!("{target}&beforeIndex=2&limit=1")).1;
        assert_eq!(middle["items"], json!([]));
        assert_eq!(middle["nextBeforeIndex"], 1);
        let first = call(json!({"projectId":a,"sessionId":pi,"beforeIndex":1}));
        let page = &first["result"]["structuredContent"];
        assert_eq!(
            page["items"],
            json!([{"role":"user","text":"Question","truncated":false}])
        );
        assert_eq!(page["nextBeforeIndex"], Value::Null);
        let archived = rest(&url(&acp)).1;
        answer["text"] = json!("Answers");
        if tools {
            answer["toolOutput"] = json!("result");
        }
        assert_eq!(archived["items"], json!([answer]));
        assert_eq!(rest(&url(&session("Outside"))).0, 404);
        assert_eq!(
            rest(&format!("history?projectId={b}&sessionId={pi}")).0,
            404
        );
        assert_eq!(rest(&url("internal")).0, 404);
        for extra in [
            "offset=0",
            "query=x",
            "beforeIndex=-1",
            "filePath=x",
            "includeToolOutput=true",
            "limit=101",
        ] {
            assert_eq!(rest(&format!("{target}&{extra}")).0, 400);
        }
        for invalid in [
            json!({"projectId":a}),
            json!({"sessionId":pi}),
            json!({"projectId":a,"sessionId":pi,"beforeIndex":null}),
        ] {
            assert_eq!(
                call(invalid)["result"]["content"][0]["text"],
                query::INVALID
            );
        }
        if tools {
            assert_eq!(rest(&prior).0, 404);
            write_acp("b");
            assert_eq!(rest(&url(&acp)).0, 404);
            write_pi("internal", "b");
            assert_eq!(rest(&target).0, 404);
            write_pi("changed", "a");
            assert_eq!(rest(&target).0, 404);
            write_pi("internal", "a");
            fs::write(
                crate::workspace::state_file(&f.0),
                r#"{"archivedSessions":["internal"]}"#,
            )
            .unwrap();
            assert_eq!(rest(&target).0, 404);
        }
        prior = target;
        cmd("revoke", json!({"id":grant["grants"][0]["id"]}));
        assert_eq!(rest(&prior).0, 401);
    }
}

// Use the real native command builder and stdio framing, never a provider or a user session.
fn mock_pi(f: &Fixture) {
    let script = f.0.join("mock-pi.mjs");
    fs::write(&script, r#"
import {createInterface} from 'node:readline';
import {appendFileSync, existsSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {parse} from 'node:path';
import {fileURLToPath} from 'node:url';
if (parse(process.cwd()).root !== process.cwd()) process.exit(5);
process.chdir(fileURLToPath(new URL('.',import.meta.url)));
const args = process.argv.slice(2);
for (const flag of ['--mode','rpc','--no-session','--no-tools','--no-extensions','--no-skills','--no-themes','--no-mcp','--no-context-files','--no-prompt-templates','--system-prompt','--append-system-prompt','--offline']) {
  if (!args.includes(flag)) process.exit(2);
}
if (args.includes('--session') || args.includes('-e') || args.length !== 15) process.exit(3);
const emit = obj => console.log(JSON.stringify(obj));
let turn = 0;
for await (const line of createInterface({input:process.stdin})) {
  const {type:command,id,message} = JSON.parse(line);
  const ack = data => emit({type:'response',command,id,success:true,data});
  if (command === 'get_state') {
    appendFileSync('started','1');
    while (existsSync('block-init')) await delay(10);
    ack({messageCount:0});
  } else if (command === 'prompt') {
    appendFileSync('calls', JSON.stringify(message)+'\n');
    if (message === 'fail') {
      emit({type:'response',id,command,success:false,error:'private provider detail'});
      continue;
    }
    ack({disposition:'started'});
    while (existsSync('block-reply')) await delay(10);
    const text = message === 'long' ? '界'.repeat(6000) : (++turn)+':'+message;
    emit({type:'message_end',message:{role:'assistant',stopReason:'stop',content:[
      {type:'thinking',thinking:'private reasoning'}, {type:'text',text,signature:'private metadata'}
    ]}});
    emit({type:'agent_settled',aborted:false});
  } else process.exit(4);
}
"#).unwrap();
    let mut settings = crate::settings::load(&f.0);
    settings.pi_runtime_mode = "native".into();
    settings.pi_cli_path = script.to_string_lossy().into_owned();
    crate::settings::save(&f.0, &settings).unwrap();
    let cli = crate::chat::locate_pi_for(&crate::settings::load(&f.0)).unwrap();
    assert_eq!(cli.prefix, [settings.pi_cli_path]);
}

fn events_path(args: &Value) -> String {
    format!(
        "GET /api/v1/events?projectId={}&sessionId={}&requestId={}",
        args["projectId"].as_str().unwrap(),
        args["sessionId"].as_str().unwrap(),
        args["requestId"].as_str().unwrap()
    )
}

fn subscribe(addr: &str, token: &str, args: &Value) -> impl Iterator<Item = Value> + use<> {
    let path = if args.get("sessionId").is_some() {
        events_path(args)
    } else {
        format!(
            "GET /api/v1/delegations/events?projectId={}&requestId={}",
            args["projectId"].as_str().unwrap(),
            args["requestId"].as_str().unwrap()
        )
    };
    let socket = connect(addr, &path, token, "", "");
    let mut stream = BufReader::new(socket);
    let mut head = String::new();
    while !head.ends_with("\r\n\r\n") {
        assert!(stream.read_line(&mut head).unwrap() > 0);
    }
    assert!(head.starts_with("HTTP/1.1 200 "));
    assert!(head.contains("text/event-stream") && head.contains("no-store"));
    assert!(head.contains("chunked"));
    std::iter::from_fn(move || {
        loop {
            let mut size = String::new();
            if stream.read_line(&mut size).unwrap() == 0 {
                return None;
            }
            let size = usize::from_str_radix(size.trim(), 16).unwrap();
            if size == 0 {
                return None;
            }
            let mut chunk = vec![0; size + 2];
            stream.read_exact(&mut chunk).unwrap();
            let line = std::str::from_utf8(&chunk)
                .unwrap()
                .strip_suffix("\n\n\r\n")
                .unwrap();
            if !line.starts_with(':') {
                return Some(serde_json::from_str(line.strip_prefix("data: ").unwrap()).unwrap());
            }
        }
    })
    .fuse()
}

#[test]
fn desktop_validates_send_limits_and_scopes_activity() {
    let f = Fixture::new();
    let mut manager = Manager::default();
    let mut cmd = |op: &str, b: Value| manager.command(op, &b, &f.0, &f.0);
    cmd("start", json!({})).unwrap();
    let issue = |limit: Value| json!({"name":"writer","projectIds":["a"],"sendMessages":true,"messageLimit":limit});
    for limit in [
        json!(0),
        json!(65),
        json!(-1),
        json!(1.2),
        json!("1"),
        Value::Null,
    ] {
        assert!(cmd("grant", issue(limit)).is_err());
    }
    for n in [1, 64] {
        let grant = cmd("grant", issue(json!(n))).unwrap();
        let g = grant["grants"].as_array().unwrap().last().unwrap();
        assert_eq!(g["messageLimit"], n);
        assert_eq!(g["messageCount"], 0);
        assert!(g.get("requests").is_none());
        let activity = cmd("activity", json!({"id":g["id"]})).unwrap();
        assert_eq!(
            activity["grants"].as_array().unwrap().last().unwrap()["requests"],
            json!([])
        );
        assert!(cmd("cancelRequest", json!({"id":g["id"],"requestId":"missing"})).is_err());
    }
    assert!(cmd("activity", json!({"id":"unknown"})).is_err());
    let reader = cmd("grant", json!({"name":"reader","projectIds":["a"]})).unwrap();
    let g = &reader["grants"][2];
    assert!(g.get("messageLimit").is_none());
    assert!(cmd("activity", json!({"id":g["id"]})).is_err());
}

#[test]
fn private_conversations_share_receipts_not_permissions_or_desktop_sessions() {
    let f = Fixture::new();
    mock_pi(&f);
    let mut manager = Manager::default();
    let mut cmd = |op: &str, b: Value| manager.command(op, &b, &f.0, &f.0).unwrap();
    let start = cmd("start", json!({}));
    let addr = start["origin"]
        .as_str()
        .unwrap()
        .strip_prefix("http://")
        .unwrap();
    let grant = json!({"name":"writer","projectIds":["a","b"],"sendMessages":true});
    let writer = cmd("grant", grant.clone());
    let other = cmd("grant", grant);
    let reader = cmd(
        "grant",
        json!({"name":"reader","projectIds":["a"],"readHistory":true}),
    );
    assert_eq!(writer["grants"][0]["sendMessages"], true);
    assert_eq!(writer["grants"][0]["messageLimit"], 64);
    assert_eq!(writer["grants"][0]["readHistory"], false);
    let token = writer["token"].as_str().unwrap();
    let rest = |t: &str, path: &str, body: Value| request(addr, path, t, "", &body.to_string());
    let post = |path: &str, body: Value| rest(token, path, body);
    let rpc = |t: &str, method: &str, params: Value| {
        rest(
            t,
            "POST /mcp",
            json!({"jsonrpc":"2.0","method":method,"params":params,"id":1}),
        )
        .1["result"]
            .clone()
    };
    let call =
        |name: &str, args: Value| rpc(token, "tools/call", json!({"name":name,"arguments":args}));
    let tools = rpc(token, "tools/list", json!({}));
    let tools = tools["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 7);
    let cancel = tools
        .iter()
        .find(|t| t["name"] == "pideck_cancel_request")
        .unwrap();
    assert_eq!(cancel["annotations"]["destructiveHint"], true);
    assert_eq!(cancel["annotations"]["readOnlyHint"], false);
    assert!(!tools.iter().any(|t| t["name"] == "pideck_read_history"));
    let send = tools
        .iter()
        .find(|t| t["name"] == "pideck_send_message")
        .unwrap();
    assert_eq!(send["annotations"]["readOnlyHint"], false);
    assert_eq!(send["annotations"]["openWorldHint"], true);
    let projects = |t: &str| request(addr, "GET /api/v1/projects", t, "", "").1["items"].clone();
    let list = projects(token);
    let project = &list[0]["id"];
    let create = json!({"projectId":project,"requestId":"new"});
    let new = "POST /api/v1/conversations";
    let messages = "POST /api/v1/messages";
    let read_token = reader["token"].as_str().unwrap();
    for path in [
        new,
        messages,
        "GET /api/v1/replies",
        "GET /api/v1/events",
        "POST /api/v1/cancel",
    ] {
        assert_eq!(rest(read_token, path, create.clone()).0, 403);
    }
    assert_eq!(
        rpc(
            read_token,
            "tools/call",
            json!({"name":"pideck_create_session","arguments":create})
        )["isError"],
        true
    );
    assert_eq!(post("POST /api/v1/messages?x=1", json!({})).0, 400);
    assert_eq!(post("GET /api/v1/conversations", json!({})).0, 405);
    assert_eq!(post("GET /api/v1/history", json!({})).0, 403);
    let created = post(new, create.clone());
    assert_eq!(created.0, 200);
    assert_eq!(
        call("pideck_create_session", create)["structuredContent"],
        created.1
    );
    let session = created.1["sessionId"].as_str().unwrap();
    let args = |id: &str| json!({"projectId":project,"sessionId":session,"requestId":id});
    let message = |id: &str, body: &str| {
        let mut a = args(id);
        a["message"] = json!(body);
        a
    };
    let poll = |id: &str| {
        request(
            addr,
            &format!(
                "GET /api/v1/replies?projectId={}&sessionId={session}&requestId={id}",
                project.as_str().unwrap()
            ),
            token,
            "",
            "",
        )
    };
    let finish = |id: &str| {
        let deadline = std::time::Instant::now() + Duration::from_secs(8);
        loop {
            let (code, v) = poll(id);
            assert_eq!(code, 200);
            if v["status"] != "running" {
                break v;
            }
            assert!(std::time::Instant::now() < deadline, "mock reply timeout");
            std::thread::sleep(Duration::from_millis(15));
        }
    };
    for invalid in ["", "   ", " /command", "!shell", &"界".repeat(2731)] {
        assert_eq!(post(messages, message("one", invalid)).0, 400);
    }
    for field in [
        "engineId",
        "cwd",
        "images",
        "tool",
        "model",
        "backend",
        "handle",
        "permission",
    ] {
        let mut bad = message("one", "text");
        bad[field] = json!(true);
        assert_eq!(post(messages, bad.clone()).0, 400);
        assert_eq!(call("pideck_send_message", bad)["isError"], true);
    }
    let mut foreign = message("one", "hello");
    foreign["sessionId"] = json!("native-1");
    assert_eq!(post(messages, foreign).0, 404);
    let mut foreign = message("one", "hello");
    foreign["projectId"] = list[1]["id"].clone();
    assert_eq!(post(messages, foreign.clone()).0, 404);
    let other_token = other["token"].as_str().unwrap();
    foreign["projectId"] = projects(other_token)[0]["id"].clone();
    assert_eq!(rest(other_token, messages, foreign).0, 404);
    assert_eq!(poll("unknown").0, 404);
    assert!(!f.0.join("calls").exists());
    let blocked = f.0.join("block-reply");
    fs::write(&blocked, "").unwrap();
    let first = message("one", "hello");
    let running = post(messages, first.clone()).1;
    assert_eq!(running["status"], "running");
    assert_eq!(
        call("pideck_send_message", first.clone())["structuredContent"],
        running
    );
    assert_eq!(post(messages, message("one", "different")).0, 409);
    assert_eq!(post(messages, message("two", "next")).0, 409);
    assert_eq!(
        subscribe(addr, token, &args("one")).next().unwrap(),
        running
    );
    let mut events = subscribe(addr, token, &args("one"));
    assert_eq!(events.next().unwrap(), running);
    fs::remove_file(&blocked).unwrap();
    let done = events.next().unwrap();
    assert_eq!(events.next(), None);
    assert_eq!(done, finish("one"));
    assert_eq!(post("POST /api/v1/cancel", args("one")).1, done);
    assert_eq!(
        subscribe(addr, token, &args("one")).collect::<Vec<_>>(),
        [done.clone()]
    );
    assert_eq!(done["text"], "1:hello");
    assert!(!done.to_string().contains("private"));
    assert_eq!(post(messages, first).1, done);
    let mut other_read = args("one");
    other_read["projectId"] = projects(other_token)[0]["id"].clone();
    assert_eq!(
        rpc(
            other_token,
            "tools/call",
            json!({"name":"pideck_get_reply","arguments":other_read})
        )["isError"],
        true
    );
    assert_eq!(
        call("pideck_get_reply", args("one"))["structuredContent"],
        done
    );
    assert_eq!(
        call("pideck_send_message", message("two", "next"))["structuredContent"]["status"],
        "running"
    );
    assert_eq!(finish("two")["text"], "2:next");
    assert_eq!(
        fs::read_to_string(f.0.join("calls")).unwrap(),
        "\"hello\"\n\"next\"\n"
    );
    f.projects("b");
    assert_eq!(poll("one").0, 404);
    assert_eq!(post(messages, message("three", "long")).0, 404);
    f.projects("a");
    assert_eq!(post(messages, message("three", "long")).0, 200);
    let long = finish("three");
    assert_eq!(long["truncated"], true);
    assert_eq!(long["text"].as_str().unwrap().len(), 16383);
    assert_eq!(post(messages, message("four", "fail")).0, 200);
    let failed = finish("four");
    assert_eq!(failed["status"], "failed");
    assert_eq!(
        subscribe(addr, token, &args("four")).next().unwrap(),
        failed
    );
    assert!(!failed.to_string().contains("private"));
    assert_eq!(post(messages, message("four", "fail")).1, failed);
    assert_eq!(post(messages, message("five", "next")).0, 410);
    let activity = cmd("activity", json!({"id":writer["grants"][0]["id"]}));
    assert_eq!(activity["grants"][0]["messageCount"], 4);
    assert_eq!(activity["grants"][1]["messageCount"], 0);
    assert!(activity["grants"][1].get("requests").is_none());
    let calls = activity["grants"][0]["requests"].as_array().unwrap();
    assert_eq!(calls.len(), 4);
    for (row, id) in calls.iter().zip(["four", "three", "two", "one"]) {
        let elapsed = row["elapsedMs"].as_u64().unwrap();
        let status = if id == "four" { "failed" } else { "done" };
        assert_eq!(
            *row,
            json!({"projectId":"a","requestId":id,"status":status,"elapsedMs":elapsed})
        );
    }
    for secret in ["hello", "private", token, session, "界"] {
        assert!(!activity.to_string().contains(secret));
    }
    assert!(post("GET /api/v1/activity", json!({})).0 == 404);
    assert_eq!(post("POST /api/v1/cancelRequest", json!({})).0, 404);
    for i in 1..=8 {
        assert_eq!(
            post(
                new,
                json!({"projectId":project,"requestId":format!("new-{i}")})
            )
            .0,
            if i < 8 { 200 } else { 429 }
        );
    }
    cmd("revoke", json!({"id":writer["grants"][0]["id"]}));
    assert_eq!(poll("one").0, 401);
    assert_eq!(post(messages, message("six", "again")).0, 401);
}

#[test]
fn cancel_is_scoped_terminal_and_does_not_disable_other_sessions() {
    let f = Fixture::new();
    mock_pi(&f);
    fs::write(f.0.join("block-reply"), "").unwrap();
    let mut manager = Manager::default();
    let mut cmd = |op: &str, b: Value| manager.command(op, &b, &f.0, &f.0).unwrap();
    let start = cmd("start", json!({}));
    let addr = start["origin"]
        .as_str()
        .unwrap()
        .strip_prefix("http://")
        .unwrap();
    let writer = cmd(
        "grant",
        json!({"name":"writer","projectIds":["a","b"],"sendMessages":true,"messageLimit":3,"delegateTasks":true}),
    );
    let other = cmd(
        "grant",
        json!({"name":"other","projectIds":["a","b"],"sendMessages":true}),
    );
    let token = writer["token"].as_str().unwrap();
    let stranger = other["token"].as_str().unwrap();
    let projects = |t: &str| request(addr, "GET /api/v1/projects", t, "", "").1["items"].clone();
    let list = projects(token);
    let project = &list[0]["id"];
    let post = |t: &str, path: &str, data: Value| request(addr, path, t, "", &data.to_string());
    let begin = |token: &str, project: &Value, id: &str| {
        let mut args = post(
            token,
            "POST /api/v1/conversations",
            json!({"projectId":project,"requestId":format!("new-{id}")}),
        )
        .1;
        args["requestId"] = json!(id);
        let mut input = args.clone();
        input["message"] = json!("hello");
        let running = post(token, "POST /api/v1/messages", input.clone()).1;
        assert_eq!(running["status"], "running");
        (args, input, running)
    };
    let (args, mut input, running) = begin(token, project, "first");
    let mut events = subscribe(addr, token, &args);
    assert_eq!(events.next().unwrap(), running);
    let cancel = "POST /api/v1/cancel";
    let denied = |t: &str, bad: Value| {
        assert_eq!(request(addr, &events_path(&bad), t, "", "").0, 404);
        assert_eq!(post(t, cancel, bad).0, 404);
    };
    let mut bad = args.clone();
    bad["projectId"] = projects(stranger)[0]["id"].clone();
    denied(stranger, bad.clone());
    bad["projectId"] = list[1]["id"].clone();
    denied(token, bad);
    for field in ["sessionId", "requestId"] {
        let mut bad = args.clone();
        bad[field] = json!("unknown");
        denied(token, bad);
    }
    assert_eq!(post(token, cancel, input.clone()).0, 400);
    assert_eq!(request(addr, "GET /api/v1/cancel", token, "", "").0, 405);
    let streams: Vec<_> = (1..12)
        .map(|_| {
            let mut stream = subscribe(addr, token, &args);
            assert_eq!(stream.next().unwrap(), running);
            stream
        })
        .collect();
    assert_eq!(request(addr, &events_path(&args), token, "", "").0, 503);
    let proposal = json!({"projectId":project,"requestId":"p","message":"pending"});
    assert_eq!(
        post(token, "POST /api/v1/delegations", proposal).1["status"],
        "pending"
    );
    let url = format!(
        "GET /api/v1/delegations/events?projectId={}&requestId=p",
        project.as_str().unwrap()
    );
    assert_eq!(request(addr, &url, token, "", "").0, 503);
    let poll = events_path(&args).replace("/events", "/replies");
    assert_eq!(request(addr, &poll, token, "", "").1, running);
    let mcp = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"pideck_cancel_request","arguments":args}});
    let result = post(token, "POST /mcp", mcp).1;
    let cancelled = &result["result"]["structuredContent"];
    assert_eq!(cancelled["status"], "cancelled");
    assert!(cancelled.get("text").is_none());
    for mut stream in streams {
        assert_eq!(&stream.next().unwrap(), cancelled);
        assert_eq!(stream.next(), None);
    }
    assert_eq!(&events.next().unwrap(), cancelled);
    assert_eq!(events.next(), None);
    assert_eq!(&request(addr, &poll, token, "", "").1, cancelled);
    assert_eq!(&post(token, cancel, args.clone()).1, cancelled);
    assert_eq!(
        &post(token, "POST /api/v1/messages", input.clone()).1,
        cancelled
    );
    assert_eq!(&subscribe(addr, token, &args).next().unwrap(), cancelled);
    input["requestId"] = json!("again");
    assert_eq!(post(token, "POST /api/v1/messages", input).0, 410);
    let (next, _, running) = begin(token, project, "second");
    let mut events = subscribe(addr, token, &next);
    assert_eq!(events.next().unwrap(), running);
    let id = &writer["grants"][0]["id"];
    let current = cmd("activity", json!({"id":id}));
    assert_eq!(current["grants"][0]["requests"][0]["status"], "running");
    let stop = json!({"id":id,"requestId":"second"});
    let stopped = cmd("cancelRequest", stop.clone());
    assert_eq!(events.next().unwrap()["status"], "cancelled");
    let row = &stopped["grants"][0]["requests"][0];
    assert_eq!(row["status"], "cancelled");
    assert!(
        row["elapsedMs"].as_u64().unwrap()
            >= current["grants"][0]["requests"][0]["elapsedMs"]
                .as_u64()
                .unwrap()
    );
    let (next, retry, running) = begin(token, project, "third");
    let mut events = subscribe(addr, token, &next);
    assert_eq!(events.next().unwrap(), running);
    let full = cmd("cancelRequest", stop);
    assert_eq!(full["grants"][0]["messageCount"], 3);
    assert_eq!(&full["grants"][0]["requests"][1], row);
    assert_eq!(
        post(token, "POST /api/v1/messages", retry.clone()).1,
        running
    );
    let mut over = retry;
    over["requestId"] = json!("over");
    assert_eq!(post(token, "POST /api/v1/messages", over).0, 429);
    cmd("revoke", json!({"id":id}));
    assert_eq!(events.next(), None);
    assert_eq!(request(addr, &events_path(&next), token, "", "").0, 401);
    assert_eq!(post(token, cancel, next).0, 401);
    let (stop_args, _, running) = begin(stranger, &projects(stranger)[0]["id"], "stop");
    let mut stream = subscribe(addr, stranger, &stop_args);
    assert_eq!(stream.next().unwrap(), running);
    cmd("stop", json!({}));
    assert_eq!(stream.next(), None);
}

#[test]
fn project_rechecked_between_acceptance_and_pi_prompt() {
    let f = Fixture::new();
    mock_pi(&f);
    let mut manager = Manager::default();
    let mut cmd = |op: &str, b: Value| manager.command(op, &b, &f.0, &f.0).unwrap();
    cmd("start", json!({}));
    let grant = cmd(
        "grant",
        json!({"name":"writer","projectIds":["a"],"sendMessages":true}),
    );
    let addr = grant["origin"]
        .as_str()
        .unwrap()
        .strip_prefix("http://")
        .unwrap();
    let token = grant["token"].as_str().unwrap();
    let send = |path: &str, body: &str| request(addr, path, token, "", body);
    let projects = send("GET /api/v1/projects", "").1;
    let project = projects["items"][0]["id"].as_str().unwrap();
    let created = send(
        "POST /api/v1/conversations",
        &json!({"projectId":project,"requestId":"new"}).to_string(),
    )
    .1;
    let session = created["sessionId"].as_str().unwrap();
    let block = f.0.join("block-init");
    fs::write(&block, "").unwrap();
    let input =
        json!({"projectId":project,"sessionId":session,"requestId":"one","message":"hello"});
    assert_eq!(
        send("POST /api/v1/messages", &input.to_string()).1["status"],
        "running"
    );
    let args = json!({"projectId":project,"sessionId":session,"requestId":"one"});
    let mut events = subscribe(addr, token, &args);
    assert_eq!(events.next().unwrap()["status"], "running");
    let deadline = std::time::Instant::now() + Duration::from_secs(8);
    while !f.0.join("started").exists() {
        assert!(std::time::Instant::now() < deadline, "mock startup timeout");
        std::thread::sleep(Duration::from_millis(15));
    }
    f.projects("b");
    fs::remove_file(&block).unwrap();
    assert_eq!(events.next(), None);
    let host = &manager.0.as_ref().unwrap().host;
    let writer = host
        .identify(&Sha256::digest(token.as_bytes()).into())
        .unwrap();
    while !writer
        .conversations
        .as_ref()
        .unwrap()
        .lock()
        .unwrap()
        .last_failed()
    {
        assert!(
            std::time::Instant::now() < deadline,
            "prompt must fail after project change"
        );
        std::thread::sleep(Duration::from_millis(15));
    }
    assert!(!f.0.join("calls").exists());
    f.projects("a");
    assert_eq!(
        send("POST /api/v1/messages", &input.to_string()).1["status"],
        "failed"
    );
}

#[test]
fn delegation_requires_separate_permission_and_an_immutable_desktop_decision() {
    let f = Fixture::new();
    let mut manager = Manager::default();
    let mut cmd = |op: &str, b: Value| manager.command(op, &b, &f.0, &f.0);
    let start = cmd("start", json!({})).unwrap();
    let addr = start["origin"]
        .as_str()
        .unwrap()
        .strip_prefix("http://")
        .unwrap();
    let issue = json!({"name":"delegate","projectIds":["a","b"],"delegateTasks":true});
    let first = cmd("grant", issue.clone()).unwrap();
    let second = cmd("grant", issue).unwrap();
    let basic = cmd(
        "grant",
        json!({"name":"text","projectIds":["a"],"sendMessages":true}),
    )
    .unwrap();
    assert_eq!(basic["grants"][2]["delegateTasks"], false);
    let token = first["token"].as_str().unwrap();
    let other = second["token"].as_str().unwrap();
    let basic = basic["token"].as_str().unwrap();
    let post = |t: &str, route: &str, body: Value| request(addr, route, t, "", &body.to_string());
    let rpc = |t: &str, name: &str, args: Value| {
        post(t,"POST /mcp",json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":args}})).1["result"].clone()
    };
    let projects = request(addr, "GET /api/v1/projects", token, "", "").1;
    let a = &projects["items"][0]["id"];
    let b = &projects["items"][1]["id"];
    let submit = "POST /api/v1/delegations";
    let tool = "pideck_delegate_task";
    let body = json!({"projectId":a,"requestId":"x","message":"review\nthis task"});
    let key = json!({"projectId":a,"requestId":"x"});
    let desktop = json!({"id":first["grants"][0]["id"],"requestId":"x"});
    let tools = post(
        token,
        "POST /mcp",
        json!({"jsonrpc":"2.0","id":1,"method":"tools/list"}),
    )
    .1;
    let list = tools["result"]["tools"].as_array().unwrap();
    assert_eq!(list.len(), 6);
    assert!(list.iter().any(|t| t["name"] == tool));
    assert_eq!(post(basic, submit, body.clone()).0, 403);
    assert_eq!(rpc(basic, tool, body.clone())["isError"], true);
    assert_eq!(post(other, submit, body.clone()).0, 404);
    assert_eq!(
        post(token, "POST /api/v1/conversations", key.clone()).0,
        403
    );
    assert_eq!(
        post(token, "POST /api/v1/approveDelegation", desktop.clone()).0,
        404
    );
    for (field, value) in [
        ("approved", json!(true)),
        ("sessionId", json!("existing")),
        ("message", json!(" /plan")),
        ("message", json!("a\u{202e}b")),
        ("requestId", json!("")),
    ] {
        let mut bad = body.clone();
        bad[field] = value;
        assert_eq!(post(token, submit, bad).0, 400);
    }
    let pending = post(token, submit, body.clone()).1;
    assert_eq!(pending["status"], "pending");
    assert_eq!(rpc(token, tool, body.clone())["structuredContent"], pending);
    let url = format!(
        "GET /api/v1/delegations/events?projectId={}&requestId=x",
        a.as_str().unwrap()
    );
    for (auth, code) in [("", 401), (basic, 403), (other, 404)] {
        assert_eq!(request(addr, &url, auth, "", "").0, code);
    }
    assert_eq!(
        request(addr, &format!("{url}&sessionId=unexpected"), token, "", "").0,
        400
    );
    let mut events = subscribe(addr, token, &key);
    assert_eq!(events.next(), Some(pending.clone()));
    assert_eq!(
        post(
            token,
            submit,
            json!({"projectId":a,"requestId":"x","message":"replace"})
        )
        .0,
        409
    );
    assert_eq!(
        post(
            token,
            "POST /api/v1/delegations/cancel",
            json!({"projectId":b,"requestId":"x"})
        )
        .0,
        404
    );
    let view = cmd("status", json!({})).unwrap();
    assert_eq!(view["grants"][0]["pendingCount"], 1);
    assert!(!view.to_string().contains("review"));
    let review = cmd("activity", desktop.clone()).unwrap();
    assert_eq!(
        review["grants"][0]["delegations"][0]["message"],
        body["message"]
    );
    assert!(review["grants"][1].get("delegations").is_none());
    f.projects("b");
    assert!(cmd("approveDelegation", desktop.clone()).is_err());
    let rejected = cmd("rejectDelegation", desktop.clone()).unwrap();
    assert_eq!(events.next(), None); // project path no longer matches the grant
    assert_eq!(rejected["grants"][0]["pendingCount"], 0);
    assert!(!rejected.to_string().contains("review"));
    f.projects("a");
    assert!(cmd("approveDelegation", desktop).is_err());
    assert_eq!(post(token, submit, body).1["status"], "rejected");
    assert_eq!(
        rpc(token, "pideck_get_delegation", key)["structuredContent"]["status"],
        "rejected"
    );
    let rejected = json!({"projectId":a,"requestId":"x","status":"rejected"});
    assert_eq!(
        subscribe(addr, token, &json!({"projectId":a,"requestId":"x"})).collect::<Vec<_>>(),
        vec![rejected]
    );
    let enqueue = |i| {
        post(
            token,
            submit,
            json!({"projectId":a,"requestId":format!("q{i}"),"message":"queued"}),
        )
    };
    for i in 0..8 {
        assert_eq!(enqueue(i).0, 200);
    }
    assert_eq!(enqueue(8).0, 429);
    assert_eq!(enqueue(0).1["status"], "pending");
    let mut events = subscribe(addr, token, &json!({"projectId":a,"requestId":"q0"}));
    assert_eq!(events.next().unwrap()["status"], "pending");
    assert_eq!(
        rpc(
            token,
            "pideck_cancel_delegation",
            json!({"projectId":a,"requestId":"q0"})
        )["structuredContent"]["status"],
        "cancelled"
    );
    assert_eq!(enqueue(0).1["status"], "cancelled");
    assert_eq!(events.next().unwrap()["status"], "cancelled");
    assert_eq!(events.next(), None);
    assert_eq!(enqueue(8).0, 200);
    let mut events = subscribe(addr, token, &json!({"projectId":a,"requestId":"q1"}));
    assert_eq!(events.next().unwrap()["status"], "pending");
    cmd(
        "rejectDelegation",
        json!({"id":first["grants"][0]["id"],"requestId":"q1"}),
    )
    .unwrap();
    assert_eq!(events.next().unwrap()["status"], "rejected");
    assert_eq!(events.next(), None);
}

#[test]
fn approved_delegations_use_isolated_project_engines_and_stop_on_revocation() {
    let f = Fixture::new();
    let script = f.0.join("delegate.cjs");
    fs::write(&script,r#"
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--session') || args.includes('--no-session') || !args.includes('--approve')) process.exit(2);
const emit = event => console.log(JSON.stringify(event));
let task;
process.stdin.on('end', () => { if (task) fs.writeFileSync(task+'.closed', '1'); });
require('node:readline').createInterface({ input:process.stdin }).on('line', line => {
  const cmd = JSON.parse(line);
  const reply = data => emit({type:'response',command:cmd.type,id:cmd.id,success:true,data});
  if (cmd.type === 'get_state') return reply({messageCount:0,isStreaming:false,model:{provider:'fixture',id:'test'}});
  if (cmd.type === 'abort') return fs.writeFileSync(task+'.aborted','1');
  if (cmd.type !== 'prompt') return reply({});
  task = cmd.message;
  fs.appendFileSync('calls',task+'\n');
  reply({disposition:'started'});
  emit({type:'agent_start'});
  if (task === 'fail') return emit({type:'extension_error',error:'private detail'});
  if (task !== 'complete') return;
  emit({type:'message_end',message:{role:'assistant',stopReason:'toolUse',content:'intermediate'}});
  emit({type:'message_end',message:{role:'assistant',stopReason:'stop',content:[
    {type:'thinking',thinking:'private detail'}, {type:'text',text:'界'.repeat(6000)}, {type:'toolCall',name:'private tool'}
  ]}});
  emit({type:'agent_settled',aborted:false});
});
"#).unwrap();
    let mut settings = crate::settings::load(&f.0);
    settings.pi_runtime_mode = "native".into();
    settings.pi_cli_path = script.to_string_lossy().into_owned();
    crate::settings::save(&f.0, &settings).unwrap();
    let mut manager = Manager::default();
    let mut cmd = |op: &str, b: Value| manager.command(op, &b, &f.0, &f.0);
    let start = cmd("start", json!({})).unwrap();
    let addr = start["origin"]
        .as_str()
        .unwrap()
        .strip_prefix("http://")
        .unwrap();
    let cwd = f.0.join("a");
    let wait = |check: &dyn Fn() -> bool| {
        let deadline = std::time::Instant::now() + Duration::from_secs(12);
        while !check() {
            assert!(
                std::time::Instant::now() < deadline,
                "mock delegation timeout"
            );
            std::thread::sleep(Duration::from_millis(25));
        }
    };
    for task in ["complete", "fail", "withdraw", "cancel", "revoke", "stop"] {
        let grant = cmd(
            "grant",
            json!({"name":task,"projectIds":["a"],"delegateTasks":true}),
        )
        .unwrap();
        let token = grant["token"].as_str().unwrap();
        let id = &grant["grants"].as_array().unwrap().last().unwrap()["id"];
        let project = request(addr, "GET /api/v1/projects", token, "", "").1["items"][0]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let get = || {
            request(
                addr,
                &format!("GET /api/v1/delegations?projectId={project}&requestId=job"),
                token,
                "",
                "",
            )
        };
        let submit = || {
            request(
                addr,
                "POST /api/v1/delegations",
                token,
                "",
                &json!({"projectId":project,"requestId":"job","message":task}).to_string(),
            )
            .1
        };
        assert_eq!(submit()["status"], "pending");
        assert!(
            !fs::read_to_string(cwd.join("calls"))
                .unwrap_or_default()
                .contains(task)
        );
        let mut events = subscribe(addr, token, &json!({"projectId":project,"requestId":"job"}));
        assert_eq!(events.next(), Some(get().1));
        let decision = json!({"id":id,"requestId":"job"});
        cmd("approveDelegation", decision.clone()).unwrap();
        assert!(cmd("approveDelegation", decision.clone()).is_err());
        wait(&|| {
            fs::read_to_string(cwd.join("calls"))
                .unwrap_or_default()
                .contains(task)
                || get().1["status"] == "failed"
        });
        if !matches!(task, "complete" | "fail") {
            assert_eq!(events.next().unwrap()["status"], "running");
        }
        match task {
            "complete" | "fail" => {
                wait(&|| get().1["status"] != "running");
                let receipt = get().1;
                if task == "complete" {
                    assert_eq!(receipt["status"], "done");
                    assert_eq!(receipt["text"], "界".repeat(16384 / 3));
                    assert_eq!(receipt["truncated"], true);
                } else {
                    assert_eq!(receipt["status"], "failed");
                    assert!(!receipt.to_string().contains("private"));
                }
                assert_eq!(submit(), receipt);
                assert_eq!(events.by_ref().last(), Some(receipt));
            }
            "withdraw" => {
                let args = json!({"projectId":project,"requestId":"job"});
                assert_eq!(
                    request(
                        addr,
                        "POST /api/v1/delegations/cancel",
                        token,
                        "",
                        &args.to_string()
                    )
                    .1["status"],
                    "cancelled"
                );
            }
            "cancel" => {
                cmd("cancelDelegation", decision).unwrap();
                assert_eq!(get().1["status"], "cancelled");
            }
            _ => {
                cmd(task, decision).unwrap();
                if task == "revoke" {
                    assert_eq!(get().0, 401);
                }
            }
        }
        if matches!(task, "withdraw" | "cancel") {
            assert_eq!(events.next().unwrap()["status"], "cancelled");
        }
        assert_eq!(events.next(), None);
        wait(&|| cwd.join(format!("{task}.closed")).exists());
        if !matches!(task, "complete" | "fail") {
            assert!(cwd.join(format!("{task}.aborted")).exists());
        }
    }
    assert_eq!(
        fs::read_to_string(cwd.join("calls")).unwrap(),
        "complete\nfail\nwithdraw\ncancel\nrevoke\nstop\n"
    );
}
