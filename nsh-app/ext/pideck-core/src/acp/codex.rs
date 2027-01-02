//! Codex 原生 `codex app-server` JSON-RPC 适配：在引擎边界把 wire 协议映射为内部 ACP 事件与配置项，
//! 复用时间线归档、审批策略与会话恢复流程（参考旧版 `CodexAppServerConnection` / `CodexEventProjection`）。

use super::*;

const MODEL_LIST_TIMEOUT: Duration = Duration::from_secs(30);
const TURN_START_ACK_TIMEOUT: Duration = Duration::from_secs(60);
const MODE_VALUES: [&str; 3] = ["read-only", "ask", "bypass"];

fn client_params() -> Value {
    json!({ "clientInfo": { "name": "codex_cli_rs", "title": "PiDeck", "version": "0.12" } })
}

fn list_models(
    mut request: impl FnMut(Value) -> Result<Value, String>,
) -> Result<CodexConfig, String> {
    let mut config = CodexConfig::default();
    let mut seen = HashSet::new();
    let mut params = json!({"limit":100});
    for _ in 0..DISCOVERY_MAX_PAGES {
        let page = request(params.clone())?;
        config.add_models(
            page["data"]
                .as_array()
                .ok_or("Codex model/list 缺少 data")?,
        );
        if page["nextCursor"].is_null() {
            return Ok(config);
        }
        let cursor = non_empty(&page["nextCursor"]).ok_or("Codex model/list 游标无效")?;
        if !seen.insert(cursor.to_owned()) {
            return Err("Codex model/list 返回重复游标".into());
        }
        params["cursor"] = json!(cursor);
    }
    Err("Codex model/list 分页超限".into())
}

pub(super) fn preview_setup(proc: &mut DiscoveryProc, deadline: Instant) -> Result<Value, String> {
    proc.request_with_protocol(
        "initialize",
        client_params(),
        deadline.saturating_duration_since(Instant::now()),
        false,
    )?;
    writeln!(
        proc.stdin,
        "{}",
        json!({"method":"initialized","params":null})
    )
    .map_err(|e| e.to_string())?;
    let mut config = list_models(|params| {
        proc.request_with_protocol(
            "model/list",
            params,
            deadline.saturating_duration_since(Instant::now()),
            false,
        )
    })?;
    if let Some(model) = config.models.iter().find(|model| model.is_default) {
        config.model = model.id.clone();
        config.effort = model.default_effort.clone();
    }
    Ok(json!({"configOptions":config.options()}))
}

pub(super) fn is_codex(tool: &AcpToolConfig) -> bool {
    tool.protocol == "codex-app-server"
}

pub(super) fn is_approval_method(method: &str) -> bool {
    matches!(
        method,
        "item/commandExecution/requestApproval" | "item/fileChange/requestApproval"
    )
}

fn non_empty(value: &Value) -> Option<&str> {
    value.as_str().map(str::trim).filter(|s| !s.is_empty())
}

fn write_cx_line(stdin: &Arc<Mutex<Option<ChildStdin>>>, value: Value) -> Result<(), String> {
    write_line(stdin, &value)
}

fn respond_result(stdin: &Arc<Mutex<Option<ChildStdin>>>, id: &Value, result: Value) {
    let _ = write_cx_line(stdin, json!({ "id": id, "result": result }));
}

fn respond_error(stdin: &Arc<Mutex<Option<ChildStdin>>>, id: &Value, code: i64, message: &str) {
    let _ = write_cx_line(
        stdin,
        json!({ "id": id, "error": { "code": code, "message": message } }),
    );
}

struct ModelEntry {
    id: String,
    name: String,
    efforts: Vec<String>,
    default_effort: String,
    is_default: bool,
}

pub(super) struct CodexConfig {
    models: Vec<ModelEntry>,
    model: String,
    effort: String,
    mode: String,
    changed_model: bool,
    changed_effort: bool,
    changed_mode: bool,
    cwd: String,
}

impl Default for CodexConfig {
    fn default() -> Self {
        Self {
            models: Vec::new(),
            model: String::new(),
            effort: String::new(),
            mode: "ask".into(),
            changed_model: false,
            changed_effort: false,
            changed_mode: false,
            cwd: String::new(),
        }
    }
}

