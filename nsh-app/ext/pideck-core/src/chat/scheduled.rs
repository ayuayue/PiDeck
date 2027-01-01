//! 一次性定时任务和人工批准的委派；独占一个 pi 新会话，不经过聊天运行时注册表。
use super::{Engine, content_text, make_prompt, spawn_engine, truncate_chars};
use crate::settings::SettingsFile;
use serde_json::{Value, json};
use std::{
    path::Path,
    thread,
    time::{Duration, Instant},
};

/// 同步执行一次；调用方应在后台线程调用，不持有工作区锁。
pub(crate) fn run(
    settings: &SettingsFile,
    project_id: &str,
    cwd: &str,
    provider: &str,
    model_id: &str,
    prompt: &str,
) -> Result<String, String> {
    run_in(
        settings,
        project_id,
        cwd,
        (provider, model_id),
        prompt,
        &crate::paths::nsh_state_dir(),
        Duration::from_secs(30 * 60),
    )
}

// 不进入 RUNTIMES，成功、拒绝、超时等所有返回路径都由本次调用负责回收。
struct Session(Engine);

impl Drop for Session {
    fn drop(&mut self) {
        self.0.stop();
    }
}

/// 测试独立注入扩展缓存目录和等待上限，不改进程环境或本机设置。
fn run_in(
    settings: &SettingsFile,
    project_id: &str,
    cwd: &str,
    model: (&str, &str),
    prompt: &str,
    state_dir: &Path,
    timeout: Duration,
) -> Result<String, String> {
    let (provider, model_id) = model;
    if provider.trim().is_empty() || model_id.trim().is_empty() {
        return Err("定时任务必须指定模型 provider 和 modelId".into());
    }
    let command = make_prompt(&json!({"message": prompt}), None)?;
    let session = Session(spawn_engine(
        project_id,
        cwd,
        None,
        settings,
        state_dir,
        false,
        Some(provider),
    )?);
    let engine = &session.0;
    let deadline = Instant::now() + timeout;
    let request = |cmd, seconds| {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err("定时任务执行超时".into());
        }
        let response = engine.request(cmd, remaining.min(Duration::from_secs(seconds)));
        check_engine(engine)?;
        response
    };
    check_engine(engine)?;
    let state = super::selection::select_model(provider, model_id, &request)?;
    if state["isStreaming"] == true
        || state["isCompacting"] == true
        || state["messageCount"].as_u64().unwrap_or(0) > 0
    {
        return Err("pi 未提供空闲的新会话".into());
    }
    // 极快的回答可能在 prompt 回执前就已结算，必须在写入之前取游标。
    let cursor = engine.shared.lock().unwrap().cursor;
    let ack = request(command, 30)?;
    if ack["disposition"] != "started" {
        return Err("pi 未启动定时任务对话".into());
    }
    let answer = wait_for_settlement(engine, cursor, deadline, || false)?;
    Ok(truncate_chars(
        &answer.split_whitespace().collect::<Vec<_>>().join(" "),
        200,
    ))
}

/// Only the desktop-approved message reaches this private engine. It cannot adopt a
/// foreground conversation or receive further prompts while the result is collected.
pub(crate) fn delegated(
    state_dir: &Path,
    project_id: &str,
    cwd: &str,
    message: &str,
    allowed: impl Fn() -> bool,
    cancelled: impl Fn() -> bool,
) -> Result<String, String> {
    let settings = crate::settings::load(state_dir);
    let command = make_prompt(&json!({"message":message}), None)?;
    if super::locate_pi_for(&settings)?.wsl || !allowed() || cancelled() {
        return Err("本机委派不可用".into());
    }
    let session = Session(spawn_engine(
        project_id, cwd, None, &settings, state_dir, false, None,
    )?);
    let engine = &session.0;
    check_engine(engine)?;
    if cancelled() {
        return Err("委派已取消".into());
    }
    let _selection = engine.check_selection()?;
    engine.check_network(&engine.network_scope())?;
    let state = engine.request(json!({"type":"get_state"}), Duration::from_secs(10))?;
    if state["isStreaming"] == true || state["isCompacting"] == true || state["messageCount"] != 0 {
        return Err("pi 未提供空闲的新会话".into());
    }
    check_engine(engine)?;
    let cursor = engine.shared.lock().unwrap().cursor;
    if !allowed() || cancelled() {
        return Err("委派已失效".into());
    }
    let ack = engine.request(command, Duration::from_secs(30))?;
    if ack["disposition"] != "started" {
        return Err("pi 未启动委派".into());
    }
    wait_for_settlement(
        engine,
        cursor,
        Instant::now() + Duration::from_secs(30 * 60),
        cancelled,
    )
}

