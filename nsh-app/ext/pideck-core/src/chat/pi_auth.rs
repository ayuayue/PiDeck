use super::*;

const UNAVAILABLE: &str = "无法加载本机 pi Auth，请使用支持 ModelRuntime 的 Node 版 pi。";
const FAILED: &str = "pi 登录失败或已过期，请重试。";

fn command(cli: &PiCli) -> Result<Command, String> {
    if cli.wsl {
        return Err(UNAVAILABLE.into());
    }
    let (node, entry) = match cli.prefix.as_slice() {
        [entry] => (cli.program.clone(), PathBuf::from(entry)),
        [] => {
            let bin = Path::new(&cli.program);
            let node = find_node_program_in(bin.parent(), std::env::var_os("PATH").as_deref());
            (node, bin.canonicalize().map_err(|_| UNAVAILABLE)?)
        }
        _ => return Err(UNAVAILABLE.into()),
    };
    let dist = entry
        .ancestors()
        .skip(1)
        .take(2)
        .find(|dir| dir.ends_with("dist"))
        .ok_or(UNAVAILABLE)?;
    let core = dist.join("core");
    if !core.join("model-runtime.js").is_file() || !core.join("auth-storage.js").is_file() {
        return Err(UNAVAILABLE.into());
    }
    let mut cmd = Command::new(node);
    configure_hidden(&mut cmd);
    cmd.current_dir(dist)
        .args([
            "--input-type=module",
            "-e",
            include_str!("pi_auth.mjs"),
            "--",
        ])
        .arg(core);
    Ok(cmd)
}

struct Flow {
    ticket: String,
    input: ChildStdin,
    events: mpsc::Receiver<Value>,
    state: Value,
    started: Instant,
}

// One interactive login per desktop. Dropping stdin aborts the SDK interaction, including its callback server.
static LOGIN: Mutex<Option<Flow>> = Mutex::new(None);

fn start(mut cmd: Command, provider: &str, method: &str, auth_path: &Path) -> Result<Flow, String> {
    if provider.is_empty()
        || provider.len() > 128
        || !provider
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
        || !matches!(method, "api_key" | "oauth")
    {
        return Err(FAILED.into());
    }
    let mut nonce = [0u8; 16];
    getrandom::fill(&mut nonce).map_err(|_| FAILED)?;
    let ticket = format!("{:032x}", u128::from_le_bytes(nonce));
    let mut child = cmd
        .args([provider, method])
        .arg(auth_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| UNAVAILABLE)?;
    #[cfg(windows)]
    let job = win_job::JobHandle::for_child(&child);
    let input = child.stdin.take().ok_or(FAILED)?;
    let output = child.stdout.take().ok_or(FAILED)?;
    let (tx, events) = mpsc::channel();
    std::thread::spawn(move || {
        #[cfg(windows)]
        let _job = job;
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            if let Ok(event) = serde_json::from_str::<Value>(&line) {
                if tx.send(event).is_err() {
                    break;
                }
            }
        }
        let _ = child.wait();
    });
    Ok(Flow {
        ticket,
        input,
        events,
        state: json!({"done": false}),
        started: Instant::now(),
    })
}

impl Flow {
    fn poll(&mut self) -> Result<Value, String> {
        loop {
            match self.events.try_recv() {
                Ok(event) => match event["event"].as_str() {
                    Some("prompt") => self.state["prompt"] = event,
                    Some("clear") => self.state["prompt"] = Value::Null,
                    Some("browser") => self.state["browser"] = event,
                    Some("done") => return Ok(json!({"done": true})),
                    _ => return Err(FAILED.into()),
                },
                Err(mpsc::TryRecvError::Empty) => return Ok(self.state.clone()),
                Err(mpsc::TryRecvError::Disconnected) => return Err(FAILED.into()),
            }
        }
    }

    fn answer(&mut self, payload: &Value) -> Result<(), String> {
        let value = payload["value"]
            .as_str()
            .filter(|s| s.len() <= 16384)
            .ok_or(FAILED)?;
        let id = payload["id"].as_u64().ok_or(FAILED)?;
        if self.state["prompt"]["id"] != id {
            return Err(FAILED.into());
        }
        writeln!(self.input, "{}", json!({"id": id, "value": value})).map_err(|_| FAILED)?;
        self.state["prompt"] = Value::Null;
        Ok(())
    }
}

