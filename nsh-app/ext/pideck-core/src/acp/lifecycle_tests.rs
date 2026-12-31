use super::*;

struct Fixture {
    engine: Arc<AcpEngine>,
    dir: PathBuf,
}

impl Fixture {
    fn new() -> Self { Self::with_images(false) }

    fn with_images(images: bool) -> Self {
        let dir = std::env::temp_dir().join(format!("pideck-acp-lifecycle-{}-{}", std::process::id(), NEXT_RID.fetch_add(1, Ordering::Relaxed)));
        std::fs::create_dir_all(&dir).unwrap();
        let script = dir.join("agent.cjs");
        std::fs::write(&script, r#"
const rl = require('readline').createInterface({ input: process.stdin });
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
let promptId;
rl.on('line', line => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: process.env.FIXTURE_IMAGES === 'true' } } } });
  if (m.method === 'session/new') send({ id: m.id, result: { sessionId: 'fixture-session' } });
  if (m.method === 'session/prompt') {
    require('fs').writeFileSync(process.env.FIXTURE_PROMPT, JSON.stringify(m.params.prompt));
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
            id: "lifecycle-fixture".into(), name: "Fixture".into(), command: "node".into(),
            args: vec![script.to_string_lossy().into_owned()], protocol: "acp".into(),
            env: [("FIXTURE_IMAGES".into(), images.to_string()), ("FIXTURE_PROMPT".into(), dir.join("prompt.json").to_string_lossy().into_owned())].into_iter().collect(),
            permission_level: "ask".into(), enabled: true,
            preset_id: None, homepage: None, created_at: 0.0,
        };
        let engine = spawn_engine("fixture", &dir.to_string_lossy(), tool, None, &dir.join("state"), false).unwrap();
        Self { engine, dir }
    }

    fn wait_for(&self, ready: impl Fn(&AcpShared) -> bool) {
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            if ready(&self.engine.shared.lock().unwrap()) { return; }
            assert!(Instant::now() < deadline, "fixture did not reach expected state");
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

fn screenshot() -> Value {
    json!({ "type": "image", "mimeType": "image/png", "data": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3ioAAAAASUVORK5CYII=" })
}

#[test]
fn acp_image_prompts_follow_negotiated_capability_and_survive_history_reload() {
    for text in ["看图", ""] {
        let fixture = Fixture::with_images(true);
        assert_eq!(fixture.engine.state_json()["supportsImages"], true);
        send_for(fixture.engine.clone(), &json!({ "message": text, "images": [screenshot()] })).unwrap();
        fixture.wait_for(|s| s.turn_blocks.len() == 3);
        let prompt: Value = serde_json::from_str(&std::fs::read_to_string(fixture.dir.join("prompt.json")).unwrap()).unwrap();
        let blocks = prompt.as_array().unwrap();
        assert_eq!(blocks.last(), Some(&screenshot()));
        assert_eq!(blocks.len(), if text.is_empty() { 1 } else { 2 });
        if !text.is_empty() { assert_eq!(blocks[0], json!({ "type": "text", "text": text })); }
        fixture.engine.stop();
        let id = fixture.engine.shared.lock().unwrap().session_id.clone().unwrap();
        let path = archive_path_for(&fixture.engine.state_dir, &id);
        let history = crate::history::read_acp_archive(path.to_str().unwrap(), None, None).unwrap();
        let user = &history["items"][0];
        assert_eq!(user["text"], text);
        assert_eq!(user["imageCount"], 1);
        assert!(user.get("images").is_none(), "timeline must load images lazily");
        assert_eq!(crate::history::read_acp_message_images(path.to_str().unwrap(), user["id"].as_str().unwrap()).unwrap(), vec![screenshot()]);
        assert!(crate::history::read_acp_message_images(path.to_str().unwrap(), "missing").is_err());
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
        if !supported { cases.push(json!({ "message": "看图", "images": [screenshot()] })); }
        for body in cases { assert!(send_for(fixture.engine.clone(), &body).is_err()); }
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
    handle_replay_update(&mut shared, &json!({ "sessionUpdate": "user_message_chunk", "content": screenshot() }));
    handle_replay_update(&mut shared, &json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": "图片回复" } }));
    assert_eq!(shared.replay.messages.len(), 1);
    assert_eq!(shared.replay.messages[0]["role"], "user");
    assert_eq!(shared.replay.messages[0]["text"], "");
    assert_eq!(shared.replay.messages[0]["images"], json!([screenshot()]));
}

#[test]
fn closing_active_agent_archives_partial_response_once() {
    let fixture = Fixture::new();
    send_for(fixture.engine.clone(), &json!({ "message": "fixture question" })).unwrap();
    fixture.wait_for(|s| s.turn_blocks.len() == 3);
    fixture.engine.stop();
    fixture.engine.stop();
    let id = fixture.engine.shared.lock().unwrap().session_id.clone().unwrap();
    let path = archive_path_for(&fixture.engine.state_dir, &id);
    let archive = load_archive_meta(path.to_str().unwrap()).unwrap();
    let messages = archive["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 4, "partial thought, tool and answer must survive close: {archive}");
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
    let sending = std::thread::spawn(move || send_for(engine, &json!({ "message": "fixture question" })));
    let deadline = Instant::now() + Duration::from_secs(3);
    while fixture.engine.pending.lock().unwrap().is_empty() {
        assert!(Instant::now() < deadline, "prompt did not reach publication");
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
    assert!(reader_unblocked, "a blocked stdin write must not prevent draining stdout");
}

#[test]
fn disconnected_agent_preserves_partial_output_and_exit_error() {
    let fixture = Fixture::new();
    send_for(fixture.engine.clone(), &json!({ "message": "exit" })).unwrap();
    fixture.wait_for(|s| s.status == "error" && s.turn_blocks.is_empty());
    let shared = fixture.engine.shared.lock().unwrap();
    assert_eq!(shared.error.as_deref(), Some("ACP 进程已意外退出"));
    let path = archive_path_for(&fixture.engine.state_dir, shared.session_id.as_deref().unwrap());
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
    assert!(fixture.engine.alive(), "completed slow turn must keep the ACP process reusable");
    assert!(!fixture.engine.closed.load(Ordering::SeqCst));
    assert_eq!(shared.status, "ready");
    assert!(shared.error.is_none());
    assert!(shared.messages.last().unwrap()["text"].as_str().unwrap().contains("chunk8"));
    assert_eq!(shared.messages.last().unwrap()["stopReason"], "end_turn");
}

#[test]
fn quiet_turn_stays_open_until_user_cancel() {
    let fixture = Fixture::new();
    send_for(fixture.engine.clone(), &json!({ "message": "fixture question" })).unwrap();
    fixture.wait_for(|s| s.turn_blocks.len() == 3);
    std::thread::sleep(Duration::from_millis(350));
    {
        let shared = fixture.engine.shared.lock().unwrap();
        assert!(shared.streaming, "silence while running tools must not end the turn");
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
    let result = send_for(fixture.engine.clone(), &json!({ "message": "must not be sent" }));
    assert!(result.is_err());
    let shared = fixture.engine.shared.lock().unwrap();
    assert!(shared.messages.is_empty(), "a rejected send must not create a phantom user turn");
    assert_eq!(shared.status, "stopped");
}
