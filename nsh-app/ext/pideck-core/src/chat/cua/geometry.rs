//! v3 reports window-relative logical points; DWM exposes physical, signed screen bounds.
use super::{Value, WINDOW_CHANGED};

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Frame {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
    pub dpi: u32,
}

impl Frame {
    #[cfg(windows)]
    pub(super) fn native(hwnd: windows_sys::Win32::Foundation::HWND) -> Option<Self> {
        use windows_sys::Win32::{
            Foundation::RECT,
            Graphics::Dwm::{DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute},
            UI::HiDpi::GetDpiForWindow,
        };
        let mut rect = RECT::default();
        let dpi = unsafe {
            if DwmGetWindowAttribute(
                hwnd,
                DWMWA_EXTENDED_FRAME_BOUNDS as u32,
                (&raw mut rect).cast(),
                size_of::<RECT>() as u32,
            ) < 0
            {
                return None;
            }
            GetDpiForWindow(hwnd)
        };
        (dpi != 0 && rect.right > rect.left && rect.bottom > rect.top).then_some(Self {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            dpi,
        })
    }

    // Round the offset before adding the origin, just like driver-windows-v3 screen_point.
    pub(super) fn point(self, x: f64, y: f64) -> Option<(i32, i32)> {
        let scale = f64::from(self.dpi.max(96)) / 96.0;
        let x = f64::from(self.left) + (x * scale).round();
        let y = f64::from(self.top) + (y * scale).round();
        if !(f64::from(self.left)..f64::from(self.right)).contains(&x)
            || !(f64::from(self.top)..f64::from(self.bottom)).contains(&y)
        {
            return None;
        }
        Some((x as i32, y as i32))
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Shot {
    window: u64,
    at: [i32; 4],
    pub(super) frame: Frame,
}

impl Shot {
    pub(super) fn capture(identity: &Value, window: &Value) -> Result<Self, String> {
        let id = identity["window"].as_u64().ok_or(WINDOW_CHANGED)?;
        let at: [i32; 4] =
            serde_json::from_value(window["at"].clone()).map_err(|_| WINDOW_CHANGED)?;
        if window["window"] != id
            || window["title"] != identity["title"]
            || window["onScreen"] != true
            || at[2] <= 0
            || at[3] <= 0
        {
            return Err(WINDOW_CHANGED.into());
        }
        #[cfg(all(windows, not(test)))]
        let frame = Frame::native(id as _).ok_or(WINDOW_CHANGED)?;
        #[cfg(any(test, not(windows)))]
        // Synthetic driver handles must never query the user's desktop.
        let frame = Frame {
            left: at[0],
            top: at[1],
            right: at[0].checked_add(at[2]).ok_or(WINDOW_CHANGED)?,
            bottom: at[1].checked_add(at[3]).ok_or(WINDOW_CHANGED)?,
            dpi: 96,
        };
        Ok(Self {
            window: id,
            at,
            frame,
        })
    }

    pub(super) fn verify_image(self, identity: &Value, image: &Value) -> Result<(), String> {
        if self != Self::capture(identity, &image["window"])?
            || image["region"] != serde_json::json!([0, 0, self.at[2], self.at[3]])
            || !image["pixelsPerPoint"].as_f64().is_some_and(|n| n > 0.0)
        {
            return Err(WINDOW_CHANGED.into());
        }
        Ok(())
    }

    // Only complete window images reach this point. Ratios survive thumbnail and lightbox scaling.
    pub(super) fn click_preview(self, command: &Value, id: &str) -> Result<Value, String> {
        self.click_point(command)?;
        Ok(serde_json::json!({
            "id": id,
            "u": command["x"].as_f64().ok_or(WINDOW_CHANGED)? / f64::from(self.at[2]),
            "v": command["y"].as_f64().ok_or(WINDOW_CHANGED)? / f64::from(self.at[3]),
        }))
    }

    #[cfg(all(windows, not(test)))]
    pub(super) fn verify_dispatch(self, command: &Value) -> Result<(), String> {
        use windows_sys::Win32::{
            Foundation::POINT,
            Graphics::Gdi::{MONITOR_DEFAULTTONULL, MonitorFromPoint},
        };
        if Frame::native(self.window as _) != Some(self.frame) {
            return Err(WINDOW_CHANGED.into());
        }
        // Negative positions can be valid. Reject gaps between monitors, not negative x/y.
        let (x, y) = self.click_point(command)?;
        if unsafe { MonitorFromPoint(POINT { x, y }, MONITOR_DEFAULTTONULL) }.is_null() {
            return Err(super::OFFSCREEN.into());
        }
        Ok(())
    }

    pub(super) fn click_point(self, command: &Value) -> Result<(i32, i32), String> {
        let x = command["x"].as_f64().ok_or(WINDOW_CHANGED)?;
        let y = command["y"].as_f64().ok_or(WINDOW_CHANGED)?;
        if command["window"] != self.window
            || !(0.0..f64::from(self.at[2])).contains(&x)
            || !(0.0..f64::from(self.at[3])).contains(&y)
        {
            return Err("点击位置不在该窗口截图内，请核对目标，不要猜测坐标".into());
        }
        self.frame
            .point(x, y)
            .ok_or_else(|| "点击位置在窗口边缘外，请核对目标，不要猜测坐标".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn negative_origins_and_fractional_scaling_use_physical_edges() {
        for (dpi, offset) in [(96, 6), (120, 8), (144, 9), (192, 12)] {
            let frame = Frame {
                left: -1920,
                top: -400,
                right: -920,
                bottom: 600,
                dpi,
            };
            assert_eq!(frame.point(6., 6.), Some((-1920 + offset, -400 + offset)));
            assert_eq!(frame.point(0., 0.), Some((-1920, -400)));
            let edge = 999.6 * 96.0 / f64::from(dpi);
            assert_eq!(frame.point(edge, 1.), None);
            assert_eq!(frame.point(1., edge), None);
        }
    }

    #[test]
    fn screenshot_must_cover_the_same_window_and_the_rounded_click() {
        let id = json!({"window":7,"title":"Target"});
        let w = json!({"window":7,"title":"Target","at":[-82,32,987,674],"onScreen":true});
        let shot = Shot::capture(&id, &w).unwrap();
        let mut image = json!({"window":w,"region":[0,0,987,674],"pixelsPerPoint":0.97244732577});
        shot.verify_image(&id, &image).unwrap();
        for (key, value) in [
            ("title", json!("Other")),
            ("window", json!(8)),
            ("at", json!([-82, 32, 987, 673])),
        ] {
            image["window"] = w.clone();
            image["window"][key] = value;
            assert!(shot.verify_image(&id, &image).is_err());
        }
        let shot = Shot {
            frame: Frame {
                left: -102,
                top: 40,
                right: 1132,
                bottom: 882,
                dpi: 120,
            },
            ..shot
        };
        assert_ne!(
            shot,
            Shot {
                frame: Frame {
                    dpi: 144,
                    ..shot.frame
                },
                ..shot
            }
        );
        assert!(
            shot.click_point(&json!({"window":7,"x":986,"y":673}))
                .is_ok()
        );
        for (id, x, y) in [(8, 0., 0.), (7, 987., 0.), (7, 0., 673.8), (7, -1., 0.)] {
            assert!(shot.click_point(&json!({"window":id,"x":x,"y":y})).is_err());
        }
    }
}
