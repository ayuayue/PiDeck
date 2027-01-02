//! Snapshot for the local Win32 thread. Never poll a driver or copy tool parameters here.
use super::{
    Session, Value,
    overlay::{Row, Target},
};
use crate::chat::runtime_slot;
use std::sync::atomic::Ordering;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct OverlayPalette {
    pub(super) paper: u32,
    pub(super) ink: u32,
    pub(super) danger: u32,
    pub(super) info: u32,
    pub(super) running: u32,
    pub(super) line: u32,
}

impl OverlayPalette {
    pub(super) fn parse(value: &Value) -> Option<Self> {
        // CSS #RRGGBB -> Win32 COLORREF (00BBGGRR).
        let color = |name: &str| {
            let hex = value[name].as_str()?.strip_prefix('#')?;
            if hex.len() != 6 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                return None;
            }
            Some(u32::from_str_radix(hex, 16).ok()?.swap_bytes() >> 8)
        };
        Some(Self {
            paper: color("paper")?,
            ink: color("ink")?,
            danger: color("danger")?,
            info: color("info")?,
            running: color("running")?,
            line: color("line")?,
        })
    }
}

impl Default for OverlayPalette {
    fn default() -> Self {
        // BRIGHT_WHITE for older desktop builds that don't send a palette.
        Self {
            paper: 0xffffff,
            ink: 0x171311,
            danger: 0x2626dc,
            info: 0xeb6325,
            running: 0x0da0e5,
            line: 0xebe7e5,
        }
    }
}

fn collect<'a>(sessions: impl Iterator<Item = (u64, &'a Session)>) -> (Vec<Row>, Option<Target>) {
    let mut rows = Vec::new();
    let mut pending = 0;
    let mut target = None;
    for (runtime_id, session) in sessions {
        if !session.enabled || session.expired() || session.overlay.is_none() {
            continue;
        }
        let status = match &session.job {
            _ if session.paused => {
                if session.job.is_some() && session.dispatched {
                    "收尾中"
                } else {
                    "已暂停"
                }
            }
            Some(job) if job.decision.is_some() => {
                // Count even status/apps. A second prompt makes any single border ambiguous.
                pending += 1;
                target = job.highlight.clone();
                "待批准"
            }
            Some(_) => "执行中",
            None => "已启用",
        };
        rows.push(Row {
            runtime_id,
            generation: session.generation,
            pause_id: session.pause_id,
            paused: session.paused,
            status,
            hotkey: session.hotkey,
            palette: session.palette,
        });
    }
    rows.sort_unstable_by_key(|row| row.runtime_id);
    (rows, target.filter(|_| pending == 1))
}

pub(super) fn overlay_snapshot() -> Option<(Vec<Row>, Option<Target>)> {
    let registry = runtime_slot().try_lock().ok()?;
    // Take a single consistent cut. Never block on a session, or paint from a partial scan.
    let states = registry
        .runtimes
        .iter()
        .filter(|engine| !engine.closed.load(Ordering::Acquire))
        .map(|engine| Some((engine.id, engine.shared.try_lock().ok()?)))
        .collect::<Option<Vec<_>>>()?;
    Some(collect(states.iter().filter_map(|(id, state)| {
        Some((*id, state.computer.as_ref()?))
    })))
}

fn detach_current(session: &mut Session, generation: u64) -> Option<Session> {
    (session.enabled && !session.expired() && session.generation == generation)
        .then(|| session.detach())
}

pub(super) fn pause_runtime(runtime_id: u64, id: u64, paused: bool) {
    let engine = runtime_slot().lock().unwrap().get(runtime_id);
    if let Some(engine) = engine
        && let Some(session) = engine.shared.lock().unwrap().computer.as_mut()
    {
        let _ = session.set_paused(id, paused);
    }
}

pub(super) fn disable_runtime(runtime_id: u64, generation: u64) {
    let engine = runtime_slot().lock().unwrap().get(runtime_id);
    let Some(engine) = engine else { return };
    let mut shared = engine.shared.lock().unwrap();
    let retired = shared
        .computer
        .as_mut()
        .and_then(|s| detach_current(s, generation));
    drop(shared);
    drop(retired);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::cua::{Job, prepare};
    use serde_json::json;
    use std::sync::{Arc, mpsc};

    fn waiting(window: bool) -> Session {
        let mut session = Session::default();
        session.begin(Some(Default::default()));
        session.overlay = super::super::overlay::acquire().ok();
        let apps = json!({"apps":[{"pid":999999999,"app":"Fixture","windows":[{"window":77,"title":"Example"}]}]});
        let request = if window {
            json!({"verb":"click","args":{"window":77,"x":1.5,"y":10}})
        } else {
            json!({"verb":"apps","args":{}})
        };
        let action = prepare(&request, &apps).unwrap();
        session.job = Some(Job {
            id: "job".into(),
            call: "call".into(),
            prompt: action.prompt.clone(),
            highlight: action.highlight(),
            decision: Some(mpsc::channel().0),
            read_target: None,
            scroll_step: None,
            automatic: false,
            bundle: None,
            progress: None,
            cancelled: Arc::default(),
        });
        session
    }

    #[test]
    fn only_a_unique_pending_window_has_a_marker() {
        let mut first = waiting(true);
        let mut other = waiting(false);
        for second in [&other, &waiting(true)] {
            let (rows, mark) = collect([(42, &first), (7, second)].into_iter());
            assert!(mark.is_none());
            assert_eq!(rows[0].runtime_id, 7);
        }
        other.stop();
        let (rows, mark) = collect([(42, &first), (7, &other)].into_iter());
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].runtime_id, 42);
        assert_eq!(rows[0].status, "待批准");
        let mark = mark.unwrap();
        assert_eq!(
            (mark.hwnd, mark.pid, mark.title.as_str()),
            (77, 999999999, "Example")
        );
        assert_eq!(mark.point, Some((1.5, 10.0)));
        first.job.as_mut().unwrap().decision.take();
        assert!(collect([(42, &first)].into_iter()).1.is_none());
    }

    #[test]
    fn stale_stop_cannot_disable_a_reopened_session() {
        let mut first = waiting(true);
        let other = waiting(true);
        let generation = first.generation;
        let cancelled = first.job.as_ref().unwrap().cancelled.clone();
        let retired = detach_current(&mut first, generation).unwrap();
        assert!(cancelled.load(Ordering::Acquire));
        assert!(!first.enabled && first.overlay.is_none());
        assert!(other.enabled && other.job.is_some());
        first.begin(Some(Default::default()));
        assert!(detach_current(&mut first, generation).is_none());
        assert!(first.enabled);
        drop(retired);
    }

    #[test]
    fn palette_is_all_or_nothing() {
        let mut value = json!({"paper":"#272623", "ink":"#eeede8", "danger":"#f87171",
            "info":"#60a5fa", "running":"#facc15", "line":"#2e2d29"});
        assert_eq!(OverlayPalette::parse(&value).unwrap().info, 0xfaa560);
        value["line"] = json!("#123");
        assert!(OverlayPalette::parse(&value).is_none());
    }
}