impl CodexConfig {
    fn add_models(&mut self, data: &[Value]) {
        for entry in data {
            let Some(id) = entry.get("model").and_then(non_empty).map(str::to_owned) else {
                continue;
            };
            if entry["hidden"] == true || self.models.iter().any(|m| m.id == id) {
                continue;
            }
            let efforts = entry["supportedReasoningEfforts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|item| {
                    item.get("reasoningEffort")
                        .and_then(non_empty)
                        .map(str::to_owned)
                })
                .collect();
            self.models.push(ModelEntry {
                name: entry
                    .get("displayName")
                    .and_then(non_empty)
                    .unwrap_or(&id)
                    .to_owned(),
                default_effort: entry
                    .get("defaultReasoningEffort")
                    .and_then(non_empty)
                    .unwrap_or("")
                    .to_owned(),
                id,
                efforts,
                is_default: entry["isDefault"] == true,
            });
        }
    }

    fn selected_model(&self) -> Option<&ModelEntry> {
        self.models.iter().find(|m| m.id == self.model)
    }

    fn set_session(&mut self, res: &Value, cwd: &str) {
        self.cwd = cwd.to_owned();
        self.model = res
            .get("model")
            .and_then(non_empty)
            .map(str::to_owned)
            .or_else(|| {
                self.models
                    .iter()
                    .find(|m| m.is_default)
                    .map(|m| m.id.clone())
            })
            .or_else(|| self.models.first().map(|m| m.id.clone()))
            .unwrap_or_default();
        self.effort = res
            .get("reasoningEffort")
            .and_then(non_empty)
            .map(str::to_owned)
            .unwrap_or_else(|| {
                self.selected_model()
                    .map(|m| m.default_effort.clone())
                    .unwrap_or_default()
            });
        let sandbox = res["sandbox"]["type"].as_str().unwrap_or_default();
        let approval = res["approvalPolicy"].as_str().unwrap_or_default();
        self.mode = match (sandbox, approval) {
            ("dangerFullAccess", "never") => "bypass",
            ("readOnly", _) => "read-only",
            ("workspaceWrite", "on-request") => "ask",
            _ => "ask",
        }
        .to_owned();
        self.changed_model = false;
        self.changed_effort = false;
        self.changed_mode = false;
    }

    fn model_choices(&self) -> Vec<(String, String)> {
        let mut list: Vec<(String, String)> = self
            .models
            .iter()
            .map(|m| (m.id.clone(), m.name.clone()))
            .collect();
        if !self.model.is_empty() && !list.iter().any(|(id, _)| id == &self.model) {
            list.insert(0, (self.model.clone(), self.model.clone()));
        }
        list
    }

    fn effort_choices(&self) -> Vec<String> {
        let mut list = self
            .selected_model()
            .map(|m| m.efforts.clone())
            .unwrap_or_default();
        if !self.effort.is_empty() && !list.contains(&self.effort) {
            list.insert(0, self.effort.clone());
        }
        list
    }

    fn options(&self) -> Vec<Value> {
        let mut out = Vec::new();
        let models = self.model_choices();
        if !models.is_empty() {
            out.push(json!({
                "id": "model", "name": "Model", "category": "model", "type": "select",
                "currentValue": self.model, "options": models.iter().map(|(id, name)| json!({"value": id, "name": name})).collect::<Vec<_>>(),
            }));
        }
        let efforts = self.effort_choices();
        if !efforts.is_empty() {
            out.push(json!({
                "id": "reasoning", "name": "Reasoning effort", "category": "thought_level", "type": "select",
                "currentValue": self.effort, "options": efforts.iter().map(|e| json!({"value": e, "name": e})).collect::<Vec<_>>(),
            }));
        }
        out.push(json!({
            "id": "mode", "name": "Permissions", "category": "mode", "type": "select",
            "currentValue": self.mode, "options": MODE_VALUES.map(|m| json!({"value": m, "name": m})),
        }));
        out
    }

    fn set(&mut self, id: &str, value: &Value) -> Result<(), String> {
        let value = non_empty(value).ok_or("Codex 配置值必须是非空字符串")?;
        match id {
            "model" => {
                if !self.model_choices().iter().any(|(m, _)| m == value) {
                    return Err(format!("未知的 Codex 模型：{value}"));
                }
                let default_effort = self
                    .models
                    .iter()
                    .find(|m| m.id == value)
                    .map(|m| m.default_effort.clone())
                    .unwrap_or_default();
                self.model = value.to_owned();
                self.changed_model = true;
                if !self.effort_choices().contains(&self.effort) {
                    self.effort = default_effort;
                    self.changed_effort = true;
                }
            }
            "reasoning" => {
                if !self.effort_choices().contains(&value.to_owned()) {
                    return Err(format!("当前 Codex 模型不支持思考级别：{value}"));
                }
                self.effort = value.to_owned();
                self.changed_effort = true;
            }
            "mode" => {
                if !MODE_VALUES.contains(&value) {
                    return Err(format!("不支持的 Codex 权限模式：{value}"));
                }
                self.mode = value.to_owned();
                self.changed_mode = true;
            }
            _ => return Err(format!("不支持的 Codex 配置项：{id}")),
        }
        Ok(())
    }

    fn turn_overrides(&self) -> Value {
        let mut map = serde_json::Map::new();
        if self.changed_model && !self.model.is_empty() {
            map.insert("model".into(), json!(self.model));
        }
        if self.changed_effort && !self.effort.is_empty() {
            map.insert("effort".into(), json!(self.effort));
        }
        if self.changed_mode {
            map.insert(
                "approvalPolicy".into(),
                json!(if self.mode == "bypass" {
                    "never"
                } else {
                    "on-request"
                }),
            );
            let sandbox = match self.mode.as_str() {
                "bypass" => json!({ "type": "dangerFullAccess" }),
                "read-only" => json!({ "type": "readOnly", "networkAccess": false }),
                _ => {
                    json!({ "type": "workspaceWrite", "writableRoots": [self.cwd], "networkAccess": false, "excludeTmpdirEnvVar": false, "excludeSlashTmp": false })
                }
            };
            map.insert("sandboxPolicy".into(), sandbox);
        }
        Value::Object(map)
    }
}

#[derive(Default)]
struct CodexProjection {
    text: HashMap<String, String>,
    thought: HashSet<String>,
    output: HashMap<String, String>,
}

impl CodexProjection {
    fn reset(&mut self) {
        self.text.clear();
        self.thought.clear();
        self.output.clear();
    }

    fn chunk(&mut self, item_id: &str, delta: &str, thinking: bool, out: &mut Vec<Value>) {
        if delta.is_empty() {
            return;
        }
        if thinking {
            self.thought.insert(item_id.to_owned());
        } else {
            self.text
                .entry(item_id.to_owned())
                .or_default()
                .push_str(delta);
        }
        out.push(json!({
            "sessionUpdate": if thinking { "agent_thought_chunk" } else { "agent_message_chunk" },
            "content": { "type": "text", "text": delta },
        }));
    }

