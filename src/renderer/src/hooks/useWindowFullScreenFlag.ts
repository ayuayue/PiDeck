import { useEffect } from "react";
import { desktopApi as api } from "../desktopApi";

/**
 * 原生全屏时在 <html> 上标 `data-window-fullscreen`，foundation.css 据此撤掉标题栏拖拽热区。
 *
 * 全屏窗口本就拖不动；而 macOS 全屏下 drag 区里的 no-drag 元素会在 pointerdown 后收到一次
 * 坐标错位的 pointermove（electron/electron#55100），draggable 的会话 Tab 因此起拖、click 丢失，
 * 用户看到的是「全屏下要双击才能切 Tab」。
 */
export function useWindowFullScreenFlag(): void {
	useEffect(() => {
		const root = document.documentElement;
		const apply = (fullScreen: boolean) => {
			if (fullScreen) root.dataset.windowFullscreen = "";
			else delete root.dataset.windowFullscreen;
		};
		let disposed = false;
		const unsubscribe = api.app.onWindowFullScreenChange(apply);
		void api.app
			.isWindowFullScreen()
			.then((value) => {
				if (!disposed) apply(value);
			})
			.catch(() => undefined);
		return () => {
			disposed = true;
			unsubscribe();
			apply(false);
		};
	}, []);
}
