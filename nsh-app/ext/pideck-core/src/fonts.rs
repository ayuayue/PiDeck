//! 系统已安装字体族枚举，供外观插件选择字体（只读，不加载或注册字体文件）。

use serde_json::{Value, json};
use std::collections::BTreeSet;

pub(super) fn dispatch(action: &str) -> Result<Value, String> {
    match action {
        "list" => Ok(json!({ "fonts": system_font_families() })),
        other => Err(format!("未知 fonts 操作: {other}")),
    }
}

fn finalize(set: BTreeSet<String>) -> Vec<String> {
    let mut fonts: Vec<String> = set.into_iter().collect();
    fonts.sort_by_cached_key(|name| name.to_lowercase());
    fonts
}

#[cfg(windows)]
fn system_font_families() -> Vec<String> {
    use windows_sys::Win32::Foundation::LPARAM;
    use windows_sys::Win32::Graphics::Gdi::{EnumFontsW, GetDC, LOGFONTW, ReleaseDC, TEXTMETRICW};

    unsafe extern "system" fn collect(
        lf: *const LOGFONTW,
        _tm: *const TEXTMETRICW,
        _ty: u32,
        lparam: LPARAM,
    ) -> i32 {
        if lf.is_null() || lparam == 0 {
            return 1;
        }
        let set = unsafe { &mut *(lparam as *mut BTreeSet<String>) };
        let face = unsafe { (*lf).lfFaceName };
        let len = face.iter().position(|&ch| ch == 0).unwrap_or(face.len());
        let name = String::from_utf16_lossy(&face[..len]);
        let name = name.trim();
        if !name.is_empty() && !name.starts_with('@') {
            set.insert(name.to_owned());
        }
        1
    }

    let mut set = BTreeSet::new();
    unsafe {
        let hdc = GetDC(std::ptr::null_mut());
        if !hdc.is_null() {
            // lpszFace 传 NULL 枚举全部字体；回调中过滤竖排 @ 变体。
            EnumFontsW(
                hdc,
                std::ptr::null(),
                Some(collect),
                (&mut set as *mut BTreeSet<String>) as LPARAM,
            );
            ReleaseDC(std::ptr::null_mut(), hdc);
        }
    }
    finalize(set)
}

#[cfg(not(windows))]
fn system_font_families() -> Vec<String> {
    let mut set = BTreeSet::new();
    if let Ok(out) = std::process::Command::new("fc-list")
        .arg(":")
        .arg("family")
        .output()
        && out.status.success()
    {
        let text = String::from_utf8_lossy(&out.stdout);
        for line in text.lines() {
            for part in line.split(',') {
                let name = part.trim();
                if !name.is_empty() {
                    set.insert(name.to_owned());
                }
            }
        }
    }
    if set.is_empty() {
        // macOS 等无 fontconfig 的环境：扫描系统字体目录并读取 SFNT name 表的族名。
        for dir in font_dirs() {
            collect_dir_families(&dir, &mut set);
        }
    }
    finalize(set)
}

#[cfg(all(not(windows), test))]
pub(crate) fn parse_fc_list_families(text: &str) -> BTreeSet<String> {
    let mut set = BTreeSet::new();
    for line in text.lines() {
        for part in line.split(',') {
            let name = part.trim();
            if !name.is_empty() {
                set.insert(name.to_owned());
            }
        }
    }
    set
}

#[cfg(not(windows))]
fn font_dirs() -> Vec<std::path::PathBuf> {
    let mut dirs = vec![
        std::path::PathBuf::from("/System/Library/Fonts"),
        std::path::PathBuf::from("/System/Library/Fonts/Supplemental"),
        std::path::PathBuf::from("/Library/Fonts"),
        std::path::PathBuf::from("/usr/share/fonts"),
        std::path::PathBuf::from("/usr/local/share/fonts"),
    ];
    if let Ok(home) = std::env::var("HOME") {
        dirs.push(std::path::PathBuf::from(home).join("Library/Fonts"));
    }
    dirs
}

#[cfg(not(windows))]
fn collect_dir_families(dir: &std::path::Path, set: &mut BTreeSet<String>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten().take(2048) {
        let path = entry.path();
        if path.is_dir() {
            collect_dir_families(&path, set);
            continue;
        }
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !matches!(ext.as_str(), "ttf" | "otf" | "ttc" | "otc") {
            continue;
        }
        if let Ok(bytes) = std::fs::read(&path)
            && bytes.len() <= 64 * 1024 * 1024
            && let Some(name) = sfnt_family_name(&bytes)
        {
            set.insert(name);
        }
    }
}