    fn item(&mut self, item: &Value, completed: bool, replay: bool, out: &mut Vec<Value>) {
        let Some(id) = item.get("id").and_then(non_empty) else {
            return;
        };
        match item["type"].as_str().unwrap_or_default() {
            "agentMessage" => {
                if let Some(full) = item.get("text").and_then(non_empty) {
                    let previous = self.text.get(id).map(String::as_str).unwrap_or("");
                    if let Some(rest) = full.strip_prefix(previous) {
                        self.chunk(id, rest, false, out);
                    }
                }
            }
            "reasoning" => {
                if !self.thought.contains(id) {
                    let mut parts: Vec<&str> = item["summary"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                        .collect();
                    if parts.is_empty() {
                        parts = item["content"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(Value::as_str)
                            .collect();
                    }
                    self.chunk(id, &parts.join("\n"), true, out);
                }
            }
            "userMessage" => {
                if replay {
                    for content in item["content"].as_array().into_iter().flatten() {
                        if content["type"] == "text" {
                            if let Some(text) = content.get("text").and_then(non_empty) {
                                out.push(json!({ "sessionUpdate": "user_message_chunk", "content": { "type": "text", "text": text } }));
                            }
                        }
                    }
                }
            }
            "plan" => {
                if completed {
                    if let Some(text) = item.get("text").and_then(non_empty) {
                        self.chunk(id, text, false, out);
                    }
                }
            }
            item_type @ ("commandExecution" | "fileChange" | "mcpToolCall" | "dynamicToolCall"
            | "webSearch") => {
                let failed = item["status"] == "failed"
                    || item["status"] == "declined"
                    || !item["error"].is_null()
                    || item["exitCode"].as_i64().is_some_and(|code| code != 0);
                let status = if !completed {
                    "in_progress"
                } else if failed {
                    "failed"
                } else {
                    "completed"
                };
                let (title, kind, raw_input, raw_output, text, locations) = match item_type {
                    "commandExecution" => {
                        let text = item
                            .get("aggregatedOutput")
                            .and_then(Value::as_str)
                            .map(str::to_owned)
                            .unwrap_or_else(|| self.output.get(id).cloned().unwrap_or_default());
                        (
                            "bash".to_owned(),
                            "execute",
                            json!({"command": item["command"], "cwd": item["cwd"]}),
                            json!({"output": text, "exitCode": item["exitCode"]}),
                            text,
                            None,
                        )
                    }
                    "fileChange" => {
                        let changes: Vec<&Value> =
                            item["changes"].as_array().into_iter().flatten().collect();
                        let locations: Vec<Value> = changes
                            .iter()
                            .filter_map(|c| c.get("path").and_then(Value::as_str))
                            .map(|p| json!({"path": p}))
                            .collect();
                        let text = changes
                            .iter()
                            .map(|c| {
                                format!(
                                    "{}\n{}",
                                    c["path"].as_str().unwrap_or_default(),
                                    c["diff"].as_str().unwrap_or_default()
                                )
                            })
                            .collect::<Vec<_>>()
                            .join("\n");
                        (
                            "apply_patch".into(),
                            "edit",
                            json!({"changes": changes}),
                            Value::String(text.clone()),
                            text,
                            Some(locations),
                        )
                    }
                    "mcpToolCall" | "dynamicToolCall" => {
                        let name = [
                            item["server"].as_str().unwrap_or(""),
                            item["tool"].as_str().unwrap_or(""),
                        ]
                        .into_iter()
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                        .join("/");
                        let raw_output = if item["error"].is_null() {
                            item["result"].clone()
                        } else {
                            item["error"].clone()
                        };
                        let text = raw_output
                            .as_str()
                            .map(str::to_owned)
                            .unwrap_or_else(|| raw_output.to_string());
                        (
                            if name.is_empty() { "tool".into() } else { name },
                            "other",
                            item["arguments"].clone(),
                            raw_output,
                            text,
                            None,
                        )
                    }
                    _ => (
                        "web_search".into(),
                        "search",
                        json!({"query": item["query"]}),
                        item["action"].clone(),
                        String::new(),
                        None,
                    ),
                };
                let mut update = json!({
                    "sessionUpdate": if completed { "tool_call_update" } else { "tool_call" },
                    "toolCallId": id, "title": title, "kind": kind, "status": status,
                    "rawInput": raw_input, "rawOutput": raw_output,
                    "content": if text.is_empty() { json!([]) } else { json!([{ "type": "content", "content": { "type": "text", "text": text } }]) },
                });
                if let Some(locations) = locations {
                    update["locations"] = json!(locations);
                }
                out.push(update);
            }
            _ => {}
        }
    }

    fn notification(&mut self, method: &str, params: &Value, out: &mut Vec<Value>) {
        let item_id = params.get("itemId").and_then(non_empty);
        match method {
            "item/started" | "item/completed" => {
                self.item(&params["item"], method == "item/completed", false, out)
            }
            "item/agentMessage/delta" => {
                if let (Some(id), Some(delta)) =
                    (item_id, params.get("delta").and_then(Value::as_str))
                {
                    self.chunk(id, delta, false, out);
                }
            }
            "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => {
                if let (Some(id), Some(delta)) =
                    (item_id, params.get("delta").and_then(Value::as_str))
                {
                    self.chunk(id, delta, true, out);
                }
            }
            "item/commandExecution/outputDelta" => {
                if let (Some(id), Some(delta)) =
                    (item_id, params.get("delta").and_then(Value::as_str))
                {
                    let output = format!(
                        "{}{}",
                        self.output.get(id).map(String::as_str).unwrap_or(""),
                        delta
                    );
                    self.output.insert(id.to_owned(), output.clone());
                    out.push(json!({
                        "sessionUpdate": "tool_call_update", "toolCallId": id,
                        "content": [{ "type": "content", "content": { "type": "text", "text": output } }],
                    }));
                }
            }
            "turn/plan/updated" => {
                let entries: Vec<Value> = params["plan"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|entry| {
                        let step = entry.get("step").and_then(non_empty)?;
                        let status = match entry["status"].as_str()? {
                            "pending" => "pending",
                            "inProgress" => "in_progress",
                            "completed" => "completed",
                            _ => return None,
                        };
                        Some(json!({ "content": step, "status": status }))
                    })
                    .collect();
                out.push(json!({ "sessionUpdate": "plan", "entries": entries }));
            }
            _ => {}
        }
    }
}

struct CodexTurn {
    engine: std::sync::Weak<AcpEngine>,
    error_since: Option<Instant>,
    thread_id: String,
    turn_id: Option<String>,
    cancelled: bool,
    interrupt_sent: bool,
    queued: Vec<(String, Value)>,
    last_error: Option<String>,
    done_tx: Option<mpsc::Sender<Result<Value, String>>>,
}

pub(super) struct CodexShared {
    config: Mutex<CodexConfig>,
    projection: Mutex<CodexProjection>,
    turn: Mutex<Option<CodexTurn>>,
}

impl CodexShared {
    pub(super) fn new() -> Self {
        Self {
            config: Mutex::new(CodexConfig::default()),
            projection: Mutex::new(CodexProjection::default()),
            turn: Mutex::new(None),
        }
    }

