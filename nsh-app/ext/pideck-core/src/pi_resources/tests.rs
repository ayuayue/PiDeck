use super::*;

fn fixture() -> PathBuf {
    let root = std::env::temp_dir().join(format!("pideck-resources-{}", getrandom::u64().unwrap()));
    fs::create_dir(&root).unwrap();
    root
}

fn request(root: &Path, kind: &str, mut data: Value) -> Result<Value, String> {
    data["kind"] = json!(kind);
    data["version"] = manage(root, &json!({"kind":kind,"action":"list"}))?["version"].clone();
    manage(root, &data)
}

#[test]
fn package_filters_identity_and_source_guards() {
    let root = fixture();
    let path = root.join("settings.json");
    let original = json!({"packages":[{"source":"npm:@scope/demo@1.0.0","extra":true},{"source":"npm:other","skills":[]}]});
    fs::write(&path, original.to_string()).unwrap();
    let toggle = |id: &str, enabled: bool| {
        request(
            &root,
            "extensions",
            json!({"action":"toggle","id":id,"enabled":enabled}),
        )
    };
    let id = "package:npm:@scope/demo@1.0.0";
    let reply = toggle(id, false).unwrap();
    assert_eq!(reply["items"][0]["installed"], false);
    assert_eq!(reply["items"][0]["identity"], "npm:@scope/demo");
    assert_eq!(reply["items"][0]["enabled"], false);
    assert_eq!(reply["items"][1]["enabled"], Value::Null);
    assert!(toggle("package:npm:other", false).is_err());
    toggle(id, true).unwrap();
    assert_eq!(config(&path).unwrap(), original);
    for invalid in [
        "npm:@scope/demo",
        "npm:--global",
        "npm:a/b",
        "npm:../outside",
        "npm:x&y",
        "git:github.com/../foo",
        "git:github.com/org/a@--flag",
        "file:demo",
    ] {
        assert!(
            packages::check_new(&original, invalid).is_err(),
            "{invalid}"
        );
    }
    assert!(packages::check_new(&original, "git:github.com/org/review@main").is_ok());
    let mut settings = crate::settings::SettingsFile::default();
    settings.pi_runtime_mode = "wsl".into();
    let mut payload = json!({"action":"install","source":"npm:demo","version":"stale"});
    assert!(
        packages::change(&root, &payload, &settings)
            .unwrap_err()
            .contains("刷新")
    );
    payload["version"] = json!(revision(&read(&path).unwrap().unwrap()));
    assert!(
        packages::change(&root, &payload, &settings)
            .unwrap_err()
            .contains("本机")
    );
    assert_eq!(config(&path).unwrap(), original);
    fs::remove_dir_all(root).unwrap();
}

