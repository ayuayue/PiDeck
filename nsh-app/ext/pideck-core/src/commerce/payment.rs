//! 充值和打赏共用短期票据。支付链接只用于本地制码和用户主动打开，不交给 UI。
use base64::prelude::*;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::{ErrorKind, Write},
    path::Path,
    sync::{LazyLock, Mutex, MutexGuard},
    time::{SystemTime, UNIX_EPOCH},
};
use url::Url;

const SESSIONS: &str = "https://tokendance.space/portal/api/v1/payment/sessions";
const ACCESS: &str = "https://pideck-pay.caoayu.top/access";
const BAD_RESPONSE: &str = "支付服务返回的数据无效";
const CHANGED: &str = "充值账户已变更，请重新核对";
const EXPIRED: &str = "支付已结束或过期，请重新发起";

#[derive(Clone)]
enum Order {
    TopUp {
        account: String,
        amount: u64,
        url: String,
    },
    Watcha {
        user: String,
        baseline: u64,
    },
}

#[derive(Clone)]
struct Ticket {
    order: Order,
    open: Option<String>,
    expires: u64,
    status: &'static str,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn tickets() -> Result<MutexGuard<'static, HashMap<String, Ticket>>, String> {
    static STORE: LazyLock<Mutex<HashMap<String, Ticket>>> = LazyLock::new(Mutex::default);
    let mut store = STORE.lock().map_err(|_| "支付票据不可用")?;
    let time = now();
    store.retain(|_, ticket| ticket.expires > time);
    Ok(store)
}

// 进程内绑定完整 Key，避免同尾号换号；不保留 Key，也不给 UI 跨启动稳定的指纹。
fn binding(key: &str) -> Result<String, String> {
    static SALT: LazyLock<Result<String, String>> = LazyLock::new(super::nonce);
    let salt = SALT.as_ref().map_err(|_| "无法核对充值账户")?;
    let hash = Sha256::new()
        .chain_update(salt)
        .chain_update(key)
        .finalize();
    Ok(BASE64_URL_SAFE_NO_PAD.encode(hash))
}

fn mask(key: &str) -> String {
    let len = key.chars().count();
    if len <= 8 {
        return "••••".into();
    }
    format!("••••{}", key.chars().skip(len - 4).collect::<String>())
}

fn watcha_id(state_dir: &Path) -> Result<String, String> {
    const ERROR: &str = "无法读取或创建本机打赏标识";
    fs::create_dir_all(state_dir).map_err(|_| ERROR)?;
    let path = state_dir.join("watcha-id");
    let id = super::nonce()?;
    match fs::File::create_new(&path) {
        Ok(mut file) => {
            file.write_all(id.as_bytes()).map_err(|_| ERROR)?;
            Ok(id)
        }
        Err(e) if e.kind() == ErrorKind::AlreadyExists => {
            let saved = fs::read_to_string(path).map_err(|_| ERROR)?;
            if saved.len() != 43 || BASE64_URL_SAFE_NO_PAD.decode(&saved).is_err() {
                return Err(ERROR.into());
            }
            Ok(saved)
        }
        Err(_) => Err(ERROR.into()),
    }
}

fn clean(url: &str) -> bool {
    !url.is_empty()
        && url.len() <= 4096
        && !url
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '\\' | '"' | '<' | '>'))
}

fn can_open(raw: &str, watcha: bool) -> bool {
    let Some((scheme, rest)) = raw.split_once("://") else {
        return false;
    };
    if !clean(raw) || rest.is_empty() || rest.starts_with('/') {
        return false;
    }
    let Ok(url) = Url::parse(raw) else {
        return false;
    };
    if !scheme.eq_ignore_ascii_case(url.scheme())
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return false;
    }
    match url.scheme() {
        "alipays" => url.host_str().is_some(),
        "https" if watcha => matches!(url.host_str(), Some("pay.watcha.cn" | "qr.alipay.com")),
        _ => false,
    }
}

// 校验原始路径（不先归一化 .. 或转义），只接受创建端点下与本次 id 相同的单段路径。
fn status_id(url: &str) -> Result<&str, String> {
    let path = url.split('?').next().unwrap_or_default();
    path.strip_prefix(SESSIONS)
        .and_then(|s| s.strip_prefix('/'))
        .filter(|id| {
            clean(url)
                && !url.contains('#')
                && !id.is_empty()
                && id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
        })
        .ok_or_else(|| BAD_RESPONSE.into())
}

