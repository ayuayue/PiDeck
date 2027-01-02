use super::{Entries, MAX_BYTES, Preferences, Request, Snapshot};
use crate::settings;
use serde_json::{Value, json};
use std::{
    fs,
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

const IO_ERROR: &str = "无法写入配置，请检查文件权限与可用空间";
const CONFIG_LIMIT: usize = 8 * 1024 * 1024;

fn read(path: &Path, limit: usize) -> Result<Option<Vec<u8>>, String> {
    match path.symlink_metadata() {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Ok(meta) if meta.is_file() => (),
        _ => return Err("请选择可访问的普通文件".into()),
    }
    let mut data = Vec::new();
    fs::File::open(path)
        .and_then(|f| f.take(limit as u64 + 1).read_to_end(&mut data))
        .map_err(|_| "读取配置文件失败")?;
    if data.len() > limit {
        return Err("配置文件过大".into());
    }
    Ok(Some(data))
}

pub(super) fn read_backup(path: &Path) -> Result<Vec<u8>, String> {
    read(path, MAX_BYTES)?.ok_or_else(|| "找不到配置文件".into())
}

fn stage(path: &Path, bytes: &[u8]) -> Result<NamedTempFile, String> {
    let parent = path.parent().ok_or(IO_ERROR)?;
    fs::create_dir_all(parent).map_err(|_| IO_ERROR)?;
    let mut tmp = NamedTempFile::new_in(parent).map_err(|_| IO_ERROR)?;
    tmp.write_all(bytes)
        .and_then(|_| tmp.as_file().sync_all())
        .map_err(|_| IO_ERROR)?;
    Ok(tmp)
}

pub(super) fn export(path: &Path, bytes: &[u8]) -> Result<(), String> {
    stage(path, bytes)?.persist_noclobber(path).map_err(|e| {
        if e.error.kind() == ErrorKind::AlreadyExists {
            "文件已存在，请使用新文件名"
        } else {
            IO_ERROR
        }
    })?;
    Ok(())
}

struct Document {
    path: PathBuf,
    raw: Option<Vec<u8>>,
    root: Entries,
}

impl Document {
    fn load(path: PathBuf, enabled: bool) -> Result<Self, String> {
        let raw = if enabled {
            read(&path, CONFIG_LIMIT)?
        } else {
            None
        };
        let root = match &raw {
            Some(bytes) => {
                serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes))
                    .map_err(|_| "本地配置不是有效的 JSON 对象，请先修复")?
            }
            None => Entries::new(),
        };
        Ok(Self { path, raw, root })
    }

    fn section(&self, key: &str) -> Result<Entries, String> {
        match self.root.get(key) {
            None => Ok(Entries::new()),
            Some(Value::Object(map)) => Ok(map.clone()),
            _ => Err("本地 models.json 格式错误".into()),
        }
    }

    fn restore(&self) -> Result<(), String> {
        match &self.raw {
            Some(bytes) => {
                stage(&self.path, bytes)?
                    .persist(&self.path)
                    .map_err(|_| IO_ERROR)?;
            }
            None => fs::remove_file(&self.path).map_err(|_| IO_ERROR)?,
        }
        Ok(())
    }
}

pub(super) struct Files {
    models: Document,
    auth: Document,
    prefs: Option<Document>,
    importing: bool,
}

impl Files {
    pub(super) fn load(
        agent: &Path,
        state: &Path,
        req: &Request,
        importing: bool,
    ) -> Result<Self, String> {
        // For imports, detect cross-file name collisions even if only one side is selected.
        let pair = importing && (req.providers || req.auth);
        Ok(Self {
            models: Document::load(agent.join("models.json"), pair || req.providers)?,
            auth: Document::load(agent.join("auth.json"), pair || req.auth)?,
            prefs: if req.preferences {
                Some(Document::load(settings::state_file(state), true)?)
            } else {
                None
            },
            importing,
        })
    }

    pub(super) fn snapshot(&self) -> Result<Snapshot, String> {
        let mut providers = self.models.section("providers")?;
        let mut groups = self.models.section("pideckGroups")?;
        let mut auth = self.auth.root.clone();
        if !self.importing {
            for entries in [&mut providers, &mut auth] {
                entries.retain(|name, _| !name.eq_ignore_ascii_case("tokendance"));
            }
            groups.retain(|id, group| providers.contains_key(id) && !group.is_null());
        }
        let preferences = if let Some(file) = &self.prefs {
            let prefs: settings::SettingsFile =
                serde_json::from_value(Value::Object(file.root.clone()))
                    .map_err(|_| "本地 PiDeck 设置无效")?;
            Some(Preferences {
                language: prefs.language,
                theme: prefs.theme,
            })
        } else {
            None
        };
        Ok(Snapshot {
            providers,
            groups,
            auth,
            preferences,
        })
    }

    pub(super) fn apply(self, next: &Snapshot) -> Result<(), String> {
        let mut models = self.models.root.clone();
        for (key, section) in [
            ("providers", &next.providers),
            ("pideckGroups", &next.groups),
        ] {
            if !section.is_empty() || models.contains_key(key) {
                models.insert(key.into(), Value::Object(section.clone()));
            }
        }
        let mut changes = vec![(&self.models, models), (&self.auth, next.auth.clone())];
        if let (Some(file), Some(prefs)) = (&self.prefs, &next.preferences) {
            let mut root = file.root.clone();
            let previous = self.snapshot()?.preferences;
            if previous.as_ref() != Some(prefs) {
                root.insert("theme".into(), json!(prefs.theme));
                root.insert("language".into(), json!(prefs.language));
                changes.push((file, root));
            }
        }
        // Stage all files before the first rename. On failure restore only our
        // writes, never clobber an external pi credential refresh.
        let mut staged = Vec::new();
        for (doc, root) in changes {
            if root == doc.root {
                continue;
            }
            let bytes = serde_json::to_vec_pretty(&root).map_err(|_| IO_ERROR)?;
            if bytes.len() > CONFIG_LIMIT {
                return Err("合并后配置文件过大".into());
            }
            staged.push((doc, stage(&doc.path, &bytes)?, bytes));
        }
        let mut done: Vec<(&Document, Vec<u8>)> = Vec::new();
        for (doc, tmp, bytes) in staged {
            let result = read(&doc.path, CONFIG_LIMIT).and_then(|now| {
                if now != doc.raw {
                    return Err("本地配置已改变，请重新预览".into());
                }
                tmp.persist(&doc.path).map_err(|_| IO_ERROR.to_owned())?;
                Ok(())
            });
            if let Err(error) = result {
                let mut failed = false;
                for (prev, written) in done.into_iter().rev() {
                    if !matches!(read(&prev.path, CONFIG_LIMIT), Ok(Some(s)) if s == written)
                        || prev.restore().is_err()
                    {
                        failed = true;
                    }
                }
                return Err(if failed {
                    "恢复未全部成功，请检查本地供应商、Auth 与偏好设置".into()
                } else {
                    error
                });
            }
            done.push((doc, bytes));
        }
        Ok(())
    }
}