#[test]
#[ignore = "requires PIDECK_TEST_PI_CLI pointing to a real Pi cli.js; npm is a local fixture"]
fn real_pi_package_lifecycle() {
    let mut settings = crate::settings::SettingsFile::default();
    settings.pi_runtime_mode = "native".into();
    settings.pi_cli_path = std::env::var("PIDECK_TEST_PI_CLI").unwrap();
    let root = fixture();
    let npm = root.join("npm.cjs");
    fs::write(&npm,r#"
        const fs = require('node:fs'), path = require('node:path');
        const root = process.env.PI_CODING_AGENT_DIR;
        if(path.resolve(root) !== __dirname || process.env.PI_OFFLINE) process.exit(2);
        const dest = path.join(root,'npm','node_modules','pi-fixture');
        const file = path.join(dest,'package.json');
        switch (process.argv[2]) {
          case 'view': console.log(JSON.stringify('1.1.0')); break;
          case 'install':
            fs.mkdirSync(dest,{recursive:true});
            fs.writeFileSync(file,JSON.stringify({name:'pi-fixture',version:fs.existsSync(file)?'1.1.0':'1.0.0'})); break;
          case 'uninstall': fs.rmSync(dest,{recursive:true}); break;
          default: process.exit(3);
        }
    "#).unwrap();
    fs::write(
        root.join("settings.json"),
        json!({"npmCommand":["node",npm]}).to_string(),
    )
    .unwrap();
    let change = |action: &str| {
        let version =
            manage(&root, &json!({"action":"list","kind":"extensions"})).unwrap()["version"]
                .clone();
        packages::change(
            &root,
            &json!({"action":action,"version":version,"source":"npm:pi-fixture"}),
            &settings,
        )
        .unwrap()
    };
    assert!(
        change("install")["items"][0]["detail"]
            .as_str()
            .unwrap()
            .contains("1.0.0")
    );
    request(
        &root,
        "extensions",
        json!({"action":"toggle","id":"package:npm:pi-fixture","enabled":false}),
    )
    .unwrap();
    let after = change("update");
    assert!(
        after["items"][0]["detail"]
            .as_str()
            .unwrap()
            .contains("1.1.0")
    );
    assert_eq!(after["items"][0]["enabled"], false);
    assert_eq!(change("remove")["items"], json!([]));
    assert!(!root.join("npm/node_modules/pi-fixture").exists());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn mcp_summary_and_mutations_preserve_private_fields() {
    let root = fixture();
    let path = root.join("mcp.json");
    let server = json!({"command":"example","args":["--stdio"],"env":{"KEY":"fixture-secret"}});
    let add = json!({"action":"add","id":"test-mcp","content":server.to_string()});
    let reply = request(&root, "mcp", add.clone()).unwrap();
    assert!(!reply.to_string().contains("fixture-secret"));
    assert_eq!(reply["items"][0]["detail"], "stdio");
    assert!(request(&root, "mcp", add).is_err());
    request(
        &root,
        "mcp",
        json!({"action":"toggle","id":"test-mcp","enabled":false}),
    )
    .unwrap();
    let doc = config(&path).unwrap();
    assert_eq!(doc["mcpServers"]["test-mcp"]["env"], server["env"]);
    assert_eq!(doc["mcpServers"]["test-mcp"]["enabled"], false);
    assert!(
        request(
            &root,
            "mcp",
            json!({"action":"edit","id":"test-mcp","content":"{}"})
        )
        .is_err()
    );
    assert_eq!(config(&path).unwrap(), doc);
    request(&root, "mcp", json!({"action":"remove","id":"test-mcp"})).unwrap();
    assert_eq!(config(&path).unwrap()["mcpServers"], json!({}));
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn documents_reject_traversal_overwrites_and_stale_edits() {
    let root = fixture();
    let mut add = json!({"action":"add","id":"../outside","content":"Review $1"});
    assert!(request(&root, "prompts", add.clone()).is_err());
    add["id"] = json!("review");
    request(&root, "prompts", add.clone()).unwrap();
    assert!(request(&root, "prompts", add).is_err());
    let id = "prompts/review.md";
    let reply = request(&root, "prompts", json!({"action":"read","id":id})).unwrap();
    let edit = json!({"action":"edit","id":id,"content":"Updated","revision":reply["revision"]});
    request(&root, "prompts", edit.clone()).unwrap();
    assert!(request(&root, "prompts", edit).is_err());
    assert_eq!(fs::read_to_string(root.join(id)).unwrap(), "Updated");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn skill_and_extension_toggles_preserve_other_settings() {
    let root = fixture();
    let path = root.join("settings.json");
    fs::write(&path,r#"{"theme":"dark","skills":["-skills/review","!old/**"],"packages":[{"source":"npm:test","skills":[]}]}"#).unwrap();
    let reply = request(
        &root,
        "skills",
        json!({"action":"add","id":"review","content":"Review","description":"Review: code"}),
    )
    .unwrap();
    assert_eq!(reply["items"][0]["enabled"], false);
    request(
        &root,
        "skills",
        json!({"action":"toggle","id":"skills/review/SKILL.md","enabled":true}),
    )
    .unwrap();
    fs::create_dir_all(root.join("extensions/sample")).unwrap();
    fs::write(root.join("extensions/sample/index.ts"), "// fixture").unwrap();
    request(
        &root,
        "extensions",
        json!({"action":"toggle","id":"extensions/sample/index.ts","enabled":false}),
    )
    .unwrap();
    request(
        &root,
        "extensions",
        json!({"action":"add","id":"npm:@example/demo"}),
    )
    .unwrap();
    request(
        &root,
        "extensions",
        json!({"action":"remove","id":"package:npm:@example/demo"}),
    )
    .unwrap();
    let doc = config(&path).unwrap();
    assert_eq!(doc["skills"], json!(["!old/**", "+skills/review/SKILL.md"]));
    assert_eq!(doc["extensions"], json!(["-extensions/sample/index.ts"]));
    assert_eq!(doc["packages"], json!([{"source":"npm:test","skills":[]}]));
    assert_eq!(doc["theme"], "dark");
    fs::write(&path, "{").unwrap();
    assert!(request(&root, "extensions", json!({"action":"add","id":"npm:demo"})).is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), "{");
    fs::remove_dir_all(root).unwrap();
}
