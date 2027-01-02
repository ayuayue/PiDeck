use super::*;
use serde_json::json;
use std::sync::{Arc, Mutex};

const DNS: &str = "desk.example.ts.net";
const TARGET: &str = "http://127.0.0.1:3210";
const ADDRESS: &str = "desk.example.ts.net:18443";

fn online() -> Value {
    json!({"BackendState":"Running", "Self":{"ID":"node", "Online":true,"DNSName":format!("{DNS}.")}})
}

fn rule() -> Value {
    json!({"TCP":{"18443":{"HTTPS":true}}, "Web":{(ADDRESS):{"Handlers":{"/":{"Proxy":TARGET}}}}})
}

fn config() -> Value {
    json!({"TCP":{"443":{"HTTPS":true}}, "AllowFunnel":{}, "Foreground":{"lease":rule()}})
}

#[test]
fn only_online_nodes_with_a_tailnet_dns_name_are_eligible() {
    assert_eq!(node(&online()).unwrap().dns, DNS);
    for (key, invalid) in [
        ("ID", json!("")),
        ("Online", json!(false)),
        ("Online", json!("true")),
        ("DNSName", json!("example.ts.net")),
        ("DNSName", json!("bad-.example.ts.net")),
        ("DNSName", json!("x.y.ts.net/secret")),
        ("DNSName", json!("user@x.y.ts.net")),
    ] {
        let mut value = online();
        value["Self"][key] = invalid;
        assert!(node(&value).is_err());
    }
    let err = node(&json!({"BackendState":"NeedsLogin", "AuthURL":"secret"}))
        .err()
        .unwrap();
    assert!(err.contains("登录") && !err.contains("secret"));
}

#[test]
fn existing_rules_are_never_adopted_and_only_exact_foreground_https_is_accepted() {
    for free in [
        Value::Null,
        json!({}),
        json!({"TCP":{"443":{}}, "AllowFunnel":{"other:8443":true}}),
    ] {
        assert_eq!(mapping(&free, DNS, None).unwrap(), None);
    }
    let mut valid = config();
    valid["Foreground"]["lease"]["Web"][ADDRESS]["Handlers"]["/"]["Proxy"] =
        json!(format!("{TARGET}/"));
    assert_eq!(mapping(&valid, DNS, Some(TARGET)).unwrap(), Some("lease"));
    assert!(mapping(&valid, DNS, None).is_err());
    assert!(mapping(&valid, DNS, Some("http://127.0.0.1:9")).is_err());
    for conflict in [
        rule(),
        json!({"TCP":{"18443":{}}}),
        json!({"Web":{"other:18443":{}}}),
        json!({"AllowFunnel":{(ADDRESS):true}}),
        json!({"Foreground":{"a":rule(),"b":rule()}}),
        json!({"Foreground":{"a":{"AllowFunnel":{"other:18443":false}}}}),
        json!({"Foreground":[]}),
        json!({"Web":false}),
        json!([{}]),
    ] {
        assert!(mapping(&conflict, DNS, None).is_err());
        assert!(mapping(&conflict, DNS, Some(TARGET)).is_err());
    }
    for pointer in [
        "/AllowFunnel/desk.example.ts.net:18443",
        "/Foreground/lease/TCP/18443/HTTP",
        "/Foreground/lease/Web/desk.example.ts.net:18443/Handlers/~1extra",
        "/Foreground/lease/Web/desk.example.ts.net:18443/Handlers/~1/Path",
    ] {
        let mut value = config();
        let (path, key) = pointer.rsplit_once('/').unwrap();
        let key = key.replace("~1", "/");
        value.pointer_mut(path).unwrap()[key] = json!(true);
        assert!(mapping(&value, DNS, Some(TARGET)).is_err());
    }
}

#[derive(Default, Clone)]
struct Fake(Arc<Mutex<Fixture>>);

#[derive(Default)]
struct Fixture {
    launches: usize,
    stops: usize,
    exited: bool,
    before: Value,
    after: Option<Value>,
    identity: Option<Value>,
}

struct Lease(Fake);

impl Drop for Lease {
    fn drop(&mut self) {
        self.0.0.lock().unwrap().stops += 1;
    }
}

impl Foreground for Lease {
    fn exited(&mut self) -> Result<bool, String> {
        Ok(self.0.0.lock().unwrap().exited)
    }
}

