use serde_json::{Value, json};
use std::collections::BTreeMap;

const URL: &str = "https://tokendance.space/portal/api/models/all";
const INPUT: &str = "openai:chat-completions:input_tokens";

pub(super) fn discounts() -> Result<Value, String> {
    let body = super::request(URL, None, None)?;
    let models = body["models"].as_array().ok_or("TokenDance 报价格式异常")?;
    Ok(parse(models))
}

fn rates(items: &Value) -> BTreeMap<&str, f64> {
    items
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| {
            let id = item["id"].as_str()?.trim();
            let raw = &item["plans"][0]["rate"];
            let rate = raw.as_f64().or_else(|| raw.as_str()?.trim().parse().ok())?;
            (!id.is_empty() && rate.is_finite() && rate > 0.0).then_some((id, rate))
        })
        .collect()
}

fn parse(models: &[Value]) -> Value {
    let mut result = json!({});
    for model in models {
        let Some(id) = model["slug"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let pricing = &model["pricing"];
        let current = rates(&pricing["items"]);
        let reference = rates(&pricing["reference"]);
        // 同项首档比较，优先输入价；没有可比输入价时按计费项 ID 稳定选择。
        let ratio = |key: &str| Some(*current.get(key)? / *reference.get(key)?);
        let Some(value) = ratio(INPUT).or_else(|| current.keys().find_map(|key| ratio(key))) else {
            continue;
        };
        let per_mille = (value * 1000.0).round();
        if (1.0..999.0).contains(&per_mille) {
            result[id] = json!((1000.0 - per_mille) / 10.0);
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(id: &str, rate: Value) -> Value {
        json!({"id":id,"plans":[{"rate":rate},{"rate":100}]})
    }

    #[test]
    fn compare_matching_first_tiers_and_prefer_input() {
        let models = [
            json!({"slug":"td/a","pricing":{
                "items":[item("cache",json!(0)),item("audio",json!(1)),item(INPUT,json!("0.8"))],
                "reference":[item(INPUT,json!(1)),item("audio",json!(5)),item("cache",json!(2))]}}),
            json!({"slug":"b","pricing":{"items":[item("out",json!(1))],"reference":[item("out",json!(3))]}}),
        ];
        assert_eq!(parse(&models), json!({"td/a":20.0,"b":66.7}));
    }

    #[test]
    fn ignore_unsupported_or_undiscounted_prices() {
        let mut models = vec![
            Value::Null,
            json!({"slug":"missing"}),
            json!({"slug":"mismatch","pricing":{"items":[item("in",json!(1))],"reference":[item("out",json!(2))]}}),
        ];
        for n in [
            json!("NaN"),
            Value::Null,
            json!(-1),
            json!(0),
            json!(1),
            json!(2),
            json!(0.9999),
        ] {
            models.push(json!({"slug":"x","pricing":{"items":[item(INPUT,n)],"reference":[item(INPUT,json!(1))]}}));
        }
        assert_eq!(parse(&models), json!({}));
    }
}
