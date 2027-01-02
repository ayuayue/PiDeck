//! 宿主维护项目记录；清单只能声明集合名，不能选择数据库或执行查询。
use std::collections::HashSet;
use std::path::Path;
use std::time::Duration;

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde_json::{Value, json};

use crate::settings::{allows_records, valid_plugin_key};

const FILE: &str = "plugin-records.sqlite3";
const MAX_ITEMS: usize = 100;
const MAX_REVISION: u64 = (1 << 53) - 1;
const INVALID: &str = "PLUGIN_RECORDS_INVALID";

fn db(state: &Path) -> Result<Connection, String> {
    let conn = Connection::open(state.join(FILE)).map_err(|e| e.to_string())?;
    conn.busy_timeout(Duration::from_millis(100))
        .map_err(|e| e.to_string())?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS records (
        plugin_id TEXT NOT NULL, project_id TEXT NOT NULL, collection TEXT NOT NULL,
        revision INTEGER NOT NULL, items TEXT NOT NULL,
        PRIMARY KEY(plugin_id, project_id, collection)
    );",
    )
    .map_err(|e| e.to_string())?;
    Ok(conn)
}

fn valid_text(text: &str, multiline: bool) -> bool {
    let limit = if multiline { 4096 } else { 80 };
    text.encode_utf16().take(limit + 1).count() <= limit
        && text.chars().all(|c| match c {
            '\n' | '\t' | '\u{2028}' | '\u{2029}' => multiline,
            '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' => false,
            _ => !c.is_control(),
        })
}

// Stored JSON must meet the same contract as incoming writes. Never map corruption to an empty list.
fn validate(items: &Value) -> Result<(), String> {
    let rows = items
        .as_array()
        .filter(|v| v.len() <= MAX_ITEMS)
        .ok_or(INVALID)?;
    let mut ids = HashSet::new();
    for item in rows {
        let id = item["id"].as_str().ok_or(INVALID)?;
        let title = item["title"].as_str().ok_or(INVALID)?;
        let body = item["body"].as_str().ok_or(INVALID)?;
        if item.as_object().is_none_or(|o| o.len() != 3)
            || !valid_plugin_key(id)
            || !ids.insert(id)
            || !valid_text(title, false)
            || title.trim().is_empty()
            || !valid_text(body, true)
        {
            return Err(INVALID.into());
        }
    }
    Ok(())
}

fn load(conn: &Connection, scope: [&str; 3]) -> Result<(u64, Value), String> {
    let row = conn.query_row(
        "SELECT revision,items FROM records WHERE plugin_id=? AND project_id=? AND collection=?",
        scope, |r| Ok((r.get::<_, u64>(0)?, r.get::<_, String>(1)?)),
    ).optional().map_err(|e| e.to_string())?;
    let Some((revision, encoded)) = row else {
        return Ok((0, json!([])));
    };
    if !(1..=MAX_REVISION).contains(&revision) || encoded.len() > 2 * 1024 * 1024 {
        return Err(INVALID.into());
    }
    let items = serde_json::from_str(&encoded).map_err(|_| INVALID)?;
    validate(&items)?;
    Ok((revision, items))
}

pub(crate) fn dispatch(
    state: &Path,
    route: &str,
    payload: &Value,
    project_exists: bool,
) -> Result<Value, String> {
    let fields = match route {
        "get" => 3,
        "save" => 5,
        _ => return Err(INVALID.into()),
    };
    let plugin = payload["pluginId"].as_str().ok_or(INVALID)?;
    let project = payload["projectId"].as_str().ok_or(INVALID)?;
    let collection = payload["collection"].as_str().ok_or(INVALID)?;
    if !project_exists
        || project.is_empty()
        || project.len() > 128
        || payload.as_object().is_none_or(|o| o.len() != fields)
        || !valid_plugin_key(plugin)
        || plugin.starts_with("pideck.")
        || !valid_plugin_key(collection)
    {
        return Err(INVALID.into());
    }
    if !allows_records(state, plugin, collection) {
        return Err("PLUGIN_RECORDS_UNAVAILABLE".into());
    }
    let scope = [plugin, project, collection];
    let mut conn = db(state)?;
    if route == "get" {
        let (revision, items) = load(&conn, scope)?;
        return Ok(json!({"revision":revision,"items":items}));
    }
    let revision = payload["revision"]
        .as_u64()
        .filter(|n| *n < MAX_REVISION)
        .ok_or(INVALID)?;
    let items = &payload["items"];
    validate(items)?;
    let encoded = serde_json::to_string(items).map_err(|e| e.to_string())?;
    // Acquire the write lock before comparing revisions, including on first insert.
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    if load(&tx, scope)?.0 != revision {
        return Err("PLUGIN_RECORDS_CONFLICT".into());
    }
    let next = revision + 1;
    tx.execute(
        "INSERT INTO records(plugin_id,project_id,collection,revision,items) VALUES(?,?,?,?,?)
         ON CONFLICT(plugin_id,project_id,collection) DO UPDATE SET revision=excluded.revision,items=excluded.items",
        params![plugin, project, collection, next, encoded],
    ).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(json!({"revision":next,"items":items}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn corrupted_collection_is_not_treated_as_empty() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE records(plugin_id,project_id,collection,revision,items);
            INSERT INTO records VALUES ('notes','p1','todo',1,'[]');",
        )
        .unwrap();
        let scope = ["notes", "p1", "todo"];
        assert_eq!(load(&conn, scope).unwrap(), (1, json!([])));
        for (revision, encoded) in [(0, "[]"), (-1, "[]"), (1, "["), (1, "[{}]"), (1, "null")] {
            conn.execute(
                "UPDATE records SET revision=?,items=?",
                params![revision, encoded],
            )
            .unwrap();
            assert!(load(&conn, scope).is_err());
        }
    }

    #[test]
    fn record_limits_and_controls() {
        let row = json!({"id":"r1", "title":"😀".repeat(40), "body":"x".repeat(4096)});
        validate(&json!([row])).unwrap();
        assert!(validate(&json!([row, row])).is_err());
        for (field, bad) in [
            ("id", "constructor".into()),
            ("title", " ".into()),
            ("title", "x".repeat(81)),
            ("title", "x\u{2028}".into()),
            ("body", "\u{202e}".into()),
            ("body", "x".repeat(4097)),
            ("extra", "x".into()),
        ] {
            let mut invalid = row.clone();
            invalid[field] = json!(bad);
            assert!(validate(&json!([invalid])).is_err());
        }
        let mut items: Vec<_> = (0..101)
            .map(|n| json!({"id":format!("r{n}"),"title":"a","body":"\n\t"}))
            .collect();
        assert!(validate(&json!(items)).is_err());
        items.pop();
        validate(&json!(items)).unwrap();
    }
}
