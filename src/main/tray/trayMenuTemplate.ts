import type { MenuItemConstructorOptions } from "electron";
import type { MainProcessTranslationKey } from "../../shared/i18n/mainProcessCopy";

/** 托盘「最近项目」条目：只携带菜单需要的字段，避免耦合完整 Project 记录。 */
export interface TrayMenuProject {
	id: string;
	name: string;
	path: string;
}

/** 菜单项触发的动作集合（由 index.ts 装配真实副作用；纯函数只组装结构，便于单测）。 */
export interface TrayMenuCallbacks {
	showWindow: () => void;
	checkUpdate: () => void;
	openProject: (projectId: string) => void;
	openDataDir: () => void;
	openLogsDir: () => void;
	restart: () => void;
	quit: () => void;
	/** 悬浮球：显示/隐藏/退出。 */
	toggleFloatingBall?: (visible: boolean) => void;
	exitFloatingBall?: () => void;
	isFloatingBallActive?: () => boolean;
}

/** 最近项目在托盘菜单里的显示上限：项目多时取排序后前 N 个（与侧栏同序：置顶/最近打开优先）。 */
export const TRAY_RECENT_PROJECTS_LIMIT = 5;

/**
 * 项目 label：`名称 · 尾段路径`，帮助区分重名/嵌套目录。
 * 路径分隔符同时处理 Windows 与 POSIX（WSL 项目的 path 是 Linux 形态）。
 */
export function trayProjectLabel(project: TrayMenuProject): string {
	const segment = project.path.split(/[\\/]/).filter(Boolean).pop();
	if (!segment || segment === project.name) return project.name;
	return `${project.name} · ${segment}`;
}

/**
 * 构建托盘右键菜单模板（纯函数）。原生菜单的像素间距由 OS 控制、无法注入 CSS token，
 * 这里用「分隔线」表达间距层级（格式塔邻近性）：同组项紧邻，组间插一条分隔线。
 * 分组：版本/更新 → 窗口/悬浮球 → 最近项目 → 数据/日志目录 → 重启/退出。
 */
export function buildTrayMenuTemplate(copy: (key: MainProcessTranslationKey, params?: Record<string, string | number>) => string, version: string, projects: TrayMenuProject[], callbacks: TrayMenuCallbacks): MenuItemConstructorOptions[] {
	const recent = projects.slice(0, TRAY_RECENT_PROJECTS_LIMIT);
	const projectItems: MenuItemConstructorOptions[] =
		recent.length > 0
			? recent.map((project) => ({
					label: trayProjectLabel(project),
					click: () => callbacks.openProject(project.id),
				}))
			: [{ label: copy("tray.noProjects"), enabled: false }];
	const floatingBallItem: MenuItemConstructorOptions[] = callbacks.toggleFloatingBall
		? [
				{
					label: copy("tray.floatingBall"),
					submenu: [
						{
							label: copy("tray.floatingBallToggle"),
							click: () => callbacks.toggleFloatingBall?.(!callbacks.isFloatingBallActive?.()),
						},
						{
							label: copy("tray.floatingBallExit"),
							click: () => callbacks.exitFloatingBall?.(),
							enabled: callbacks.isFloatingBallActive?.() ?? false,
						},
					],
				},
			]
		: [];
	const groups: MenuItemConstructorOptions[][] = [
		[
			// 版本行只读展示（用户可核对版本 / 反馈时引用），与检查更新同属应用信息组。
			{ label: copy("tray.version", { version }), enabled: false },
			{ label: copy("tray.checkUpdate"), click: () => callbacks.checkUpdate() },
		],
		// 窗口可见性入口同组：显示主窗口与悬浮球不再互相隔开。
		[{ label: copy("tray.showWindow"), click: () => callbacks.showWindow() }, ...floatingBallItem],
		projectItems,
		[
			{ label: copy("tray.openDataDir"), click: () => callbacks.openDataDir() },
			{ label: copy("tray.openLogsDir"), click: () => callbacks.openLogsDir() },
		],
		[
			// 托盘重启与系统设置 IPC 的 appRestart 保持同一套清理语义
			{ label: copy("tray.restart"), click: () => callbacks.restart() },
			{ label: copy("tray.quit"), click: () => callbacks.quit() },
		],
	];
	return groups.flatMap((items, index) => (index === 0 ? items : [{ type: "separator" as const }, ...items]));
}