/// 不将进程 stderr 带入任务记录，也不代替用户回答或批准请求。
fn check_engine(engine: &Engine) -> Result<(), String> {
    if !engine.alive() {
        return Err("pi 进程已退出".into());
    }
    let shared = engine.shared.lock().unwrap();
    if shared.error.is_some() || shared.status == "error" {
        return Err("pi 进程已意外退出".into());
    }
    if !shared.dialogs.is_empty() {
        return Err("定时任务需要用户交互".into());
    }
    Ok(())
}

/// 只有 agent_settled 结束整个回合；工具中间消息和被重试的错误都不是最终结果。
fn wait_for_settlement(
    engine: &Engine,
    mut cursor: u64,
    deadline: Instant,
    cancelled: impl Fn() -> bool,
) -> Result<String, String> {
    let mut answer = None;
    let mut failure = None;
    while Instant::now() < deadline {
        if cancelled() {
            let _ = engine.write_command(&json!({"type":"abort"}));
            return Err("任务已取消".into());
        }
        check_engine(engine)?;
        {
            let shared = engine.shared.lock().unwrap();
            let (lost, events) = shared.events_since(cursor);
            if lost {
                return Err("pi 回合事件不完整".into());
            }
            cursor = shared.cursor;
            for event in events {
                match event["kind"].as_str() {
                    Some("task_dialog") => return Err("定时任务需要用户交互".into()),
                    Some("notice") if event["tone"] == "danger" => {
                        return Err(event["text"]
                            .as_str()
                            .filter(|s| !s.is_empty())
                            .unwrap_or("pi 执行出错")
                            .to_owned());
                    }
                    Some("agent_start" | "assistant_start") => {
                        answer = None;
                        failure = None;
                    }
                    Some("stream_error") => {
                        failure = Some(event["error"].as_str().unwrap_or("模型输出失败").to_owned())
                    }
                    Some("retry_end") if event["success"] == false => {
                        failure = Some(
                            event["finalError"]
                                .as_str()
                                .filter(|s| !s.is_empty())
                                .unwrap_or("模型重试失败")
                                .to_owned(),
                        );
                    }
                    Some("assistant_end") => answer = Some(final_text(event)),
                    Some("settled") if event["aborted"] == true => {
                        return Err("定时任务已中止".into());
                    }
                    Some("settled") => {
                        if let Some(error) = failure {
                            return Err(error);
                        }
                        return answer.unwrap_or_else(|| Err("pi 未返回最终答复".into()));
                    }
                    _ => {}
                }
            }
        }
        thread::sleep(
            Duration::from_millis(50).min(deadline.saturating_duration_since(Instant::now())),
        );
    }
    Err("定时任务执行超时".into())
}

