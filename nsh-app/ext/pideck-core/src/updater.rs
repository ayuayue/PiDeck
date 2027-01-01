//! 应用更新（本地模拟发布通道）。
//!
//! 这里只模拟“发布 → 检测 → 下载 → 安装 / 重启”的完整状态机：
//! 不访问网络、不下载真实安装包、不替换或重启当前程序；安装结果只写入
//! NSH 状态目录中的 `nsh-update-sim.json`，可随时重置回真实版本。

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::settings::now_ms;

pub const UPDATE_FILE: &str = "nsh-update-sim.json";
pub const ACTUAL_VERSION: &str = env!("CARGO_PKG_VERSION");
/// 模拟下载耗时：前端按此节奏轮询状态，状态由时间戳推导进度。
pub const DOWNLOAD_MS: u64 = 1400;
const SIMULATED_SIZE: u64 = 86_409_216;
const RELEASE_TIMESTAMP: f64 = 1_798_070_400_000.0; // 2026-12-24 00:00:00 UTC+8 附近的固定模拟发布时间

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseInfo {
    pub version: String,
    pub notes: Vec<String>,
    pub size: u64,
    pub released_at: f64,
    /// available | downloading | ready
    pub phase: String,
    #[serde(default)]
    pub progress: f64,
    #[serde(default)]
    pub started_at: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateState {
    #[serde(default = "default_schema")]
    pub schema: u32,
    /// 创建这份模拟状态时的真实版本；真实应用升级后自动以真实版本为准。
    #[serde(default)]
    pub base_version: String,
    #[serde(default)]
    pub installed_version: String,
    #[serde(default = "default_build")]
    pub installed_build: u32,
    #[serde(default = "default_channel")]
    pub channel: String,
    #[serde(default = "default_true")]
    pub auto_check: bool,
    #[serde(default = "default_true")]
    pub auto_download: bool,
    #[serde(default)]
    pub custom_feed_url: String,
    #[serde(default)]
    pub update_source: String,
    #[serde(default)]
    pub cnb_repo: String,
    #[serde(default = "default_true")]
    pub auto_fallback: bool,
    #[serde(default)]
    pub last_check_at: f64,
    #[serde(default)]
    pub last_check_result: String,
    #[serde(default)]
    pub release: Option<ReleaseInfo>,
}

fn default_schema() -> u32 {
    1
}
fn default_build() -> u32 {
    1
}
fn default_channel() -> String {
    "stable".to_owned()
}
fn default_true() -> bool {
    true
}

impl Default for UpdateState {
    fn default() -> Self {
        Self {
            schema: 1,
            base_version: ACTUAL_VERSION.to_owned(),
            installed_version: ACTUAL_VERSION.to_owned(),
            installed_build: 1,
            channel: default_channel(),
            auto_check: true,
            auto_download: true,
            custom_feed_url: String::new(),
            update_source: String::new(),
            cnb_repo: String::new(),
            auto_fallback: true,
            last_check_at: 0.0,
            last_check_result: String::new(),
            release: None,
        }
    }
}

pub fn state_file(state_dir: &Path) -> PathBuf {
    state_dir.join(UPDATE_FILE)
}

pub fn load(state_dir: &Path) -> UpdateState {
    let parsed = std::fs::read_to_string(state_file(state_dir))
        .ok()
        .and_then(|raw| serde_json::from_str::<UpdateState>(&raw).ok());
    let mut state = parsed.unwrap_or_default();
    if state.base_version != ACTUAL_VERSION {
        // 真实应用版本已变化：丢弃旧模拟记录，避免“模拟版本”落后于真实版本。
        reset_installation(&mut state);
    }
    if state.installed_version.trim().is_empty() {
        state.installed_version = ACTUAL_VERSION.to_owned();
    }
    if state.installed_build == 0 {
        state.installed_build = 1;
    }
    state.channel = normalize_channel(&state.channel);
    if !matches!(
        state.update_source.as_str(),
        "github" | "atomgit" | "cnb" | "custom"
    ) {
        state.update_source = if state.custom_feed_url.is_empty() {
            "atomgit"
        } else {
            "custom"
        }
        .to_owned();
    }
    state.schema = 1;
    state
}

pub fn save(state_dir: &Path, state: &UpdateState) -> Result<(), String> {
    std::fs::create_dir_all(state_dir).map_err(|e| format!("创建更新状态目录失败: {e}"))?;
    let path = state_file(state_dir);
    let tmp = state_dir.join(format!("{UPDATE_FILE}.{}.tmp", std::process::id()));
    let raw =
        serde_json::to_string_pretty(state).map_err(|e| format!("序列化更新状态失败: {e}"))?;
    std::fs::write(&tmp, raw).map_err(|e| format!("写入更新状态临时文件失败: {e}"))?;
    if path.exists() {
        let _ = std::fs::remove_file(&path);
    }
    std::fs::rename(&tmp, &path).map_err(|e| format!("保存更新状态失败: {e}"))?;
    Ok(())
}

fn normalize_channel(raw: &str) -> String {
    if raw.eq_ignore_ascii_case("beta") {
        "beta".to_owned()
    } else {
        "stable".to_owned()
    }
}

fn parse_core(version: &str) -> Option<(u64, u64, u64, String)> {
    let trimmed = version.trim().trim_start_matches(['v', 'V']);
    let (core, pre) = match trimmed.split_once('-') {
        Some((c, p)) => (c, p.to_owned()),
        None => (trimmed, String::new()),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch, pre))
}

