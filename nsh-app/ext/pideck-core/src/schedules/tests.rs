use super::*;
use serde_json::json;

#[test]
fn local_calendar() {
    let once = |date: &str, time: &str| {
        Schedule::Once {
            date: date.into(),
            time: time.into(),
        }
        .next(0)
    };
    let mon = once("2030-01-07", "09:00").unwrap();
    let wed = once("2030-01-09", "09:00").unwrap();
    assert_eq!(
        Schedule::Weekly {
            days: vec![1, 3],
            time: "09:00".into()
        }
        .next(mon)
        .unwrap(),
        wed
    );
    assert!(once("2030-02-30", "00:00").is_err());
    assert!(once("2030-01-01", "24:00").is_err());
    assert!(Schedule::Interval { minutes: 0 }.next(mon).is_err());
}

#[test]
fn persisted_claim_recovery_and_manual_run() {
    let dir = std::env::temp_dir().join(format!("schedule-{}", getrandom::u64().unwrap()));
    let store = Store::open(&dir, &dir).unwrap();
    assert!(Store::open(&dir, &dir).is_err());
    fs::write(
        dir.join("projects.json"),
        json!({"projects":[{"id":"p","locator":{"localPath":dir}}]}).to_string(),
    )
    .unwrap();
    let action = serde_json::from_value(json!({"action":"save","enabled":true,"task":{
        "name":"test","projectId":"p","provider":"demo","modelId":"m","prompt":"hello",
        "schedule":{"kind":"interval","minutes":1}
    }}))
    .unwrap();
    let at = now();
    store
        .update(|tasks| {
            change(&dir, &dir, tasks, action, at)?;
            Ok(true)
        })
        .unwrap();
    store
        .update(|tasks| {
            assert!(claim(tasks, at)?.is_none());
            let (_, spec, path) = claim(tasks, at + 60000)?.unwrap();
            assert_eq!(path, dir.to_str().unwrap());
            assert_eq!(spec.model_id, "m");
            assert!(claim(tasks, at + 60000)?.is_none());
            Ok(true)
        })
        .unwrap();
    drop(store);
    let store = Store::open(&dir, &dir).unwrap();
    store
        .update(|tasks| {
            let id = tasks[0].id.clone();
            assert_eq!(tasks[0].next_at, Some(at + 120000));
            assert!(!tasks[0].history[0].ok);
            change(
                &dir,
                &dir,
                tasks,
                Action::Enable {
                    id: id.clone(),
                    enabled: false,
                },
                at,
            )?;
            assert!(claim(tasks, at + 200000)?.is_none());
            change(&dir, &dir, tasks, Action::Run { id: id.clone() }, at)?;
            assert!(claim(tasks, at)?.is_some());
            assert!(editable(tasks, &id).is_err());
            finish(&mut tasks[0], Ok("done".into()), at)?;
            assert!(tasks[0].history[0].manual);
            assert!(tasks[0].next_at.is_none());
            change(&dir, &dir, tasks, Action::Delete { id }, at)?;
            assert!(tasks.is_empty());
            Ok(true)
        })
        .unwrap();
    drop(store);
    fs::remove_dir_all(dir).unwrap();
}
