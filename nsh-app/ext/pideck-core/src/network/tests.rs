use super::*;

fn config() -> Config {
    decode(json!({
        "mode":"manual", "active":"p-office", "local":true, "bypass":"*.test,.corp",
        "profiles":[
            {"id":"p-office", "name":"office", "url":"http://127.0.0.1:80", "wslHost":"gateway.test"},
            {"id":"p-other", "name":"other", "url":"socks5://localhost:1080"}
        ],
        "rules":{"models":"direct", "provider:local":"direct", "acp":"direct", "acp:cli":"p-other"}
    })).unwrap()
}

fn var<'a>(cmd: &'a Command, name: &str) -> &'a str {
    cmd.get_envs()
        .find(|(key, _)| key.eq_ignore_ascii_case(name))
        .and_then(|(_, v)| v)
        .unwrap()
        .to_str()
        .unwrap()
}

#[test]
fn explicit_proxy_precedes_manual_settings() {
    for (protocol, key) in [("http", "HTTP_PROXY"), ("https", "HTTPS_PROXY")] {
        let result = detect(
            protocol,
            |name| Some(name.into()),
            |_| panic!("unexpected fallback"),
        );
        assert_eq!(result.unwrap().0, key);
    }
    assert_eq!(
        detect("https", |_| None, |protocol| Some(protocol.into()))
            .unwrap()
            .0,
        "https"
    );
}

#[test]
fn direct_overwrites_inherited_proxy_and_prevents_pi_fallback() {
    let mut cmd = Command::new("pi");
    cmd.env("HTTPS_PROXY", "http://old:1234");
    config().launch(&mut cmd, "provider:local", false).unwrap();
    for name in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"] {
        assert_eq!(var(&cmd, name), "");
    }
    assert_eq!(var(&cmd, "NO_PROXY"), "*");
    assert_eq!(var(&cmd, "NODE_USE_ENV_PROXY"), "0");
}

#[test]
fn routing_is_specific_and_only_effective_changes_require_restart() {
    let mut cfg = config();
    let mut cmd = Command::new("pi");
    let scope = cfg.pi_scope(Some("remote"), None);
    let original = cfg.launch(&mut cmd, &scope, false).unwrap();
    assert_eq!(var(&cmd, "HTTPS_PROXY"), "http://127.0.0.1:80");
    assert!(var(&cmd, "NO_PROXY").contains("localhost"));
    let url = Url::parse("https://example.org/models").unwrap();
    assert!(
        cfg.resolve(&scope, Some(&url), false)
            .unwrap()
            .proxy
            .is_none()
    );
    assert!(original.stale(&cfg, "provider:local"));
    cfg.profiles[0].name = "renamed".into();
    cfg.rules.insert("git".into(), "direct".into());
    assert!(!original.stale(&cfg, &scope));
    cfg.active = "p-other".into();
    assert!(original.stale(&cfg, &scope));
    cfg.launch(&mut cmd, "acp:cli", false).unwrap();
    assert_eq!(var(&cmd, "HTTPS_PROXY"), "socks5://localhost:1080");
    cfg.launch(&mut cmd, "acp:another", false).unwrap();
    assert_eq!(var(&cmd, "NO_PROXY"), "*");
    cfg.launch(&mut cmd, "packages", false).unwrap();
    assert_eq!(
        var(&cmd, "npm_config_https_proxy"),
        "socks5://localhost:1080"
    );
    cfg.launch(&mut cmd, "git", false).unwrap();
    let last = var(&cmd, "GIT_CONFIG_COUNT").parse::<usize>().unwrap() - 1;
    assert_eq!(var(&cmd, &format!("GIT_CONFIG_KEY_{last}")), "http.proxy");
    assert_eq!(var(&cmd, &format!("GIT_CONFIG_VALUE_{last}")), "");
}

#[test]
fn wsl_uses_override_without_losing_agent_directory_or_leaking_into_argv() {
    let mut cmd = Command::new("wsl");
    cmd.env("WSLENV", "PI_CODING_AGENT_DIR/u:https_proxy/p");
    config().launch(&mut cmd, "pi", true).unwrap();
    assert_eq!(var(&cmd, "HTTP_PROXY"), "http://gateway.test:80");
    assert_eq!(
        var(&cmd, "WSLENV"),
        "PI_CODING_AGENT_DIR/u:HTTP_PROXY/u:HTTPS_PROXY/u:ALL_PROXY/u:NO_PROXY/u:NODE_USE_ENV_PROXY/u"
    );
    assert_eq!(cmd.get_args().count(), 0);
}

#[test]
fn local_domains_wildcards_and_inherited_ports_have_boundaries() {
    let cfg = config();
    for host in [
        "localhost",
        "[::1]",
        "127.0.0.1",
        "corp",
        "a.corp",
        "a.test",
    ] {
        let target = Url::parse(&format!("https://{host}/")).unwrap();
        assert!(
            cfg.resolve("app", Some(&target), false)
                .unwrap()
                .proxy
                .is_none()
        );
    }
    for host in ["test", "notcorp", "corp.example"] {
        let target = Url::parse(&format!("https://{host}/")).unwrap();
        assert!(
            cfg.resolve("app", Some(&target), false)
                .unwrap()
                .proxy
                .is_some()
        );
        assert!(bypasses(&target, &format!("{host}:443")));
        assert!(!bypasses(&target, &format!("{host}:80")));
    }
}

#[test]
fn save_round_trips_and_rejects_invalid_replacements() {
    let dir = env::temp_dir().join(format!(
        "pideck-network-{}-{}",
        std::process::id(),
        crate::codes::nonce().unwrap()
    ));
    assert_eq!(load(&dir).unwrap().mode, "auto");
    let mut input = json!({"config":config()});
    for mode in ["manual", "direct"] {
        input["config"]["mode"] = json!(mode);
        dispatch(&dir, "save", &input).unwrap();
        assert_eq!(
            dispatch(&dir, "get", &Value::Null).unwrap()["config"],
            input["config"]
        );
    }
    for url in [
        "http://user@host:80",
        "http://host",
        "socks5://host:0",
        "http://host:123/path",
    ] {
        input["config"]["profiles"][0]["url"] = json!(url);
        assert!(dispatch(&dir, "save", &input).is_err());
    }
    assert_eq!(load(&dir).unwrap().profiles[0].url, "http://127.0.0.1:80");
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn android_release_urls_are_fixed_and_reject_invalid_cnb_repositories() {
    assert_eq!(
        android_release_url("atomgit", "").as_deref(),
        Some("https://atomgit.com/ayuayue/PiDeck/releases/download/nsh-mobile-stable/PiDeckRemote.apk")
    );
    assert_eq!(
        android_release_url("github", "").as_deref(),
        Some("https://github.com/ayuayue/PiDeck/releases/download/nsh-mobile-stable/PiDeckRemote.apk")
    );
    assert_eq!(
        android_release_url("cnb", "team/mobile").as_deref(),
        Some("https://api.cnb.cool/team/mobile/-/releases/download/nsh-mobile-stable/PiDeckRemote.apk")
    );
    for repo in ["", "single", "../evil/repo", "team//repo", "team/../repo", "team/repo?x"] {
        assert_eq!(android_release_url("cnb", repo), None, "{repo}");
    }
    assert_eq!(android_release_url("custom", "team/repo"), None);
}