/// 模拟“下一个版本”：稳定版按次版本推进，测试版推进 beta 序号；
/// 测试版可以“转正”为同核心版本号的稳定版。
pub fn next_version(current: &str, channel: &str) -> String {
    let (major, minor, patch, pre) =
        parse_core(current).unwrap_or_else(|| (0, 1, 0, String::new()));
    if normalize_channel(channel) == "beta" {
        if let Some(number) = pre
            .strip_prefix("beta.")
            .and_then(|n| n.parse::<u64>().ok())
        {
            return format!("{major}.{minor}.{patch}-beta.{}", number + 1);
        }
        if !pre.is_empty() {
            return format!("{major}.{minor}.{patch}-beta.1");
        }
        return format!("{}.{}.0-beta.1", major, minor + 1);
    }
    if !pre.is_empty() {
        return format!("{major}.{minor}.{patch}");
    }
    format!("{}.{}.0", major, minor + 1)
}

fn release_notes() -> Vec<String> {
    vec![
        "新增会话右键菜单：停止回答、关闭 Agent、重命名、归档与删除".to_owned(),
        "新增「软件更新」设置页：模拟检测、下载、安装与重启流程".to_owned(),
        "完善 Git 远程同步与领先 / 落后状态展示".to_owned(),
        "修复若干界面细节与工作台稳定性问题".to_owned(),
    ]
}

/// 按时间推进下载进度；返回状态是否有变化（需要持久化）。
pub fn refresh(state: &mut UpdateState, now: f64) -> bool {
    let Some(release) = state.release.as_mut() else {
        return false;
    };
    if release.phase != "downloading" {
        if release.phase == "ready" {
            release.progress = 100.0;
        }
        return false;
    }
    let elapsed = (now - release.started_at).max(0.0);
    let pct = ((elapsed / DOWNLOAD_MS as f64) * 100.0).clamp(0.0, 100.0);
    let changed = (pct - release.progress).abs() >= 0.01 || pct >= 100.0;
    release.progress = (pct * 10.0).round() / 10.0;
    if pct >= 100.0 {
        release.phase = "ready".to_owned();
        release.progress = 100.0;
    }
    changed
}

fn state_value(state: &UpdateState) -> Value {
    let latest = next_version(&state.installed_version, &state.channel);
    json!({
        "simulated": true,
        "feed": "本地模拟发布通道（不联网、不下载真实文件、不修改已安装程序）",
        "currentVersion": state.installed_version,
        "actualVersion": ACTUAL_VERSION,
        "build": state.installed_build,
        "channel": state.channel,
        "autoCheck": state.auto_check,
        "autoDownload": state.auto_download,
        "customFeedUrl": state.custom_feed_url,
        "updateSource": state.update_source,
        "cnbRepo": state.cnb_repo,
        "autoFallback": state.auto_fallback,
        "lastCheckAt": state.last_check_at,
        "lastCheckResult": state.last_check_result,
        "latestVersion": latest,
        "downloadMs": DOWNLOAD_MS,
        "release": state.release,
    })
}

