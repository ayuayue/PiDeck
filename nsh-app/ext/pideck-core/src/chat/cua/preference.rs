//! Desktop opt-in lives separately so a stale settings save cannot undo an emergency stop.
use super::{EMERGENCY_EPOCH, Mutex, Ordering, OverlayPalette, Path, Value, hotkey, json};
use std::{fs, path::PathBuf};

const SUPPORTED: bool = cfg!(all(windows, target_arch = "x86_64"));
static GLOBAL: Mutex<Option<Preference>> = Mutex::new(None);

struct Preference {
    file: PathBuf,
    enabled: bool,
    hotkey: Option<hotkey::Lease>,
    palette: OverlayPalette,
    save_failed: bool,
}

impl Preference {
    fn load(dir: &Path) -> Self {
        let file = dir.join("computer-use.enabled");
        let enabled = SUPPORTED && fs::read(&file).is_ok_and(|v| v == b"enabled");
        Self {
            file,
            enabled,
            hotkey: enabled.then(hotkey::Lease::acquire).and_then(Result::ok),
            palette: OverlayPalette::default(),
            save_failed: false,
        }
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
    if let Some(value) = body.get("enabled") {
        let enabled = value.as_bool().ok_or("无效的电脑操作设置")?;
        if enabled && !SUPPORTED {
            return Err("电脑操作仅支持 Windows x64".into());
        }
        pref.set(enabled)?;
    }
    let status = json!({"supported":SUPPORTED, "enabled":pref.enabled,
        "hotkey":pref.hotkey.is_some(), "saveFailed":pref.save_failed});
    drop(slot);
    if body["enabled"] == false {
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
        hotkey: pref.hotkey.is_some(),
        palette: pref.palette,
    })
}

#[cfg(all(test, windows, target_arch = "x86_64"))]
mod tests {
    use super::*;

    #[test]
    fn only_explicit_persisted_opt_in_survives_reload() {
        let dir = std::env::temp_dir().join(format!("cua-pref-{}", getrandom::u64().unwrap()));
        let mut pref = Preference::load(&dir);
        assert!(!pref.enabled);
        pref.set(true).unwrap();
        assert!(Preference::load(&dir).enabled);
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
