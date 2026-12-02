/**
 * 主窗口控件与窗口状态的 IPC 通道（最小化/最大化/全屏/置顶/关闭）。
 *
 * 从 `src/shared/ipc.ts` 拆出（文件体量门禁：存量巨文件只准降不准升）。这里只声明名字与线上值，
 * 不做任何路由；`ipcChannels` 用一次展开接入，既有 `ipcChannels.appWindow*` 访问完全不变。
 * `scripts/check-ipc-wiring.mjs` 会把本模块一起解析，主进程/preload 的覆盖检查不缩水。
 */
export const windowChannels = {
	appWindowMinimize: "app:window-minimize",
	appWindowToggleMaximize: "app:window-toggle-maximize",
	appWindowIsMaximized: "app:window-is-maximized",
	/** 主进程 → 渲染：最大化状态变化（含双击标题栏等非按钮路径） */
	appWindowMaximizedChanged: "app:window-maximized-changed",
	appWindowIsFullScreen: "app:window-is-full-screen",
	/** 主进程 → 渲染：原生全屏进出（渲染层据此在全屏下撤掉标题栏拖拽热区） */
	appWindowFullScreenChanged: "app:window-full-screen-changed",
	appWindowToggleAlwaysOnTop: "app:window-toggle-always-on-top",
	/** 读取主窗口当前是否置顶（渲染层初始化置顶按钮态用，避免硬编码 false） */
	appWindowIsAlwaysOnTop: "app:window-is-always-on-top",
	appWindowClose: "app:window-close",
} as const;
