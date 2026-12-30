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
