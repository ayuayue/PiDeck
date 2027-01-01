use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{BufRead, BufReader, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::UNIX_EPOCH;

use crate::store::compact_title;
use serde::{Deserialize, Serialize};
use serde_json::Value;

const CACHE_FILE: &str = "session-index.nsh.json";
const MAX_CONTENT_CHARS: usize = 320_000;
const REFRESH_STALE_MS: f64 = 20_000.0;
const SAVE_EVERY: usize = 240;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CachedDoc {
    #[serde(default)]
    path: String,
    session_id: String,
    title: String,
    fingerprint: String,
    content: String,
    updated_at: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CacheFile {
    version: u32,
    docs: BTreeMap<String, CachedDoc>,
}

#[derive(Debug, Clone)]
struct RuntimeDoc {
    doc: CachedDoc,
    unicode_lower: Option<String>,
    title_lower: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexStatus {
    pub ready: bool,
    pub indexing: bool,
    pub total: usize,
    pub indexed: usize,
    pub errors: usize,
    pub started_at: f64,
    pub finished_at: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub path: String,
    pub session_id: String,
    pub title: String,
    pub updated_at: f64,
    pub snippet: String,
    pub match_in: String,
    pub score: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOutput {
    pub total: usize,
    pub hits: Vec<SearchHit>,
    #[serde(flatten)]
    pub status: IndexStatus,
}

struct IndexState {
    key: String,
    state_dir: PathBuf,
    docs: HashMap<String, RuntimeDoc>,
    indexing: bool,
    ready: bool,
    total: usize,
    indexed: usize,
    errors: usize,
    started_at: f64,
    finished_at: f64,
    generation: u64,
    worker_running: bool,
}

impl IndexState {
    fn new() -> Self {
        Self {
            key: String::new(),
            state_dir: PathBuf::new(),
            docs: HashMap::new(),
            indexing: false,
            ready: false,
            total: 0,
            indexed: 0,
            errors: 0,
            started_at: 0.0,
            finished_at: 0.0,
            generation: 0,
            worker_running: false,
        }
    }

    fn status(&self) -> IndexStatus {
        IndexStatus {
            ready: self.ready,
            indexing: self.indexing,
            total: self.total,
            indexed: self.indexed,
            errors: self.errors,
            started_at: self.started_at,
            finished_at: self.finished_at,
        }
    }
}

static INDEX: OnceLock<Mutex<IndexState>> = OnceLock::new();

fn state_lock() -> &'static Mutex<IndexState> {
    INDEX.get_or_init(|| Mutex::new(IndexState::new()))
}

fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}

fn path_key(path: &Path) -> String {
    path.to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

fn cache_path(state_dir: &Path) -> PathBuf {
    state_dir.join(CACHE_FILE)
}

fn fingerprint(meta: &std::fs::Metadata) -> String {
    let modified = meta
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("{modified}:{}", meta.len())
}

fn modified_ms(meta: &std::fs::Metadata) -> f64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as f64)
        .unwrap_or(0.0)
}

fn collect_jsonl(dir: &Path, out: &mut Vec<PathBuf>, depth: usize) {
    if depth > 3 {
        return;
    }
    let Ok(read) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in read.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_jsonl(&path, out, depth + 1);
        } else if path.extension().and_then(|e| e.to_str()) == Some("jsonl") {
            out.push(path);
        }
    }
}

fn collect_targets(root: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    collect_jsonl(&crate::paths::pi_sessions_dir(), &mut files, 0);
    if let Ok(read) = std::fs::read_dir(root.join("acp-sessions")) {
        for entry in read.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) == Some("json") {
                files.push(path);
            }
        }
    }
    files
}

fn push_text(out: &mut String, text: &str, budget: &mut usize) {
    let trimmed = text.trim();
    if trimmed.is_empty() || *budget == 0 {
        return;
    }
    let count = trimmed.chars().count();
    if count <= *budget {
        out.push_str(trimmed);
        out.push('\n');
        *budget -= count;
    } else {
        out.extend(trimmed.chars().take(*budget));
        out.push('\n');
        *budget = 0;
    }
}

