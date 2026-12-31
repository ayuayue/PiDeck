//! Windows x64: set PIDECK_CUA_TEST_CLI to an absolute pi cli.js path and run
//! cargo test --offline --manifest-path ext/pideck-core/Cargo.toml --lib cua::smoke -- --ignored --test-threads=1
use crate::{chat, settings::SettingsFile};
use serde_json::{Value, json};
use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};

struct Fixture {
    dir: PathBuf,
    runtime: Value,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        if self.runtime.is_u64() {
            let _ = chat::close(&json!({"runtimeId": self.runtime}));
        }
        let _ = fs::remove_dir_all(&self.dir);
    }
}

#[test]
#[ignore = "requires Node and a local pi CLI; uses synthetic screenshots and a loopback model"]
fn pi_approval_and_image_roundtrip() {
    let cli =
        PathBuf::from(std::env::var_os("PIDECK_CUA_TEST_CLI").expect("set PIDECK_CUA_TEST_CLI"));
    assert!(cli.is_absolute() && cli.is_file());
    let dir = std::env::temp_dir().join(format!("pideck-cua-{}", getrandom::u64().unwrap()));
    fs::create_dir(&dir).unwrap();
    let mut fixture = Fixture {
        dir,
        runtime: Value::Null,
    };
    let dir = &fixture.dir;
    let entry = dir.join("pi-fixture.mjs");
    fs::write(&entry, include_str!("pi-fixture.mjs")).unwrap();
    let mut settings = SettingsFile::default();
    settings.pi_runtime_mode = "native".into();
    settings.pi_cli_path = entry.to_string_lossy().into_owned();
    let opened =
        chat::open_with_settings(&json!({"cwd":dir,"projectId":"cua-test"}), &settings, dir)
            .unwrap();
    fixture.runtime = opened["runtimeId"].clone();
    let runtime = &fixture.runtime;
    let target = json!({"runtimeId":runtime});
    let control = |action: &str, id: &Value| {
        chat::computer(&json!({"runtimeId":runtime,"action":action,"id":id}))
    };
    let send = |message: &str| chat::send(&json!({"runtimeId":runtime,"message":message})).unwrap();
    let wait = |pending: bool| {
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            let poll = chat::desktop_poll(&target).unwrap();
            let state = &poll["computer"];
            if state["pending"].is_object() || poll["state"]["streaming"] == false {
                assert_eq!(state["pending"].is_object(), pending, "{}", poll["events"]);
                return state.clone();
            }
            assert!(Instant::now() < deadline, "timeout: {}", poll["events"]);
            std::thread::sleep(Duration::from_millis(25));
        }
    };

    let global = |enabled| chat::computer_settings(dir, &json!({"enabled":enabled})).unwrap();
    let status = || chat::computer_settings(dir, &Value::Null).unwrap();
    assert_eq!(status()["enabled"], false);
    assert!(control("enable", &Value::Null).is_err());
    send("disabled");
    assert_eq!(wait(false)["enabled"], false);
    assert_eq!(global(true)["enabled"], true);
    assert!(super::permit(dir, false).is_none());
    assert!(super::overlay_snapshot().unwrap().0.is_empty());
    let mut other = super::Session::default();
    other.begin(super::permit(dir, true));
    assert_eq!(other.snapshot()["enabled"], true);
    send("read fixture");
    for (title, decision) in [
        ("应用列表", "allow"),
        ("读取控件", "allowTree"),
        ("截取窗口", "allow"),
        ("读取控件", "allow"),
        ("向下滚动", "allowScroll"),
        ("向下滚动", "allow"),
        ("锁屏", "deny"),
    ] {
        let state = wait(true);
        let request = &state["pending"];
        assert!(request["title"].as_str().unwrap().contains(title));
        let (rows, mark) = super::overlay_snapshot().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].runtime_id, runtime.as_u64().unwrap());
        assert_eq!(rows[0].status, "待批准");
        assert_eq!(
            mark.map(|m| m.hwnd),
            matches!(title, "读取控件" | "截取窗口" | "向下滚动").then_some(7)
        );
        assert!(chat::poll(&target).unwrap().get("computer").is_none());
        assert!(chat::answer(&json!({"runtimeId":runtime,"id":request["id"]})).is_err());
        if title == "截取窗口" {
            let key = &state["pauseId"];
            assert!(key.is_u64());
            control("pause", key).unwrap();
            let paused = wait(true);
            assert_eq!(paused["paused"], true);
            assert!(control("allow", &request["id"]).is_err());
            assert!(control("resume", key).is_err());
            let (rows, mark) = super::overlay_snapshot().unwrap();
            assert_eq!(rows[0].status, "已暂停");
            assert!(mark.is_none());
            assert_eq!(other.snapshot()["paused"], false);
            control("resume", &paused["pauseId"]).unwrap();
            assert_eq!(wait(true)["pending"]["id"], request["id"]);
        }
        if title == "向下滚动" {
            assert_eq!(request["canAllowScroll"], true);
            assert!(state["scroll"].is_null());
            assert!(control("allowTree", &request["id"]).is_err());
            if decision == "allow" {
                assert_eq!(state["recent"][0]["outcome"], "自动滚动");
                assert_eq!(state["recent"][1]["outcome"], "自动滚动");
                assert_eq!(state["recent"][2]["outcome"], "已发出");
            }
        } else {
            assert!(control("allowScroll", &request["id"]).is_err());
        }
        if title == "截取窗口" {
            assert_eq!(state["grant"], "Fixture · Example");
            assert!(other.snapshot()["grant"].is_null());
            assert!(
                other
                    .control(&json!({"action":"allow","id":request["id"]}))
                    .is_err()
            );
            assert_eq!(
                state["grantedWindows"],
                json!([{"window":7,"title":"Example"},{"window":8,"title":"Notes"}])
            );
            assert_eq!(state["recent"][0]["target"], "Fixture · Notes");
            assert_eq!(state["recent"][0]["outcome"], "自动读取");
            assert!(!state.to_string().contains("Private sample"));
            assert!(control("allowTree", &request["id"]).is_err());
            assert!(control("allowBrowse", &request["id"]).is_err());
            control("revoke", &Value::Null).unwrap();
        }
        if decision == "allowTree" {
            assert_eq!(
                request["otherWindows"],
                json!([{"window":8,"title":"Notes"},{"window":9,"title":"Other"}])
            );
            let select = |window: u64| {
                chat::computer(
                    &json!({"runtimeId":runtime,"action":decision,"id":request["id"],"extraWindows":[window]}),
                )
            };
            assert!(select(10).is_err());
            select(8).unwrap();
        } else {
            control(decision, &request["id"]).unwrap();
        }
        assert!(control("allow", &request["id"]).is_err());
    }
    let preview = wait(false)["previewId"].clone();
    assert!(preview.is_string());
    let image = control("preview", &preview).unwrap()["image"].clone();
    assert!(
        image
            .as_str()
            .unwrap()
            .starts_with("data:image/png;base64,iVBOR")
    );
    send("cancel pending approval");
    let pending = wait(true)["pending"]["id"].clone();
    assert!(pending.is_string());
    let state = wait(true);
    control("pause", &state["pauseId"]).unwrap();
    let paused = wait(true);
    super::emergency_stop();
    assert!(control("resume", &paused["pauseId"]).is_err());
    assert_eq!(other.snapshot(), json!({"enabled":false}));
    assert!(control("allow", &pending).is_err());
    assert!(control("preview", &preview).is_err());
    assert_eq!(wait(false)["enabled"], false);
    send("disabled again");
    assert_eq!(wait(false)["enabled"], false);
    assert_eq!(status()["enabled"], false);
    assert!(!dir.join("computer-use.enabled").exists());
    global(true);
    send("check private replies");
    for (title, decision) in [
        ("读取应用列表", "allow"),
        ("读取控件", "allowTree"),
        ("替换控件内容", "allow"),
        ("向下滚动", "allowScroll"),
        ("发送按键", "allow"),
        ("截取窗口", "allow"),
        ("点击坐标", "allow"),
    ] {
        let state = wait(true);
        let pending = &state["pending"];
        assert!(pending["title"].as_str().unwrap().contains(title));
        if title == "替换控件内容" {
            let detail = pending["detail"].as_str().unwrap();
            assert!(
                detail.contains("核对目标")
                    && detail.contains("Name")
                    && detail.contains("TextField")
            );
            assert!(!detail.contains("Private sample"));
        }
        if title == "向下滚动" {
            assert_eq!(state["recent"][0]["outcome"], "自动读取");
            let input = &state["recent"][1];
            assert_eq!(input["outcome"], "读回一致");
            assert!(input["hint"].is_null());
            assert!(!state["recent"].to_string().contains("Test"));
        }
        if title == "点击坐标" {
            assert_eq!(pending["disturb"], false);
            assert_eq!(pending["background"], true);
            assert!(state["previewId"].is_string());
            assert_eq!(
                pending["clickPreview"],
                json!({
                    "id":state["previewId"], "u":1.0 / 800.0, "v":2.0 / 600.0
                })
            );
        } else {
            assert!(pending.get("clickPreview").is_none());
        }
        if title == "发送按键" {
            assert!(state["scroll"].is_null());
            for (i, outcome) in [
                "自动读取",
                "自动滚动",
                "自动读取",
                "自动滚动",
                "自动读取",
                "已发出",
            ]
            .iter()
            .enumerate()
            {
                assert_eq!(state["recent"][i]["outcome"], *outcome);
            }
        }
        control(decision, &pending["id"]).unwrap();
    }
    let failed = wait(false);
    assert_eq!(failed["recent"][0]["outcome"], "失败");
    assert_eq!(failed["recent"][1]["outcome"], "已完成");
    assert_eq!(failed["recent"][2]["outcome"], "已发出");
    assert!(
        failed["recent"][2]["hint"]
            .as_str()
            .unwrap()
            .contains("不要重复操作")
    );
    assert_eq!(failed["recent"][0]["point"], json!({"x":1,"y":2}));
    assert!(!failed.to_string().contains("Private echo"));

    send("stale control");
    for title in ["读取应用列表", "筛选控件", "按下控件"] {
        let pending = wait(true)["pending"].clone();
        assert!(pending["title"].as_str().unwrap().contains(title));
        if title == "按下控件" {
            let detail = pending["detail"].as_str().unwrap();
            assert!(detail.contains("Name") && !detail.contains("Private sample"));
        }
        control("allow", &pending["id"]).unwrap();
    }
    let failed = wait(false);
    assert_eq!(failed["recent"][0]["outcome"], "失败");
    assert_eq!(failed["recent"][0]["hint"], super::controls::CHANGED);
    assert!(super::overlay_snapshot().unwrap().0.is_empty());

    send("browse selected windows");
    let pending = wait(true)["pending"].clone();
    control("allow", &pending["id"]).unwrap();
    let pending = wait(true)["pending"].clone();
    assert_eq!(pending["canAllowTree"], true);
    let browse = |window: u64| {
        chat::computer(&json!({"runtimeId":runtime,"action":"allowBrowse",
            "id":pending["id"],"extraWindows":[window]}))
    };
    assert!(browse(10).is_err());
    browse(8).unwrap();
    let fourth = wait(true);
    assert_eq!(fourth["pending"]["title"], "向下滚动");
    assert!(fourth["browseRemaining"].is_null());
    assert_eq!(fourth["grantedWindows"].as_array().unwrap().len(), 2);
    for i in [1, 3, 5] {
        assert_eq!(fourth["recent"][i]["outcome"], "自动滚动");
        assert_eq!(fourth["recent"][i - 1]["outcome"], "自动读取");
    }
    assert_eq!(fourth["recent"][3]["target"], "Fixture · Notes");
    control("deny", &fourth["pending"]["id"]).unwrap();
    assert!(wait(false)["grant"].is_null());

    send("local stop");
    let pending = wait(true)["pending"]["id"].clone();
    let (rows, _) = super::overlay_snapshot().unwrap();
    let row = &rows[0];
    super::disable_runtime(row.runtime_id, row.generation.wrapping_sub(1));
    assert_eq!(wait(true)["pending"]["id"], pending);
    super::disable_runtime(row.runtime_id, row.generation);
    assert_eq!(wait(false)["enabled"], false);
    assert_eq!(status()["enabled"], true);
    send("global stop");
    let pending = wait(true)["pending"]["id"].clone();
    assert_eq!(global(false)["enabled"], false);
    assert!(control("allow", &pending).is_err());
    assert_eq!(wait(false)["enabled"], false);

    let save_policy = |rules: Value| {
        chat::computer_settings(dir, &json!({"policy":{"autoRead":true,"rules":rules}})).unwrap()
    };
    save_policy(json!({"ask.exe":"ask","block.exe":"block"}));
    global(true);
    fs::write(dir.join("hold-next-validation"), "").unwrap();
    send("global automatic browsing");
    let deadline = Instant::now() + Duration::from_secs(10);
    while !dir.join("validating").exists() {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(10));
    }
    let (rows, _) = super::overlay_snapshot().unwrap();
    let row = &rows[0];
    super::overlay_state::pause_runtime(row.runtime_id, row.pause_id, true);
    fs::remove_file(dir.join("validating")).unwrap();
    let paused = loop {
        let state = chat::desktop_poll(&target).unwrap()["computer"].clone();
        assert_eq!(state["paused"], true);
        assert_eq!(state["running"], false);
        assert_eq!(state["operation"], "读取控件和文本");
        if state["progress"].is_null() {
            break state;
        }
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(10));
    };
    assert!(super::DESKTOP.try_lock().is_ok());
    assert_eq!(paused["recent"][0]["title"], "读取应用列表和窗口标题");
    control("resume", &paused["pauseId"]).unwrap();
    let fourth = wait(true);
    assert_eq!(fourth["pending"]["title"], "向下滚动");
    assert_eq!(fourth["recent"][0]["outcome"], "自动滚动");
    assert_eq!(fourth["recent"][1]["outcome"], "自动读取");
    control("allow", &fourth["pending"]["id"]).unwrap();
    let shot = wait(true);
    assert_eq!(shot["pending"]["title"], "截取窗口并发送给模型");
    control("deny", &shot["pending"]["id"]).unwrap();
    wait(false);
    send("restricted window");
    let ask = wait(true)["pending"].clone();
    assert_eq!(ask["canAllowTree"], false);
    assert!(control("allowBrowse", &ask["id"]).is_err());
    assert_eq!(save_policy(json!({"ask.exe":"block"}))["enabled"], true);
    assert!(control("allow", &ask["id"]).is_err());
    assert_eq!(wait(false)["enabled"], false);

    global(true);
    send("slow app, empty tree and late dialog");
    for key in ["Home", "PageDown", "Enter"] {
        let pending = wait(true)["pending"].clone();
        assert!(pending["detail"].as_str().unwrap().contains(key));
        control("allow", &pending["id"]).unwrap();
    }
    let state = wait(false);
    assert_eq!(state["recent"][0]["title"], "读取应用列表和窗口标题");
    assert_eq!(state["recent"][1]["outcome"], "失败");
    assert!(
        state["recent"][1]["hint"]
            .as_str()
            .unwrap()
            .contains("出现新窗口")
    );
    assert!(!state.to_string().contains("Confirm"));

    save_policy(json!({"fixture.exe":"ask"}));
    send("single read only");
    for title in ["发送按键", "读取控件和文本"] {
        let pending = wait(true)["pending"].clone();
        assert_eq!(pending["title"], title);
        control("allow", &pending["id"]).unwrap();
    }
    wait(false);

    save_policy(json!({}));
    fs::write(dir.join("normalize"), "").unwrap();
    send("wait for controls and text without replaying actions");
    for title in ["发送按键", "替换控件内容"] {
        let pending = wait(true)["pending"].clone();
        assert_eq!(pending["title"], title);
        control("allow", &pending["id"]).unwrap();
    }
    let state = wait(false);
    assert_eq!(state["recent"][0]["outcome"], "已超时");
    assert_eq!(state["recent"][3]["outcome"], "读回不同");
    assert!(
        state["recent"][3]["hint"]
            .as_str()
            .unwrap()
            .contains("不要重复输入")
    );
    fs::remove_file(dir.join("normalize")).unwrap();
    assert!(!state.to_string().contains("normalized"));
    fs::write(dir.join("dialog-after-read"), "").unwrap();
    send("dialog interrupts a wait");
    let state = wait(false);
    assert_eq!(state["recent"][0]["hint"], super::NEW_WINDOW);

    fs::write(dir.join("minimize-after-read"), "").unwrap();
    send("background read followed by minimization");
    let state = wait(false);
    assert_eq!(state["recent"][0]["hint"], super::OFFSCREEN);
    assert_eq!(state["recent"][1]["outcome"], "自动读取");

    fs::remove_file(dir.join("minimize-after-read")).unwrap();
    send("move the target during click approval");
    let shot = wait(true)["pending"].clone();
    assert_eq!(shot["title"], "截取窗口并发送给模型");
    control("allow", &shot["id"]).unwrap();
    let click = wait(true)["pending"].clone();
    assert_eq!(click["title"], "点击坐标");
    fs::write(dir.join("moved"), "").unwrap();
    control("allow", &click["id"]).unwrap();
    assert_eq!(wait(false)["recent"][0]["hint"], super::WINDOW_CHANGED);

    chat::computer_settings(dir, &json!({"policy":{"autoRead":false,"rules":{}}})).unwrap();
    fs::write(dir.join("flexible-scroll"), "").unwrap();
    send("six small scrolls with separate read approvals");
    control("allow", &wait(true)["pending"]["id"]).unwrap();
    let first = wait(true);
    assert_eq!(first["pending"]["canAllowScroll"], true);
    chat::computer(&json!({"runtimeId":runtime,"action":"allowScroll",
        "id":first["pending"]["id"],"flexible":true}))
    .unwrap();
    let read = wait(true);
    assert_eq!(read["pending"]["canAllowTree"], true);
    assert_eq!(read["scroll"]["remaining"], 5);
    control("allowTree", &read["pending"]["id"]).unwrap();
    let seventh = wait(true);
    assert_eq!(seventh["pending"]["canAllowScroll"], true);
    assert!(seventh["scroll"].is_null());
    assert_eq!(seventh["recent"][0]["outcome"], "自动读取");
    for i in 1..=5 {
        assert_eq!(seventh["recent"][i]["outcome"], "自动滚动");
    }
    control("deny", &seventh["pending"]["id"]).unwrap();
    wait(false);

    fs::remove_file(dir.join("flexible-scroll")).unwrap();
    fs::write(dir.join("short-page"), "").unwrap();
    save_policy(json!({}));
    send("verify scrolling against a short page");
    let state = wait(false);
    assert_eq!(state["recent"][0]["outcome"], "自动读取");
    assert!(!state["recent"].to_string().contains("Private"));

    fs::write(dir.join("form"), "").unwrap();
    let fill = || {
        let pending = wait(true)["pending"].clone();
        assert_eq!(pending["title"], "替换控件内容");
        control("allow", &pending["id"]).unwrap();
    };
    let submit_form = |multi: bool| {
        for edited in [false, true] {
            send("fill, verify and submit exactly once");
            fill();
            if multi {
                fill();
            }
            let state = wait(true);
            let input_index = if multi { 2 } else { 1 };
            assert_eq!(state["recent"][input_index]["outcome"], "读回一致");
            if multi {
                assert_eq!(state["recent"][4]["outcome"], "读回一致");
            }
            assert!(
                state["pending"]["detail"]
                    .as_str()
                    .unwrap()
                    .contains("Submit")
            );
            if edited {
                fs::write(dir.join("edited"), "").unwrap();
            }
            control("allow", &state["pending"]["id"]).unwrap();
            let state = wait(false);
            if edited {
                assert_eq!(state["recent"][0]["hint"], super::controls::CHANGED);
                fs::remove_file(dir.join("edited")).unwrap();
            } else {
                assert_eq!(state["recent"][1]["outcome"], "已发出");
            }
        }
    };
    submit_form(false);
    fs::write(dir.join("normalize"), "").unwrap();
    send("reject premature submit, mismatched field and Enter after relisting");
    fill();
    let state = wait(false);
    assert_eq!(state["recent"][2]["outcome"], "读回不同");
    assert!(!state.to_string().contains("normalized"));

    fs::remove_file(dir.join("normalize")).unwrap();
    fs::write(dir.join("multi"), "").unwrap();
    submit_form(true);
    fs::write(dir.join("reset-name"), "").unwrap();
    send("editing the second field reset the first one");
    fill();
    fill();
    let state = wait(false);
    assert_eq!(state["recent"][1]["outcome"], "读回不同");
    assert!(!state["recent"].to_string().contains("杭州"));

    fs::remove_file(dir.join("multi")).unwrap();
    fs::remove_file(dir.join("reset-name")).unwrap();
    for scenario in ["save-error", "old-notice", "form-dialog"] {
        fs::write(dir.join(scenario), "").unwrap();
        send(scenario);
        fill();
        let pending = wait(true)["pending"].clone();
        assert!(pending["detail"].as_str().unwrap().contains("Submit"));
        control("allow", &pending["id"]).unwrap();
        wait(false);
        fs::remove_file(dir.join(scenario)).unwrap();
    }

    // A persistence error must not leave tools or old approvals usable in memory.
    global(true);
    assert_eq!(other.snapshot(), json!({"enabled":false}));
    let marker = dir.join("computer-use.enabled");
    fs::remove_file(&marker).unwrap();
    fs::create_dir(&marker).unwrap();
    assert_eq!(global(false)["saveFailed"], true);
    assert!(super::permit(dir, true).is_none());
    fs::remove_dir(marker).unwrap();
    assert_eq!(global(false)["saveFailed"], false);

    let report: Vec<Value> =
        serde_json::from_slice(&fs::read(dir.join("report.json")).unwrap()).unwrap();
    let counts: Vec<_> = report
        .iter()
        .map(|v| v["active"].as_u64().unwrap())
        .collect();
    let mut expected = [10; 189];
    expected[0] = 0;
    expected[14] = 0;
    assert_eq!(counts, expected);
    assert_eq!(report[2]["listed"], true);
    for i in [48, 52, 57] {
        assert_eq!(report[i]["restricted"], true);
    }
    assert_eq!(report[58]["stopped"], true);
    assert_eq!(report[62]["y"], 400);
    assert_eq!(report[64]["empty"], true);
    assert_eq!(report[66]["popup"], true);
    assert_eq!(report[67]["refreshed"], true);
    assert_eq!(report[71]["empty"], true);
    assert_eq!(report[71]["waitStatus"], "singleRead");
    for i in [75, 77, 78] {
        assert_eq!(report[i]["waitStatus"], "matched");
    }
    assert_eq!(report[79]["waitStatus"], "timedOut");
    assert_eq!(report[82]["popup"], true);
    assert_eq!(report[83]["background"], true);
    assert_eq!(report[85]["offscreen"], true);
    assert_eq!(report[86]["y"], 400);
    assert_eq!(report[87]["offscreen"], true);
    assert_eq!(report[88]["relist"], true);
    assert_eq!(report[5]["image"], image);
    assert_eq!(report[7]["scrolled"], true);
    assert!(report.iter().all(|r| r["leaked"] == false));
    assert_eq!(report[18]["changed"], true);
    assert_eq!(report[18]["verified"], false);
    assert_eq!(report[19]["verified"], true);
    for (i, y) in [(19, 400), (21, 304), (23, 208), (25, 112)] {
        assert_eq!(report[i]["y"], y);
    }
    assert_eq!(report[28]["unsupported"], true);
    assert_eq!(report[32]["stale"], true);
    assert_eq!(report[15]["reuse"], true);
    assert_eq!(report[11]["denied"], true);
    assert_eq!(report[13]["stopped"], true);
    assert_eq!(report[91]["needsShot"], true);
    assert_eq!(report[93]["moved"], true);
    assert_eq!(report[94]["relist"], true);
    assert_eq!(report[98]["y"], 304);
    assert_eq!(report[104]["y"], 208);
    assert_eq!(report[105]["denied"], true);
    assert_eq!(report[110]["y"], 304);
    assert_eq!(report[111]["scrolled"], true);
    assert_eq!(report[112]["y"], 304);
    assert_eq!(report[112]["scrollObservation"], "controlsUnchanged");
    assert!(
        report
            .iter()
            .enumerate()
            .all(|(i, r)| i == 112 || r["scrollObservation"].is_null())
    );
    assert_eq!(report[119]["waitStatus"], "matched");
    assert_eq!(report[125]["stale"], true);
    assert_eq!(report[130]["needsRead"], true);
    assert_eq!(report[132]["blocked"], true);
    assert_eq!(report[134]["blocked"], true);
    assert_eq!(report[144]["waitStatus"], "matched");
    assert_eq!(report[153]["stale"], true);
    assert_eq!(report[161]["blocked"], true);
    for i in [119, 144] {
        assert_eq!(report[i]["form"], "successHint");
    }
    assert_eq!(report[168]["form"], "errorHint");
    assert_eq!(report[168]["waitStatus"], "interrupted");
    assert_eq!(report[176]["form"], "unknown");
    assert_eq!(report[185]["popup"], true);
    assert_eq!(report[186]["refreshed"], true);
    assert_eq!(report[187]["form"], "unknown");
    for i in [169, 178, 188] {
        assert_eq!(report[i]["duplicate"], true);
    }
    // Every window action, including automatic repeats, must revalidate identity.
    assert_eq!(
        fs::read_to_string(dir.join("commands.txt")).unwrap(),
        concat!(
            "apps\napps\ntree\napps\ntree\napps\nscreenshot\napps\ntree\n",
            "apps\nscroll\napps\nscroll\napps\nscroll\napps\nscroll\n",
            "apps\napps\ntree\napps\ntree\ntype\napps\ntree\n",
            "apps\nscroll\napps\ntree\napps\nscroll\napps\ntree\napps\nscroll\napps\ntree\n",
            "apps\nkey\napps\nscreenshot\napps\nclick\napps\napps\ntree\napps\ntree\n",
            "apps\napps\ntree\napps\nscroll\napps\ntree\napps\nscroll\napps\ntree\napps\nscroll\napps\ntree\n",
            // The interrupted validation is repeated; the tree itself runs only once.
            "apps\napps\napps\ntree\napps\nscroll\napps\nscroll\napps\napps\nscroll\napps\nscroll\napps\n",
            "apps\napps\nkey\napps\ntree\napps\ntree\n",
            "apps\nkey\napps\ntree\napps\ntree\napps\ntree\n",
            "apps\nkey\napps\napps\n",
            "apps\napps\nkey\napps\ntree\n",
            "apps\napps\nkey\napps\ntree\napps\ntree\napps\ntree\napps\ntree\n",
            "apps\ntree\ntype\napps\ntree\napps\ntree\napps\ntree\n",
            "apps\ntree\napps\ntree\napps\ntree\napps\ntree\napps\ntree\n",
            "apps\ntree\napps\ntree\napps\ntree\napps\ntree\n",
            "apps\napps\ntree\napps\n",
            // No screenshot approval, scroll dispatch or stale read after minimization.
            "apps\napps\ntree\napps\n",
            // Only the approved screenshot and window checks, no click after the move.
            "apps\napps\nscreenshot\napps\n",
            "apps\napps\nscroll\napps\ntree\napps\nscroll\napps\nscroll\n",
            "apps\nscroll\napps\nscroll\napps\nscroll\napps\ntree\n",
            "apps\napps\ntree\napps\nscroll\napps\ntree\napps\nscroll\napps\ntree\n",
            "apps\napps\ntree\napps\ntree\ntype\napps\ntree\napps\ntree\npress\napps\ntree\n",
            "apps\napps\ntree\napps\ntree\ntype\napps\ntree\napps\ntree\n",
            "apps\napps\ntree\napps\ntree\ntype\napps\ntree\napps\n",
            "apps\napps\ntree\napps\ntree\ntype\napps\ntree\napps\ntree\ntype\napps\ntree\n",
            "apps\ntree\napps\ntree\npress\napps\ntree\n",
            "apps\napps\ntree\napps\ntree\ntype\napps\ntree\napps\ntree\ntype\napps\ntree\n",
            "apps\ntree\napps\ntree\n",
            "apps\napps\ntree\napps\ntree\ntype\napps\ntree\napps\ntree\ntype\napps\ntree\n",
            "apps\napps\ntree\napps\ntree\ntype\napps\ntree\napps\ntree\npress\napps\ntree\n",
            "apps\napps\ntree\napps\ntree\ntype\napps\ntree\napps\ntree\npress\napps\ntree\napps\n",
            "apps\napps\ntree\napps\ntree\ntype\napps\ntree\napps\ntree\npress\napps\napps\napps\ntree\n"
        )
    );
}
