use super::*;

// Compare actual launch routes, not settings revisions. Editing an unrelated profile
// must not mark every open conversation stale. No credentials in runtime snapshots.
#[derive(Default, PartialEq)]
pub(crate) struct Snapshot {
    wsl: bool,
    http: String,
    https: String,
    bypass: String,
}

impl Snapshot {
    pub(crate) fn stale(&self, cfg: &Config, scope: &str) -> bool {
        cfg.routes(scope, self.wsl)
            .map_or(true, |(_, _, snapshot)| snapshot != *self)
    }
}

impl Config {
    fn routes(&self, scope: &str, wsl: bool) -> Result<(Route, Route, Snapshot), String> {
        let models = scope == "models";
        let http = self.resolve_for(scope, None, wsl, "http", models)?;
        let https = self.resolve_for(scope, None, wsl, "https", models)?;
        let key = |route: &Route| {
            if route.proxy.is_none() {
                return String::new();
            }
            let selected = self.choice(scope, models);
            let id = if selected == "manual" {
                &self.active
            } else {
                selected
            };
            if let Ok(p) = self.profile(id) {
                format!(
                    "{}|{}|{}|{}",
                    p.url,
                    p.username_env,
                    p.password_env,
                    if wsl { &p.wsl_host } else { "" }
                )
            } else {
                route.label.clone()
            }
        };
        let bypass = if https.proxy.is_some() {
            &https.bypass
        } else {
            &http.bypass
        };
        let snapshot = Snapshot {
            wsl,
            http: key(&http),
            https: key(&https),
            bypass: bypass.clone(),
        };
        Ok((http, https, snapshot))
    }

    pub(crate) fn launch(
        &self,
        cmd: &mut Command,
        scope: &str,
        wsl: bool,
    ) -> Result<Snapshot, String> {
        let (http, https, snapshot) = self.routes(scope, wsl)?;
        let plain = http.proxy.as_deref().unwrap_or("");
        let secure = https.proxy.as_deref().unwrap_or("");
        // Empty (not absent) prevents Pi settings.json from restoring a disabled proxy.
        for (key, value) in PROXY_VARS.iter().zip([
            plain,
            secure,
            if secure == plain { secure } else { "" },
            &snapshot.bypass,
        ]) {
            cmd.env(key, value);
            #[cfg(not(windows))]
            cmd.env(key.to_ascii_lowercase(), value);
        }
        cmd.env(
            "NODE_USE_ENV_PROXY",
            if plain.is_empty() && secure.is_empty() {
                "0"
            } else {
                "1"
            },
        );
        if wsl {
            let existing = cmd
                .get_envs()
                .find(|(key, _)| *key == "WSLENV")
                .and_then(|(_, value)| value)
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| env::var("WSLENV").unwrap_or_default());
            let vars = PROXY_VARS
                .into_iter()
                .chain(["NODE_USE_ENV_PROXY"])
                .collect::<Vec<_>>();
            let mut names = existing
                .split(':')
                .filter(|s| {
                    !s.is_empty()
                        && !vars
                            .iter()
                            .any(|k| s.split('/').next().unwrap().eq_ignore_ascii_case(k))
                })
                .map(str::to_owned)
                .collect::<Vec<_>>();
            names.extend(vars.iter().map(|v| format!("{v}/u")));
            cmd.env("WSLENV", names.join(":"));
        }
        if scope == "packages" {
            for (name, value) in [
                ("proxy", plain),
                ("https_proxy", secure),
                ("noproxy", &snapshot.bypass),
            ] {
                let key = format!("npm_config_{name}");
                cmd.env(key.to_uppercase(), value).env(key, value);
            }
        }
        if matches!(scope, "git" | "packages") && self.choice(scope, false) != "auto" {
            // Per-command override; proxy credentials must not appear in Git argv.
            let count = env::var("GIT_CONFIG_COUNT")
                .ok()
                .and_then(|s| s.parse::<u16>().ok())
                .unwrap_or_default();
            cmd.env("GIT_CONFIG_COUNT", (u32::from(count) + 1).to_string())
                .env(format!("GIT_CONFIG_KEY_{count}"), "http.proxy")
                .env(format!("GIT_CONFIG_VALUE_{count}"), secure);
        }
        Ok(snapshot)
    }

    pub(crate) fn pi_scope(&self, requested: Option<&str>, file: Option<&str>) -> String {
        if !self.rules.keys().any(|k| k.starts_with("provider:")) {
            return "pi".into();
        }
        let provider = requested
            .filter(|s| !s.trim().is_empty())
            .map(str::to_owned)
            .or_else(|| file.and_then(crate::history::branch_provider))
            .or_else(|| {
                let bytes = fs::read(crate::paths::pi_agent_dir().join("settings.json")).ok()?;
                let value: Value = serde_json::from_slice(&bytes).ok()?;
                value["defaultProvider"].as_str().map(str::to_owned)
            });
        provider.map_or_else(
            || "pi".into(),
            |id| format!("provider:{}", crate::model_config::routing_provider(&id)),
        )
    }
}

pub(crate) fn apply(cmd: &mut Command, scope: &str, wsl: bool) -> Result<(), String> {
    load(&crate::paths::nsh_state_dir())?
        .launch(cmd, scope, wsl)
        .map(|_| ())
}
