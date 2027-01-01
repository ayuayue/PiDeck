//! NSH 专用会话工具。只经 pi RPC 接收快照和对话框，不直接修改会话文件。
use serde_json::{Value, json};
use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::{Path, PathBuf};

pub const KEY: &str = "nsh.todo.v1";

// 独立目录让运行中的旧进程保留其版本；哈希只作缓存键。
pub fn materialize(state: &Path) -> std::io::Result<PathBuf> {
    extension(state, "tasks", include_str!("../tasks.mjs"))
}

pub fn extension(state: &Path, name: &str, source: &str) -> std::io::Result<PathBuf> {
    let entry = format!("nsh-{name}.js");
    let mut hasher = DefaultHasher::new();
    source.hash(&mut hasher);
    let base = state.join("built-in-extensions");
    let dir = base.join(format!("{name}-{:016x}", hasher.finish()));
    if !dir.exists() {
        let staging = dir.with_extension(format!(
            "{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        fs::create_dir_all(base)?;
        fs::create_dir(&staging)?;
        let result = (|| {
            fs::write(staging.join(&entry), source)?;
            fs::rename(&staging, &dir)
        })();
        if result.is_err() {
            let _ = fs::remove_dir_all(staging);
            if !dir.is_dir() {
                result?;
            }
        }
    }
    if fs::read(dir.join(&entry))? != source.as_bytes() {
        return Err(std::io::Error::other("会话工具内容与安装包不符"));
    }
    std::path::absolute(dir.join(entry))
}

fn id(n: u64) -> Option<String> {
    (1..=9_007_199_254_740_991)
        .contains(&n)
        .then(|| n.to_string())
}

fn row(id: String, text: &str, status: &str) -> Option<Value> {
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    let status = match status {
        "pending" | "completed" => status,
        "in_progress" => "running",
        _ => return None,
    };
    Some(json!({"id":id, "text":text, "status":status}))
}

fn plan(data: &Value) -> Option<Vec<Value>> {
    id(data["id"].as_u64()?)?;
    let items = data["todos"].as_array()?;
    if items.is_empty() {
        return None;
    }
    items
        .iter()
        .map(|item| {
            row(
                id(item["id"].as_u64()?)?,
                item["text"].as_str()?,
                item["status"].as_str()?,
            )
        })
        .collect()
}

/// 对齐 decodeTodoState：只读最后一份 v3，坏项不能拼成部分计划。
pub fn legacy(data: &Value) -> Option<Vec<Value>> {
    if data["version"] != 3 {
        return None;
    }
    if data["previousPlan"].is_object() {
        plan(&data["previousPlan"])?;
    }
    if !data["activePlan"].is_object() {
        return Some(Vec::new());
    }
    plan(&data["activePlan"])
}

pub fn rows(items: &Value) -> Option<Vec<Value>> {
    let items = items.as_array()?;
    if items.len() > 64 {
        return None;
    }
    let mut ids = std::collections::HashSet::new();
    items
        .iter()
        .map(|item| {
            let n = item["id"].as_u64()?;
            let text = item["text"].as_str()?.trim();
            let status = item["status"].as_str()?;
            if !ids.insert(n)
                || text.is_empty()
                || text.chars().count() > 500
                || !matches!(status, "pending" | "running" | "completed")
            {
                return None;
            }
            Some(json!({"id":id(n)?, "text":text, "status":status}))
        })
        .collect()
}

fn valid_text(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|s| !s.trim().is_empty() && s.chars().count() <= 500)
}

pub fn dialog(msg: &Value) -> Option<Value> {
    let mut request: Value = serde_json::from_str(msg["placeholder"].as_str()?).ok()?;
    let id = msg["id"].as_str()?;
    if id.is_empty() || request["call"].as_str()?.is_empty() {
        return None;
    }
    match request["kind"].as_str()? {
        "plan" => {
            let steps = request["steps"].as_array()?;
            if !valid_text(&request["title"])
                || !(1..=32).contains(&steps.len())
                || !steps.iter().all(valid_text)
            {
                return None;
            }
        }
        "ask" => {
            let questions = request["questions"].as_array()?;
            if !(1..=6).contains(&questions.len()) {
                return None;
            }
            for q in questions {
                let options = q["options"].as_array()?;
                if !valid_text(&q["question"])
                    || !q["multiple"].is_boolean()
                    || options.len() > 8
                    || !options.iter().all(valid_text)
                {
                    return None;
                }
            }
        }
        _ => return None,
    }
    request["id"] = json!(id);
    Some(request)
}

pub fn response(request: &Value, body: &Value) -> Result<Value, String> {
    if request["id"] != body["id"] {
        return Err("提问已过期".into());
    }
    let mut reply = json!({"type":"extension_ui_response", "id":request["id"]});
    let answer = &body["answer"];
    if answer.is_null() {
        reply["cancelled"] = json!(true);
    } else {
        let valid = match request["kind"].as_str() {
            Some("plan") => answer == true,
            Some("ask") => request["questions"]
                .as_array()
                .zip(answer.as_array())
                .is_some_and(|(questions, answers)| {
                    questions.len() == answers.len()
                        && questions.iter().zip(answers).all(|(q, a)| {
                            a.as_array().is_some_and(|values| {
                                let limit = if q["multiple"] == true { 9 } else { 1 };
                                (1..=limit).contains(&values.len()) && values.iter().all(valid_text)
                            })
                        })
                }),
            _ => false,
        };
        if !valid {
            return Err("请完整回答，每项不超过 500 字".into());
        }
        reply["value"] = json!(answer.to_string());
    }
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_tasks_do_not_load_foreign_files() {
        let state = std::env::temp_dir().join(format!("nsh-tasks-test-{}", std::process::id()));
        let path = materialize(&state).unwrap();
        assert_eq!(path.file_name().unwrap(), "nsh-tasks.js");
        assert_eq!(materialize(&state).unwrap(), path);
        fs::write(&path, "unexpected").unwrap();
        assert!(materialize(&state).is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "unexpected");
        fs::remove_dir_all(state).unwrap();
    }

    #[test]
    fn only_explicit_approval_and_complete_answers_can_resume() {
        let plan = json!({"id":"p", "kind":"plan"});
        assert!(response(&plan, &json!({"id":"old", "answer":true})).is_err());
        assert!(response(&plan, &json!({"id":"p", "answer":"true"})).is_err());
        assert_eq!(
            response(&plan, &json!({"id":"p", "answer":true})).unwrap()["value"],
            "true"
        );
        assert_eq!(
            response(&plan, &json!({"id":"p", "answer":null})).unwrap()["cancelled"],
            true
        );
        let ask =
            json!({"id":"q", "kind":"ask", "questions":[{"multiple":false},{"multiple":true}]});
        for answer in [json!([]), json!([["a", "b"], ["c"]]), json!([[" "], ["b"]])] {
            assert!(response(&ask, &json!({"id":"q", "answer":answer})).is_err());
        }
        let answer = json!([["a"], ["b", "c"]]);
        assert_eq!(
            response(&ask, &json!({"id":"q", "answer":answer})).unwrap()["value"],
            answer.to_string()
        );
    }
}
