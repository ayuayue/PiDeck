//! Desktop opt-in lives separately so a stale settings save cannot undo an emergency stop.
use super::policy::Policy;
use super::{EMERGENCY_EPOCH, Mutex, Ordering, OverlayPalette, Path, Value, hotkey, json};
use std::{fs, path::PathBuf, sync::Arc};

const POLICY: &str = "computer-use-policy.json";

pub(in crate::chat) const SUPPORTED: bool = cfg!(any(
    all(windows, target_arch = "x86_64"),
    target_os = "macos",
    target_os = "linux"
));
static GLOBAL: Mutex<Option<Preference>> = Mutex::new(None);

struct Preference {
    file: PathBuf,
    policy: Arc<Policy>,
    policy_error: bool,
    enabled: bool,
    hotkey: Option<hotkey::Lease>,
    palette: OverlayPalette,
    save_failed: bool,
}

impl Preference {
    fn load(dir: &Path) -> Self {
        let file = dir.join("computer-use.enabled");
        let enabled = SUPPORTED && fs::read(&file).is_ok_and(|v| v == b"enabled");
        let policy = match fs::read(dir.join(POLICY)) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .ok()
                .and_then(|v| Policy::parse(v).ok()),
            // Existing installations opted into prompts, not automatic desktop reads.
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let mut policy = Policy::default();
                policy.auto_read = cfg!(windows) && !enabled;
                Some(policy)
            }
            Err(_) => None,
        };
        let policy_error = policy.is_none();
        let enabled = enabled && !policy_error;
        Self {
            file,
            policy: Arc::new(policy.unwrap_or_default()),
            policy_error,
            enabled,
            hotkey: enabled.then(hotkey::Lease::acquire).and_then(Result::ok),
            palette: OverlayPalette::default(),
            save_failed: false,
        }
    }

    fn save_policy(&mut self, policy: Policy) -> Result<(), String> {
        let path = self.file.with_file_name(POLICY);
        let tmp = path.with_extension(format!("{}.tmp", std::process::id()));
        let data = serde_json::to_vec(&policy).map_err(|e| e.to_string())?;
        fs::create_dir_all(path.parent().unwrap())
            .and_then(|_| fs::write(&tmp, data))
            .and_then(|_| fs::rename(&tmp, &path))
            .map_err(|_| {
                let _ = fs::remove_file(&tmp);
                "无法保存电脑操作权限，原权限未变"
            })?;
        self.policy = Arc::new(policy);
        Ok(())
    }

    fn set(&mut self, enabled: bool) -> Result<(), String> {
        if enabled {
            fs::create_dir_all(self.file.parent().unwrap())
                .and_then(|_| fs::write(&self.file, b"enabled"))
                .map_err(|_| "无法保存电脑操作设置，未开启")?;
            self.enabled = true;
            if self.hotkey.is_none() {
                self.hotkey = hotkey::Lease::acquire().ok();
            }
            self.save_failed = false;
        } else {
            // Publish cancellation before any disk access or runtime locks.
            EMERGENCY_EPOCH.fetch_add(1, Ordering::AcqRel);
            self.enabled = false;
            self.hotkey = None;
            self.save_failed = match fs::remove_file(&self.file) {
                Ok(()) => false,
                Err(e) => e.kind() != std::io::ErrorKind::NotFound,
            };
        }
        Ok(())
    }
}

fn preference<'a>(slot: &'a mut Option<Preference>, dir: &Path) -> &'a mut Preference {
    if slot.as_ref().is_none_or(|p| p.file.parent() != Some(dir)) {
        *slot = Some(Preference::load(dir));
    }
    slot.as_mut().unwrap()
}