    fn arm_turn_id(&self, id: String) -> (Vec<(String, Value)>, bool) {
        let mut guard = self.turn.lock().unwrap();
        match guard.as_mut() {
            Some(turn) => {
                // turn/start 确认前可能混入上轮迟到的通知，不能用它们结算新回合。
                turn.queued
                    .retain(|(method, params)| event_turn_id(method, params) == Some(id.as_str()));
                turn.turn_id = Some(id);
                turn.interrupt_sent = turn.cancelled;
                (std::mem::take(&mut turn.queued), turn.cancelled)
            }
            None => (Vec::new(), false),
        }
    }
}

fn emit_update(shared: &Arc<Mutex<AcpShared>>, thread_id: &str, update: Value) {
    handle_session_update(shared, &json!({ "sessionId": thread_id, "update": update }));
}

fn emit_replay_item(
    shared: &Arc<Mutex<AcpShared>>,
    cx: &CodexShared,
    thread_id: &str,
    item: &Value,
) {
    let mut updates = Vec::new();
    cx.projection
        .lock()
        .unwrap()
        .item(item, true, true, &mut updates);
    for update in updates {
        emit_update(shared, thread_id, update);
    }
}

pub(super) fn session_request(
    engine: &AcpEngine,
    method: &str,
    params: Value,
    timeout: Duration,
) -> Result<Value, String> {
    let cx = engine.codex.as_ref().expect("codex state");
    match method {
        "initialize" => {
            engine.wire_request("initialize", client_params(), timeout)?;
            engine.notify("initialized", Value::Null)?;
            let config = list_models(|params| {
                engine.wire_request("model/list", params, MODEL_LIST_TIMEOUT.min(timeout))
            })?;
            *cx.config.lock().unwrap() = config;
            Ok(json!({
                "protocolVersion": ACP_PROTOCOL_VERSION,
                "agentCapabilities": { "loadSession": true, "promptCapabilities": { "image": true } },
            }))
        }
        "session/new" | "session/load" => {
            let resume = method == "session/load";
            let cwd = params
                .get("cwd")
                .and_then(non_empty)
                .unwrap_or(&engine.session_cwd)
                .to_owned();
            let result = if resume {
                let thread_id = params
                    .get("sessionId")
                    .and_then(non_empty)
                    .ok_or("Codex 恢复会话缺少 sessionId")?;
                engine.wire_request(
                    "thread/resume",
                    json!({ "threadId": thread_id, "cwd": cwd }),
                    timeout,
                )?
            } else {
                engine.wire_request("thread/start", json!({ "cwd": cwd }), timeout)?
            };
            let thread = result.get("thread").cloned().unwrap_or(Value::Null);
            let thread_id = thread
                .get("id")
                .and_then(non_empty)
                .ok_or("Codex app-server 未返回 thread ID")?
                .to_owned();
            {
                let mut cfg = cx.config.lock().unwrap();
                cfg.set_session(&result, &cwd);
            }
            cx.projection.lock().unwrap().reset();
            if resume {
                let mut cursor: Option<String> = None;
                let mut seen = HashSet::new();
                loop {
                    let mut req =
                        json!({ "threadId": thread_id, "limit": 100, "sortDirection": "asc" });
                    if let Some(c) = &cursor {
                        req["cursor"] = json!(c);
                    }
                    let page = engine.wire_request("thread/items/list", req, timeout)?;
                    for entry in page["data"].as_array().into_iter().flatten() {
                        emit_replay_item(&engine.shared, cx, &thread_id, &entry["item"]);
                    }
                    let next = page
                        .get("nextCursor")
                        .and_then(non_empty)
                        .map(str::to_owned);
                    if next.as_ref().is_some_and(|c| !seen.insert(c.clone())) {
                        return Err("Codex thread/items/list 返回重复游标".into());
                    }
                    cursor = next;
                    if cursor.is_none() {
                        break;
                    }
                }
            }
            let mut setup = json!({ "sessionId": thread_id, "configOptions": cx.config.lock().unwrap().options() });
            if let Some(name) = thread.get("name").and_then(non_empty) {
                setup["title"] = json!(name);
            }
            Ok(setup)
        }
        "session/set_config_option" => {
            let id = params
                .get("configId")
                .and_then(non_empty)
                .unwrap_or_default();
            {
                let mut cfg = cx.config.lock().unwrap();
                cfg.set(id, &params["value"])?;
                Ok(json!({ "configOptions": cfg.options() }))
            }
        }
        _ => engine.wire_request(method, params, timeout),
    }
}

pub(super) fn write_permission_reply(
    stdin: &Arc<Mutex<Option<ChildStdin>>>,
    request_id: &Value,
    option_id: &str,
) -> Result<(), String> {
    let decision = match option_id {
        "accept" => "accept",
        "acceptForSession" => "acceptForSession",
        "decline" => "decline",
        _ => "cancel",
    };
    write_cx_line(
        stdin,
        json!({ "id": request_id, "result": { "decision": decision } }),
    )
}

pub(super) fn handle_server_request(
    level: &str,
    shared: &Arc<Mutex<AcpShared>>,
    stdin: &Arc<Mutex<Option<ChildStdin>>>,
    message: &Value,
) {
    let id = message.get("id").cloned().unwrap_or(Value::Null);
    let method = message
        .get("method")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let params = message.get("params").cloned().unwrap_or_else(|| json!({}));
    if !is_approval_method(method) {
        if method == "mcpServer/elicitation/request" {
            respond_result(stdin, &id, json!({ "action": "cancel" }));
        } else {
            respond_error(
                stdin,
                &id,
                -32601,
                &format!("Unsupported client method: {method}"),
            );
        }
        return;
    }
    let kind = if method == "item/commandExecution/requestApproval" {
        "commandExecution"
    } else {
        "fileChange"
    };
    let item_id = params
        .get("itemId")
        .and_then(non_empty)
        .unwrap_or("approval")
        .to_owned();
    let title = params
        .get("command")
        .and_then(non_empty)
        .or_else(|| params.get("reason").and_then(non_empty))
        .unwrap_or(kind)
        .to_owned();
    let options = json!([
        { "optionId": "accept", "name": "允许一次", "kind": "allow_once" },
        { "optionId": "acceptForSession", "name": "本次会话允许", "kind": "allow_always" },
        { "optionId": "decline", "name": "拒绝", "kind": "reject_once" },
        { "optionId": "cancel", "name": "终止回合", "kind": "reject_always" },
    ]);
    let mut state = shared.lock().unwrap();
    let thread_matches = params["threadId"]
        .as_str()
        .is_none_or(|t| state.acp_session_id == t);
    let scope_ok = thread_matches
        && state.streaming
        && !state.cancelling
        && state.permissions.len() < 32
        && !state.permissions.iter().any(|p| p.request_id == id);
    if !scope_ok {
        drop(state);
        respond_result(stdin, &id, json!({ "decision": "cancel" }));
        return;
    }
    if level != "bypass" && level != "read-only" {
        let public_options: Vec<Value> = options
            .as_array()
            .unwrap()
            .iter()
            .map(|opt| {
                json!({
                    "optionId": opt["optionId"], "name": opt["name"], "kind": opt["kind"],
                })
            })
            .collect();
        let event = json!({
            "kind": "permission_request",
            "id": format!("perm-{}", NEXT_PERMISSION_ID.fetch_add(1, Ordering::Relaxed)),
            "title": title,
            "toolCall": { "toolCallId": item_id, "title": title, "kind": if kind == "commandExecution" { "execute" } else { "edit" },
                "rawInput": { "command": params["command"], "cwd": params["cwd"], "reason": params["reason"] } },
            "options": public_options,
        });
        state.permissions.push(PendingPermission {
            request_id: id,
            event: event.clone(),
        });
        state.push(event);
        return;
    }
    drop(state);
    if level == "bypass" {
        respond_result(stdin, &id, json!({ "decision": "accept" }));
    } else {
        respond_result(stdin, &id, json!({ "decision": "decline" }));
        shared.lock().unwrap().push(json!({ "kind": "notice", "tone": "warning", "text": format!("只读模式已拒绝：{title}") }));
    }
}

fn event_turn_id<'a>(method: &str, params: &'a Value) -> Option<&'a str> {
    match method {
        "turn/completed" | "turn/started" => params["turn"]["id"].as_str(),
        _ => params["turnId"].as_str(),
    }
}

