use super::*;
use std::{
    fs,
    io::{Read, Write},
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

fn request(addr: &str, target: &str, token: &str, extra: &str, data: &str) -> (u16, Value) {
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
        json!({"name":"Agent","projectIds":["a"],"readHistory":true,"includeToolOutput":null}),
    ] {
        assert!(cmd("grant", invalid).is_err());
    }
    let issued = cmd("grant", grant.clone()).unwrap();
    assert_eq!(issued["grants"][0]["readHistory"], false);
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
    let second = restart["origin"]
        .as_str()
        .unwrap()
        .strip_prefix("http://")
        .unwrap();
    assert_eq!(
        request(second, "GET /api/v1/projects", token, "", "").0,
        401
    );
    cmd("stop", json!({})).unwrap();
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
    let tools = mcp(json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}));
    assert_eq!(tools.1["result"]["tools"].as_array().unwrap().len(), 3);
    let projects = rest("projects").1;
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
