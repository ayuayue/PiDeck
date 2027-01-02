use super::*;
use crate::memory::{fixture, manage, prepare};

fn enable(path: &Path) -> Value {
    manage(
        path,
        "configureReview",
        &json!({"enabled":true,"time":"03:15","model":{"provider":"fixture","id":"mock"}}),
    )
    .unwrap()
}
fn send(path: &Path, project: &str, text: &str) {
    prepare(path, project, text)
        .1
        .unwrap()
        .commit("pi", Some("fixture-session"))
        .unwrap();
}

#[test]
fn persisted_schedule_claims_only_once_and_manual_keeps_next_slot() {
    let path = fixture();
    assert!(manage(&path, "runReview", &json!({})).is_err());
    assert!(
        manage(
            &path,
            "configureReview",
            &json!({"enabled":true,"time":"25:10","model":{"provider":"fixture","id":"mock"}})
        )
        .is_err()
    );
    let state = enable(&path);
    let next = state["review"]["nextAt"].as_i64().unwrap();
    let mut conn = db(&path).unwrap();
    assert!(claim(&mut conn, next - 1).unwrap().is_none());
    let late = next + 3 * 86_400_000;
    let job = claim(&mut conn, late).unwrap().unwrap();
    assert_eq!(job.model.id, "mock");
    let future = snapshot(&conn).unwrap()["nextAt"].as_i64().unwrap();
    assert!(future > late);
    drop(conn);
    let mut conn = db(&path).unwrap();
    assert!(claim(&mut conn, late + 1).unwrap().is_none());
    assert!(claim(&mut conn, late + 21 * 60_000).unwrap().is_none());
    assert_eq!(snapshot(&conn).unwrap()["error"], "interrupted");
    assert_eq!(
        manage(&path, "runReview", &json!({})).unwrap()["review"]["running"],
        true
    );
    assert!(manage(&path, "runReview", &json!({})).is_err());
    let job = claim(&mut conn, late + 21 * 60_000).unwrap().unwrap();
    let result = learn(&conn, &job, |_| panic!("empty queue must not launch Pi"));
    finish(&mut conn, &job, result).unwrap();
    assert_eq!(snapshot(&conn).unwrap()["nextAt"], future);
    drop(conn);
    std::fs::remove_dir_all(path).unwrap();
}

#[test]
fn project_isolation_dedup_provenance_and_atomic_retry() {
    let path = fixture();
    assert!(prepare(&path, "a", "use cargo here").1.is_none());
    enable(&path);
    drop(prepare(&path, "a", "aborted turn"));
    send(&path, "a", "暂时记住：周五冻结");
    send(&path, "a", "use cargo here");
    send(&path, "a", "use cargo here");
    send(&path, "b", "use pnpm here");
    manage(
        &path,
        "save",
        &json!({"project":"a","content":"Cargo","pinned":true,"temporary":false}),
    )
    .unwrap();
    let mut conn = db(&path).unwrap();
    assert_eq!(snapshot(&conn).unwrap()["pending"], 2);
    for invalid in [
        "not JSON",
        r#"[{"source":1,"content":"bad"}]"#,
        r#"[{"project":"","content":"bad"}]"#,
    ] {
        request(&conn).unwrap();
        let job = claim(&mut conn, now()).unwrap().unwrap();
        let result = learn(&conn, &job, |_| Ok(invalid.into()));
        assert!(matches!(result, Err("invalid")));
        finish(&mut conn, &job, result).unwrap();
        assert_eq!(snapshot(&conn).unwrap()["pending"], 2);
    }
    request(&conn).unwrap();
    let job = claim(&mut conn, now()).unwrap().unwrap();
    let result = learn(&conn, &job, |prompt| {
        assert!(!prompt.contains("fixture-session"));
        assert_ne!(prompt.contains("cargo"), prompt.contains("pnpm"));
        if prompt.contains("cargo") {
            Ok(r#"[{"source":0,"content":"cargo!"}]"#.into())
        } else {
            Ok(r#"[{"source":0,"content":"pnpm"},{"source":0,"content":"PNPM。"}]"#.into())
        }
    });
    send(&path, "a", "Late input");
    finish(&mut conn, &job, result).unwrap();
    let state = manage(&path, "list", &json!({})).unwrap();
    assert_eq!(state["review"]["pending"], 1);
    assert_eq!(state["review"]["added"], 1);
    let items = state["items"].as_array().unwrap();
    assert_eq!(items.len(), 3);
    assert!(
        items
            .iter()
            .any(|v| v["source"] == "manual" && v["pinned"] == true)
    );
    assert!(
        items
            .iter()
            .any(|v| v["source"] == "review" && v["project"] == "b")
    );
    assert_eq!(
        conn.query_row(
            "SELECT session FROM memories WHERE source='review'",
            [],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "fixture-session"
    );
    drop(conn);
    std::fs::remove_dir_all(path).unwrap();
}

#[test]
fn revocation_invalidates_inflight_inputs_and_results() {
    let path = fixture();
    enable(&path);
    let mut conn = db(&path).unwrap();
    send(&path, "p", "We use Rust");
    let pending = prepare(&path, "p", "We use cargo").1.unwrap();
    request(&conn).unwrap();
    let job = claim(&mut conn, now()).unwrap().unwrap();
    let results = learn(&conn, &job, |_| {
        Ok(r#"[{"source":0,"content":"Rust"}]"#.into())
    });
    manage(&path, "configure", &json!({"enabled":false,"learn":true})).unwrap();
    assert!(manage(&path, "runReview", &json!({})).is_err());
    assert!(claim(&mut conn, now() + 86_400_000).unwrap().is_none());
    manage(&path, "configure", &json!({"enabled":true,"learn":true})).unwrap();
    pending.commit("pi", None).unwrap();
    finish(&mut conn, &job, results).unwrap();
    let state = manage(&path, "list", &json!({})).unwrap();
    assert_eq!(state["review"]["pending"], 1);
    assert_eq!(state["items"], json!([]));
    drop(conn);
    std::fs::remove_dir_all(path).unwrap();
}