fn amount(value: &Value) -> Result<u64, String> {
    value
        .as_u64()
        .filter(|n| (1..=100_000).contains(n))
        .ok_or_else(|| "充值金额必须为 1–100000 的整数元".into())
}

fn session(body: &Value, expected: u64, id: Option<&str>) -> Result<&'static str, String> {
    let s = &body["session"];
    let actual = status_id(s["status_url"].as_str().ok_or(BAD_RESPONSE)?)?;
    if s["id"] != actual
        || id.is_some_and(|id| id != actual)
        || s["amount"] != expected
        || !s["payment_url"].as_str().is_some_and(clean)
    {
        return Err(BAD_RESPONSE.into());
    }
    Ok(match s["status"].as_str() {
        Some("paid") => "paid",
        Some("failed") => "failed",
        Some("closed") => "closed",
        Some("refunded") => "refunded",
        Some("expired") => "expired",
        _ if s["expired_at"]
            .as_u64()
            .is_some_and(|t| t > 0 && t <= now()) =>
        {
            "expired"
        }
        _ => "pending",
    })
}

fn issue(
    order: Order,
    code: &str,
    open: Option<&str>,
    expires: u64,
    status: &'static str,
) -> Result<Value, String> {
    let watcha = matches!(order, Order::Watcha { .. });
    let open = open
        .filter(|url| status == "pending" && can_open(url, watcha))
        .map(str::to_owned);
    if watcha && open.is_none() {
        return Err(BAD_RESPONSE.into());
    }
    let id = super::nonce()?;
    let qr = super::qr(code).map_err(|_| "无法生成支付二维码")?;
    let result = json!({"ticket":id, "qr":qr, "canOpen":open.is_some(), "status":status, "expiresAt":expires});
    tickets()?.insert(
        id,
        Ticket {
            order,
            open,
            expires,
            status,
        },
    );
    Ok(result)
}

pub(super) fn handle(
    action: &str,
    input: &Value,
    agent_dir: &Path,
    state_dir: &Path,
) -> Result<Value, String> {
    run(
        action,
        input,
        state_dir,
        || super::provider::api_key(agent_dir),
        super::request,
        super::open,
    )
}

