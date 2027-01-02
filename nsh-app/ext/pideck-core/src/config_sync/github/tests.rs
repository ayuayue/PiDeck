use super::*;
use crate::config_sync::{Request, execute};
use std::fs;

fn reply(status: u16, value: Value) -> Result<Reply, String> {
    Ok(Reply {
        status,
        body: serde_json::to_vec(&value).unwrap(),
    })
}

fn gist(content: &str) -> Value {
    json!({"description": DESCRIPTION, "public": false, "id": "abc", "history": [{"version": "123"}],
           "files": {(FILE): {"content": content, "truncated": false}}})
}

#[test]
fn token_only_upload_and_pull_round_trip_without_network() {
    let from = tempfile::tempdir().unwrap();
    let to = tempfile::tempdir().unwrap();
    let source = from.path();
    let target = to.path();
    fs::write(
        source.join("auth.json"),
        json!({"test":{"type":"api_key","key":"mock-key"}}).to_string(),
    )
    .unwrap();
    let mut req: Request = serde_json::from_value(json!({"action":"push", "providers":true,"auth":true,"preferences":false,"token":"test-gist-owner","password":""})).unwrap();
    let mut remote: Option<Value> = None;
    let mut writes = Vec::new();
    let mut send = |method: &str, url: &str, body: Option<&[u8]>| {
        if url == format!("{API}?per_page=100&page=1") {
            assert_eq!(method, "GET");
            return reply(200, json!(remote.iter().collect::<Vec<_>>()));
        }
        if method == "GET" {
            assert_eq!(url, format!("{API}/abc"));
            return reply(200, remote.clone().unwrap());
        }
        let payload: Value = serde_json::from_slice(body.unwrap()).unwrap();
        let creating = remote.is_none();
        if creating {
            assert_eq!((method, url), ("POST", API));
            assert_eq!(payload["public"], false);
            assert_eq!(payload["description"], DESCRIPTION);
        } else {
            assert_eq!(method, "PATCH");
            assert_eq!(url, format!("{API}/abc"));
            assert_eq!(payload.as_object().unwrap().len(), 1);
        }
        assert!(!payload.to_string().contains("mock-key"));
        assert!(!payload.to_string().contains("test-gist-owner"));
        let item = gist(payload["files"][FILE]["content"].as_str().unwrap());
        writes.push(method.to_owned());
        remote = Some(item.clone());
        reply(if creating { 201 } else { 200 }, item)
    };
    for existed in [false, true] {
        req.revision = None;
        let preview = execute(source, source, &req, &mut send).unwrap();
        assert_eq!(preview["remoteExists"], existed);
        req.revision = Some(preview["revision"].as_str().unwrap().to_owned());
        execute(source, source, &req, &mut send).unwrap();
    }
    req.revision = None;
    req.action = crate::config_sync::Action::Pull;
    req.token = String::from("test-new-token");
    assert!(
        execute(target, target, &req, &mut send)
            .unwrap_err()
            .contains("无法解密")
    );
    req.password = String::from("test-gist-owner");
    let preview = execute(target, target, &req, &mut send).unwrap();
    assert!(!target.join("auth.json").exists());
    req.revision = Some(preview["revision"].as_str().unwrap().to_owned());
    execute(target, target, &req, &mut send).unwrap();
    assert!(
        fs::read_to_string(target.join("auth.json"))
            .unwrap()
            .contains("mock-key")
    );
    assert_eq!(writes, ["POST", "PATCH"]);
}

#[test]
fn discovery_pages_and_refuses_ambiguous_or_public_targets() {
    let item = gist("encrypted");
    let id = discover(&mut |_, url, _| {
        if url.ends_with("page=1") {
            reply(200, json!(vec![json!({"description":"other"}); PAGE_SIZE]))
        } else {
            assert!(url.ends_with("page=2"));
            reply(200, json!([item]))
        }
    })
    .unwrap();
    assert_eq!(id.as_deref(), Some("abc"));
    assert!(
        discover(&mut |_, _, _| reply(200, json!([item, item])))
            .unwrap_err()
            .contains("多个")
    );
    let mut public = item;
    public["public"] = json!(true);
    assert!(discover(&mut |_, _, _| reply(200, json!([public]))).is_err());
}

#[test]
fn no_write_if_gist_appears_changes_or_is_truncated() {
    let mut item = gist("before");
    let previous = detail(&mut |_, _, _| reply(200, item.clone()), "abc").unwrap();
    assert!(
        write(
            &mut |method, _, _| {
                assert_eq!(method, "GET");
                reply(200, json!([item]))
            },
            None,
            b"mock"
        )
        .is_err()
    );
    item["history"][0]["version"] = json!("456");
    assert!(
        write(
            &mut |method, _, _| {
                assert_eq!(method, "GET");
                reply(200, item.clone())
            },
            Some(&previous),
            b"mock"
        )
        .is_err()
    );
    item["files"][FILE]["truncated"] = json!(true);
    assert!(detail(&mut |_, _, _| reply(200, item.clone()), "abc").is_err());
}

#[test]
fn permission_errors_are_actionable_without_exposing_response() {
    for (status, hint) in [(401, "Token"), (403, "gist"), (409, "重新预览")] {
        let error = discover(&mut |_, _, _| reply(status, json!({"message":"private details"})))
            .unwrap_err();
        assert!(error.contains(hint) && !error.contains("private details"));
    }
}