fn load_status(state_dir: &Path) -> Result<(UpdateState, Value), String> {
    let mut state = load(state_dir);
    let changed = refresh(&mut state, now_ms());
    if changed {
        save(state_dir, &state)?;
    }
    let value = state_value(&state);
    Ok((state, value))
}

pub fn status(state_dir: &Path) -> Result<Value, String> {
    Ok(load_status(state_dir)?.1)
}

pub fn check(state_dir: &Path) -> Result<Value, String> {
    let (mut state, _) = load_status(state_dir)?;
    let now = now_ms();
    let candidate = next_version(&state.installed_version, &state.channel);
    // 已有同一版本的下载 / 就绪结果时保留，避免重复检测把进度清零。
    let same_pending = state
        .release
        .as_ref()
        .map(|release| release.version == candidate && release.phase != "available")
        .unwrap_or(false);
    if !same_pending {
        state.release = Some(ReleaseInfo {
            version: candidate,
            notes: release_notes(),
            size: SIMULATED_SIZE,
            released_at: RELEASE_TIMESTAMP,
            phase: "available".to_owned(),
            progress: 0.0,
            started_at: 0.0,
        });
    }
    state.last_check_at = now;
    state.last_check_result = "available".to_owned();
    save(state_dir, &state)?;
    Ok(state_value(&state))
}

pub fn download(state_dir: &Path) -> Result<Value, String> {
    let (mut state, _) = load_status(state_dir)?;
    let Some(release) = state.release.as_mut() else {
        return Err("请先检测更新，再下载更新".to_owned());
    };
    if release.phase == "ready" {
        return Ok(state_value(&state));
    }
    release.phase = "downloading".to_owned();
    release.progress = 0.0;
    release.started_at = now_ms();
    state.last_check_result = "available".to_owned();
    save(state_dir, &state)?;
    Ok(state_value(&state))
}

pub fn cancel_download(state_dir: &Path) -> Result<Value, String> {
    let (mut state, _) = load_status(state_dir)?;
    if let Some(release) = state.release.as_mut() {
        if release.phase == "downloading" {
            release.phase = "available".to_owned();
            release.progress = 0.0;
            release.started_at = 0.0;
            save(state_dir, &state)?;
        }
    }
    Ok(state_value(&state))
}

pub fn install(state_dir: &Path) -> Result<Value, String> {
    let (mut state, _) = load_status(state_dir)?;
    let Some(release) = state.release.clone() else {
        return Err("没有可安装的模拟更新，请先检测更新".to_owned());
    };
    if release.phase != "ready" {
        return Err("模拟更新尚未下载完成，请等待下载完成后再安装".to_owned());
    }
    state.installed_version = release.version;
    state.installed_build = state.installed_build.saturating_add(1).max(1);
    state.release = None;
    state.last_check_at = now_ms();
    state.last_check_result = "installed".to_owned();
    save(state_dir, &state)?;
    Ok(state_value(&state))
}

/// 只重置模拟安装记录与待安装更新，保留用户的通道和自动更新偏好。
pub fn reset(state_dir: &Path) -> Result<Value, String> {
    let (mut state, _) = load_status(state_dir)?;
    reset_installation(&mut state);
    save(state_dir, &state)?;
    Ok(state_value(&state))
}

fn reset_installation(state: &mut UpdateState) {
    state.base_version = ACTUAL_VERSION.to_owned();
    state.installed_version = ACTUAL_VERSION.to_owned();
    state.installed_build = 1;
    state.last_check_at = 0.0;
    state.last_check_result.clear();
    state.release = None;
}

