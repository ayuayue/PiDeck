use super::*;

#[test]
fn codebuddy_tool_updates_match_live_replay_and_archive() {
    let active = Arc::new(Mutex::new(AcpShared::new()));
    active.lock().unwrap().push(json!({"kind":"agent_start"}));
    let mut replay = AcpShared::new();
    let updates = [
        json!({"sessionUpdate":"tool_call","toolCallId":"t","title":"TodoWrite","rawInput":{}}),
        json!({"sessionUpdate":"plan","entries":[{"content":"检查布局","status":"in_progress","_meta":{"id":"42"}}]}),
        json!({"sessionUpdate":"tool_call","toolCallId":"a","title":"Explore","_meta":{
            "codebuddy.ai/toolName":"Agent","codebuddy.ai/isSubagent":true,"codebuddy.ai/subagentType":"Explore",
            "codebuddy.ai/description":"检查布局","codebuddy.ai/isBackground":false}}),
        json!({"sessionUpdate":"tool_call_update","toolCallId":"a","status":"completed","rawOutput":{"output":"ok"}}),
        json!({"sessionUpdate":"tool_call","toolCallId":"e","title":"Edit","rawInput":{}}),
        json!({"sessionUpdate":"tool_call_update","toolCallId":"e","_meta":{"codebuddy.ai/toolName":"Edit"},
            "rawInput":{"file_path":"src/a"},"content":[{"type":"content","content":{"type":"text","text":"partial arguments"}}]}),
        json!({"sessionUpdate":"tool_call_update","toolCallId":"e","title":"Edit file","kind":"edit",
            "_meta":{"codebuddy.ai/toolName":"Edit"},"rawInput":{"file_path":"src/a.ts","old_string":"old"}}),
        json!({"sessionUpdate":"tool_call_update","toolCallId":"e","status":"completed","rawInput":{"new_string":"new"}}),
        json!({"sessionUpdate":"tool_call_update","toolCallId":"task","status":"completed","_meta":{
            "codebuddy.ai/toolName":"TaskUpdate","codebuddy.ai/rawResponse":{"todos":[{"id":"42","content":"检查布局","status":"completed"}]}}}),
    ];
    for update in updates {
        handle_session_update(&active, &json!({"update":update}));
        handle_replay_update(&mut replay, &update);
    }
    let live = active.lock().unwrap();
    let blocks = &live.turn_blocks;
    assert_eq!(blocks, &replay.replay.blocks);
    assert_eq!(blocks.len(), 4);
    assert!(
        blocks
            .iter()
            .all(|b| b["done"] == true && b["isError"] == false)
    );
    assert_eq!(blocks[0]["args"]["todos"][0]["id"], "42");
    assert_eq!(blocks[1]["name"], "Agent");
    assert_eq!(blocks[1]["args"]["subagent_type"], "Explore");
    assert_eq!(blocks[1]["args"]["run_in_background"], false);
    assert_eq!(blocks[1]["result"], "ok");
    assert_eq!(blocks[2]["summary"], "src/a.ts");
    assert_eq!(blocks[2]["result"], "");
    assert_eq!(
        blocks[2]["args"],
        json!({"file_path":"src/a.ts","old_string":"old","new_string":"new"})
    );
    assert_eq!(blocks[3]["args"]["todos"][0]["status"], "completed");
    flush_replay_assistant(&mut replay, 1.0);
    for (i, block) in blocks.iter().enumerate() {
        let call = live
            .events
            .iter()
            .rev()
            .find(|ev| ev["kind"] == "toolcall" && ev["id"] == block["id"])
            .unwrap();
        assert_eq!(call["name"], block["name"]);
        assert_eq!(call["args"], block["args"]);
        assert!(
            live.events
                .iter()
                .any(|ev| ev["kind"] == "tool_end" && ev["toolCallId"] == block["id"])
        );
        let meta = &replay.replay.messages[i]["meta"];
        assert_eq!(meta["toolName"], block["name"]);
        assert_eq!(meta["args"], block["args"]);
    }
}