impl Cli for Fake {
    fn query(&self, args: &[&str], _: Duration) -> Result<Value, String> {
        let f = self.0.lock().unwrap();
        let running = f.launches > f.stops;
        Ok(match args {
            ["status", "--json"] if running => f.identity.clone().unwrap_or_else(online),
            ["status", "--json"] => online(),
            ["serve", "status", "--json"] if running => f.after.clone().unwrap_or_else(config),
            ["serve", "status", "--json"] => f.before.clone(),
            _ => panic!("unexpected command"),
        })
    }

    fn launch(&self, args: &[&str]) -> Result<Box<dyn Foreground>, String> {
        let mut f = self.0.lock().unwrap();
        assert_eq!(f.launches, 0);
        assert_eq!(args, ["serve", "--https=18443", TARGET]);
        f.launches += 1;
        Ok(Box::new(Lease(self.clone())))
    }
}

impl Fake {
    fn start(&self) -> Result<Serve, String> {
        Serve::open(Box::new(self.clone()), 3210, Duration::from_secs(1))
    }
}

#[test]
fn preflight_conflict_does_not_spawn_and_failed_verification_releases_child() {
    let fake = Fake::default();
    fake.0.lock().unwrap().before = rule();
    assert!(fake.start().is_err());
    assert_eq!(fake.0.lock().unwrap().launches, 0);
    fake.0.lock().unwrap().before = Value::Null;
    fake.0.lock().unwrap().identity = Some(json!({"BackendState":"NeedsLogin"}));
    assert!(fake.start().is_err());
    assert_eq!(fake.0.lock().unwrap().stops, 1);
}

#[test]
fn foreground_uses_standard_cli_and_drop_closes_only_its_lease() {
    let fake = Fake::default();
    let mut serve = fake.start().unwrap();
    assert_eq!(serve.origin(), "https://desk.example.ts.net:18443");
    serve.check().unwrap();
    drop(serve);
    assert_eq!(fake.0.lock().unwrap().stops, 1);
}

#[test]
fn startup_timeout_releases_unverified_lease_with_guidance() {
    let fake = Fake::default();
    fake.0.lock().unwrap().after = Some(Value::Null);
    let error = Serve::open(Box::new(fake.clone()), 3210, Duration::from_millis(20))
        .err()
        .unwrap();
    assert!(error.contains("HTTPS") && error.contains("授权"));
    assert_eq!(fake.0.lock().unwrap().stops, 1);
}

#[test]
fn only_the_original_lease_can_wait_for_network_recovery() {
    let fake = Fake::default();
    let mut serve = fake.start().unwrap();
    let mut offline = online();
    offline["Self"]["Online"] = json!(false);
    fake.0.lock().unwrap().identity = Some(offline.clone());
    assert!(!serve.check().unwrap());
    fake.0.lock().unwrap().identity = None;
    assert!(serve.check().unwrap());
    fake.0.lock().unwrap().identity = Some(offline.clone());
    // A laptop can sleep or lose connectivity for much longer than four checks.
    for _ in 0..300 {
        assert!(!serve.check().unwrap());
    }
    assert_eq!(fake.0.lock().unwrap().stops, 0);
    fake.0.lock().unwrap().identity = None;
    assert!(serve.check().unwrap());
    assert_eq!(fake.0.lock().unwrap().launches, 1);
    drop(serve);
    assert_eq!(fake.0.lock().unwrap().stops, 1);

    let fake = Fake::default();
    let mut serve = fake.start().unwrap();
    offline["Self"]["ID"] = json!("other");
    fake.0.lock().unwrap().identity = Some(offline);
    assert!(serve.check().is_err());
    assert_eq!(fake.0.lock().unwrap().stops, 1);
}

#[test]
fn check_fails_closed_on_exit_rule_loss_replacement_funnel_or_node_switch() {
    for case in 0..5 {
        let fake = Fake::default();
        let mut serve = fake.start().unwrap();
        {
            let mut f = fake.0.lock().unwrap();
            match case {
                0 => f.exited = true,
                1 => f.after = Some(Value::Null),
                2 => f.after = Some(json!({"Foreground":{"other":rule()}})),
                3 => {
                    let mut value = config();
                    value["AllowFunnel"] = json!({(ADDRESS):true});
                    f.after = Some(value);
                }
                _ => {
                    let mut value = online();
                    value["Self"]["ID"] = json!("different");
                    f.identity = Some(value);
                }
            }
        }
        assert!(serve.check().is_err());
        assert!(serve.check().is_err());
        drop(serve);
        assert_eq!(fake.0.lock().unwrap().stops, 1);
    }
}
