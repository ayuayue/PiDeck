//! A receipt confirms dispatch, not the outcome. Compare only notices in
//! authorized reads; submission state stores no field or notification text.
use serde_json::Value;

#[derive(Clone, Copy, Default)]
struct Notices {
    success: bool,
    error: bool,
}

impl Notices {
    fn read(tree: &Value) -> Option<Self> {
        let elements = tree["elements"].as_array()?;
        if elements.is_empty() || tree["truncated"] == true {
            return None;
        }
        let mut seen = Self::default();
        for e in elements {
            if !matches!(
                e["role"].as_str(),
                Some("Text" | "StaticText" | "Status" | "Alert" | "Heading")
            ) {
                continue;
            }
            let Some(label) = e["label"].as_str() else {
                continue;
            };
            match label
                .trim()
                .trim_end_matches(['。', '.', '!', '！'])
                .to_ascii_lowercase()
                .as_str()
            {
                "保存成功"
                | "已保存"
                | "提交成功"
                | "已提交"
                | "saved"
                | "submitted"
                | "saved successfully"
                | "submitted successfully" => seen.success = true,
                "保存失败" | "提交失败" | "保存出错" | "提交出错" | "save failed"
                | "submission failed" | "failed to save" | "failed to submit" => seen.error = true,
                _ => {}
            }
        }
        Some(seen)
    }
}

#[derive(Clone)]
pub(super) struct Submission {
    target: Value,
    before: Option<Notices>,
}

impl Submission {
    pub(super) fn capture(
        target: &Value,
        query: &Value,
        button: &Value,
        tree: &Value,
    ) -> Option<Self> {
        if button["role"] != "Button"
            || !matches!(
                button["label"]
                    .as_str()?
                    .trim()
                    .to_ascii_lowercase()
                    .as_str(),
                "提交" | "提交表单" | "保存" | "保存更改" | "submit" | "save" | "save changes"
            )
        {
            return None;
        }
        let before = if query.get("role").is_none() && query.get("label").is_none() {
            Notices::read(tree)
        } else {
            None
        };
        Some(Self {
            target: target.clone(),
            before,
        })
    }

    pub(super) fn interrupt(&mut self) {
        self.before = None;
    }

    pub(super) fn observe(&self, identity: &Value, query: &Value, tree: &Value) -> &'static str {
        // A title change requires relisting first. Never transfer evidence to a dialog.
        if query.get("role").is_some()
            || query.get("label").is_some()
            || ["window", "pid", "app", "bundle"]
                .iter()
                .any(|k| self.target[*k] != identity[*k])
        {
            return "unknown";
        }
        let (Some(before), Some(now)) = (self.before, Notices::read(tree)) else {
            return "unknown";
        };
        if now.error && !before.error {
            "errorHint"
        } else if !now.error && now.success && !before.success {
            "successHint"
        } else {
            "unknown"
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_fresh_notices_on_the_original_surface_count() {
        let target = json!({"pid":1,"window":2,"title":"Form"});
        let button = json!({"role":"Button","label":"提交"});
        let query = json!({"do":"tree","window":2});
        let initial = json!({"elements":[button]});
        let submitted = Submission::capture(&target, &query, &button, &initial).unwrap();
        let success = json!({"elements":[{"role":"Text","label":"提交成功！"}]});
        let mut next = target.clone();
        next["title"] = json!("Result");
        assert_eq!(submitted.observe(&next, &query, &success), "successHint");
        let existing = Submission::capture(&target, &query, &button, &success).unwrap();
        assert_eq!(existing.observe(&target, &query, &success), "unknown");
        for key in ["pid", "window"] {
            let mut other = target.clone();
            other[key] = json!(9);
            assert_eq!(submitted.observe(&other, &query, &success), "unknown");
        }
        for tree in [
            json!({"elements":[{"role":"TextField","label":"保存成功"}]}),
            json!({"elements":[{"role":"Text","label":"尚未提交成功"}]}),
            json!({"elements":success["elements"],"truncated":true}),
            json!({"elements":[]}),
        ] {
            assert_eq!(submitted.observe(&target, &query, &tree), "unknown");
        }
        let mixed = json!({"elements":[{"role":"Text","label":"Saved"},{"role":"Alert","label":"Save failed."}]});
        assert_eq!(submitted.observe(&target, &query, &mixed), "errorHint");
        assert_eq!(
            submitted.observe(&target, &json!({"role":"Text"}), &success),
            "unknown"
        );
        assert!(
            Submission::capture(
                &target,
                &query,
                &json!({"role":"Button","label":"Next"}),
                &initial
            )
            .is_none()
        );
    }
}