pub fn computer_settings(dir: &Path, body: &Value) -> Result<Value, String> {
    let mut slot = GLOBAL.lock().unwrap();
    let pref = preference(&mut slot, dir);
    if let Some(palette) = OverlayPalette::parse(&body["palette"]) {
        pref.palette = palette;
    }
    let mut retire = false;
    if body["enabled"] == false {
        pref.set(false)?;
        retire = true;
    } else if body.get("enabled").is_some() || body.get("policy").is_some() {
        if !SUPPORTED || pref.policy_error || body.get("enabled").is_some_and(|v| v != true) {
            return Err("无法应用电脑操作设置".into());
        }
        let enable = body["enabled"] == true && !pref.enabled;
        if let Some(value) = body.get("policy") {
            let policy = Policy::parse(value.clone())?;
            if enable || policy != *pref.policy {
                pref.save_policy(policy)?;
                if pref.enabled {
                    EMERGENCY_EPOCH.fetch_add(1, Ordering::AcqRel);
                    retire = true;
                }
            }
        } else if enable && !dir.join(POLICY).try_exists().map_err(|e| e.to_string())? {
            // Older clients have no disclosure for automatic reads.
            pref.save_policy(Policy::default())?;
        }
        if enable {
            pref.set(true)?;
        }
    }
    let status = json!({"supported":SUPPORTED,"platform":std::env::consts::OS, "enabled":pref.enabled,
        "hotkey":pref.hotkey.is_some(), "saveFailed":pref.save_failed,
        "policy":*pref.policy,"policyError":pref.policy_error});
    drop(slot);
    if retire {
        super::retire_expired();
    }
    Ok(status)
}

#[cfg(windows)]
pub(super) fn emergency_stop() {
    if let Some(pref) = GLOBAL.lock().unwrap().as_mut() {
        let _ = pref.set(false);
    }
    super::retire_expired();
}

#[cfg_attr(test, derive(Default))]
pub(in crate::chat) struct Permit {
    pub(super) epoch: u64,
    pub(super) dir: PathBuf,
    pub(super) policy: Arc<Policy>,
    pub(super) hotkey: bool,
    pub(super) palette: OverlayPalette,
}

pub(in crate::chat) fn permit(dir: &Path, desktop: bool) -> Option<Permit> {
    if !desktop || !SUPPORTED {
        return None;
    }
    let mut slot = GLOBAL.lock().unwrap();
    let pref = preference(&mut slot, dir);
    pref.enabled.then(|| Permit {
        epoch: EMERGENCY_EPOCH.load(Ordering::Acquire),
        dir: dir.to_path_buf(),
        policy: pref.policy.clone(),
        hotkey: pref.hotkey.is_some(),
        palette: pref.palette,
    })
}

// A rule granted from the approval card must not advance EMERGENCY_EPOCH: the job it
// just approved still belongs to the current epoch.
pub(super) fn allow_app(dir: &Path, app: &str) -> Result<Arc<Policy>, String> {
    let mut slot = GLOBAL.lock().unwrap();
    let pref = preference(&mut slot, dir);
    if !pref.enabled || pref.policy_error {
        return Err("电脑操作未开启".into());
    }
    let next = pref.policy.with_allow(app)?;
    pref.save_policy(next)?;
    Ok(pref.policy.clone())
}

#[cfg(all(test, windows, target_arch = "x86_64"))]
mod tests {
    use super::*;

    #[test]
    fn only_explicit_persisted_opt_in_survives_reload() {
        let dir = std::env::temp_dir().join(format!("cua-pref-{}", getrandom::u64().unwrap()));
        let mut pref = Preference::load(&dir);
        assert!(!pref.enabled && pref.policy.auto_read);
        pref.set(true).unwrap();
        let legacy = Preference::load(&dir);
        assert!(legacy.enabled && !legacy.policy.auto_read);
        let policy = Policy::parse(json!({"autoRead":true,"rules":{"demo.exe":"block"}})).unwrap();
        pref.save_policy(policy.clone()).unwrap();
        assert_eq!(*Preference::load(&dir).policy, policy);
        let tmp = dir
            .join(POLICY)
            .with_extension(format!("{}.tmp", std::process::id()));
        fs::create_dir(&tmp).unwrap();
        assert!(pref.save_policy(Policy::default()).is_err());
        assert_eq!(*pref.policy, policy);
        assert_eq!(*Preference::load(&dir).policy, policy);
        fs::write(dir.join(POLICY), b"{}").unwrap();
        let broken = Preference::load(&dir);
        assert!(broken.policy_error && !broken.enabled);
        fs::remove_file(dir.join(POLICY)).unwrap();
        fs::write(&pref.file, b"enable").unwrap();
        assert!(!Preference::load(&dir).enabled);
        fs::remove_file(&pref.file).unwrap();
        fs::create_dir(&pref.file).unwrap();
        let mut blocked = Preference::load(&dir);
        assert!(blocked.set(true).is_err());
        assert!(!blocked.enabled && blocked.hotkey.is_none());
        fs::remove_dir_all(dir).unwrap();
    }
}