fn run(
    action: &str,
    input: &Value,
    state_dir: &Path,
    key: impl Fn() -> Result<String, String>,
    request: impl Fn(&str, Option<&str>, Option<&Value>) -> Result<Value, String>,
    open: impl Fn(&str) -> Result<(), String>,
) -> Result<Value, String> {
    let checked_key = |account: &str| -> Result<String, String> {
        let key = key()?;
        if binding(&key)? != account {
            return Err(CHANGED.into());
        }
        Ok(key)
    };
    let watcha = |user: &str| -> Result<(Value, u64), String> {
        let body = request(ACCESS, None, Some(&json!({"user_id":user})))
            .map_err(|_| "无法查询爱猹收，请稍后重试")?;
        match body["access"].as_str() {
            Some("granted" | "purchase_required") => (),
            Some("unavailable") => return Err("爱猹收暂不可用".into()),
            _ => return Err(BAD_RESPONSE.into()),
        }
        let count = body["remaining"].as_u64().ok_or(BAD_RESPONSE)?;
        Ok((body, count))
    };
    match action {
        "account" => {
            let key = key()?;
            Ok(json!({"mask":mask(&key), "account":binding(&key)?}))
        }
        "create" => {
            let amount = amount(&input["amount"])?;
            let account = input["account"].as_str().ok_or(CHANGED)?;
            let key = checked_key(account)?;
            let body = request(SESSIONS, Some(&key), Some(&json!({"amount":amount})))
                .map_err(|_| "创建充值订单失败，请检查账户和网络")?;
            let status = session(&body, amount, None)?;
            let s = &body["session"];
            let expires = s["expired_at"]
                .as_u64()
                .filter(|&t| t > 0)
                .unwrap_or(u64::MAX)
                .min(now() + 1800);
            let order = Order::TopUp {
                account: account.into(),
                amount,
                url: s["status_url"].as_str().ok_or(BAD_RESPONSE)?.into(),
            };
            issue(
                order,
                s["payment_url"].as_str().ok_or(BAD_RESPONSE)?,
                s["alipay_url"].as_str(),
                expires,
                status,
            )
        }
        "watcha" => {
            let user = watcha_id(state_dir)?;
            let (body, baseline) = watcha(&user)?;
            let url = body["purchaseUrl"].as_str().ok_or(BAD_RESPONSE)?;
            issue(
                Order::Watcha { user, baseline },
                url,
                Some(url),
                now() + 1200,
                "pending",
            )
        }
        "close" | "status" | "open" => {
            let id = input["ticket"].as_str().ok_or(EXPIRED)?;
            if action == "close" {
                tickets()?.remove(id);
                return Ok(json!({}));
            }
            let ticket = tickets()?.get(id).cloned();
            let Some(ticket) = ticket else {
                return if action == "status" {
                    Ok(json!({"status":"expired"}))
                } else {
                    Err(EXPIRED.into())
                };
            };
            if action == "open" {
                if ticket.status != "pending" {
                    return Err(EXPIRED.into());
                }
                if let Order::TopUp { account, .. } = &ticket.order {
                    checked_key(account)?;
                }
                let url = ticket
                    .open
                    .as_deref()
                    .filter(|url| can_open(url, matches!(ticket.order, Order::Watcha { .. })))
                    .ok_or("请使用扫码支付")?;
                open(url).map_err(|_| "无法打开支付页，请使用扫码支付")?;
                return Ok(json!({}));
            }
            if ticket.status != "pending" {
                return Ok(json!({"status":ticket.status}));
            }
            let status = match ticket.order {
                Order::TopUp {
                    account,
                    amount,
                    url,
                } => {
                    let key = checked_key(&account)?;
                    let expected = status_id(&url)?;
                    let body = request(&url, Some(&key), None)
                        .map_err(|_| "无法查询充值状态，请稍后重试")?;
                    session(&body, amount, Some(expected))?
                }
                Order::Watcha { user, baseline } => {
                    if watcha(&user)?.1 > baseline {
                        "paid"
                    } else {
                        "pending"
                    }
                }
            };
            // 网络返回时可能已离开或有另一轮查询先到达终态，不复活旧票据。
            let mut store = tickets()?;
            let Some(current) = store.get_mut(id) else {
                return Ok(json!({"status":"expired"}));
            };
            if current.status == "pending" {
                current.status = status;
            }
            Ok(json!({"status":current.status}))
        }
        _ => Err("不支持的支付操作".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, OnceCell};

    const LINK: &str = "alipays://platformapi/startapp?appId=1";

    fn fixture(status: &str) -> Value {
        json!({"session": {
            "amount": 10, "id": "demo_1", "status": status,
            "status_url": format!("{SESSIONS}/demo_1?x=1"),
            "payment_url": "https://pay.example/scan", "alipay_url": LINK,
        }})
    }

    #[test]
    fn input_and_link_boundaries() {
        for raw in [
            json!(0),
            json!(-1),
            json!(1.5),
            json!(100001),
            json!("10"),
            Value::Null,
        ] {
            assert!(amount(&raw).is_err());
        }
        for n in [1, 100_000] {
            assert_eq!(amount(&json!(n)), Ok(n));
        }
        assert_eq!(mask("12345678"), "••••");
        assert_eq!(
            status_id(&format!("{SESSIONS}/demo_1?x=1")).unwrap(),
            "demo_1"
        );
        for raw in [
            SESSIONS.replace("https:", "http:") + "/demo_1",
            SESSIONS.replace(".space", ".space.example") + "/demo_1",
            SESSIONS.replace(".space", ".space:8443") + "/demo_1",
            format!("{SESSIONS}-other/demo_1"),
            format!("{SESSIONS}/"),
            format!("{SESSIONS}/../demo_1"),
            format!("{SESSIONS}/%2e%2e"),
            format!("{SESSIONS}/demo_1#x"),
            format!("{SESSIONS}/demo_1\\x"),
        ] {
            assert!(status_id(&raw).is_err());
        }
        assert!(can_open(LINK, false));
        assert!(can_open("https://pay.watcha.cn/buy", true));
        assert!(can_open("https://qr.alipay.com/demo", true));
        assert!(!can_open("https://qr.alipay.com/demo", false));
        for raw in [
            "alipays://",
            "alipays://a b",
            "alipay://a",
            "http://qr.alipay.com/a",
            "https://other@pay.watcha.cn/a",
            "https://pay.watcha.cn.example/",
            "https://qr.alipay.com:8443/",
            "https://example/",
        ] {
            assert!(!can_open(raw, true));
        }
    }

    #[test]
    fn only_the_matching_server_session_can_mark_paid() {
        for state in ["paid", "closed", "failed", "refunded", "expired", "pending"] {
            assert_eq!(session(&fixture(state), 10, Some("demo_1")).unwrap(), state);
        }
        let mut body = fixture("processing");
        assert_eq!(session(&body, 10, None).unwrap(), "pending");
        body["session"]["expired_at"] = json!(1);
        assert_eq!(session(&body, 10, None).unwrap(), "expired");
        body["session"]["status"] = json!("paid");
        assert_eq!(session(&body, 10, None).unwrap(), "paid");
        assert!(session(&body, 11, None).is_err());
        assert!(session(&body, 10, Some("other")).is_err());
        body["session"]["id"] = json!("other");
        assert!(session(&body, 10, None).is_err());
    }

    #[test]
    fn confirmation_open_poll_and_close_are_bound_to_the_order() {
        let key = Cell::new("test-first-1234");
        let opened = Cell::new(false);
        let call = |action: &str, input: &Value| {
            run(
                action,
                input,
                Path::new(""),
                || Ok(key.get().into()),
                |url, auth, post| {
                    assert!(auth == Some("test-first-1234"));
                    if let Some(body) = post {
                        assert_eq!(url, SESSIONS);
                        assert_eq!(body, &json!({"amount":10}));
                        Ok(fixture("pending"))
                    } else {
                        assert_eq!(url, format!("{SESSIONS}/demo_1?x=1"));
                        Ok(fixture("paid"))
                    }
                },
                |url| {
                    assert_eq!(url, LINK);
                    opened.set(true);
                    Ok(())
                },
            )
        };
        let account = call("account", &json!({})).unwrap();
        assert_eq!(account["mask"], "••••1234");
        assert!(!account.to_string().contains(key.get()));
        let input = json!({"account": account["account"], "amount":10});
        key.set("test-second-1234");
        assert!(call("create", &input).is_err());
        key.set("test-first-1234");
        let order = call("create", &input).unwrap();
        assert_eq!(order["status"], "pending");
        assert_eq!(order["canOpen"], true);
        assert!(
            order["qr"]
                .as_str()
                .unwrap()
                .starts_with("data:image/png;base64,")
        );
        for private in [key.get(), LINK, SESSIONS, "pay.example"] {
            assert!(!order.to_string().contains(private));
        }
        assert!(!opened.get());
        let ticket = json!({"ticket":order["ticket"], "url":"https://example/"});
        key.set("test-second-1234");
        assert!(call("status", &ticket).is_err());
        assert!(call("open", &ticket).is_err());
        key.set("test-first-1234");
        call("open", &ticket).unwrap();
        assert!(opened.get());
        assert_eq!(call("status", &ticket).unwrap()["status"], "paid");
        assert!(call("open", &ticket).is_err());
        call("close", &ticket).unwrap();
        assert_eq!(call("status", &ticket).unwrap()["status"], "expired");
    }

    #[test]
    fn watcha_uses_one_local_identity_and_only_counts_increases() {
        let root =
            std::env::temp_dir().join(format!("pideck-watcha-{}", super::super::nonce().unwrap()));
        let user = OnceCell::<String>::new();
        let count = Cell::new(7);
        let call = |action: &str, input: &Value| {
            run(
                action,
                input,
                &root,
                || panic!("unexpected provider read"),
                |url, key, post| {
                    assert_eq!(url, ACCESS);
                    assert!(key.is_none());
                    let body = post.unwrap();
                    let id = body["user_id"].as_str().unwrap();
                    assert_eq!(body.as_object().unwrap().len(), 1);
                    assert!(user.get_or_init(|| id.into()) == id);
                    Ok(json!({"access":"granted", "remaining":count.get(), "purchaseUrl":LINK}))
                },
                |_| panic!("unexpected open"),
            )
        };
        let order = call("watcha", &json!({})).unwrap();
        assert_eq!(order["status"], "pending");
        assert_eq!(order["qr"], super::super::qr(LINK).unwrap());
        assert!(watcha_id(&root).unwrap() == *user.get().unwrap());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        let ticket = json!({"ticket":order["ticket"]});
        for n in [7, 5, 7] {
            count.set(n);
            assert_eq!(call("status", &ticket).unwrap()["status"], "pending");
        }
        count.set(8);
        assert_eq!(call("status", &ticket).unwrap()["status"], "paid");
        call("close", &ticket).unwrap();
        fs::remove_dir_all(root).unwrap();
    }
}