#[test]
fn acp_plan_diff_and_cancelled_tools_preserve_state() {
    let mut s = AcpShared::new();
    publish_tool_update(
        &mut s,
        &json!({"sessionUpdate":"plan","entries":[{"content":"核对"}]}),
    );
    publish_tool_update(&mut s, &json!({"sessionUpdate":"plan","entries":[{}]}));
    publish_tool_update(&mut s, &json!({"sessionUpdate":"plan","entries":[]}));
    assert_eq!(s.turn_blocks.len(), 2);
    assert_ne!(s.turn_blocks[0]["id"], s.turn_blocks[1]["id"]);
    assert_eq!(s.turn_blocks[1]["args"]["todos"], json!([]));
    publish_tool_update(
        &mut s,
        &json!({"sessionUpdate":"tool_call","toolCallId":"files","status":"completed",
        "title":"修改配置","content":[{"type":"diff","path":"a.ts","oldText":"a","newText":"b"},
        {"type":"diff","path":"b.ts","oldText":null,"newText":"c"}]}),
    );
    assert_eq!(s.turn_blocks[2]["name"], "edit");
    assert_eq!(s.turn_blocks[2]["args"]["edits"][1]["path"], "b.ts");
    assert_eq!(s.events.back().unwrap()["kind"], "tool_end");
    publish_tool_update(
        &mut s,
        &json!({"sessionUpdate":"tool_call_update","toolCallId":"cancel","kind":"edit",
        "locations":[{"path":"ignored.ts"}],"status":"cancelled"}),
    );
    assert_eq!(s.turn_blocks[3]["args"]["path"], "ignored.ts");
    assert_eq!(s.events.back().unwrap()["isError"], true);
    publish_tool_update(
        &mut s,
        &json!({"sessionUpdate":"tool_call","toolCallId":"local","kind":"edit",
        "title":"Edit src/a.ts","_meta":{"codebuddy.ai/toolName":"Edit"},
        "rawInput":{"file_path":"src/a.ts","old_string":"a","new_string":"b"},
        "content":[{"type":"diff","path":"src/a.ts","oldText":"full a","newText":"full b"}]}),
    );
    assert!(s.turn_blocks[4]["args"].get("edits").is_none());
}

