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
        let keep_channel = state.channel.clone();
        let keep_auto_check = state.auto_check;
        let keep_auto_download = state.auto_download;
        let keep_custom_feed_url = state.custom_feed_url.clone();
        state = UpdateState::default();
        state.channel = normalize_channel(&keep_channel);
        state.auto_check = keep_auto_check;
        state.auto_download = keep_auto_download;
        state.custom_feed_url = keep_custom_feed_url;
    }
    if state.installed_version.trim().is_empty() {
        state.installed_version = ACTUAL_VERSION.to_owned();
    }
    if state.installed_build == 0 {
        state.installed_build = 1;
    }
    state.channel = normalize_channel(&state.channel);
    state.schema = 1;
    state
}

pub fn save(state_dir: &Path, state: &UpdateState) -> Result<(), String> {
    std::fs::create_dir_all(state_dir).map_err(|e| format!("创建更新状态目录失败: {e}"))?;
    let path = state_file(state_dir);
    let tmp = state_dir.join(format!("{UPDATE_FILE}.{}.tmp", std::process::id()));
    let raw = serde_json::to_string_pretty(state).map_err(|e| format!("序列化更新状态失败: {e}"))?;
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
    let (major, minor, patch, pre) = parse_core(current).unwrap_or_else(|| (0, 1, 0, String::new()));
    if normalize_channel(channel) == "beta" {
        if let Some(number) = pre.strip_prefix("beta.").and_then(|n| n.parse::<u64>().ok()) {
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
    let channel = state.channel.clone();
    let auto_check = state.auto_check;
    let auto_download = state.auto_download;
    let custom_feed_url = state.custom_feed_url.clone();
    state = UpdateState::default();
    state.channel = channel;
    state.auto_check = auto_check;
    state.auto_download = auto_download;
    state.custom_feed_url = custom_feed_url;
    save(state_dir, &state)?;
    Ok(state_value(&state))
}

pub fn update_prefs(state_dir: &Path, payload: &Value) -> Result<Value, String> {
    let (mut state, _) = load_status(state_dir)?;
    if let Some(channel) = payload.get("channel").and_then(Value::as_str) {
        let next_channel = normalize_channel(channel);
        if next_channel != state.channel {
            state.channel = next_channel;
            // 通道变化后，之前通道的待安装/已下载版本失效。
            state.release = None;
            state.last_check_at = 0.0;
            state.last_check_result = String::new();
        }
    }
    if let Some(value) = payload.get("autoCheck").and_then(Value::as_bool) {
        state.auto_check = value;
    }
    if let Some(value) = payload.get("autoDownload").and_then(Value::as_bool) {
        state.auto_download = value;
    }
    if let Some(url) = payload.get("customFeedUrl").and_then(Value::as_str) {
        let trimmed = url.trim().to_owned();
        if trimmed != state.custom_feed_url {
            state.custom_feed_url = trimmed;
            state.release = None;
            state.last_check_at = 0.0;
            state.last_check_result = String::new();
        }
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
        assert_eq!(release["release"]["version"], "0.2.0");
        assert_eq!(release["release"]["phase"], "available");
        assert_eq!(release["lastCheckResult"], "available");

        let downloading = download(&dir).expect("download");
        assert_eq!(downloading["release"]["phase"], "downloading");
        assert_eq!(downloading["release"]["progress"], 0.0);

        // 把下载开始时间往前拨，模拟时间流逝后变为 ready。
        let mut state = load(&dir);
        state.release.as_mut().expect("release").started_at = now_ms() - (DOWNLOAD_MS as f64 + 200.0);
        save(&dir, &state).expect("save");
        let ready = updater_status(&dir);
        assert_eq!(ready["release"]["phase"], "ready");
        assert_eq!(ready["release"]["progress"], 100.0);

        let installed = install(&dir).expect("install");
        assert_eq!(installed["currentVersion"], "0.2.0");
        assert_eq!(installed["build"], 2);
        assert_eq!(installed["lastCheckResult"], "installed");
        assert!(installed["release"].is_null());

        let next = check(&dir).expect("check again");
        assert_eq!(next["release"]["version"], "0.3.0");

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
        assert_eq!(beta["latestVersion"], "0.2.0-beta.1");
        let checked = check(&dir).expect("check");
        assert_eq!(checked["release"]["version"], "0.2.0-beta.1");
        let switched = update_prefs(&dir, &json!({ "channel": "stable", "customFeedUrl": "" })).expect("switch");
        assert_eq!(switched["channel"], "stable");
        assert_eq!(switched["customFeedUrl"], "");
        assert!(switched["release"].is_null());
        assert_eq!(switched["latestVersion"], "0.2.0");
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

    fn updater_status(dir: &Path) -> Value {
        status(dir).expect("status")
    }
}