fn normalize_content(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn json_text_of_content(content: &Value) -> String {
    match content {
        Value::String(text) => text.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter_map(|block| match block.get("type").and_then(Value::as_str) {
                Some("text") => block.get("text").and_then(Value::as_str).map(str::to_owned),
                Some("image") => Some("[图片]".to_owned()),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

fn looks_like_skipped_pi_line(line: &str) -> bool {
    line.contains("\"role\":\"toolResult\"")
        || line.contains("\"role\": \"toolResult\"")
        || line.contains("\"role\":\"system\"")
        || line.contains("\"role\": \"system\"")
}

fn extract_pi(path: &Path) -> Result<CachedDoc, String> {
    let file = std::fs::File::open(path).map_err(|e| format!("打开会话文件失败: {e}"))?;
    let meta = file
        .metadata()
        .map_err(|e| format!("读取会话文件信息失败: {e}"))?;
    let mut reader = BufReader::with_capacity(64 * 1024, file);
    let mut buf: Vec<u8> = Vec::new();
    let mut session_id = String::new();
    let mut title = String::new();
    let mut content = String::new();
    let mut budget = MAX_CONTENT_CHARS;

    loop {
        buf.clear();
        let n = reader
            .read_until(b'\n', &mut buf)
            .map_err(|e| format!("读取会话文件失败: {e}"))?;
        if n == 0 {
            break;
        }
        let line = String::from_utf8_lossy(&buf);
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        if session_id.is_empty() {
            if let Ok(value) = serde_json::from_str::<Value>(line) {
                if value.get("type").and_then(Value::as_str) == Some("session") {
                    session_id = value
                        .get("id")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_owned();
                    continue;
                }
            }
        }
        if looks_like_skipped_pi_line(line) {
            continue;
        }
        if !line.contains("\"type\":\"message\"") && !line.contains("\"type\": \"message\"") {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        let Some(message) = value.get("message") else {
            continue;
        };
        let role = message
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or_default();
        match role {
            "user" => {
                let text = json_text_of_content(message.get("content").unwrap_or(&Value::Null));
                if title.is_empty() && !text.trim().is_empty() {
                    title = compact_title(&text);
                }
                push_text(&mut content, &text, &mut budget);
            }
            "assistant" => {
                if let Some(blocks) = message.get("content").and_then(Value::as_array) {
                    for block in blocks {
                        if block.get("type").and_then(Value::as_str) == Some("text") {
                            if let Some(text) = block.get("text").and_then(Value::as_str) {
                                push_text(&mut content, text, &mut budget);
                            }
                        }
                    }
                } else if let Some(text) = message.get("content").and_then(Value::as_str) {
                    push_text(&mut content, text, &mut budget);
                }
            }
            _ => {}
        }
        if budget == 0 {
            break;
        }
    }

    if session_id.is_empty() {
        session_id = path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .and_then(|stem| stem.rsplit_once('_').map(|(_, id)| id.to_owned()))
            .unwrap_or_else(|| path_key(path));
    }
    if title.is_empty() {
        title = "未命名会话".to_owned();
    }
    Ok(CachedDoc {
        path: path.to_string_lossy().to_string(),
        session_id,
        title,
        fingerprint: fingerprint(&meta),
        content: normalize_content(&content),
        updated_at: modified_ms(&meta),
    })
}

fn extract_acp(path: &Path) -> Result<CachedDoc, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("读取归档信息失败: {e}"))?;
    let raw = std::fs::read_to_string(path).map_err(|e| format!("读取归档失败: {e}"))?;
    let payload: Value = serde_json::from_str(&raw).map_err(|e| format!("解析归档失败: {e}"))?;
    let session_id = payload
        .get("acpSessionId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let mut title = String::new();
    let mut content = String::new();
    let mut budget = MAX_CONTENT_CHARS;
    let messages = payload
        .get("messages")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for message in &messages {
        if budget == 0 {
            break;
        }
        let role = message
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or_default();
        match role {
            "user" => {
                let mut text = message
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned();
                let image_count = message
                    .get("images")
                    .and_then(Value::as_array)
                    .map(|a| a.len())
                    .unwrap_or(0);
                if image_count > 0 {
                    text.push_str(&format!("\n[图片 ×{image_count}]"));
                }
                if title.is_empty() && !text.trim().is_empty() {
                    title = compact_title(&text);
                }
                push_text(&mut content, &text, &mut budget);
            }
            "assistant" => {
                if let Some(text) = message.get("text").and_then(Value::as_str) {
                    push_text(&mut content, text, &mut budget);
                }
            }
            _ => {}
        }
    }
    if title.is_empty() {
        title = "未命名会话".to_owned();
    }
    Ok(CachedDoc {
        path: path.to_string_lossy().to_string(),
        session_id,
        title,
        fingerprint: fingerprint(&meta),
        content: normalize_content(&content),
        updated_at: modified_ms(&meta),
    })
}

fn extract_doc(path: &Path) -> Result<CachedDoc, String> {
    if path.extension().and_then(|e| e.to_str()) == Some("json") {
        extract_acp(path)
    } else {
        extract_pi(path)
    }
}

fn runtime_from_doc(doc: CachedDoc) -> RuntimeDoc {
    // 中英文混排通常只有 ASCII 字母需要转换；仅特殊大小写映射需要保留 Unicode 副本。
    let lower = doc.content.to_lowercase();
    let unicode_lower = (!doc.content.eq_ignore_ascii_case(&lower)).then_some(lower);
    let title_lower = doc.title.to_lowercase();
    RuntimeDoc {
        doc,
        unicode_lower,
        title_lower,
    }
}

fn load_cache(state_dir: &Path) -> HashMap<String, RuntimeDoc> {
    let Ok(file) = std::fs::File::open(cache_path(state_dir)) else {
        return HashMap::new();
    };
    let Ok(cache) = serde_json::from_reader::<_, CacheFile>(BufReader::new(file)) else {
        return HashMap::new();
    };
    if cache.version != 1 {
        return HashMap::new();
    }
    cache
        .docs
        .into_iter()
        .map(|(key, doc)| (key, runtime_from_doc(doc)))
        .collect()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CacheFileRef<'a> {
    version: u32,
    docs: BTreeMap<&'a str, &'a CachedDoc>,
}

fn save_cache(state_dir: &Path, docs: &HashMap<String, RuntimeDoc>) -> Result<(), String> {
    std::fs::create_dir_all(state_dir).map_err(|e| format!("创建索引目录失败: {e}"))?;
    let mut entries: BTreeMap<&str, &CachedDoc> = BTreeMap::new();
    for (key, runtime) in docs {
        entries.insert(key.as_str(), &runtime.doc);
    }
    let cache = CacheFileRef {
        version: 1,
        docs: entries,
    };
    let path = cache_path(state_dir);
    let tmp = state_dir.join(format!("{CACHE_FILE}.tmp"));
    {
        let file = std::fs::File::create(&tmp).map_err(|e| format!("创建索引失败: {e}"))?;
        let mut writer = BufWriter::new(file);
        serde_json::to_writer(&mut writer, &cache).map_err(|e| format!("写入索引失败: {e}"))?;
        writer.flush().map_err(|e| format!("写入索引失败: {e}"))?;
    }
    std::fs::rename(&tmp, &path).map_err(|e| format!("替换索引文件失败: {e}"))?;
    Ok(())
}

/// 返回 `(key, generation, should_spawn)`；需要启动后台线程时状态已标记为 indexing。
fn ensure_started_locked(root: &Path, state_dir: &Path) -> (String, u64, bool) {
    let key = format!("{}|{}", root.to_string_lossy(), state_dir.to_string_lossy());
    let mut state = state_lock().lock().unwrap_or_else(|e| e.into_inner());
    if state.key != key {
        state.key = key.clone();
        state.state_dir = state_dir.to_path_buf();
        state.docs.clear();
        state.indexing = false;
        state.ready = false;
        state.total = 0;
        state.indexed = 0;
        state.errors = 0;
        state.started_at = 0.0;
        state.finished_at = 0.0;
        state.generation += 1;
        state.worker_running = false;
    } else {
        state.state_dir = state_dir.to_path_buf();
    }
    let stale = state.ready && now_ms() - state.finished_at > REFRESH_STALE_MS;
    let mut should_spawn = false;
    if !state.worker_running && (!state.ready || stale) {
        state.worker_running = true;
        state.indexing = true;
        state.generation += 1;
        state.started_at = now_ms();
        state.finished_at = 0.0;
        state.total = 0;
        state.indexed = 0;
        state.errors = 0;
        should_spawn = true;
    }
    (key.clone(), state.generation, should_spawn)
}

fn spawn_worker(root: PathBuf, state_dir: PathBuf, key: String, generation: u64) {
    let _ = std::thread::Builder::new()
        .name("pideck-session-index".to_owned())
        .spawn(move || {
            // 先加载持久缓存（不持有锁），避免重启后全量解析。
            let has_memory_docs = {
                let state = state_lock().lock().unwrap_or_else(|e| e.into_inner());
                state.key == key && !state.docs.is_empty()
            };
            let cached = if has_memory_docs {
                HashMap::new()
            } else {
                load_cache(&state_dir)
            };
            if !cached.is_empty() {
                let mut state = state_lock().lock().unwrap_or_else(|e| e.into_inner());
                if state.key == key && state.generation == generation && state.docs.is_empty() {
                    state.docs = cached;
                }
            }

            let targets = collect_targets(&root);
            let mut target_keys: HashSet<String> = HashSet::new();
            let mut changed = 0usize;
            {
                let mut state = state_lock().lock().unwrap_or_else(|e| e.into_inner());
                if state.key == key && state.generation == generation {
                    state.total = targets.len();
                }
            }
            for path in targets {
                let key_path = path_key(&path);
                target_keys.insert(key_path.clone());
                let meta = std::fs::metadata(&path).ok();
                let fp = meta.as_ref().map(fingerprint).unwrap_or_default();
                let cached_ok = {
                    let state = state_lock().lock().unwrap_or_else(|e| e.into_inner());
                    state.key == key
                        && state.generation == generation
                        && state
                            .docs
                            .get(&key_path)
                            .is_some_and(|doc| doc.doc.fingerprint == fp)
                };
                let mut error = false;
                if !cached_ok {
                    match extract_doc(&path) {
                        Ok(doc) => {
                            let mut state = state_lock().lock().unwrap_or_else(|e| e.into_inner());
                            if state.key == key && state.generation == generation {
                                state.docs.insert(key_path, runtime_from_doc(doc));
                            }
                            changed += 1;
                        }
                        Err(_) => {
                            error = true;
                        }
                    }
                }
                {
                    let mut state = state_lock().lock().unwrap_or_else(|e| e.into_inner());
                    if state.key == key && state.generation == generation {
                        state.indexed += 1;
                        if error {
                            state.errors += 1;
                        }
                    }
                }
                if !cached_ok && !error && changed % SAVE_EVERY == 0 {
                    let state = state_lock().lock().unwrap_or_else(|e| e.into_inner());
                    if state.key == key && state.generation == generation {
                        let _ = save_cache(&state_dir, &state.docs);
                    }
                }
            }

            let mut state = state_lock().lock().unwrap_or_else(|e| e.into_inner());
            if state.key == key && state.generation == generation {
                state.docs.retain(|path, _| target_keys.contains(path));
                state.indexing = false;
                state.ready = true;
                state.worker_running = false;
                state.finished_at = now_ms();
                let _ = save_cache(&state_dir, &state.docs);
            }
        });
}

pub fn ensure_started(root: &Path, state_dir: &Path) -> IndexStatus {
    let (key, generation, should_spawn) = ensure_started_locked(root, state_dir);
    if should_spawn {
        spawn_worker(root.to_path_buf(), state_dir.to_path_buf(), key, generation);
    }
    let state = state_lock().lock().unwrap_or_else(|e| e.into_inner());
    state.status()
}

pub fn status(root: &Path, state_dir: &Path) -> IndexStatus {
    ensure_started(root, state_dir)
}

pub fn rebuild(root: &Path, state_dir: &Path) -> IndexStatus {
    let key = format!("{}|{}", root.to_string_lossy(), state_dir.to_string_lossy());
    {
        let mut state = state_lock().lock().unwrap_or_else(|e| e.into_inner());
        state.key = key.clone();
        state.state_dir = state_dir.to_path_buf();
        state.docs.clear();
        state.ready = false;
        state.indexing = true;
        state.total = 0;
        state.indexed = 0;
        state.errors = 0;
        state.started_at = now_ms();
        state.finished_at = 0.0;
        state.generation += 1;
        state.worker_running = true;
    }
    let _ = std::fs::remove_file(cache_path(state_dir));
    let generation = {
        let state = state_lock().lock().unwrap_or_else(|e| e.into_inner());
        state.generation
    };
    spawn_worker(root.to_path_buf(), state_dir.to_path_buf(), key, generation);
    let state = state_lock().lock().unwrap_or_else(|e| e.into_inner());
    state.status()
}

fn snippet_from_content(content: &str, content_lower: &str, needle: &str) -> Option<String> {
    let pos = content_lower.find(needle)?;
    let char_pos = content_lower
        .get(..pos)
        .map(|prefix| prefix.chars().count())
        .unwrap_or(0);
    let total = content.chars().count();
    let start = char_pos.saturating_sub(48);
    let end = (char_pos + 112).min(total);
    let slice: String = content
        .chars()
        .skip(start)
        .take(end.saturating_sub(start))
        .collect();
    let mut out = String::new();
    if start > 0 {
        out.push('…');
    }
    out.push_str(slice.trim());
    if end < total {
        out.push('…');
    }
    Some(out)
}

fn count_occurrences(haystack: &str, needle: &str, cap: usize) -> usize {
    if needle.is_empty() {
        return 0;
    }
    let mut count = 0;
    let mut offset = 0;
    while count < cap {
        let Some(pos) = haystack[offset..].find(needle) else {
            break;
        };
        count += 1;
        offset += pos + needle.len();
        if offset >= haystack.len() {
            break;
        }
    }
    count
}

fn search_in_state(state: &IndexState, query: &str, limit: usize) -> SearchOutput {
    let tokens: Vec<String> = query
        .split_whitespace()
        .map(|token| token.to_lowercase())
        .filter(|token| !token.is_empty())
        .collect();
    let mut hits: Vec<SearchHit> = Vec::new();
    if tokens.is_empty() {
        return SearchOutput {
            total: 0,
            hits,
            status: state.status(),
        };
    }
    let fold_ascii = tokens
        .iter()
        .any(|term| term.bytes().any(|b| b.is_ascii_lowercase()));
    let mut scratch = String::new();
    for runtime in state.docs.values() {
        let content_lower = runtime.unicode_lower.as_deref().unwrap_or_else(|| {
            if !fold_ascii {
                return runtime.doc.content.as_str();
            }
            scratch.clear();
            scratch.push_str(&runtime.doc.content);
            scratch.make_ascii_lowercase();
            scratch.as_str()
        });
        let mut all_match = true;
        let mut score = 0.0;
        let mut content_matched = false;
        let mut title_matched = false;
        let mut first_content_term: Option<&str> = None;
        for token in &tokens {
            let title_hits = count_occurrences(&runtime.title_lower, token, 3);
            let content_hits = count_occurrences(content_lower, token, 30);
            if title_hits == 0 && content_hits == 0 {
                all_match = false;
                break;
            }
            if title_hits > 0 {
                title_matched = true;
                score += 8.0 * title_hits as f64;
            }
            if content_hits > 0 {
                content_matched = true;
                if first_content_term.is_none() {
                    first_content_term = Some(token.as_str());
                }
                score += content_hits as f64;
            }
        }
        if !all_match {
            continue;
        }
        let snippet = first_content_term
            .and_then(|term| snippet_from_content(&runtime.doc.content, content_lower, term))
            .unwrap_or_else(|| {
                let head: String = runtime.doc.content.chars().take(120).collect();
                if head.trim().is_empty() {
                    "标题匹配".to_owned()
                } else {
                    format!(
                        "{}{}",
                        head.trim(),
                        if runtime.doc.content.chars().count() > 120 {
                            "…"
                        } else {
                            ""
                        }
                    )
                }
            });
        hits.push(SearchHit {
            path: runtime.doc.path.clone(),
            session_id: runtime.doc.session_id.clone(),
            title: runtime.doc.title.clone(),
            updated_at: runtime.doc.updated_at,
            snippet,
            match_in: if content_matched {
                "content".to_owned()
            } else if title_matched {
                "title".to_owned()
            } else {
                "metadata".to_owned()
            },
            score: score.round(),
        });
    }
    hits.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| {
                b.updated_at
                    .partial_cmp(&a.updated_at)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .then_with(|| a.path.cmp(&b.path))
    });
    let total = hits.len();
    hits.truncate(limit.clamp(1, 500));
    SearchOutput {
        total,
        hits,
        status: state.status(),
    }
}

pub fn search(root: &Path, state_dir: &Path, query: &str, limit: usize) -> SearchOutput {
    ensure_started(root, state_dir);
    let state = state_lock().lock().unwrap_or_else(|e| e.into_inner());
    search_in_state(&state, query, limit)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_round_trip_preserves_case_and_unicode_search_without_duplicate_ascii_content() {
        let dir = std::env::temp_dir().join(format!("pideck-cache-test-{}", std::process::id()));
        let mut state = IndexState::new();
        for (key, content) in [("a", "中文 PiDeck Rust"), ("b", "École RUST")] {
            let doc = CachedDoc {
                path: key.into(),
                session_id: key.into(),
                title: key.into(),
                fingerprint: "1:1".into(),
                content: content.into(),
                updated_at: 1.0,
            };
            state.docs.insert(key.into(), runtime_from_doc(doc));
        }
        save_cache(&dir, &state.docs).unwrap();
        state.docs = load_cache(&dir);
        assert!(state.docs["a"].unicode_lower.is_none());
        assert_eq!(search_in_state(&state, "中文", 10).total, 1);
        assert_eq!(search_in_state(&state, "rust", 10).total, 2);
        assert_eq!(
            search_in_state(&state, "中文 PIDECK", 10).hits[0].snippet,
            "中文 PiDeck Rust"
        );
        assert_eq!(
            search_in_state(&state, "école rust", 10).hits[0].snippet,
            "École RUST"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn extracts_pi_text_and_skips_tool_results() {
        let dir = std::env::temp_dir().join(format!("pideck-index-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("2026-01-01T00-00-00Z_sid.jsonl");
        let lines = [
            r#"{"type":"session","version":3,"id":"sid","cwd":"C:\\work"}"#,
            r#"{"type":"message","id":"u1","message":{"role":"user","content":"帮我找一下白鲸航线的配置"}}"#,
            r#"{"type":"message","id":"t1","message":{"role":"toolResult","content":"这行工具结果不应该进入索引"}}"#,
            r#"{"type":"message","id":"a1","message":{"role":"assistant","content":[{"type":"thinking","text":"内部推理"},{"type":"text","text":"配置在 config/whale.json 里"}]}}"#,
        ];
        std::fs::write(&file, lines.join("\n")).unwrap();
        let doc = extract_pi(&file).unwrap();
        assert_eq!(doc.session_id, "sid");
        assert_eq!(doc.title, "帮我找一下白鲸航线的配置");
        assert!(doc.content.contains("白鲸航线"));
        assert!(doc.content.contains("config/whale.json"));
        assert!(!doc.content.contains("工具结果"));
        assert!(!doc.content.contains("内部推理"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    #[ignore = "读取本机真实 pi 会话目录建立索引，仅用于开发 smoke"]
    fn indexes_real_sessions_smoke() {
        let (root, _) = crate::paths::data_root();
        let state = std::env::temp_dir().join("pideck-index-smoke");
        let _ = std::fs::remove_dir_all(&state);
        std::fs::create_dir_all(&state).unwrap();
        let started = std::time::Instant::now();
        let _ = status(&root, &state);
        loop {
            let current = status(&root, &state);
            if current.ready && !current.indexing {
                eprintln!(
                    "index ready: total={} indexed={} errors={} elapsed={:?}",
                    current.total,
                    current.indexed,
                    current.errors,
                    started.elapsed()
                );
                assert_eq!(current.total, current.indexed);
                let out = search(&root, &state, "测试", 20);
                eprintln!(
                    "search hits={} total={} ready={}",
                    out.hits.len(),
                    out.total,
                    out.status.ready
                );
                break;
            }
            assert!(started.elapsed().as_secs() < 180, "索引超时: {:?}", current);
            std::thread::sleep(std::time::Duration::from_millis(250));
        }
        let _ = std::fs::remove_dir_all(&state);
    }

    #[test]
    fn searches_content_with_snippet_and_rank() {
        let mut docs = HashMap::new();
        let doc = CachedDoc {
            path: "C:\\s1.jsonl".to_owned(),
            session_id: "s1".to_owned(),
            title: "配置排查".to_owned(),
            fingerprint: "1:1".to_owned(),
            content: "我们在排查白鲸航线部署失败的问题，日志指向 config/whale.json".to_owned(),
            updated_at: 10.0,
        };
        docs.insert("c:\\s1.jsonl".to_owned(), runtime_from_doc(doc));
        let state = IndexState {
            key: "k".to_owned(),
            state_dir: PathBuf::new(),
            docs,
            indexing: false,
            ready: true,
            total: 1,
            indexed: 1,
            errors: 0,
            started_at: 1.0,
            finished_at: 2.0,
            generation: 1,
            worker_running: false,
        };
        let out = search_in_state(&state, "白鲸航线", 10);
        assert_eq!(out.total, 1);
        assert_eq!(out.hits[0].match_in, "content");
        assert!(out.hits[0].snippet.contains("白鲸航线"));
        assert!(
            search_in_state(&state, "不存在的关键词", 10)
                .hits
                .is_empty()
        );
    }
}