pub(super) fn handle_notification(
    shared: &Arc<Mutex<AcpShared>>,
    message: &Value,
    cx: &CodexShared,
) {
    let method = message
        .get("method")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let params = message.get("params").cloned().unwrap_or_else(|| json!({}));
    if method == "serverRequest/resolved" {
        if let Some(request_id) = params.get("requestId") {
            let mut state = shared.lock().unwrap();
            if let Some(pos) = state
                .permissions
                .iter()
                .position(|p| p.request_id == *request_id)
            {
                let p = state.permissions.remove(pos);
                state.push(json!({ "kind": "permission_resolved", "id": p.event["id"], "optionId": Value::Null }));
            }
        }
        return;
    }
    let thread_id = params
        .get("threadId")
        .and_then(non_empty)
        .map(str::to_owned);
    if let Some(tid) = &thread_id {
        if shared.lock().unwrap().acp_session_id != tid.as_str() {
            return;
        }
    }
    let Some(thread_id) = thread_id else { return };
    if method == "thread/tokenUsage/updated" {
        // total 是线程累计值，inputTokens 已包含缓存读写；换算成 ACP usage_update 的非缓存输入口径。
        let tu = &params["tokenUsage"];
        let total = &tu["total"];
        let cached_read = total["cachedInputTokens"].as_u64();
        let cache_write = total["cacheWriteInputTokens"].as_u64();
        let input = total["inputTokens"]
            .as_u64()
            .and_then(|n| n.checked_sub(cached_read.unwrap_or(0)))
            .and_then(|n| n.checked_sub(cache_write.unwrap_or(0)));
        emit_update(
            shared,
            &thread_id,
            json!({
                "sessionUpdate": "usage_update",
                "used": tu["last"]["totalTokens"],
                "size": tu["modelContextWindow"],
                "inputTokens": input,
                "totalTokens": total["totalTokens"],
                "outputTokens": total["outputTokens"],
                "cachedReadTokens": cached_read,
                "cachedWriteTokens": cache_write,
            }),
        );
        return;
    }
    let turn_scoped = method.starts_with("item/")
        || method.starts_with("turn/")
        || method == "error"
        || method == "thread/tokenUsage/updated";
    if !turn_scoped {
        return;
    }
    {
        let mut guard = cx.turn.lock().unwrap();
        let Some(turn) = guard.as_mut() else { return };
        if turn.turn_id.is_none() {
            if turn.queued.len() < 4000 {
                turn.queued.push((method.to_owned(), params));
            }
            return;
        }
        if turn.turn_id.as_deref() != event_turn_id(method, &params) {
            return;
        }
    }
    emit_turn_event(shared, cx, &thread_id, method, &params);
}