/// 读取首个字面的优先族名（nameID 16，回退 nameID 1），支持 TTF/OTF 与 TTC/OTC。
#[cfg(any(not(windows), test))]
fn sfnt_family_name(data: &[u8]) -> Option<String> {
    let u16be = |off: usize| {
        data.get(off..off + 2)
            .map(|b| u16::from_be_bytes([b[0], b[1]]))
    };
    let u32be = |off: usize| {
        data.get(off..off + 4)
            .map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    };
    let base = if data.get(0..4)? == b"ttcf" {
        u32be(12)? as usize
    } else {
        0
    };
    let num_tables = u16be(base.checked_add(4)?)? as usize;
    for i in 0..num_tables {
        let rec = base.checked_add(12 + i * 16)?;
        if data.get(rec..rec + 4)? != b"name" {
            continue;
        }
        let table = u32be(rec.checked_add(8)?)? as usize;
        let count = u16be(table.checked_add(2)?)? as usize;
        let str_base = table.checked_add(u16be(table.checked_add(4)?)? as usize)?;
        let mut best: Option<(u32, String)> = None;
        for j in 0..count {
            let r = table.checked_add(6 + j * 12)?;
            let platform = u16be(r)? as u32;
            let name_id = u16be(r.checked_add(6)?)? as u32;
            if name_id != 1 && name_id != 16 {
                continue;
            }
            let len = u16be(r.checked_add(8)?)? as usize;
            let off = str_base.checked_add(u16be(r.checked_add(10)?)? as usize)?;
            let raw = data.get(off..off.checked_add(len)?)?;
            let text = if platform == 0 || platform == 3 {
                let units: Vec<u16> = raw
                    .chunks_exact(2)
                    .map(|b| u16::from_be_bytes([b[0], b[1]]))
                    .collect();
                String::from_utf16(&units).ok()?
            } else {
                raw.iter().map(|&b| b as char).collect()
            };
            let text = text.trim();
            if text.is_empty() {
                continue;
            }
            // 优先 nameID 16（Preferred Family，如 MiSans 而非 MiSans Medium），再按 Windows/macOS 记录优先。
            let score = (if name_id == 16 { 10 } else { 0 })
                + if platform == 3 {
                    4
                } else if platform == 0 {
                    2
                } else {
                    0
                };
            if best.as_ref().map_or(true, |(s, _)| score > *s) {
                best = Some((score, text.to_owned()));
            }
        }
        return best.map(|(_, name)| name);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_route_returns_sorted_deduped_font_names() {
        let value = dispatch("list").unwrap();
        let fonts = value["fonts"].as_array().unwrap();
        assert!(dispatch("nope").is_err());
        #[cfg(windows)]
        assert!(fonts.len() > 5, "Windows 系统应枚举到字体");
        for item in fonts {
            assert!(
                item.as_str()
                    .is_some_and(|s| !s.is_empty() && !s.starts_with('@'))
            );
        }
        #[cfg(windows)]
        {
            let lower: Vec<String> = fonts
                .iter()
                .map(|v| v.as_str().unwrap().to_lowercase())
                .collect();
            let mut sorted = lower.clone();
            sorted.sort();
            assert_eq!(lower, sorted);
        }
    }

    #[cfg(not(windows))]
    #[test]
    fn fc_list_parser_splits_multiple_families_and_trims() {
        let parsed = parse_fc_list_families("Noto Sans SC, 思源黑体\nDejaVu Sans\n\n");
        assert!(parsed.contains("Noto Sans SC"));
        assert!(parsed.contains("思源黑体"));
        assert!(parsed.contains("DejaVu Sans"));
    }

    #[test]
    fn sfnt_parser_reads_family_and_preferred_family_from_synthetic_font() {
        // 构造只含 name 表的最小 SFNT：一条英文 family（MiSans Medium）与一条 Preferred Family（MiSans）。
        let s1 = "MiSans Medium"
            .encode_utf16()
            .flat_map(|u| u.to_be_bytes())
            .collect::<Vec<_>>();
        let s2 = "MiSans"
            .encode_utf16()
            .flat_map(|u| u.to_be_bytes())
            .collect::<Vec<_>>();
        let name_len = 6 + 24 + s1.len() + s2.len();
        let table_off = 12 + 16;
        let mut data = vec![0u8; table_off + name_len];
        data[0..4].copy_from_slice(b"\x00\x01\x00\x00");
        data[4..6].copy_from_slice(&1u16.to_be_bytes());
        data[12..16].copy_from_slice(b"name");
        data[20..24].copy_from_slice(&(table_off as u32).to_be_bytes());
        data[table_off..table_off + 2].copy_from_slice(&0u16.to_be_bytes());
        data[table_off + 2..table_off + 4].copy_from_slice(&2u16.to_be_bytes());
        data[table_off + 4..table_off + 6].copy_from_slice(&(30u16).to_be_bytes());
        // record 1: nameID 1, stringOffset 0
        let r1 = table_off + 6;
        data[r1..r1 + 2].copy_from_slice(&3u16.to_be_bytes());
        data[r1 + 6..r1 + 8].copy_from_slice(&1u16.to_be_bytes());
        data[r1 + 8..r1 + 10].copy_from_slice(&(s1.len() as u16).to_be_bytes());
        // record 2: nameID 16, stringOffset s1.len()
        let r2 = table_off + 18;
        data[r2..r2 + 2].copy_from_slice(&3u16.to_be_bytes());
        data[r2 + 6..r2 + 8].copy_from_slice(&16u16.to_be_bytes());
        data[r2 + 8..r2 + 10].copy_from_slice(&(s2.len() as u16).to_be_bytes());
        data[r2 + 10..r2 + 12].copy_from_slice(&(s1.len() as u16).to_be_bytes());
        let s_off = table_off + 30;
        data[s_off..s_off + s1.len()].copy_from_slice(&s1);
        data[s_off + s1.len()..s_off + s1.len() + s2.len()].copy_from_slice(&s2);
        assert_eq!(sfnt_family_name(&data).as_deref(), Some("MiSans"));
    }
}
