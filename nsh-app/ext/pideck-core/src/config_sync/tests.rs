use super::*;
use std::fs;

fn request(action: &str, path: &Path) -> Value {
    json!({"action":action,"providers":true,"auth":true,"preferences":true,"path":path,"password":"demo-passphrase"})
}

fn put(dir: &Path, name: &str, data: Value) {
    fs::write(dir.join(name), data.to_string()).unwrap();
}
fn get(dir: &Path, name: &str) -> Value {
    serde_json::from_slice(&fs::read(dir.join(name)).unwrap()).unwrap()
}

#[test]
fn encrypted_round_trip_previews_only_names_and_applies_selected_changes() {
    let from = tempfile::tempdir().unwrap();
    let to = tempfile::tempdir().unwrap();
    let (a, b) = (from.path(), to.path());
    let file = a.join("data.json");
    put(
        a,
        "models.json",
        json!({"providers":{"demo":{"models":[{"id":"test"}],"apiKey":"fixture-inline"},"child":{"models":[]},"tokendance":{"apiKey":"never-sync"}},"pideckGroups":{"child":{"name":"Child","parentId":"demo","disabled":true}},"other":"never-sync"}),
    );
    put(
        a,
        "auth.json",
        json!({"demo":{"type":"api_key","key":"fixture-key"},"login":{"type":"oauth","access":"fixture-oauth","refresh":"test-refresh","expires":1},"tokendance":{"type":"api_key","key":"never-sync"}}),
    );
    put(
        a,
        settings::SETTINGS_FILE,
        json!({"theme":"dark","language":"en","customPiSessionDir":"never-sync"}),
    );
    let summary = dispatch(a, a, request("export", &file)).unwrap();
    assert_eq!(summary["providers"], 2);
    assert_eq!(summary["auth"], 2);
    let ciphertext = fs::read_to_string(&file).unwrap();
    assert!(!ciphertext.contains("fixture-") && !ciphertext.contains("demo-passphrase"));
    let data = format::decode(ciphertext.as_bytes(), "demo-passphrase", false).unwrap();
    assert!(!json!(data).to_string().contains("never-sync"));
    put(
        b,
        "auth.json",
        json!({"login":{"type":"api_key","key":"previous"},"unrelated":{"type":"api_key","key":"untouched"}}),
    );
    put(
        b,
        settings::SETTINGS_FILE,
        json!({"language":"zh-CN","unrelated":true}),
    );
    let mut req = request("import", &file);
    let preview = dispatch(b, b, req.clone()).unwrap();
    assert!(!preview.to_string().contains("fixture-"));
    assert_eq!(preview["added"].as_array().unwrap().len(), 2);
    assert_eq!(preview["conflicts"].as_array().unwrap().len(), 2);
    assert!(!b.join("models.json").exists());
    req["revision"] = preview["revision"].clone();
    dispatch(b, b, req.clone()).unwrap();
    assert_eq!(get(b, "auth.json")["login"]["key"], "previous");
    assert_eq!(get(b, "auth.json")["demo"]["key"], "fixture-key");
    assert_eq!(
        get(b, "models.json")["pideckGroups"]["child"]["disabled"],
        true
    );
    assert_eq!(get(b, settings::SETTINGS_FILE)["language"], "zh-CN");
    req["overwrite"] = json!(true);
    assert!(dispatch(b, b, req.clone()).unwrap_err().contains("预览"));
    req["revision"] = Value::Null;
    req["revision"] = dispatch(b, b, req.clone()).unwrap()["revision"].clone();
    dispatch(b, b, req).unwrap();
    let auth = get(b, "auth.json");
    assert_eq!(auth["login"]["access"], "fixture-oauth");
    assert_eq!(auth["unrelated"]["key"], "untouched");
    let prefs = get(b, settings::SETTINGS_FILE);
    assert_eq!(prefs["theme"], "dark");
    assert_eq!(prefs["language"], "en");
    assert_eq!(prefs["unrelated"], true);
}