fn emit_turn_event(
    shared: &Arc<Mutex<AcpShared>>,
    cx: &CodexShared,
    thread_id: &str,
    method: &str,
    params: &Value,
) {
    let mut updates = Vec::new();
    cx.projection
        .lock()
        .unwrap()
        .notification(method, params, &mut updates);
    for update in updates {
        emit_update(shared, thread_id, update);
    }
    if method == "error" {
        let msg = params["error"]["message"]
            .as_str()
            .unwrap_or("Codex app-server 错误")
            .to_owned();
        let mut state = shared.lock().unwrap();
        let mut guard = cx.turn.lock().unwrap();
        let Some(turn) = guard.as_mut() else { return };
        if turn.turn_id.as_deref() != event_turn_id(method, params) {
            return;
        }
        if params["willRetry"] == true {
            turn.error_since = None;
            turn.last_error = None;
            state.push(json!({ "kind": "notice", "tone": "muted", "text": format!("Codex 重试中：{msg}") }));
        } else {
            turn.last_error = Some(msg);
            if params["willRetry"] == false
                && !turn.cancelled
                && turn.error_since.is_none()
                && let Some(engine) = turn.engine.upgrade()
            {
                turn.error_since = Some(Instant::now());
                watch_turn_end(engine, state.assistant_id.clone(), turn.error_since);
            }
        }
    }
    if method == "turn/completed" {
        let completed = cx.turn.lock().unwrap().take();
        if let Some(turn) = completed {
            let status = params["turn"]["status"].as_str().unwrap_or("completed");
            let outcome = if status == "failed"
                || (status == "interrupted" && turn.last_error.is_some() && !turn.cancelled)
            {
                Err(turn.last_error.unwrap_or_else(|| {
                    params["turn"]["error"]["message"]
                        .as_str()
                        .unwrap_or("Codex 回合失败")
                        .to_owned()
                }))
            } else if status == "interrupted" || turn.cancelled {
                Ok(json!({ "stopReason": "cancelled" }))
            } else {
                Ok(json!({ "stopReason": "end_turn" }))
            };
            if let Some(tx) = turn.done_tx {
                let _ = tx.send(outcome);
            }
        }
    }
}

// 只在用户中断或上游明确不再重试后限时等待 turn/completed。
pub(super) fn watch_turn_end(
    engine: Arc<AcpEngine>,
    assistant_id: String,
    error_since: Option<Instant>,
) {
    std::thread::spawn(move || {
        let shared = engine.shared.lock().unwrap();
        let wake = shared.wake.clone();
        let pending = |s: &AcpShared| {
            s.streaming && s.assistant_id == assistant_id && !engine.closed.load(Ordering::SeqCst)
        };
        let (mut shared, _) = wake
            .wait_timeout_while(shared, Duration::from_secs(5), |s| pending(s))
            .unwrap();
        // 同时核对回合和本次错误，避免迟到的计时器关闭重试或下一轮。
        if !pending(&shared) {
            return;
        }
        let mut guard = engine.codex.as_ref().unwrap().turn.lock().unwrap();
        let Some(turn) = guard.as_mut() else { return };
        if error_since.is_some() && turn.error_since != error_since {
            return;
        }
        if engine.closed.swap(true, Ordering::SeqCst) {
            return;
        }
        let error = turn.error_since.and_then(|_| turn.last_error.take());
        if error.is_none() {
            shared.error = Some("Codex 停止超时，下次发送时将重新连接原会话".into());
        }
        drop(guard);
        drop(shared);
        // 先打断可能阻塞的管道写入，再复用关闭流程归档未完成的回复。
        let _ = engine.child.lock().unwrap().kill();
        engine.finish_stop(error);
    });
}

fn send_interrupt(engine: &AcpEngine, thread_id: &str, turn_id: &str) {
    // 定向发出不等待 ack；其响应回到 pending 时无人认领会被忽略。
    let payload = json!({
        "id": NEXT_RID.fetch_add(1, Ordering::Relaxed),
        "method": "turn/interrupt",
        "params": { "threadId": thread_id, "turnId": turn_id },
    });
    let _ = write_cx_line(&engine.stdin, payload);
}

pub(super) fn interrupt_turn(engine: &AcpEngine, cx: &CodexShared) -> Result<Value, String> {
    let target = {
        let mut guard = cx.turn.lock().unwrap();
        guard.as_mut().and_then(|turn| {
            turn.cancelled = true;
            let tid = turn.turn_id.clone();
            if tid.is_some() && !turn.interrupt_sent {
                turn.interrupt_sent = true;
                tid.map(|id| (turn.thread_id.clone(), id))
            } else {
                None
            }
        })
    };
    if let Some((thread_id, turn_id)) = target {
        send_interrupt(engine, &thread_id, &turn_id);
    }
    Ok(json!({ "ok": true }))
}

pub(super) fn fail_active_turn(cx: &CodexShared, message: &str) {
    if let Some(mut turn) = cx.turn.lock().unwrap().take() {
        if let Some(tx) = turn.done_tx.take() {
            let _ = tx.send(Err(message.to_owned()));
        }
    }
}