struct Fixture {
    engine: Arc<AcpEngine>,
    dir: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        Self::with_images(false)
    }

    fn with_images(images: bool) -> Self {
        Self::with_config(images, "")
    }

    fn with_config(images: bool, config: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "pideck-acp-lifecycle-{}-{}",
            std::process::id(),
            NEXT_RID.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("agent.cjs");
        std::fs::write(&script, r#"
const rl = require('readline').createInterface({ input: process.stdin });
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
let promptId;
const config = process.env.FIXTURE_CONFIG;
let loaded = false;
const values = { agent: 'cli', model: 'm1', thought_level: 'low', multitask: false };
const select = (id, options) => ({ id, type: 'select', currentValue: values[id], options: options.map(value => ({ value, name: value })) });
const options = () => [select('agent', ['cli', 'plan']), select('model', ['m1', 'm2']), select('thought_level', ['low', 'high']),
  { id: 'multitask', type: 'boolean', currentValue: values.multitask }];
const setup = () => config === 'legacy' ? {
  models: { currentModelId: values.model, availableModels: ['m1', 'm2'].map(modelId => ({ modelId, name: modelId })) },
  modes: { currentModeId: values.agent, availableModes: ['cli', 'plan'].map(id => ({ id, name: id })) }
} : { configOptions: options() };
rl.on('line', line => {
  const m = JSON.parse(line);
  if (config.startsWith('codex-')) {
    const reply = result => send({ id: m.id, result });
    const done = (id, status) => send({ method: 'turn/completed', params: { threadId: 'th', turn: { id, status } } });
    if (m.method === 'initialize') reply({});
    if (m.method === 'model/list') reply({ data: [{ id: 'local', model: 'local', isDefault: true }] });
    if (m.method === 'thread/start') reply({ thread: { id: 'th' }, model: 'local' });
    if (m.method === 'thread/resume' && m.params.threadId === 'th') {
      loaded = true;
      reply({ thread: { id: 'th' }, model: 'local' });
    }
    if (m.method === 'thread/items/list') reply({ data: [] });
    if (m.method === 'turn/start') {
      const id = m.params.input[0].text;
      if (id === 'first' && config === 'codex-no-start') return;
      reply({ turn: { id, status: 'inProgress' } });
      if (id === 'second') {
        if (loaded || config !== 'codex-error-stuck') done(id, 'completed');
        return;
      }
      send({ method: 'item/agentMessage/delta', params: { threadId: 'th', turnId: id, itemId: 'i', delta: 'partial' } });
      if (config.startsWith('codex-error-')) {
        const willRetry = config === 'codex-error-retry';
        send({ method: 'error', params: { threadId: 'th', turnId: id, willRetry, error: { message: 'upstream unavailable' } } });
        if (config === 'codex-error-failed') done(id, 'failed');
        if (willRetry) setTimeout(() => done(id, 'completed'), 5500);
      }
    }
    if (m.method === 'turn/interrupt' && m.params.threadId === 'th' && m.params.turnId === 'first') {
      reply({});
      if (config === 'codex-normal') done('first', 'interrupted');
    }
    return;
  }
  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: config !== 'new-fallback', promptCapabilities: { image: process.env.FIXTURE_IMAGES === 'true' } } } });
  if (m.method === 'session/new' || m.method === 'session/load') {
    loaded = m.method === 'session/load';
    if (loaded && config === 'preserved') Object.assign(values, { agent: 'plan', model: 'm2', thought_level: 'high', multitask: true });
    if (config && config !== 'legacy') send({ method: 'session/update', params: { sessionId: 'fixture-session',
      update: { sessionUpdate: 'config_option_update', configOptions: options() } } });
    send({ id: m.id, result: { sessionId: 'fixture-session', ...(config ? setup() : {}) } });
  }
  if (['session/set_config_option', 'session/set_model', 'session/set_mode'].includes(m.method)) {
    const key = m.params.configId || (m.method === 'session/set_model' ? 'model' : 'agent');
    if (config === 'preserved' && loaded) {
      send({ id: m.id, error: { code: -32602, message: 'already restored' } });
      return;
    }
    if (config === 'reject' && loaded && key === 'model') {
      send({ id: m.id, error: { code: -32602, message: 'model unavailable' } });
      return;
    }
    if (config === 'ignored' && loaded && key === 'model') {
      send({ id: m.id, result: { configOptions: options() } });
      return;
    }
    const value = m.params.value ?? m.params.modelId ?? m.params.modeId;
    if (key === 'agent') { values.model = 'm1'; values.thought_level = 'low'; }
    if (key === 'model') values.thought_level = 'low';
    values[key] = value;
    send({ id: m.id, result: config === 'legacy' ? {} : { configOptions: options() } });
  }
  if (m.method === 'session/prompt') {
    require('fs').writeFileSync(process.env.FIXTURE_PROMPT, JSON.stringify(m.params.prompt));
    if (config) {
      require('fs').writeFileSync(process.env.FIXTURE_SELECTION, JSON.stringify(values));
      send({ id: m.id, result: { stopReason: 'end_turn' } });
      return;
    }
    promptId = m.id;
    const update = update => send({ method: 'session/update', params: { sessionId: 'fixture-session', update } });
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'partial thought' } });
    update({ sessionUpdate: 'tool_call', toolCallId: 'read-1', title: 'Read fixture', kind: 'read', status: 'in_progress', rawInput: { path: 'fixture.txt' } });
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'partial answer' } });
    if (m.params.prompt[0].text === 'exit') process.stdout.end(() => process.exit(0));
    if (m.params.prompt[0].text === 'slow') {
      let n = 0;
      const timer = setInterval(() => {
        n++;
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ' chunk' + n } });
        if (n === 8) { clearInterval(timer); send({ id: m.id, result: { stopReason: 'end_turn' } }); }
      }, 120);
    }
  }
  if (m.method === 'session/cancel' && promptId) send({ id: promptId, result: { stopReason: 'cancelled' } });
});
"#).unwrap();
        let tool = AcpToolConfig {
            default_model_id: String::new(),
            id: "lifecycle-fixture".into(),
            name: "Fixture".into(),
            command: "node".into(),
            args: vec![script.to_string_lossy().into_owned()],
            protocol: if config.starts_with("codex-") {
                "codex-app-server".into()
            } else {
                "acp".into()
            },
            env: [
                ("FIXTURE_IMAGES".into(), images.to_string()),
                ("FIXTURE_CONFIG".into(), config.into()),
                (
                    "FIXTURE_SELECTION".into(),
                    dir.join("selection.json").to_string_lossy().into_owned(),
                ),
                (
                    "FIXTURE_PROMPT".into(),
                    dir.join("prompt.json").to_string_lossy().into_owned(),
                ),
            ]
            .into_iter()
            .collect(),
            permission_level: "ask".into(),
            enabled: true,
            preset_id: None,
            homepage: None,
            created_at: 0.0,
        };
        let engine = spawn_engine(
            "fixture",
            &dir.to_string_lossy(),
            tool,
            None,
            &dir.join("state"),
            false,
        )
        .unwrap();
        Self { engine, dir }
    }

    fn wait_for(&self, ready: impl Fn(&AcpShared) -> bool) {
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            if ready(&self.engine.shared.lock().unwrap()) {
                return;
            }
            assert!(
                Instant::now() < deadline,
                "fixture did not reach expected state"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.engine.stop();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn codex_recover_and_resend(mode: &str) {
    let mut f = Fixture::with_config(false, mode);
    send_for(f.engine.clone(), &json!({"message":"first"})).unwrap();
    if !mode.starts_with("codex-error-") {
        if mode != "codex-no-start" {
            f.wait_for(|s| !s.turn_blocks.is_empty());
        }
        abort_for(&f.engine).unwrap();
    }
    let s = f.engine.shared.lock().unwrap();
    let wake = s.wake.clone();
    let (s, _) = wake
        .wait_timeout_while(s, Duration::from_secs(8), |s| s.streaming)
        .unwrap();
    let id = s.session_id.clone();
    let stopped = !s.streaming;
    let error = s.error.clone();
    let reason = s.messages.get(1).map(|m| m["stopReason"].clone());
    drop(s);
    assert!(stopped, "must release the original turn: {mode}");
    match mode {
        "codex-error-stuck" | "codex-error-failed" => {
            assert_eq!(error.as_deref(), Some("upstream unavailable"));
            assert_eq!(reason, Some(json!("error")));
        }
        "codex-error-retry" => {
            assert!(error.is_none());
            assert_eq!(reason, Some(json!("end_turn")));
        }
        "codex-no-start" => {}
        _ => assert_eq!(reason, Some(json!("cancelled"))),
    }
    if matches!(
        mode,
        "codex-normal" | "codex-error-failed" | "codex-error-retry"
    ) {
        assert!(f.engine.alive());
    } else {
        assert!(!f.engine.alive());
        let meta = registry_sessions(&f.engine.state_dir).pop().unwrap();
        f.engine = spawn_engine(
            "fixture",
            &f.dir.to_string_lossy(),
            f.engine.tool.clone(),
            Some(meta),
            &f.engine.state_dir,
            true,
        )
        .unwrap();
    }
    send_for(f.engine.clone(), &json!({"message":"second"})).unwrap();
    f.wait_for(|s| !s.streaming);
    let s = f.engine.shared.lock().unwrap();
    assert_eq!(s.session_id, id);
    assert_eq!(s.acp_session_id, "th");
    assert!(s.error.is_none());
    assert!(s.events.iter().any(|e| e["kind"] == "assistant_end"
        && e["id"] == s.assistant_id
        && e["stopReason"] == "end_turn"));
}

#[test]
fn codex_stop_reuses_live_engine() {
    codex_recover_and_resend("codex-normal");
}

#[test]
fn codex_stop_recovers_when_only_interrupt_ack_arrives() {
    codex_recover_and_resend("codex-ack-only");
}

#[test]
fn codex_stop_recovers_before_start_ack() {
    codex_recover_and_resend("codex-no-start");
}

#[test]
fn codex_error_recovers_without_completion() {
    codex_recover_and_resend("codex-error-stuck");
}

#[test]
fn codex_error_with_failed_completion_reuses_engine() {
    codex_recover_and_resend("codex-error-failed");
}

#[test]
fn codex_error_retry_can_exceed_stop_timeout() {
    codex_recover_and_resend("codex-error-retry");
}

fn screenshot() -> Value {
    json!({ "type": "image", "mimeType": "image/png", "data": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=" })
}

#[test]
fn resumed_acp_restores_selections_before_first_prompt() {
    for config in [
        "config",
        "legacy",
        "preserved",
        "new-fallback",
        "reject",
        "ignored",
    ] {
        let mut fixture = Fixture::with_config(false, config);
        let legacy = config == "legacy";
        config_option_for(
            &fixture.engine,
            &json!({"configId":if legacy { "mode" } else { "agent" },"value":"plan"}),
        )
        .unwrap();
        model_for(&fixture.engine, &json!({"modelId":"m2"})).unwrap();
        if !legacy {
            thinking_for(&fixture.engine, &json!({"level":"high"})).unwrap();
            config_option_for(
                &fixture.engine,
                &json!({"configId":"multitask","value":true}),
            )
            .unwrap();
        }
        send_for(fixture.engine.clone(), &json!({"message":"first"})).unwrap();
        fixture.wait_for(|s| !s.streaming);
        fixture.engine.stop();
        let meta = registry_sessions(&fixture.engine.state_dir).pop().unwrap();
        let saved = std::fs::read(&meta.archive_path).unwrap();
        let saved_registry = std::fs::read(registry_path(&fixture.engine.state_dir)).unwrap();
        let mut tool = fixture.engine.tool.clone();
        let mut resumed = spawn_engine(
            "fixture",
            &fixture.dir.to_string_lossy(),
            tool.clone(),
            Some(meta.clone()),
            &fixture.engine.state_dir,
            config != "new-fallback",
        );
        if matches!(config, "reject" | "ignored") {
            let err = resumed
                .err()
                .expect("failed restoration must keep the prompt from using defaults");
            assert!(
                err.contains(if config == "reject" {
                    "model unavailable"
                } else {
                    "代理未接受"
                }),
                "{err}"
            );
            assert_eq!(std::fs::read(&meta.archive_path).unwrap(), saved);
            assert_eq!(
                std::fs::read(registry_path(&fixture.engine.state_dir)).unwrap(),
                saved_registry
            );
            tool.env.insert("FIXTURE_CONFIG".into(), "config".into());
            resumed = spawn_engine(
                "fixture",
                &fixture.dir.to_string_lossy(),
                tool,
                Some(meta.clone()),
                &fixture.engine.state_dir,
                true,
            );
        }
        fixture.engine = resumed.unwrap();
        assert_eq!(fixture.engine.state_json()["model"]["id"], "m2", "{config}");
        send_for(fixture.engine.clone(), &json!({"message":"after restart"})).unwrap();
        fixture.wait_for(|s| !s.streaming);
        let actual: Value = serde_json::from_str(
            &std::fs::read_to_string(fixture.dir.join("selection.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(actual["agent"], "plan", "{config}");
        assert_eq!(actual["model"], "m2", "{config}");
        if !legacy {
            assert_eq!(actual["thought_level"], "high");
            assert_eq!(actual["multitask"], true);
        }
        let archive = load_archive_meta(&meta.archive_path).unwrap();
        assert_eq!(archive["model"]["id"], "m2");
        assert_eq!(
            archive["messages"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|m| m["role"] == "user")
                .count(),
            2
        );
    }
}

#[test]
fn acp_capability_preview_uses_real_catalogs_and_invalidates_changed_launches() {
    let fixture = Fixture::with_config(false, "config");
    let engine = &fixture.engine;
    let cached = preview::for_tool(&engine.state_dir, &engine.tool);
    assert_eq!(cached["models"].as_array().unwrap().len(), 2);
    let options = cached["configOptions"].as_array().unwrap();
    assert!(
        options
            .iter()
            .all(|opt| opt["type"] == "select" && opt["currentValue"] == "")
    );
    assert!(!options.iter().any(|opt| opt["id"] == "multitask"));
    assert!(options.iter().all(|opt| opt["options"][0]["value"] == ""));
    let mut changed = engine.tool.clone();
    changed
        .env
        .insert("ACCOUNT".into(), "another-account".into());
    assert_eq!(
        preview::for_tool(&engine.state_dir, &changed)["models"],
        json!([])
    );
    changed = engine.tool.clone();
    changed.command = "different-agent".into();
    assert_eq!(
        preview::for_tool(&engine.state_dir, &changed)["models"],
        json!([])
    );
    model_for(engine, &json!({"modelId":"m2"})).unwrap();
    assert_eq!(preview::for_tool(&engine.state_dir, &engine.tool), cached);
}

#[test]
fn acp_first_launch_preview_uses_each_known_permission_profile() {
    let dir = std::env::temp_dir().join(format!(
        "pideck-acp-preview-{}-{}",
        std::process::id(),
        NEXT_RID.fetch_add(1, Ordering::Relaxed)
    ));
    for (preset, expected) in [
        ("codebuddy", "bypassPermissions"),
        ("codex", "agent-full-access"),
        ("claude-agent", "bypassPermissions"),
        ("antigravity", "default"),
        ("codex-app-server", "bypass"),
    ] {
        let mut tool = settings::preset_to_tool(settings::preset_by_id(preset).unwrap());
        let preview = preview::for_tool(&dir, &tool);
        assert_eq!(preview["models"], json!([]));
        assert_eq!(
            preview["configOptions"][0]["currentValue"], expected,
            "{preset}"
        );
        tool.permission_level = "ask".into();
        let ask = match preset {
            "codex" => "workspace-write",
            "codex-app-server" => "ask",
            _ => "default",
        };
        assert_eq!(
            preview::for_tool(&dir, &tool)["configOptions"][0]["currentValue"],
            ask,
            "{preset}"
        );
    }
}

#[test]
fn acp_image_prompts_follow_negotiated_capability_and_survive_history_reload() {
    for text in ["看图", ""] {
        let fixture = Fixture::with_images(true);
        assert_eq!(fixture.engine.state_json()["supportsImages"], true);
        send_for(
            fixture.engine.clone(),
            &json!({ "message": text, "images": [screenshot()] }),
        )
        .unwrap();
        fixture.wait_for(|s| s.turn_blocks.len() == 3);
        let prompt: Value = serde_json::from_str(
            &std::fs::read_to_string(fixture.dir.join("prompt.json")).unwrap(),
        )
        .unwrap();
        let blocks = prompt.as_array().unwrap();
        assert_eq!(blocks.last(), Some(&screenshot()));
        assert_eq!(blocks.len(), if text.is_empty() { 1 } else { 2 });
        if !text.is_empty() {
            assert_eq!(blocks[0], json!({ "type": "text", "text": text }));
        }
        fixture.engine.stop();
        let id = fixture
            .engine
            .shared
            .lock()
            .unwrap()
            .session_id
            .clone()
            .unwrap();
        let path = archive_path_for(&fixture.engine.state_dir, &id);
        let history = crate::history::read_acp_archive(path.to_str().unwrap(), None, None).unwrap();
        let user = &history["items"][0];
        assert_eq!(user["text"], text);
        assert_eq!(user["imageCount"], 1);
        assert!(
            user.get("images").is_none(),
            "timeline must load images lazily"
        );
        assert_eq!(
            crate::history::read_acp_message_images(
                path.to_str().unwrap(),
                user["id"].as_str().unwrap()
            )
            .unwrap(),
            vec![screenshot()]
        );
        assert!(
            crate::history::read_acp_message_images(path.to_str().unwrap(), "missing").is_err()
        );
    }
}

#[test]
fn unsupported_or_invalid_acp_images_do_not_publish_or_change_the_turn() {
    for supported in [false, true] {
        let fixture = Fixture::with_images(supported);
        assert_eq!(fixture.engine.state_json()["supportsImages"], supported);
        let mut cases = vec![
            json!({ "message": "看图", "images": [{ "type": "image", "mimeType": "image/png", "data": "bad" }] }),
            json!({ "message": "看图", "images": "invalid" }),
            json!({ "message": "/help", "images": [screenshot()] }),
            json!({ "message": "", "images": [] }),
        ];
        if !supported {
            cases.push(json!({ "message": "看图", "images": [screenshot()] }));
        }
        for body in cases {
            assert!(send_for(fixture.engine.clone(), &body).is_err());
        }
        assert!(!fixture.dir.join("prompt.json").exists());
        let shared = fixture.engine.shared.lock().unwrap();
        assert_eq!(shared.status, "ready");
        assert!(!shared.streaming);
        assert!(shared.messages.is_empty());
    }
}

#[test]
fn acp_load_replay_preserves_image_only_user_messages() {
    let mut shared = AcpShared::new();
    handle_replay_update(
        &mut shared,
        &json!({ "sessionUpdate": "user_message_chunk", "content": screenshot() }),
    );
    handle_replay_update(
        &mut shared,
        &json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "图片回复" } }),
    );
    assert_eq!(shared.replay.messages.len(), 1);
    assert_eq!(shared.replay.messages[0]["role"], "user");
    assert_eq!(shared.replay.messages[0]["text"], "");
    assert_eq!(shared.replay.messages[0]["images"], json!([screenshot()]));
}

#[test]
fn closing_active_agent_archives_partial_response_once() {
    let fixture = Fixture::new();
    send_for(
        fixture.engine.clone(),
        &json!({ "message": "fixture question" }),
    )
    .unwrap();
    fixture.wait_for(|s| s.turn_blocks.len() == 3);
    fixture.engine.stop();
    fixture.engine.stop();
    let id = fixture
        .engine
        .shared
        .lock()
        .unwrap()
        .session_id
        .clone()
        .unwrap();
    let path = archive_path_for(&fixture.engine.state_dir, &id);
    let archive = load_archive_meta(path.to_str().unwrap()).unwrap();
    let messages = archive["messages"].as_array().unwrap();
    assert_eq!(
        messages.len(),
        4,
        "partial thought, tool and answer must survive close: {archive}"
    );
    assert_eq!(messages[1]["thinking"], "partial thought");
    assert_eq!(messages[1]["stopReason"], "cancelled");
    assert_eq!(messages[2]["meta"]["isError"], true);
    assert_eq!(messages[3]["text"], "partial answer");
    assert_eq!(messages[3]["stopReason"], "cancelled");
    assert!(fixture.engine.shared.lock().unwrap().turn_blocks.is_empty());
    let history = crate::history::read_acp_archive(path.to_str().unwrap(), None, None).unwrap();
    assert!(history["items"].to_string().contains("partial answer"));
}

#[test]
fn prompt_publication_and_cancel_are_serialized() {
    let fixture = Fixture::new();
    let stdin = fixture.engine.stdin.lock().unwrap();
    let engine = fixture.engine.clone();
    let sending =
        std::thread::spawn(move || send_for(engine, &json!({ "message": "fixture question" })));
    let deadline = Instant::now() + Duration::from_secs(3);
    while fixture.engine.pending.lock().unwrap().is_empty() {
        assert!(
            Instant::now() < deadline,
            "prompt did not reach publication"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    // 阻塞 stdin 时取消仍必须等待 prompt，而 reader 必须能取得 shared 来排空 stdout。
    let publication_locked = fixture.engine.prompt_order.try_lock().is_err();
    let reader_unblocked = fixture.engine.shared.try_lock().is_ok();
    drop(stdin);
    sending.join().unwrap().unwrap();
    abort_for(&fixture.engine).unwrap();
    fixture.wait_for(|s| !s.streaming);
    assert!(publication_locked, "cancel could overtake session/prompt");
    assert!(
        reader_unblocked,
        "a blocked stdin write must not prevent draining stdout"
    );
}

#[test]
fn disconnected_agent_preserves_partial_output_and_exit_error() {
    let fixture = Fixture::new();
    send_for(fixture.engine.clone(), &json!({ "message": "exit" })).unwrap();
    fixture.wait_for(|s| s.status == "error" && s.turn_blocks.is_empty());
    let shared = fixture.engine.shared.lock().unwrap();
    assert_eq!(shared.error.as_deref(), Some("ACP 进程已意外退出"));
    let path = archive_path_for(
        &fixture.engine.state_dir,
        shared.session_id.as_deref().unwrap(),
    );
    drop(shared);
    let archive = load_archive_meta(path.to_str().unwrap()).unwrap();
    assert!(archive["messages"].to_string().contains("partial answer"));
}

#[test]
fn slow_prompt_finishes_normally_without_timeout_or_process_restart() {
    let fixture = Fixture::new();
    send_for(fixture.engine.clone(), &json!({ "message": "slow" })).unwrap();
    fixture.wait_for(|s| !s.streaming);
    let shared = fixture.engine.shared.lock().unwrap();
    assert!(
        fixture.engine.alive(),
        "completed slow turn must keep the ACP process reusable"
    );
    assert!(!fixture.engine.closed.load(Ordering::SeqCst));
    assert_eq!(shared.status, "ready");
    assert!(shared.error.is_none());
    assert!(
        shared.messages.last().unwrap()["text"]
            .as_str()
            .unwrap()
            .contains("chunk8")
    );
    assert_eq!(shared.messages.last().unwrap()["stopReason"], "end_turn");
}

#[test]
fn quiet_turn_stays_open_until_user_cancel() {
    let fixture = Fixture::new();
    send_for(
        fixture.engine.clone(),
        &json!({ "message": "fixture question" }),
    )
    .unwrap();
    fixture.wait_for(|s| s.turn_blocks.len() == 3);
    std::thread::sleep(Duration::from_millis(350));
    {
        let shared = fixture.engine.shared.lock().unwrap();
        assert!(
            shared.streaming,
            "silence while running tools must not end the turn"
        );
        assert!(shared.error.is_none());
        assert!(!fixture.engine.closed.load(Ordering::SeqCst));
    }
    abort_for(&fixture.engine).unwrap();
    fixture.wait_for(|s| !s.streaming);
    let shared = fixture.engine.shared.lock().unwrap();
    assert_eq!(shared.status, "ready");
    assert_eq!(shared.messages.last().unwrap()["stopReason"], "cancelled");
}

#[test]
fn stopped_engine_rejects_sends_without_changing_archive() {
    let fixture = Fixture::new();
    fixture.engine.stop();
    let result = send_for(
        fixture.engine.clone(),
        &json!({ "message": "must not be sent" }),
    );
    assert!(result.is_err());
    let shared = fixture.engine.shared.lock().unwrap();
    assert!(
        shared.messages.is_empty(),
        "a rejected send must not create a phantom user turn"
    );
    assert_eq!(shared.status, "stopped");
}