pub fn update_prefs(state_dir: &Path, payload: &Value) -> Result<Value, String> {
    let (mut state, _) = load_status(state_dir)?;
    let previous_source = (
        state.channel.clone(),
        state.update_source.clone(),
        state.cnb_repo.clone(),
        state.custom_feed_url.clone(),
    );
    if let Some(source) = payload.get("updateSource").and_then(Value::as_str) {
        if !matches!(source, "github" | "atomgit" | "cnb" | "custom") {
            return Err("不支持的更新源".to_owned());
        }
        state.update_source = source.to_owned();
    } else if let Some(url) = payload.get("customFeedUrl").and_then(Value::as_str) {
        state.update_source = if url.trim().is_empty() {
            "atomgit"
        } else {
            "custom"
        }
        .to_owned();
    }
    if let Some(repo) = payload.get("cnbRepo").and_then(Value::as_str) {
        let repo = repo.trim().trim_matches('/');
        if !repo.is_empty()
            && (repo.split('/').count() < 2
                || repo.split('/').any(|part| {
                    part.is_empty()
                        || matches!(part, "." | "..")
                        || !part
                            .bytes()
                            .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
                }))
        {
            return Err("CNB 仓库格式应为 组织/仓库".to_owned());
        }
        state.cnb_repo = repo.to_owned();
    }
    if let Some(value) = payload.get("autoFallback").and_then(Value::as_bool) {
        state.auto_fallback = value;
    }
    if let Some(channel) = payload.get("channel").and_then(Value::as_str) {
        state.channel = normalize_channel(channel);
    }
    if let Some(value) = payload.get("autoCheck").and_then(Value::as_bool) {
        state.auto_check = value;
    }
    if let Some(value) = payload.get("autoDownload").and_then(Value::as_bool) {
        state.auto_download = value;
    }
    if let Some(url) = payload.get("customFeedUrl").and_then(Value::as_str) {
        let trimmed = url.trim();
        if !trimmed.is_empty() {
            let parsed = url::Url::parse(trimmed).map_err(|_| "更新源必须是 HTTP(S) 地址")?;
            if !matches!(parsed.scheme(), "http" | "https")
                || parsed.host_str().is_none()
                || !parsed.username().is_empty()
                || parsed.password().is_some()
            {
                return Err("更新源必须是无凭证的 HTTP(S) 地址".to_owned());
            }
        }
        state.custom_feed_url = trimmed.to_owned();
    }
    if state.update_source == "cnb" && state.cnb_repo.is_empty() {
        return Err("请先配置 CNB 仓库".to_owned());
    }
    if state.update_source == "custom" && state.custom_feed_url.is_empty() {
        return Err("请先配置自定义更新源地址".to_owned());
    }
    if previous_source
        != (
            state.channel.clone(),
            state.update_source.clone(),
            state.cnb_repo.clone(),
            state.custom_feed_url.clone(),
        )
    {
        state.release = None;
        state.last_check_at = 0.0;
        state.last_check_result.clear();
    }
    save(state_dir, &state)?;
    Ok(state_value(&state))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "pideck-updater-test-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).expect("temp dir");
        dir
    }

    #[test]
    fn next_version_walks_minor_and_beta() {
        assert_eq!(next_version("0.1.0", "stable"), "0.2.0");
        assert_eq!(next_version("0.2.0", "stable"), "0.3.0");
        assert_eq!(next_version("0.1.0", "beta"), "0.2.0-beta.1");
        assert_eq!(next_version("0.2.0-beta.1", "beta"), "0.2.0-beta.2");
        assert_eq!(next_version("0.2.0-beta.2", "stable"), "0.2.0");
        assert_eq!(next_version("1.0.0", "stable"), "1.1.0");
        assert_eq!(next_version("1.0.0", "beta"), "1.1.0-beta.1");
        assert_eq!(next_version("v1.4.2", "stable"), "1.5.0");
    }

    #[test]
    fn simulated_update_lifecycle() {
        let dir = temp_dir("lifecycle");
        let status = updater_status(&dir);
        assert_eq!(status["currentVersion"], ACTUAL_VERSION);
        assert_eq!(status["simulated"], true);
        assert!(status["release"].is_null());

        let release = check(&dir).expect("check");
        let expected = next_version(ACTUAL_VERSION, "stable");
        assert_eq!(release["release"]["version"], expected);
        assert_eq!(release["release"]["phase"], "available");
        assert_eq!(release["lastCheckResult"], "available");

        let downloading = download(&dir).expect("download");
        assert_eq!(downloading["release"]["phase"], "downloading");
        assert_eq!(downloading["release"]["progress"], 0.0);

        // 把下载开始时间往前拨，模拟时间流逝后变为 ready。
        let mut state = load(&dir);
        state.release.as_mut().expect("release").started_at =
            now_ms() - (DOWNLOAD_MS as f64 + 200.0);
        save(&dir, &state).expect("save");
        let ready = updater_status(&dir);
        assert_eq!(ready["release"]["phase"], "ready");
        assert_eq!(ready["release"]["progress"], 100.0);

        let installed = install(&dir).expect("install");
        assert_eq!(installed["currentVersion"], expected);
        assert_eq!(installed["build"], 2);
        assert_eq!(installed["lastCheckResult"], "installed");
        assert!(installed["release"].is_null());

        let next = check(&dir).expect("check again");
        assert_eq!(
            next["release"]["version"],
            next_version(&expected, "stable")
        );

        let reset_state = reset(&dir).expect("reset");
        assert_eq!(reset_state["currentVersion"], ACTUAL_VERSION);
        assert_eq!(reset_state["build"], 1);
        assert!(reset_state["release"].is_null());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn channel_and_prefs_roundtrip() {
        let dir = temp_dir("prefs");
        let beta = update_prefs(
            &dir,
            &json!({
                "channel": "beta",
                "autoDownload": false,
                "customFeedUrl": " http://127.0.0.1:4173/latest.json "
            }),
        )
        .expect("prefs");
        assert_eq!(beta["channel"], "beta");
        assert_eq!(beta["autoDownload"], false);
        assert_eq!(beta["customFeedUrl"], "http://127.0.0.1:4173/latest.json");
        let expected_beta = next_version(ACTUAL_VERSION, "beta");
        assert_eq!(beta["latestVersion"], expected_beta);
        let checked = check(&dir).expect("check");
        assert_eq!(checked["release"]["version"], expected_beta);
        let switched = update_prefs(&dir, &json!({ "channel": "stable", "customFeedUrl": "" }))
            .expect("switch");
        assert_eq!(switched["channel"], "stable");
        assert_eq!(switched["customFeedUrl"], "");
        assert!(switched["release"].is_null());
        assert_eq!(
            switched["latestVersion"],
            next_version(ACTUAL_VERSION, "stable")
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn install_requires_ready_release() {
        let dir = temp_dir("guard");
        assert!(install(&dir).is_err());
        assert!(download(&dir).is_err());
        let _ = check(&dir).expect("check");
        assert!(install(&dir).is_err());
        let _ = download(&dir).expect("download");
        let cancelled = cancel_download(&dir).expect("cancel");
        assert_eq!(cancelled["release"]["phase"], "available");
        assert!(install(&dir).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn source_preferences_survive_reset_and_app_upgrade() {
        let dir = temp_dir("sources");
        update_prefs(
            &dir,
            &json!({
                "updateSource": "cnb", "cnbRepo": " team/PiDeck ", "autoFallback": false
            }),
        )
        .expect("source prefs");
        let _ = check(&dir).expect("check");
        let switched = update_prefs(&dir, &json!({ "updateSource": "atomgit" })).expect("switch");
        assert!(switched["release"].is_null());
        assert_eq!(switched["lastCheckAt"], 0.0);
        let mut state = load(&dir);
        state.base_version = "0.0.0".to_owned();
        save(&dir, &state).expect("old app");
        let upgraded = load(&dir);
        assert_eq!(upgraded.update_source, "atomgit");
        assert_eq!(upgraded.cnb_repo, "team/PiDeck");
        assert!(!upgraded.auto_fallback);
        let reset = reset(&dir).expect("reset");
        assert_eq!(reset["updateSource"], "atomgit");
        assert_eq!(reset["cnbRepo"], "team/PiDeck");
        assert_eq!(reset["autoFallback"], false);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn invalid_sources_do_not_change_persisted_preferences() {
        let dir = temp_dir("invalid-sources");
        for payload in [
            json!({ "updateSource": "unknown" }),
            json!({ "updateSource": "cnb" }),
            json!({ "cnbRepo": "team/../PiDeck" }),
            json!({ "cnbRepo": "https://cnb.cool/team/PiDeck" }),
            json!({ "customFeedUrl": "file:///latest.json" }),
            json!({ "customFeedUrl": "https://user@example.com/latest.json" }),
        ] {
            assert!(update_prefs(&dir, &payload).is_err());
            assert_eq!(load(&dir).update_source, "atomgit");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn existing_custom_source_is_preserved_without_new_fields() {
        let dir = temp_dir("legacy-source");
        std::fs::write(
            state_file(&dir),
            json!({
                "baseVersion": ACTUAL_VERSION,
                "customFeedUrl": "http://127.0.0.1:4173/latest.json"
            })
            .to_string(),
        )
        .expect("legacy state");
        let state = load(&dir);
        assert_eq!(state.update_source, "custom");
        assert!(state.auto_fallback);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn updater_status(dir: &Path) -> Value {
        status(dir).expect("status")
    }
}