pub(super) fn start_turn(
    engine: Arc<AcpEngine>,
    cx: Arc<CodexShared>,
    text: String,
    images: Vec<Value>,
    learning: Option<crate::memory::Learning>,
) -> Result<Value, String> {
    let thread_id = engine.shared.lock().unwrap().acp_session_id.clone();
    if thread_id.is_empty() {
        return Err("Codex thread 尚未就绪".into());
    }
    let mut input = Vec::new();
    if !text.is_empty() {
        input.push(json!({ "type": "text", "text": text, "text_elements": [] }));
    }
    for image in images {
        if let (Some(data), Some(mime)) = (image["data"].as_str(), image["mimeType"].as_str()) {
            input.push(json!({ "type": "image", "url": format!("data:{mime};base64,{data}") }));
        }
    }
    let mut params = cx.config.lock().unwrap().turn_overrides();
    params["threadId"] = json!(thread_id);
    params["input"] = json!(input);
    let (tx, rx) = mpsc::channel::<Result<Value, String>>();
    {
        *cx.turn.lock().unwrap() = Some(CodexTurn {
            engine: Arc::downgrade(&engine),
            error_since: None,
            thread_id: thread_id.clone(),
            turn_id: None,
            cancelled: false,
            interrupt_sent: false,
            queued: Vec::new(),
            last_error: None,
            done_tx: Some(tx),
        });
        cx.projection.lock().unwrap().reset();
    }
    std::thread::spawn(move || {
        match engine.wire_request("turn/start", params, TURN_START_ACK_TIMEOUT) {
            Ok(value) => {
                let Some(turn_id) = value["turn"]["id"]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned)
                else {
                    cx.turn.lock().unwrap().take();
                    finish_prompt(
                        &engine,
                        Err("Codex turn/start 未返回 turn ID".into()),
                        learning,
                    );
                    return;
                };
                let (queued, need_interrupt) = cx.arm_turn_id(turn_id.clone());
                if need_interrupt {
                    send_interrupt(&engine, &thread_id, &turn_id);
                }
                for (method, params) in queued {
                    emit_turn_event(&engine.shared, &cx, &thread_id, &method, &params);
                }
            }
            Err(err) => {
                cx.turn.lock().unwrap().take();
                finish_prompt(&engine, Err(err), learning);
                return;
            }
        }
        let response = rx
            .recv()
            .unwrap_or_else(|_| Err("Codex 回合已中断（连接关闭）".into()));
        finish_prompt(&engine, response, learning);
    });
    Ok(json!({ "ok": true, "disposition": Value::Null }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_tracks_models_efforts_and_turn_overrides() {
        let mut cfg = CodexConfig::default();
        cfg.add_models(&[
            json!({ "model": "gpt-a", "displayName": "GPT A", "defaultReasoningEffort": "medium",
              "supportedReasoningEfforts": [{"reasoningEffort":"low"},{"reasoningEffort":"medium"}], "isDefault": true }),
            json!({ "model": "hidden", "hidden": true }),
        ]);
        assert_eq!(cfg.models.len(), 1);
        cfg.set_session(
            &json!({ "model": "gpt-a", "reasoningEffort": "low",
            "sandbox": { "type": "workspaceWrite" }, "approvalPolicy": "on-request" }),
            "C:/repo",
        );
        assert_eq!(cfg.turn_overrides(), json!({}));
        cfg.set("model", &json!("gpt-a")).unwrap();
        cfg.set("mode", &json!("bypass")).unwrap();
        let over = cfg.turn_overrides();
        assert_eq!(over["approvalPolicy"], json!("never"));
        assert_eq!(over["sandboxPolicy"]["type"], json!("dangerFullAccess"));
        assert!(cfg.set("mode", &json!("yolo")).is_err());
    }

    #[test]
    fn projection_deduplicates_completed_text_and_maps_command_tools() {
        let mut proj = CodexProjection::default();
        let mut out = Vec::new();
        proj.notification(
            "item/agentMessage/delta",
            &json!({"itemId":"m1","delta":"OK"}),
            &mut out,
        );
        proj.notification(
            "item/completed",
            &json!({"item":{"type":"agentMessage","id":"m1","text":"OK"}}),
            &mut out,
        );
        proj.item(&json!({"type":"commandExecution","id":"c1","command":"ls","exitCode":0,"aggregatedOutput":"a\nb","status":"completed"}), true, false, &mut out);
        assert_eq!(
            out.len(),
            2,
            "completed full text must not duplicate streamed delta"
        );
        assert_eq!(out[0]["content"]["text"], "OK");
        assert_eq!(out[1]["sessionUpdate"], "tool_call_update");
        assert_eq!(out[1]["status"], "completed");
        assert_eq!(out[1]["rawOutput"]["output"], "a\nb");
    }

    #[test]
    fn thread_cache_reads_are_included_in_input_and_missing_is_not_zero() {
        let shared = Arc::new(Mutex::new(AcpShared::new()));
        let cx = CodexShared::new();
        shared.lock().unwrap().acp_session_id = "thread-1".into();
        for (total, expected) in [
            (
                json!({"inputTokens":100,"cachedInputTokens":75,"outputTokens":10,"totalTokens":110}),
                json!(75.0),
            ),
            (
                json!({"inputTokens":200,"outputTokens":20,"totalTokens":220}),
                Value::Null,
            ),
        ] {
            shared.lock().unwrap().usage.begin_turn();
            handle_notification(
                &shared,
                &json!({
                    "method":"thread/tokenUsage/updated",
                    "params":{"threadId":"thread-1","tokenUsage":{"total":total}}
                }),
                &cx,
            );
            let mut s = shared.lock().unwrap();
            s.usage.finish_turn(None, true);
            let stats = s.usage.to_json();
            assert_eq!(stats["cacheHitPercent"], expected);
            assert_eq!(stats["cacheHitAveragePercent"], 75.0);
            assert_eq!(stats["totalTokens"], total["totalTokens"]);
        }
    }

    #[test]
    fn turn_notifications_queue_until_turn_id_then_settle_once() {
        let shared = Arc::new(Mutex::new(AcpShared::new()));
        {
            let mut s = shared.lock().unwrap();
            s.acp_session_id = "thread-1".into();
            s.status = "streaming".into();
            s.streaming = true;
            s.turn_blocks.push(json!({"type":"text","text":"Hi"}));
        }
        let cx = CodexShared::new();
        let (tx, rx) = mpsc::channel();
        *cx.turn.lock().unwrap() = Some(CodexTurn {
            engine: std::sync::Weak::new(),
            error_since: None,
            thread_id: "thread-1".into(),
            turn_id: None,
            cancelled: false,
            interrupt_sent: false,
            queued: Vec::new(),
            last_error: None,
            done_tx: Some(tx),
        });
        handle_notification(
            &shared,
            &json!({
                "method": "item/agentMessage/delta",
                "params": { "threadId": "thread-1", "turnId": "turn-1", "itemId": "m1", "delta": "!" }
            }),
            &cx,
        );
        assert_eq!(cx.turn.lock().unwrap().as_ref().unwrap().queued.len(), 1);
        handle_notification(
            &shared,
            &json!({
                "method": "turn/completed",
                "params": { "threadId": "thread-1", "turn": { "id": "previous", "status": "interrupted" } }
            }),
            &cx,
        );
        let (queued, _) = cx.arm_turn_id("turn-1".into());
        assert_eq!(queued.len(), 1);
        for (method, params) in queued {
            emit_turn_event(&shared, &cx, "thread-1", &method, &params);
        }
        emit_turn_event(
            &shared,
            &cx,
            "thread-1",
            "item/agentMessage/delta",
            &json!({ "turnId": "turn-1", "itemId": "m2", "delta": "OK" }),
        );
        let mut turn_text = String::new();
        handle_notification(
            &shared,
            &json!({
                "method": "turn/completed",
                "params": { "threadId": "thread-1", "turn": { "id": "turn-1", "status": "completed" } }
            }),
            &cx,
        );
        for ev in shared.lock().unwrap().events.iter() {
            if ev["kind"] == "text_delta" {
                turn_text.push_str(ev["delta"].as_str().unwrap_or(""));
            }
        }
        assert_eq!(turn_text, "!OK");
        assert!(cx.turn.lock().unwrap().is_none());
        let outcome = rx.recv_timeout(Duration::from_secs(1)).unwrap().unwrap();
        assert_eq!(outcome["stopReason"], json!("end_turn"));
    }

    #[test]
    #[ignore = "requires local codex CLI and login"]
    fn codex_app_server_live_handshake_prompt_and_resume_smoke() {
        let state_dir =
            std::env::temp_dir().join(format!("pideck-codex-live-{}", std::process::id()));
        let work = state_dir.join("work");
        std::fs::create_dir_all(&work).unwrap();
        let tool = AcpToolConfig {
            default_model_id: String::new(),
            id: "acp-codex-app-server".into(),
            name: "Codex App Server".into(),
            command: "codex".into(),
            args: vec!["app-server".into()],
            protocol: "codex-app-server".into(),
            env: Default::default(),
            permission_level: "bypass".into(),
            enabled: true,
            preset_id: Some("codex-app-server".into()),
            homepage: None,
            created_at: now_ms(),
        };
        let cwd = work.to_string_lossy().into_owned();
        let engine = super::super::spawn_engine("p1", &cwd, tool.clone(), None, &state_dir, false)
            .expect("spawn codex app-server");
        assert!(engine.shared.lock().unwrap().models.len() > 0);
        // 本机默认自定义供应商不可用时改用 model/list 中的可用分组模型，仍验证真实统计链路。
        if engine
            .shared
            .lock()
            .unwrap()
            .models
            .iter()
            .any(|m| m["id"] == "group/free")
        {
            engine
                .request(
                    "session/set_config_option",
                    json!({ "configId": "model", "value": "group/free" }),
                    Duration::from_secs(15),
                )
                .expect("select group/free");
        }
        super::super::send_for(
            engine.clone(),
            &json!({ "message": "Reply with exactly OK" }),
        )
        .expect("send prompt");
        let mut settled = false;
        for _ in 0..1200 {
            std::thread::sleep(Duration::from_millis(100));
            if engine
                .shared
                .lock()
                .unwrap()
                .events
                .iter()
                .any(|e| e["kind"] == "settled")
            {
                settled = true;
                break;
            }
        }
        assert!(settled, "codex turn did not settle within 120s");
        let (err, acp_sid) = {
            let s = engine.shared.lock().unwrap();
            (s.error.clone(), s.acp_session_id.clone())
        };
        assert!(err.is_none(), "codex turn failed: {err:?}");
        let archive = engine.shared.lock().unwrap().archive_path.clone();
        let messages = engine.shared.lock().unwrap().messages.clone();
        let texts: Vec<&str> = messages.iter().filter_map(|m| m["text"].as_str()).collect();
        assert!(
            texts.iter().any(|t| t.contains("OK")),
            "expected OK in assistant archive, got {texts:?}"
        );
        let stats = engine.shared.lock().unwrap().to_json()["stats"].clone();
        assert!(
            stats["contextTokens"].as_u64().is_some_and(|n| n > 0),
            "missing context usage: {stats}"
        );
        assert!(
            stats["contextWindow"].as_u64().is_some_and(|n| n > 0),
            "missing context window: {stats}"
        );
        assert!(
            stats["inputTokens"].as_u64().is_some_and(|n| n > 0),
            "missing input tokens: {stats}"
        );
        assert!(
            stats["outputTokens"].as_u64().is_some_and(|n| n > 0),
            "missing output tokens: {stats}"
        );
        assert!(
            stats["totalMs"].as_f64().is_some_and(|ms| ms > 0.0),
            "missing turn duration: {stats}"
        );
        engine.stop();

        let meta = AcpSessionMeta {
            id: "resume-live-1".into(),
            project_id: "p1".into(),
            title: "Codex live resume".into(),
            created_at: now_ms(),
            updated_at: now_ms(),
            tool_id: tool.id.clone(),
            tool_name: tool.name.clone(),
            acp_session_id: acp_sid,
            archive_path: archive,
            model: String::new(),
            cwd: cwd.clone(),
        };
        let resumed = super::super::spawn_engine("p1", &cwd, tool, Some(meta), &state_dir, true)
            .expect("resume thread");
        let replayed = resumed.shared.lock().unwrap().messages.clone();
        assert!(
            replayed.len() >= 2,
            "expected replayed user+assistant history, got {replayed:?}"
        );
        assert!(
            replayed.iter().any(|m| m["role"] == "user"),
            "missing user message in replay"
        );
        resumed.stop();
        let _ = std::fs::remove_dir_all(&state_dir);
    }
}
