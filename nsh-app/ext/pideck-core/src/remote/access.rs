//! One-use invitations → local confirmation → opaque device cookies. No browser can approve itself.
use base64::prelude::*;
use qrcodegen::{QrCode, QrCodeEcc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::PathBuf,
    time::{Instant, SystemTime, UNIX_EPOCH},
};

use super::{ApiError, ApiResult, console::Consoles};

const MONTH: u64 = 30 * 86400 * 1000;
pub(super) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub(super) fn secret() -> Result<String, String> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| "系统随机数不可用")?;
    Ok(BASE64_URL_SAFE_NO_PAD.encode(bytes))
}

fn digits(width: usize) -> Result<String, String> {
    let n = getrandom::u64().map_err(|_| "系统随机数不可用")? % 10u64.pow(width as u32);
    Ok(format!("{n:0width$}"))
}

fn qr(url: &str) -> Result<String, String> {
    let code = QrCode::encode_text(url, QrCodeEcc::Medium).map_err(|_| "地址过长")?;
    let side = (code.size() + 8) * 6;
    let mut pixels = Vec::with_capacity((side * side) as usize);
    for y in 0..side {
        for x in 0..side {
            pixels.push(if code.get_module(x / 6 - 4, y / 6 - 4) {
                0
            } else {
                255
            });
        }
    }
    let mut bytes = Vec::new();
    png::Encoder::new(&mut bytes, side as u32, side as u32)
        .write_header()
        .and_then(|mut out| out.write_image_data(&pixels))
        .map_err(|_| "二维码生成失败")?;
    Ok(format!(
        "data:image/png;base64,{}",
        BASE64_STANDARD.encode(bytes)
    ))
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Rights {
    pub read_only: bool,
    pub upload: bool,
    pub git_write: bool,
    pub edit: bool,
    pub terminal: bool,
    pub git_sync: bool,
    pub expires_at: u64,
}
impl Rights {
    pub fn check(self, op: &str) -> ApiResult<()> {
        if self.read_only {
            return Err(ApiError(403, "此设备只有查看权限".into()));
        }
        match op {
            "editRead" | "editSave" if !self.edit => {
                Err(ApiError(403, "请在电脑上允许此设备编辑文件".into()))
            }
            "termOpen" | "termPoll" | "termInput" | "termClose" if !self.terminal => {
                Err(ApiError(403, "请在电脑上允许此设备使用终端".into()))
            }
            "gitPull" | "gitPush" if !self.git_sync => {
                Err(ApiError(403, "请在电脑上允许此设备同步 Git".into()))
            }
            "upload" if !self.upload => Err(ApiError(403, "请在电脑上允许此设备上传文件".into())),
            "stage" | "unstage" | "commit" if !self.git_write => {
                Err(ApiError(403, "请在电脑上允许此设备写入 Git".into()))
            }
            _ => Ok(()),
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Device {
    id: String,
    name: String,
    #[serde(default)]
    note: String,
    #[serde(default)]
    upload: bool,
    #[serde(default)]
    git_write: bool,
    #[serde(default)]
    edit: bool,
    #[serde(default)]
    terminal: bool,
    #[serde(default)]
    git_sync: bool,
    digest: [u8; 32],
    origin: String,
    read_only: bool,
    last_seen: u64,
    expires: u64,
    lan: bool,
}

impl Device {
    fn rights(&self) -> Rights {
        Rights {
            read_only: self.read_only,
            upload: !self.read_only && self.upload,
            git_write: !self.read_only && self.git_write,
            edit: !self.read_only && self.edit,
            terminal: !self.read_only && self.terminal,
            git_sync: !self.read_only && self.git_sync,
            expires_at: self.expires,
        }
    }
}

struct Invitation {
    code: String,
    qr: String,
    expires: u64,
    attempts: u8,
}
struct Pending {
    id: String,
    name: String,
    number: String,
    ticket: String,
    expires: u64,
    approved: Option<bool>,
}

pub(super) struct Access {
    file: PathBuf,
    origin: String,
    devices: Vec<Device>,
    pub consoles: Consoles,
    invite: Option<Invitation>,
    pending: Option<Pending>,
    attempts: Vec<Instant>,
    activity_dirty: bool,
    last_flush: Instant,
}

impl Access {
    pub fn load(file: PathBuf) -> Result<Self, String> {
        let mut devices: Vec<Device> = match fs::read(&file) {
            Ok(raw) => serde_json::from_slice(&raw).map_err(|_| "配对记录损坏，已禁止远程连接")?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => vec![],
            Err(_) => return Err("无法读取配对记录".into()),
        };
        devices.retain(|d| !d.lan && d.expires > now());
        Ok(Self {
            file,
            devices,
            consoles: Consoles::default(),
            origin: String::new(),
            invite: None,
            pending: None,
            attempts: vec![],
            activity_dirty: false,
            last_flush: Instant::now(),
        })
    }

    fn save(&self) -> Result<(), String> {
        let entries: Vec<_> = self.devices.iter().filter(|d| !d.lan).collect();
        let data = serde_json::to_vec(&entries).map_err(|_| "无法编码配对记录")?;
        let tmp = self.file.with_extension(format!("{}.tmp", secret()?));
        fs::create_dir_all(self.file.parent().ok_or("无效的状态目录")?)
            .map_err(|_| "无法访问配对目录")?;
        fs::write(&tmp, data)
            .and_then(|_| fs::rename(&tmp, &self.file))
            .map_err(|_| {
                let _ = fs::remove_file(tmp);
                "无法保存配对记录".into()
            })
    }

    // Never serialize a stale set of grants just to update activity timestamps.
    fn flush_activity(&mut self) {
        if !self.activity_dirty {
            return;
        }
        self.last_flush = Instant::now();
        let Ok(mut disk) = Self::load(self.file.clone()) else {
            return;
        };
        let mut changed = false;
        for entry in &mut disk.devices {
            if let Some(current) = self
                .devices
                .iter()
                .find(|d| d.id == entry.id && d.last_seen > entry.last_seen)
            {
                entry.last_seen = current.last_seen;
                changed = true;
            }
        }
        // Activity is advisory. A failed timestamp write must not invalidate an otherwise valid session.
        self.activity_dirty = changed && disk.save().is_err();
    }

    pub fn stop(&mut self) {
        self.flush_activity();
        self.consoles.clear();
        self.origin.clear();
        self.invite = None;
        self.pending = None;
        self.devices.retain(|d| !d.lan);
    }

    pub fn start(&mut self, origin: &str) -> Result<(), String> {
        self.stop();
        self.origin = origin.to_owned();
        self.refresh()
    }

    pub fn refresh(&mut self) -> Result<(), String> {
        if self.origin.is_empty() {
            return Err("请先启动远程连接".into());
        }
        let code = digits(8)?;
        let qr = qr(&format!("{}/#pair={code}", self.origin))?;
        self.pending = None;
        self.invite = Some(Invitation {
            code,
            qr,
            expires: now() + 120_000,
            attempts: 0,
        });
        Ok(())
    }

    pub fn expire(&mut self) {
        self.consoles.expire();
        let t = now();
        self.devices.retain(|d| d.expires > t);
        if self.pending.as_ref().is_some_and(|p| p.expires <= t) {
            self.pending = None;
        }
        if self
            .invite
            .as_ref()
            .is_some_and(|p| p.expires <= t || p.attempts >= 6)
        {
            self.invite = None;
        }
    }

    pub fn status(&mut self, out: &mut Value) {
        self.expire();
        if let Some(inv) = &self.invite {
            out["code"] = json!(inv.code);
            out["qr"] = json!(inv.qr);
            out["expiresAt"] = json!(inv.expires);
        }
        if let Some(p) = &self.pending
            && p.approved.is_none()
        {
            out["pending"] =
                json!({"id":p.id,"name":p.name,"number":p.number,"expiresAt":p.expires});
        }
        out["devices"] = Value::Array(
            self.devices
                .iter()
                .map(|d| {
                    json!({
                        "id":d.id,"name":d.name,"readOnly":d.read_only,"lastSeen":d.last_seen,
                        "note":d.note,"upload":d.rights().upload,"gitWrite":d.rights().git_write,"expiresAt":d.expires,
                        "edit":d.rights().edit,"terminal":d.rights().terminal,"gitSync":d.rights().git_sync,
                        "mode":if d.lan {"lan"} else {"tailscale"},
                        "online":self.origin==d.origin && now().saturating_sub(d.last_seen)<30_000
                    })
                })
                .collect(),
        );
    }

    pub fn pair(&mut self, body: &Value) -> ApiResult<Value> {
        self.expire();
        self.attempts.retain(|t| t.elapsed().as_secs() < 60);
        if self.attempts.len() >= 12 {
            return Err(ApiError(429, "尝试次数过多，请稍后重试".into()));
        }
        self.attempts.push(Instant::now());
        let invalid = || ApiError(403, "配对码无效或已过期，请在电脑上刷新".into());
        let invite = self.invite.as_mut().ok_or_else(invalid)?;
        invite.attempts += 1;
        if body["code"] != invite.code {
            return Err(invalid());
        }
        if self.devices.len() >= 32 {
            return Err(ApiError(409, "设备已满，请先移除旧设备".into()));
        }
        let name: String = body["name"]
            .as_str()
            .unwrap_or("")
            .trim()
            .chars()
            .filter(|c| {
                !c.is_control() && !matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
            })
            .take(48)
            .collect();
        let p = Pending {
            id: secret()?,
            name: if name.is_empty() {
                "浏览器".into()
            } else {
                name
            },
            number: digits(6)?,
            ticket: secret()?,
            expires: now() + 60_000,
            approved: None,
        };
        let reply = json!({"number":p.number,"ticket":p.ticket});
        self.invite = None;
        self.pending = Some(p);
        Ok(reply)
    }

    pub fn decide(&mut self, id: &str, allow: bool, read_only: bool) -> Result<(), String> {
        self.expire();
        let p = self
            .pending
            .as_mut()
            .filter(|p| p.id == id && p.approved.is_none())
            .ok_or("请求已失效")?;
        if allow {
            p.approved = Some(read_only);
        } else {
            self.pending = None;
        }
        Ok(())
    }

    pub fn confirm(&mut self, body: &Value) -> ApiResult<Option<String>> {
        self.expire();
        let p = self
            .pending
            .as_ref()
            .filter(|p| body["ticket"] == p.ticket)
            .ok_or_else(|| ApiError(403, "请求已拒绝或过期，请重新配对".into()))?;
        let Some(read_only) = p.approved else {
            return Ok(None);
        };
        let token = secret()?;
        let lan = self.origin.starts_with("http:");
        self.devices.push(Device {
            id: p.id.clone(),
            name: p.name.clone(),
            origin: self.origin.clone(),
            lan,
            note: String::new(),
            upload: false,
            git_write: false,
            edit: false,
            terminal: false,
            git_sync: false,
            digest: Sha256::digest(token.as_bytes()).into(),
            read_only,
            last_seen: now(),
            expires: now() + if lan { 3_600_000 } else { MONTH },
        });
        if !lan && let Err(e) = self.save() {
            self.devices.pop();
            return Err(e.into());
        }
        self.pending = None;
        Ok(Some(token))
    }

    pub fn identify(&mut self, token: &str) -> ApiResult<(String, Rights)> {
        let digest: [u8; 32] = Sha256::digest(token.as_bytes()).into();
        let d = self
            .devices
            .iter_mut()
            .find(|d| d.origin == self.origin && d.expires > now() && d.digest == digest)
            .ok_or_else(ApiError::unauthorized)?;
        d.last_seen = now();
        let result = (d.id.clone(), d.rights());
        if !d.lan {
            self.activity_dirty = true;
            if self.last_flush.elapsed().as_secs() >= 60 {
                self.flush_activity();
            }
        }
        Ok(result)
    }

    pub fn update(&mut self, id: &str, data: &Value) -> Result<(), String> {
        self.expire();
        let flag = |key: &str| data[key].as_bool().ok_or("设备权限无效");
        let read_only = flag("readOnly")?;
        let upload = flag("upload")?;
        let git_write = flag("gitWrite")?;
        let optional = |key: &str| {
            if data.get(key).is_some() {
                flag(key)
            } else {
                Ok(false)
            }
        };
        let edit = optional("edit")?;
        let terminal = optional("terminal")?;
        let git_sync = optional("gitSync")?;
        let note = data["note"].as_str().ok_or("设备备注无效")?.trim();
        if note.chars().count() > 64
            || note.chars().any(|c| {
                c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
            })
        {
            return Err("备注限 64 字，不能包含控制字符".into());
        }
        let index = self
            .devices
            .iter()
            .position(|d| d.id == id)
            .ok_or("设备已过期或已撤销，请重新配对")?;
        let d = &mut self.devices[index];
        let previous = d.clone();
        d.note = note.into();
        d.read_only = read_only;
        d.upload = !read_only && upload;
        d.git_write = !read_only && git_write;
        d.edit = !read_only && edit;
        d.terminal = !read_only && terminal;
        d.git_sync = !read_only && git_sync;
        if !d.lan
            && let Err(e) = self.save()
        {
            self.devices[index] = previous;
            return Err(e);
        }
        if read_only || !terminal {
            self.consoles.revoke(id);
        }
        Ok(())
    }

    pub fn revoke(&mut self, id: &str) -> Result<(), String> {
        let Some(index) = self.devices.iter().position(|d| d.id == id) else {
            return Ok(());
        };
        let d = self.devices.remove(index);
        if !d.lan
            && let Err(e) = self.save()
        {
            self.devices.push(d);
            return Err(e);
        }
        self.consoles.revoke(id);
        Ok(())
    }
}
