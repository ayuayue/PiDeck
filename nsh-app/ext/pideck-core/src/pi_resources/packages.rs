use super::*;

const FILTERS: [&str; 4] = ["extensions", "skills", "prompts", "themes"];

fn enabled(entry: &Value) -> Option<bool> {
    if FILTERS.iter().all(|k| entry.get(k).is_none()) {
        Some(true)
    } else if FILTERS
        .iter()
        .all(|k| entry[k].as_array().is_some_and(Vec::is_empty))
    {
        Some(false)
    } else {
        None // Respect partial selections made with pi config.
    }
}

pub(super) fn toggle(doc: &mut Value, source: &str, on: bool) -> Result<(), String> {
    let entry = doc["packages"]
        .as_array_mut()
        .and_then(|list| {
            list.iter_mut()
                .find(|v| v.as_str() == Some(source) || v["source"] == source)
        })
        .ok_or("未找到来源")?;
    if enabled(entry).is_none() {
        return Err("此包有自定义资源筛选，请使用 pi config 修改".into());
    }
    if entry.is_string() {
        *entry = json!({"source":source});
    }
    let fields = entry.as_object_mut().ok_or("包配置无效")?;
    for key in FILTERS {
        if on {
            fields.remove(key);
        } else {
            fields.insert(key.into(), json!([]));
        }
    }
    if fields.len() == 1 {
        *entry = json!(source);
    }
    Ok(())
}

// Only accept named registry packages and public GitHub shorthand. Never pass
// arbitrary URLs, flags, file paths or npm aliases from search to a CLI shim.
struct Source<'a> {
    identity: &'a str,
    relative: PathBuf,
    pinned: bool,
    npm: bool,
}

fn parse(source: &str) -> Option<Source<'_>> {
    fn part(s: &str) -> bool {
        !s.is_empty()
            && !s.starts_with(['-', '.', '_'])
            && !s.ends_with('.')
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
    }
    if source.len() > 240 || source.contains("..") {
        return None;
    }
    let npm = source.starts_with("npm:");
    let (identity, pinned) = match source.rsplit_once('@') {
        Some((id, tag)) if id != "npm:" => {
            if !part(tag) {
                return None;
            }
            (id, true)
        }
        _ => (source, false),
    };
    let relative = if npm {
        let name = identity.strip_prefix("npm:")?;
        let valid = match name.strip_prefix('@') {
            Some(pair) => pair
                .split_once('/')
                .is_some_and(|(scope, pkg)| part(scope) && part(pkg)),
            None => part(name),
        };
        if !valid {
            return None;
        }
        Path::new("npm/node_modules").join(name)
    } else {
        let repo = identity.strip_prefix("git:github.com/")?;
        let (owner, name) = repo.split_once('/')?;
        if !part(owner) || !part(name) || name.ends_with(".git") {
            return None;
        }
        Path::new("git/github.com").join(repo)
    };
    Some(Source {
        identity,
        relative,
        pinned,
        npm,
    })
}

pub(super) fn row(root: &Path, source: &str, entry: &Value) -> Value {
    let on = enabled(entry);
    let mut item =
        json!({"id":format!("package:{source}"),"name":source,"package":true,"enabled":on});
    let mut detail = "Pi 包 · 已配置".to_owned();
    if let Some(pkg) = parse(source) {
        let dir = root.join(&pkg.relative);
        let manifest = config(&dir.join("package.json")).unwrap_or_default();
        let installed = if pkg.npm {
            manifest["name"] == &pkg.identity[4..] && manifest["version"].is_string()
        } else {
            dir.join(".git").exists()
        };
        item["identity"] = json!(pkg.identity);
        item["installed"] = json!(installed);
        item["updatable"] = json!(installed && !pkg.pinned);
        if installed {
            detail = "Pi 包 · 已安装".into();
            if let Some(version) = manifest["version"].as_str() {
                detail.push_str(&format!(" · v{version}"));
            }
        } else {
            detail.push_str(" · 未检测到本机副本");
        }
    }
    if on.is_none() {
        detail.push_str(" · 自定义筛选（pi config）");
    }
    item["detail"] = json!(detail);
    item
}

pub(super) fn check_new(doc: &Value, source: &str) -> Result<(), String> {
    let pkg = parse(source).ok_or("请输入有效的 npm 包名或 git:github.com/组织/仓库")?;
    for v in array(doc, "packages")? {
        let old = v
            .as_str()
            .or_else(|| v["source"].as_str())
            .unwrap_or_default();
        if old
            .strip_prefix(pkg.identity)
            .is_some_and(|tail| tail.is_empty() || tail.starts_with('@'))
        {
            return Err("该包已配置，请在已配置列表管理".into());
        }
    }
    Ok(())
}

pub(crate) fn change(
    root: &Path,
    payload: &Value,
    settings: &crate::settings::SettingsFile,
) -> Result<Value, String> {
    let _guard = EDIT.lock().map_err(|_| "配置锁不可用")?;
    let file = root.join("settings.json");
    let raw = read(&file)?;
    if payload["version"] != revision(raw.as_deref().unwrap_or_default()) {
        return Err("配置已变化，请刷新后重试".into());
    }
    let doc = parse_config(&file, raw.as_deref())?;
    let source = payload["source"].as_str().ok_or("缺少包来源")?;
    let pkg = parse(source).ok_or("不支持此包来源")?;
    let verb = payload["action"].as_str().unwrap_or_default();
    match verb {
        "install" => check_new(&doc, source)?,
        "remove" | "update" => {
            let rows = items(root, "extensions", &doc)?;
            let row = rows
                .iter()
                .find(|r| r["identity"] == pkg.identity && r["name"] == source)
                .ok_or("包未配置")?;
            if row["installed"] != true || (verb == "update" && pkg.pinned) {
                return Err("未检测到安装或版本已固定".into());
            }
        }
        _ => return Err("不支持的包操作".into()),
    }
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let root = std::path::absolute(root).map_err(|e| e.to_string())?;
    if root
        .join(&pkg.relative)
        .ancestors()
        .take_while(|p| *p != root)
        .any(Path::is_symlink)
    {
        return Err("请在终端管理链接目录中的包".into());
    }
    crate::chat::run_package_command(settings, &root, verb, source)?;
    let raw = read(&file)?;
    let doc = parse_config(&file, raw.as_deref())?;
    let rows = items(&root, "extensions", &doc)?;
    let found = rows.iter().find(|r| r["identity"] == pkg.identity);
    if (verb == "remove" && found.is_some())
        || (verb != "remove" && !found.is_some_and(|r| r["installed"] == true))
    {
        return Err("Pi 已退出但未检测到预期结果，请刷新并检查 pi list".into());
    }
    Ok(json!({"items":rows,"version":revision(raw.as_deref().unwrap_or_default())}))
}