/// 只提取最终助手消息的正文，排除思考和工具参数，由调用方按各自的回执上限截断。
fn final_text(event: &Value) -> Result<String, String> {
    if let Some(error) = event["errorMessage"].as_str().filter(|s| !s.is_empty()) {
        return Err(error.to_owned());
    }
    match event["stopReason"].as_str() {
        Some("stop") => {}
        Some("aborted" | "cancelled") => return Err("定时任务已中止".into()),
        _ => return Err("模型未正常完成答复".into()),
    }
    let text = content_text(&event["blocks"]);
    if text.trim().is_empty() {
        return Err("pi 最终答复为空".into());
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};

    // 只用 Node 内置模块；不加载 pi、用户配置或扩展。用 EOF 标记验证调用返回时进程已回收。
    const FAKE: &str = r#"
const fs = require('node:fs');
const mode = fs.readFileSync('case', 'utf8');
const send = frame => console.log(JSON.stringify(frame));
const end = (content, stopReason = 'stop', errorMessage) => send({type:'message_end',
  message:{role:'assistant', content, stopReason, errorMessage}});
const settle = (aborted = false) => send({type:'agent_settled', aborted});
const model = {provider:'scheduled', id:'test/model'};
let selected = false;
fs.writeFileSync('args', JSON.stringify(process.argv.slice(2)));
process.stdin.on('end', () => fs.writeFileSync('closed', 'yes'));
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const cmd = JSON.parse(line);
  fs.appendFileSync('log', cmd.type + '\n');
  const reply = (data, error) => send({type:'response', command:cmd.type, id:cmd.id, success:!error, data, error});
  if (cmd.type === 'set_model') {
    if (cmd.provider !== model.provider || cmd.modelId !== model.id) return reply(null, 'wrong selection');
    selected = true;
    if (mode === 'empty-ack' || mode === 'unconfirmed') return reply(null);
    if (mode === 'wrong-provider') return reply({...model, provider:'other'});
    return reply(mode === 'wrong-ack' ? {...model, id:'other'} : model);
  }
  if (cmd.type === 'get_state') {
    const current = selected ? {...model} : {provider:'default', id:'default'};
    if (mode === 'provider' || mode === 'unconfirmed') current.provider = 'other';
    if (mode === 'id') current.id = 'other';
    return reply({isStreaming:false, thinkingLevel:'medium', model:mode === 'missing' ? null : current});
  }
  if (cmd.type !== 'prompt') return reply({});
  if (cmd.message !== '执行一次' || mode === 'reject') return reply(null, 'rejected');
  if (mode === 'handled') return reply({disposition:'handled'});
  if (mode !== 'fast') reply({disposition:'started'});
  send({type:'agent_start'});
  if (mode === 'exit') return process.exit(7);
  if (mode === 'ask') return send({type:'extension_ui_request', method:'input', id:'ask',
    title:'nsh.dialog.v1', placeholder:JSON.stringify({kind:'plan', call:'1', title:'plan', steps:['ok?']})});
  if (mode === 'error') { end('partial', 'error', 'quota'); return settle(); }
  if (mode === 'extension') {
    send({type:'extension_error', error:'broken'});
    end('partial'); return settle();
  }
  if (mode === 'stream') {
    send({type:'message_update', assistantMessageEvent:{type:'error', error:'offline'}});
    return settle();
  }
  if (mode === 'empty') return settle();
  if (mode === 'long') { end('文'.repeat(300)); return settle(); }
  if (mode === 'abort') { end('partial'); return settle(true); }
  if (mode === 'timeout') { end('partial'); return send({type:'agent_end'}); }
  if (mode === 'fast') { end('快速回答'); settle(); return reply({disposition:'started'}); }
  if (mode === 'retry') {
    end('partial', 'error', 'temporary');
    send({type:'auto_retry_start'});
    send({type:'agent_start'});
    send({type:'auto_retry_end', success:true});
  }
  end('中间消息', 'toolUse');
  setTimeout(() => {
    end([{type:'thinking', thinking:'hidden'}, {type:'text', text:' 最终\n答复 '}, {type:'text', text:'完成'}]);
    fs.writeFileSync('history.jsonl', '{"type":"message","native":true}\n');
    settle();
  }, 100);
});
"#;

    struct Fixture(PathBuf);

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    impl Fixture {
        fn new() -> Self {
            let id = getrandom::u64().unwrap();
            let dir = std::env::temp_dir().join(format!("nsh-scheduled-{id}"));
            fs::create_dir(&dir).unwrap();
            let fixture = Self(dir);
            fs::write(fixture.0.join("fake.cjs"), FAKE).unwrap();
            fixture
        }

        fn read(&self, name: &str) -> String {
            fs::read_to_string(self.0.join(name)).unwrap()
        }

        fn run(&self, case: &str) -> Result<String, String> {
            fs::write(self.0.join("case"), case).unwrap();
            let mut settings = SettingsFile::default();
            settings.pi_runtime_mode = "native".into();
            settings.pi_cli_path = self.0.join("fake.cjs").to_str().unwrap().into();
            let result = run_in(
                &settings,
                "isolated",
                self.0.to_str().unwrap(),
                ("scheduled", "test/model"),
                "执行一次",
                &self.0.join("state"),
                Duration::from_secs(if case == "timeout" { 1 } else { 5 }),
            );
            if case != "exit" {
                assert_eq!(self.read("closed"), "yes", "{case}: {result:?}");
            }
            result
        }
    }

    #[test]
    fn isolated_session_keeps_native_history_and_returns_only_final_text() {
        let fixture = Fixture::new();
        let registry = || {
            let reg = super::super::runtime_slot().lock().unwrap();
            (
                reg.active_id,
                reg.runtimes.iter().map(|e| e.id).collect::<Vec<_>>(),
            )
        };
        let before = registry();
        assert_eq!(fixture.run("normal").unwrap(), "最终 答复 完成");
        assert_eq!(registry(), before);
        let args = fixture.read("args");
        assert!(args.contains("\"rpc\""));
        for flag in ["--no-session", "--session", "--continue", "--resume"] {
            assert!(!args.contains(flag));
        }
        assert!(
            fixture
                .read("log")
                .ends_with("set_model\nget_state\nprompt\n")
        );
        assert_eq!(
            fixture.read("history.jsonl"),
            "{\"type\":\"message\",\"native\":true}\n"
        );
    }

    #[test]
    fn verifies_both_model_fields_before_prompt() {
        assert_eq!(Fixture::new().run("empty-ack").unwrap(), "最终 答复 完成");
        for case in [
            "wrong-ack",
            "wrong-provider",
            "unconfirmed",
            "provider",
            "id",
            "missing",
        ] {
            let fixture = Fixture::new();
            assert!(fixture.run(case).unwrap_err().contains("模型"), "{case}");
            assert!(!fixture.read("log").contains("prompt"));
        }
    }

    #[test]
    fn groups_isolate_restore_switch_and_send() {
        // 独立测试进程提供临时 pi 配置，既不读取本机账号也不改并行测试的环境。
        const CHILD: &str = "PIDECK_TEST_GROUP_CHAT";
        if std::env::var_os(CHILD).is_none() {
            let fixture = Fixture::new();
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "chat::scheduled::tests::groups_isolate_restore_switch_and_send",
                ])
                .env(CHILD, &fixture.0)
                .env("PI_CODING_AGENT_DIR", &fixture.0)
                .env("PIDECK_NSH_STATE_DIR", fixture.0.join("state"))
                .status()
                .unwrap();
            assert!(status.success());
            assert!(fixture.0.join("checked").exists());
            return;
        }
        let dir = PathBuf::from(std::env::var_os(CHILD).unwrap());
        assert_eq!(crate::paths::pi_agent_dir(), dir);
        let groups = |value: Value| {
            fs::write(
                dir.join("models.json"),
                json!({
                    "pideckGroups":{"scheduled":value}
                })
                .to_string(),
            )
            .unwrap()
        };
        let session = dir.join("old.jsonl");
        fs::write(&session, "{\"type\":\"model_change\",\"id\":\"a\",\"provider\":\"scheduled\",\"modelId\":\"test/model\"}\n").unwrap();
        let mut settings = SettingsFile::default();
        settings.pi_runtime_mode = "native".into();
        settings.pi_cli_path = dir.join("fake.cjs").to_str().unwrap().into();
        let open = |provider: Value| {
            crate::chat::open_with_settings(
                &json!({
                    "cwd":dir, "projectId":"p", "sessionFile":session, "provider":provider
                }),
                &settings,
                &dir.join("state"),
            )
        };
        groups(Value::Null);
        assert!(open(Value::Null).unwrap_err().contains("删除"));
        groups(json!({"parentId":"parent", "name":"子账号", "disabled":true}));
        assert!(open(json!("scheduled")).unwrap_err().contains("停用"));
        assert!(
            run_in(
                &settings,
                "p",
                dir.to_str().unwrap(),
                ("scheduled", "test/model"),
                "执行一次",
                &dir.join("state"),
                Duration::from_secs(5)
            )
            .unwrap_err()
            .contains("停用")
        );
        fs::write(
            dir.join("settings.json"),
            r#"{"defaultProvider":"scheduled","defaultModel":"test/model"}"#,
        )
        .unwrap();
        assert!(
            super::super::selection::launch_provider(None, None, false)
                .unwrap_err()
                .contains("停用")
        );
        assert!(!dir.join("args").exists());
        groups(json!({"parentId":"parent", "name":"子账号"}));
        assert_eq!(super::super::provider_scope("scheduled"), "provider:parent");
        fs::write(dir.join("case"), "empty-ack").unwrap();
        let runtime = open(json!("scheduled")).unwrap()["runtimeId"].clone();
        let send = || crate::chat::send(&json!({"runtimeId":runtime,"message":"执行一次"}));
        assert!(send().is_err()); // 启动时仍是默认供应商
        let changed = crate::chat::set_model(
            &json!({"runtimeId":runtime,"provider":"scheduled","modelId":"test/model"}),
        )
        .unwrap();
        assert_eq!(changed["state"]["model"]["provider"], "scheduled");
        assert!(
            crate::chat::set_model(
                &json!({"runtimeId":runtime,"provider":"parent","modelId":"test/model"})
            )
            .is_err()
        );
        assert!(send().is_err()); // 切模失败后不能用上一次成功的缓存继续发送
        crate::chat::set_model(
            &json!({"runtimeId":runtime,"provider":"scheduled","modelId":"test/model"}),
        )
        .unwrap();
        groups(json!({"parentId":"parent", "name":"子账号", "disabled":true}));
        assert!(send().unwrap_err().contains("停用"));
        groups(Value::Null);
        assert!(send().unwrap_err().contains("删除"));
        assert!(
            !fs::read_to_string(dir.join("log"))
                .unwrap()
                .contains("prompt")
        );
        crate::chat::close_all().unwrap();
        fs::write(dir.join("checked"), "ok").unwrap();
    }

    #[test]
    fn captures_settlement_before_ack_and_allows_successful_retry() {
        assert_eq!(Fixture::new().run("fast").unwrap(), "快速回答");
        assert_eq!(Fixture::new().run("retry").unwrap(), "最终 答复 完成");
    }

    #[test]
    fn reports_failed_or_aborted_turns_and_rejected_prompts() {
        for (case, reason) in [
            ("error", "quota"),
            ("abort", "中止"),
            ("reject", "rejected"),
            ("handled", "未启动"),
        ] {
            let error = Fixture::new().run(case).unwrap_err();
            assert!(error.contains(reason), "{case}: {error}");
        }
    }

    #[test]
    fn fails_on_exit_or_interaction_without_authorizing() {
        for (case, reason) in [("exit", "退出"), ("ask", "交互")] {
            let fixture = Fixture::new();
            let error = fixture.run(case).unwrap_err();
            assert!(error.contains(reason), "{case}: {error}");
            assert!(!fixture.read("log").contains("extension_ui_response"));
        }
    }

    #[test]
    fn cannot_succeed_with_an_error_or_no_final_message() {
        for (case, reason) in [
            ("extension", "broken"),
            ("stream", "offline"),
            ("empty", "最终答复"),
        ] {
            let error = Fixture::new().run(case).unwrap_err();
            assert!(error.contains(reason), "{case}: {error}");
        }
    }

    #[test]
    fn limits_summary_by_character_not_byte() {
        assert_eq!(Fixture::new().run("long").unwrap(), "文".repeat(200) + "…");
    }

    #[test]
    fn message_end_and_agent_end_are_not_settlement() {
        assert!(Fixture::new().run("timeout").unwrap_err().contains("超时"));
    }
}