#[test]
fn plaintext_only_allows_preferences_and_never_overwrites_an_export() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    let file = d.join("prefs.json");
    let mut req = request("export", &file);
    req["password"] = json!("");
    assert!(dispatch(d, d, req.clone()).is_err());
    req["auth"] = json!(false);
    req["providers"] = json!(false);
    put(d, "auth.json", json!("broken"));
    dispatch(d, d, req.clone()).unwrap();
    assert!(dispatch(d, d, req).unwrap_err().contains("存在"));
    let bytes = fs::read(file).unwrap();
    assert!(
        format::decode(&bytes, "", false)
            .unwrap()
            .preferences
            .is_some()
    );
    assert!(format::decode(&bytes, "", true).is_err());
    let mut invalid: Value = serde_json::from_slice(&bytes).unwrap();
    invalid["preferences"]["acpTools"] = json!([]);
    assert!(format::decode(invalid.to_string().as_bytes(), "", false).is_err());
}

#[test]
fn reject_wrong_password_and_tampering() {
    let mut snapshot = Snapshot::default();
    snapshot
        .auth
        .insert("demo".into(), json!({"type":"api_key","key":"fake"}));
    let encrypted = format::encode(&snapshot, "fixture-password").unwrap();
    assert!(format::decode(&encrypted, "incorrect", false).is_err());
    let mut tampered: Value = serde_json::from_slice(&encrypted).unwrap();
    tampered["nonce"][0] = json!(tampered["nonce"][0].as_u64().unwrap() ^ 1);
    assert!(format::decode(tampered.to_string().as_bytes(), "fixture-password", false).is_err());
}

#[test]
fn scope_and_command_guards_run_before_transport_or_writes() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    for action in ["push", "pull"] {
        assert!(
            dispatch(d, d, request(action, d))
                .unwrap_err()
                .contains("GitHub 仅")
        );
    }
    put(
        d,
        "models.json",
        json!({"providers":{"test":{"headers":{"custom":"!placeholder"}}}}),
    );
    let target = d.join("never.json");
    assert!(
        dispatch(d, d, request("export", &target))
            .unwrap_err()
            .contains("命令")
    );
    assert!(!target.exists());
}

#[test]
fn upload_confirmation_tracks_token_gist_version_and_local_values() {
    let mut req: Request = serde_json::from_value(request("push", Path::new(""))).unwrap();
    req.token = String::from("fixture-one");
    req.preferences = false;
    let mut snapshot = Snapshot::default();
    let remote = Some(("abc", "v1"));
    let present = revision(&req, remote, &snapshot, None).unwrap();
    for changed in [None, Some(("abc", "v2")), Some(("def", "v1"))] {
        assert_ne!(present, revision(&req, changed, &snapshot, None).unwrap());
    }
    req.token = String::from("fixture-two");
    assert_ne!(present, revision(&req, remote, &snapshot, None).unwrap());
    snapshot.auth.insert(
        "demo".into(),
        json!({"type":"api_key","env":{"REGION":"fixture"}}),
    );
    snapshot.validate().unwrap();
    let updated = revision(&req, remote, &snapshot, None).unwrap();
    snapshot.auth.clear();
    assert_ne!(updated, revision(&req, remote, &snapshot, None).unwrap());
}

#[test]
fn partial_import_does_not_silently_pair_local_auth_with_a_new_endpoint() {
    let mut local = Snapshot::default();
    local
        .auth
        .insert("existing".into(), json!({"type":"api_key","key":"fixture"}));
    let mut incoming = Snapshot::default();
    incoming.providers.insert(
        "existing".into(),
        json!({"baseUrl":"https://example.invalid"}),
    );
    let mut preview = Preview::default();
    assert!(
        merge(&mut local, incoming, &mut preview, false)
            .unwrap()
            .is_empty()
    );
    assert_eq!(preview.conflicts.len(), 1);
    assert!(local.providers.is_empty());
}

#[test]
fn changing_auth_during_apply_rolls_back_an_earlier_models_write() {
    let dir = tempfile::tempdir().unwrap();
    let d = dir.path();
    let req: Request = serde_json::from_value(request("import", d)).unwrap();
    let files = local::Files::load(d, d, &req, true).unwrap();
    let mut data = files.snapshot().unwrap();
    data.providers.insert("demo".into(), json!({"models":[]}));
    data.auth
        .insert("demo".into(), json!({"type":"api_key","key":"demo-key"}));
    put(d, "auth.json", json!({"concurrent":true}));
    assert!(files.apply(&data).is_err());
    assert!(!d.join("models.json").exists());
    assert_eq!(get(d, "auth.json"), json!({"concurrent":true}));
}