pub(crate) fn dispatch(state_dir: &Path, payload: &Value) -> Result<Value, String> {
    let action = payload["action"].as_str().ok_or(FAILED)?;
    let local_command = || {
        let config = PiRuntimeConfig::from_settings(&crate::settings::load(state_dir));
        command(&resolve_pi(&config, false, false).map_err(|_| UNAVAILABLE)?)
    };
    if action == "list" {
        let mut cmd = local_command()?;
        cmd.env("PI_OFFLINE", "1");
        let out =
            run_command_with_timeout(cmd, Duration::from_secs(12)).map_err(|_| UNAVAILABLE)?;
        if !out.success {
            return Err(UNAVAILABLE.into());
        }
        return serde_json::from_slice(&out.stdout).map_err(|_| UNAVAILABLE.into());
    }
    let mut slot = LOGIN.lock().map_err(|_| FAILED)?;
    if action == "start" {
        if slot.as_mut().is_some_and(|old| {
            old.started.elapsed() < Duration::from_secs(600)
                && old.poll().is_ok_and(|s| s["done"] != true)
        }) {
            return Err("已有 pi 登录正在进行。".into());
        }
        let provider = payload["provider"].as_str().ok_or(FAILED)?;
        let mut cmd = local_command()?;
        let network = crate::network::load(state_dir)?;
        let scope = format!("provider:{provider}");
        network.launch(
            &mut cmd,
            if network.overrides(&scope) {
                &scope
            } else {
                "models"
            },
            false,
        )?;
        let auth_path = std::path::absolute(crate::paths::pi_agent_dir().join("auth.json"))
            .map_err(|_| FAILED)?;
        let flow = start(
            cmd,
            provider,
            payload["method"].as_str().ok_or(FAILED)?,
            &auth_path,
        )?;
        let response = json!({"ticket": flow.ticket});
        *slot = Some(flow);
        return Ok(response);
    }
    let flow = slot
        .as_mut()
        .filter(|f| payload["ticket"] == f.ticket)
        .ok_or(FAILED)?;
    match action {
        "cancel" => {
            *slot = None;
            Ok(Value::Null)
        }
        "answer" => flow.answer(payload).map(|_| Value::Null),
        "poll" => {
            let result = flow.poll();
            if !matches!(&result, Ok(state) if state["done"] == false) {
                *slot = None;
            }
            result
        }
        _ => Err(FAILED.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn pi_auth_browser_prompt_and_locked_save_are_isolated() {
        let root = std::env::temp_dir().join(format!("pideck-auth-{}", getrandom::u64().unwrap()));
        let core = root.join("dist/core");
        fs::create_dir_all(&core).unwrap();
        let auth = root.join("auth.json");
        fs::write(core.join("package.json"), r#"{"type":"module"}"#).unwrap();
        fs::write(
            core.join("model-runtime.js"),
            r#"
            const oauth = { name: 'Demo', async login({prompt, notify}) {
                notify({type:'auth_url', url:'https://example.invalid/auth'});
                const code = await prompt({type:'manual_code', message:'Code'});
                return {type:'oauth', access:'private-' + code};
            }};
            export const ModelRuntime = {create: () => ({getProvider: () => ({auth:{oauth}})})};
        "#,
        )
        .unwrap();
        fs::write(core.join("auth-storage.js"), r#"
            import {writeFileSync} from 'node:fs';
            export const readStoredCredential = () => ({type:'api_key', key:'private-old'});
            export const AuthStorage = {inMemory() {}, create: path => ({
                async modify(id, fn) { writeFileSync(path, JSON.stringify(await fn(readStoredCredential()))); }
            })};
        "#).unwrap();
        let cli = make_native_cli(
            "node".into(),
            vec![root.join("dist/bundle/cli.js").to_string_lossy().into()],
            String::new(),
            "test",
            String::new(),
        );
        let mut cmd = command(&cli).unwrap();
        cmd.current_dir(std::env::temp_dir());
        let mut flow = start(cmd, "demo", "oauth", &auth).unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        let wait = |flow: &mut Flow, field: &str| loop {
            let state = flow.poll().unwrap();
            assert!(!state.to_string().contains("private-"));
            if state[field] != Value::Null && state[field] != false {
                break state;
            }
            assert!(Instant::now() < deadline, "missing {field}");
            std::thread::sleep(Duration::from_millis(10));
        };
        assert_eq!(wait(&mut flow, "prompt")["prompt"]["type"], "select");
        assert!(!auth.exists());
        assert!(flow.answer(&json!({"id": 2, "value": "stale"})).is_err());
        flow.answer(&json!({"id": 1, "value": "replace"})).unwrap();
        let state = wait(&mut flow, "prompt");
        assert_eq!(state["prompt"]["type"], "manual_code");
        assert_eq!(state["browser"]["url"], "https://example.invalid/auth");
        flow.answer(&json!({"id": 2, "value": "test"})).unwrap();
        assert_eq!(wait(&mut flow, "done"), json!({"done":true}));
        let saved: Value = serde_json::from_slice(&fs::read(&auth).unwrap()).unwrap();
        assert_eq!(saved["access"], "private-test");
        drop(flow);
        fs::remove_dir_all(root).unwrap();
    }
}
