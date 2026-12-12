import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent } from "react";
import { useCloseShortcutAction } from "../../hooks/useCloseShortcutAction";
import { isRemoteProject } from "../../../../shared/projectLocation";
// xterm 主库 + addon 按需装载（首次创建终端实例才加载，不进启动 chunk）；
// 这里只引类型供 ref 声明，值统一经 loadXtermModules 取。
import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import type { SerializeAddon } from "@xterm/addon-serialize";
import type { WebglAddon } from "@xterm/addon-webgl";
import "@xterm/xterm/css/xterm.css";
import { loadXtermModules, type XtermModules } from "./xtermModules";
import { openInSystemBrowser } from "../../utils/openExternal";
import { remoteTerminalErrorMessage } from "../../utils/remoteTerminalErrors";
import { showNotice } from "../../utils/notice";
import { writeClipboard } from "../../utils/clipboard";
import { ChevronDown, ChevronUp, Loader2, MoreHorizontal, Plus, RotateCcw, X } from "lucide-react";
import { ConfirmDialog } from "../ui-shadcn/ConfirmDialog";
import { Button } from "../ui-shadcn/button";
import { RemovalList, RemovalRow } from "../removal/RemovalList";
import { Popover, PopoverContent, PopoverTrigger } from "../ui-shadcn/popover";
import type { PiDesktopApi } from "../../../../preload";
import { terminalOwnerKeyFor } from "../../../../shared/types/terminal";
import type { Project, TerminalShell, TerminalTarget } from "../../../../shared/types";
import type { TerminalConfirmCloseMode, TerminalCursorStyle, TerminalThemeId } from "../../../../shared/types/settings";
import { useTerminalDockTabs } from "../../hooks/useTerminalDockTabs";
import { TERMINAL_THEME_DEFS, resolveTerminalTheme } from "../../terminalThemes";
import { t } from "../../i18n";
import { appendTerminalReplayBuffer } from "../../terminalDockState";
import { createTerminalDockIo, type TerminalDockIo } from "./terminalDockIo";

/** 字体族兕底：xterm 需要具体字体串（canvas 测量），不能用 var() */
const TERMINAL_FALLBACK_FONT_FAMILY = '"Cascadia Mono", Consolas, monospace';
/** 字号兜底（px）：与 --font-size-control 的出厂值一致 */
const TERMINAL_FALLBACK_FONT_SIZE = 13;

/** 终端外观设置（AppSettings 子集；由调用方透传，本组件不自己读 settings） */
export type TerminalDockSettings = {
	themeId: TerminalThemeId;
	fontSize: number | null;
	fontFamily: string;
	scrollback: number;
	cursorStyle: TerminalCursorStyle;
	cursorBlink: boolean;
	copyOnSelect: boolean;
	paddingY: number;
	confirmClose: TerminalConfirmCloseMode;
	startupCommand: string;
};

/**
 * 字体解析（终端创建与热更新两处共用）：
 * - 字体族：设置为空则跟随外观的代码字体 token（--font-family-mono）；
 * - 字号：设置为 null 则跟随 UI 字号档（--font-size-control）。
 * xterm 走 canvas 测量，必须拿到具体字体串与像素值，不能传 var()。
 */
function resolveTerminalFont(settings: TerminalDockSettings): { fontFamily: string; fontSize: number } {
	const rootStyle = getComputedStyle(document.documentElement);
	return {
		fontFamily: settings.fontFamily.trim() || rootStyle.getPropertyValue("--font-family-mono").trim() || TERMINAL_FALLBACK_FONT_FAMILY,
		fontSize: settings.fontSize ?? (Number.parseFloat(rootStyle.getPropertyValue("--font-size-control")) || TERMINAL_FALLBACK_FONT_SIZE),
	};
}

const TERMINAL_OPEN_ANIMATION_MS = 300;

/** Runtime refresh can remount xterm after the composer/editor already claimed keyboard input. */
function focusWithoutStealingInput(terminal: Terminal, container: HTMLElement | null): void {
	const focused = document.activeElement;
	if (focused?.matches("input, textarea, [contenteditable='true']") && !container?.contains(focused)) return;
	terminal.focus();
}
export function TerminalDock(props: {
	target: TerminalTarget;
	open: boolean;
	closing: boolean;
	collapsed: boolean;
	height: number;
	terminal: PiDesktopApi["terminal"];
	/** 终端外观设置（来自 AppSettings 子集；由调用方透传，本组件不自己读 settings） */
	terminalSettings: TerminalDockSettings;
	/** 终端主题改为可配置后，dock 内的主题菜单写回设置（单一数据源） */
	onThemeChange: (themeId: TerminalThemeId) => void;
	onCollapsedChange: (collapsed: boolean) => void;
	onHeightChange: (height: number) => void;
	onClose: () => void;
	/** 可选：终端归属键（agent:<id> / project:<id>）；缺省时按 target 推导 */
	sessionKey?: string;
	/** 可选：project target 对应的项目记录（父级读取后传入；远端项目在 SSH tab 建立前也要按远端外观渲染） */
	targetProject?: Project;
}) {
	const dockRef = useRef<HTMLElement>(null);
	const containerRef = useRef<HTMLDivElement>(null);
	const xtermRef = useRef<Terminal | null>(null);
	const fitRef = useRef<FitAddon | null>(null);
	const webglRef = useRef<WebglAddon | null>(null);
	const serializeRef = useRef<SerializeAddon | null>(null);
	const ioRef = useRef<TerminalDockIo | null>(null);
	const activeTabIdRef = useRef("");
	const buffersRef = useRef<Record<string, string>>({});
	/** 待注入启动命令的 tabId：shell 首个提示符输出后注入一次，避免被 shell 初始化覆盖 */
	const pendingStartupCommandRef = useRef<Set<string>>(new Set());
	/** 启动命令走 ref 读取：onData 订阅不能因设置变更重建，重建窗口内到达的数据事件会丢掉首个提示符触发点 */
	const startupCommandRef = useRef(props.terminalSettings.startupCommand);
	/** 远端终端输出序号（ACK 用）：重挂后迟到/重复帧按序号丢弃，ACK 让主进程安全裁剪回放缓冲。 */
	const sequencesRef = useRef<Record<string, number>>({});
	// 归属键：决定加载 gate 与 pending 占位判断；project 终端由父级显式传入
	const sessionKey = props.sessionKey ?? terminalOwnerKeyFor(props.target);
	const { open, collapsed } = props;
	const [themeMenuOpen, setThemeMenuOpen] = useState(false);
	const [contentReady, setContentReady] = useState(false);
	const [motionOpen, setMotionOpen] = useState(false);
	const [appTheme, setAppTheme] = useState(() => document.documentElement.dataset.theme ?? "light");
	/** 壁纸模式：终端背景跟随输出区同档透明度（canvas/DOM 渲染的背景必须走 JS） */
	const [wallpaperMode, setWallpaperMode] = useState(() => document.documentElement.dataset.bgImage === "on");
	/** 可用 shell 列表 */
	const [shells, setShells] = useState<{ shell: string; label: string; available: boolean }[]>([]);
	const [shellMenuOpen, setShellMenuOpen] = useState(false);
	const { tabs, activeTab, loading, pendingCreates, pendingReopenTabIds, pendingCloseTab, confirmCloseAllOpen, setActiveTabId, setPendingCloseTab, markExited, addTab, reopenTab, closeTab, performCloseTab, requestCloseAllTabs, closeAllTabs, cancelCloseAll, ownsTab, acceptsTabEvent } = useTerminalDockTabs({
		target: props.target,
		terminal: props.terminal,
		enabled: open && contentReady && Boolean(sessionKey) && !sessionKey.startsWith("pending-"),
		confirmClose: props.terminalSettings.confirmClose,
		onHydrate(nextTabs) {
			const ids = new Set(nextTabs.map((tab) => tab.id));
			// ensure/create 完成后只留下当前归属；未知标签只能在 IPC 结算前短暂暂存。
			for (const id of Object.keys(buffersRef.current)) if (!ids.has(id)) delete buffersRef.current[id];
			for (const id of Object.keys(sequencesRef.current)) if (!ids.has(id)) delete sequencesRef.current[id];
			for (const id of pendingStartupCommandRef.current) if (!ids.has(id)) pendingStartupCommandRef.current.delete(id);
			for (const tab of nextTabs) buffersRef.current[tab.id] = tab.buffer ?? buffersRef.current[tab.id] ?? "";
			// 远端终端帧带单调序号：水合后 ACK 已接收位置；重复水合幂等。
			for (const tab of nextTabs) {
				if (tab.outputSequence === undefined) continue;
				sequencesRef.current[tab.id] = tab.outputSequence;
				void props.terminal.acknowledge(tab.id, tab.outputSequence).catch(() => undefined);
			}
		},
		onCreated(tab) {
			if (tab.outputSequence !== undefined) {
				sequencesRef.current[tab.id] = tab.outputSequence;
				void props.terminal.acknowledge(tab.id, tab.outputSequence).catch(() => undefined);
			}
			// 提示符可能先于 create 返回；只补发新建且仍运行的标签，不对恢复终端重跑。
			if (tab.exited || !startupCommandRef.current.trim()) return;
			pendingStartupCommandRef.current.add(tab.id);
			if (buffersRef.current[tab.id]) sendStartupCommand(tab.id);
		},
		onClosed(tabIds) {
			for (const id of tabIds) {
				pendingStartupCommandRef.current.delete(id);
				delete buffersRef.current[id];
				delete sequencesRef.current[id];
			}
		},
		onClose: props.onClose,
		onExpand: () => props.onCollapsedChange(false),
	});
	// 远端属性在 SSH tab 建立前由父级传入，TerminalDock 的 dev harness 不依赖 Jotai。
	useCloseShortcutAction(dockRef, open, (id) => {
		const tab = id === undefined ? activeTab : tabs.find((item) => item.id === id);
		if (tab) return closeTab(tab, "shortcut");
	});
	const targetProject = props.target.kind === "project" ? props.targetProject : undefined;
	const remoteTerminal = (targetProject !== undefined && isRemoteProject(targetProject)) || activeTab?.location === "ssh";
	const themeId = props.terminalSettings.themeId;
	// 主题解析的唯一入口：inherit 按应用明暗取 pi-soft 亮/暗版，显式主题不分明暗。
	const resolvedTheme = useMemo(() => resolveTerminalTheme(themeId, appTheme), [themeId, appTheme]);
	/** 更多菜单里的主题候选：inherit（跟随应用）+ 各显式主题。 */
	// 不用 useMemo：候选里带 t() 文案，而 t() 读模块级 locale 且不订阅变化——烘进空依赖的
	// memo 会停在旧语言。数组只有几项，每次渲染重建的代价远小于「切语言后菜单还是老文案」。
	const themeOptions: Array<{ id: TerminalThemeId; label: string }> = [{ id: "inherit", label: t("settings.terminal.theme.inherit") }, ...TERMINAL_THEME_DEFS.map((def) => ({ id: def.id, label: def.label }))];
	const xtermTheme = useMemo(() => {
		const base = resolvedTheme.xterm;
		if (!wallpaperMode || !base.background.startsWith("#")) return base;
		// 注：xterm 的颜色解析只支持 hex（含 9 位 #RRGGBBAA），
		// "transparent"/rgba() 会解析失败回退黑色——必须输出 hex+alpha。
		if (base.background.length === 7) {
			const hex = base.background.slice(1);
			const r = Number.parseInt(hex.slice(0, 2), 16);
			const g = Number.parseInt(hex.slice(2, 4), 16);
			const b = Number.parseInt(hex.slice(4, 6), 16);
			const isLight = (r + g + b) / 3 > 128;
			if (isLight) {
				// 浅色主题：全透明（#RRGGBB00），透出 chat-pane 单层，与输出区同透明度。
				return { ...base, background: `${base.background}00` };
			}
			// 深色主题：保留主题底色 + 全局面板档 alpha（深底深透，浅字仍可读）。
			const raw = getComputedStyle(document.documentElement).getPropertyValue("--wallpaper-panel-alpha").trim();
			const mix = Number.parseFloat(raw);
			const alpha = Number.isFinite(mix) ? Math.min(1, Math.max(0, mix / 100)) : 0.8;
			const alphaHex = Math.round(alpha * 255)
				.toString(16)
				.padStart(2, "0");
			return { ...base, background: `${base.background}${alphaHex}` };
		}
		return base;
	}, [resolvedTheme, wallpaperMode]);

	useEffect(() => {
		if (props.closing) return;
		const frame = window.requestAnimationFrame(() => setMotionOpen(true));
		return () => window.cancelAnimationFrame(frame);
	}, [props.closing]);

	// Grid 行高每帧变化时，xterm 的首次 fit 和缓冲区回放会抢占主线程。
	// 先完成面板开场动画，再初始化终端，避免入口点击出现掉帧。
	useEffect(() => {
		if (!open) {
			setContentReady(false);
			return;
		}
		const timer = window.setTimeout(() => setContentReady(true), TERMINAL_OPEN_ANIMATION_MS);
		return () => window.clearTimeout(timer);
	}, [open]);

	useEffect(() => {
		const root = document.documentElement;
		const observer = new MutationObserver(() => {
			setAppTheme(root.dataset.theme ?? "light");
			setWallpaperMode(root.dataset.bgImage === "on");
		});
		observer.observe(root, {
			attributes: true,
			attributeFilter: ["data-theme", "data-bg-image"],
		});
		return () => observer.disconnect();
	}, []);

	// 主题值从 TypeScript 单一数据源注入 CSS 变量，替代 foundation.css 里按 data-theme
	// 硬编码的 5 套变量块（双份定义会漂移）。壁纸透明规则仍由 CSS 的 !important 负责
	// （inline 变量优先级更高，故那条规则改为 !important）——与改动前行为一致。
	useEffect(() => {
		const el = dockRef.current;
		if (!el) return;
		for (const [key, value] of Object.entries(resolvedTheme.css)) el.style.setProperty(key, value);
		// inherit 暗色主题在 CSS 里原本额外带 box-shadow: none，转为变量保留该例外
		if (resolvedTheme.transparentShadow) el.style.setProperty("--terminal-shadow", "none");
		else el.style.removeProperty("--terminal-shadow");
	}, [resolvedTheme]);

	useEffect(() => {
		activeTabIdRef.current = activeTab?.id ?? "";
	}, [activeTab?.id]);

	useEffect(() => {
		startupCommandRef.current = props.terminalSettings.startupCommand;
	}, [props.terminalSettings.startupCommand]);

	// Remote targets never query or display the local shell candidates, including startup failures.
	useEffect(() => {
		if (!open || !contentReady) return;
		if (remoteTerminal) return;
		let cancelled = false;
		void props.terminal
			.shells()
			.then((list) => {
				if (!cancelled) setShells(list);
			})
			.catch(() => {
				// shell 列表失败不阻断终端主体
				if (!cancelled) setShells([]);
			});
		return () => {
			cancelled = true;
		};
	}, [props.terminal, open, contentReady, remoteTerminal]);

	/** 发送前移除待办，避免输出重入重复执行；失败不自动重试可能有副作用的命令。 */
	function sendStartupCommand(tabId: string) {
		if (!pendingStartupCommandRef.current.delete(tabId)) return;
		const command = startupCommandRef.current.trim();
		if (!command) return;
		void props.terminal.input(tabId, `${command}\r`).catch((error: unknown) => {
			if (!ownsTab(tabId)) return;
			showNotice(`${t("settings.terminal.startupCommand")} · ${t("common.error")}: ${error instanceof Error ? error.message : String(error)}`, 4000, "error");
		});
	}

	useEffect(() => {
		const offData = props.terminal.onData((payload) => {
			if (!acceptsTabEvent(payload.tabId)) return;
			// 远端终端帧带单调 sequence：迟到/重复帧不能重复写入（ACK 后主进程可能重发同段）。
			if (payload.sequence !== undefined && payload.sequence <= (sequencesRef.current[payload.tabId] ?? 0)) {
				void props.terminal.acknowledge(payload.tabId, payload.sequence).catch(() => undefined);
				return;
			}
			// 回放缓冲与主进程对齐截尾到 200K：只作 xterm 重建回放源，不能无限常驻
			buffersRef.current[payload.tabId] = appendTerminalReplayBuffer(buffersRef.current[payload.tabId] ?? "", payload.data);
			if (payload.sequence !== undefined) sequencesRef.current[payload.tabId] = payload.sequence;
			const acknowledge = () => {
				if (payload.sequence !== undefined) void props.terminal.acknowledge(payload.tabId, payload.sequence).catch(() => undefined);
			};
			if (payload.tabId === activeTabIdRef.current && xtermRef.current) xtermRef.current.write(payload.data, acknowledge);
			else acknowledge();
			// 等 shell 首次输出后再注入；与 create 完成后的早到提示符走同一去重入口。
			sendStartupCommand(payload.tabId);
		});
		const offExit = props.terminal.onExit((payload) => {
			if (!acceptsTabEvent(payload.tabId)) return;
			pendingStartupCommandRef.current.delete(payload.tabId);
			markExited(payload.tabId, payload.exitCode, payload.reason);
			const exitText = payload.reason ? `\r\n[${remoteTerminalErrorMessage(payload.reason)}]\r\n` : `\r\n[process exited${payload.exitCode != null ? ` with code ${payload.exitCode}` : ""}]\r\n`;
			buffersRef.current[payload.tabId] = appendTerminalReplayBuffer(buffersRef.current[payload.tabId] ?? "", exitText);
			if (payload.tabId === activeTabIdRef.current) xtermRef.current?.write(exitText);
		});
		return () => {
			offData();
			offExit();
		};
	}, [props.terminal, markExited, acceptsTabEvent]);

	// 2027-02 性能治理：xterm 实例生命周期只依赖 tab id（+折叠/内容就绪），
	// 不再依赖 activeTab 对象身份——markExited 用 `{...tab, exited:true}` 换新对象
	// 只为显示退出徽章，原先会连带整实例销毁重建（serialize 全部 scrollback + 新建
	// WebGL 上下文 + 回放 ≤200K 字符），shell 一退出就闪一次。
	const activeTabId = activeTab?.id;

	useEffect(() => {
		// 必须捕获本次 effect 对应的 tab id：cleanup 执行时 activeTab 已切换到新 tab，
		// 读 activeTab.id 会把新 tab 的空内容写进旧 tab 的缓存槽。
		const effectTabId = activeTabId;
		xtermRef.current = null;
		fitRef.current = null;
		webglRef.current = null;
		serializeRef.current = null;
		ioRef.current = null;
		if (collapsed || !contentReady || !effectTabId || !containerRef.current) return;

		// xterm 模块按需装载（不进启动 chunk）：装载是异步的，完成前本次 effect 可能已
		// 失效（切 tab/折叠/关面板），用 cancelled 丢弃迟到结果；清理函数只在实例真正
		// 创建后才挂接，未创建就清理时没有可回放内容也无实例要销毁。
		let cancelled = false;
		let sessionCleanup: (() => void) | null = null;
		void loadXtermModules()
			.then((modules) => {
				if (cancelled) return;
				sessionCleanup = createTerminalSession(modules, effectTabId);
			})
			.catch((error) => {
				// 装载失败（chunk 损坏/磁盘异常）：面板停留在占位态，不崩 UI；下次重建可重试。
				console.warn("[TerminalDock] xterm modules unavailable, terminal stays idle", error);
			});
		return () => {
			cancelled = true;
			sessionCleanup?.();
		};
		// xtermTheme 刻意不在依赖里：改主题走下面的热更新 effect 更新 options，
		// 否则每次换配色都会销毁重建终端、丢掉 scrollback 与光标位置。
	}, [activeTabId, collapsed, contentReady, props.terminal, ownsTab]);

	/** 创建 xterm 实例并接线（xterm 模块装载完成后由初始化 effect 调用），返回清理函数。 */
	function createTerminalSession(modules: XtermModules, effectTabId: string): () => void {
		const container = containerRef.current;
		if (!container) return () => {};
		const { fontFamily, fontSize } = resolveTerminalFont(props.terminalSettings);
		const terminal = new modules.Terminal({
			fontFamily,
			fontSize,
			// scrollback 刻意不进依赖数组：xterm 缩小 scrollback 会立即丢弃历史且不可恢复
			// （实测），所以该项只在「新建终端」时生效，设置页文案已说明。
			scrollback: props.terminalSettings.scrollback,
			cursorStyle: props.terminalSettings.cursorStyle,
			cursorBlink: props.terminalSettings.cursorBlink,
			// Unicode11Addon 依赖 proposed API（否则 loadAddon 抛
			// "You must set the allowProposedApi option to true to use proposed API"）。
			// 本组件只用 unicode.activeVersion 一个 proposed 入口，代价可控。
			allowProposedApi: true,
			theme: xtermTheme,
		});
		const fit = new modules.FitAddon();
		terminal.loadAddon(fit);
		// 渲染器顺序：先 WebGL2（GPU 渲染，大输出量下比 DOM 渲染器流畅得多），
		// 再搜索/回放序列化/Unicode 宽度，最后链接点击。
		// allowTransparency 不设置：PiDeck 走 CSS 层透明（实测 WebGL 下与 DOM 渲染器逐像素一致），
		// 再开 xterm 自己的透明通道是重复实现。
		// WebGL 渲染器在 terminal.open() 之后装配（见下方）：WebglAddon 的 activate() 要等
		// 终端挂到 DOM 才跑，而 activate 内部 new 渲染器时若拿不到 WebGL2 会同步 throw——
		// 那个 throw 发生在 xterm 的事件派发里，外层 try/catch 包不住，会变成未捕获异常
		// （实测：--disable-gpu 下 renderer 崩在 commitPassiveMountEffect）。因此装配点
		// 必须跟着 open() 一起纳入受控范围（装配语句用 modules.WebglAddon，值走惰性模块）。
		// SearchAddon 已装配（后续搜索栏 UI 直接可用），本组件暂不持引用
		terminal.loadAddon(new modules.SearchAddon());
		const serialize = new modules.SerializeAddon();
		terminal.loadAddon(serialize);
		serializeRef.current = serialize;
		const unicode11 = new modules.Unicode11Addon();
		terminal.loadAddon(unicode11);
		terminal.unicode.activeVersion = "11";
		// 终端内 URL 可点：交给系统浏览器，与消息区链接策略一致（#115 U3）
		terminal.loadAddon(new modules.WebLinksAddon((_event, uri) => openInSystemBrowser(uri)));
		terminal.open(container);
		xtermRef.current = terminal;
		fitRef.current = fit;
		// WebGL 只在 open() 之后装配：activate() 需要挂到 DOM 的终端才有 renderer，
		// 且它在拿不到 WebGL2 时同步 throw（见上方注释）。这里整体 try/catch，
		// 任何失败都只是留在 xterm 内置 DOM 渲染器上——产品路径本就依赖这条降级。
		try {
			const webgl = new modules.WebglAddon();
			// WebGL 上下文可能因 OOM / 系统休眠被浏览器回收；丢失时 dispose 回退 DOM 渲染器，
			// 终端本身不受影响（官方 README 推荐的兜底方式）。
			webgl.onContextLoss(() => {
				if (webglRef.current !== webgl) return;
				webglRef.current = null;
				webgl.dispose();
				// dispose 后 renderer 回到 DOM；尺寸可能因换渲染器而变，补一次 fit 保持列数一致。
				fit.fit();
			});
			terminal.loadAddon(webgl);
			webglRef.current = webgl;
		} catch (error) {
			// 部分 Windows 机器/驱动（以及 --disable-gpu）不支持 WebGL2：静默回退 DOM 渲染器，不给用户报错。
			console.warn("[TerminalDock] WebGL renderer unavailable, falling back to DOM renderer", error);
		}
		// 首次 fit、容器/设置/高度变化共用同一实例边界，旧 xterm 的迟到失败不能干扰新面板。
		// 注（2027-02 解耦 activeTab 身份后）：闭包捕获的 activeTab.exited 会停留在
		// 创建时的值（markExited 不再触发本 effect 重建）——这不构成问题：主进程
		// TerminalSessionManager 的 input/resize 对 exited tab 本就静默忽略，这里的
		// exited 只是防反馈误报的早期闸，身份闸（xtermRef/ownsTab）才是权威。
		const io = createTerminalDockIo(props.terminal, effectTabId, () => xtermRef.current === terminal && ownsTab(effectTabId) && !activeTab.exited);
		ioRef.current = io;
		let resizeFrame: number | null = null;
		const dataDisposable = terminal.onData(io.input);
		const resize = () => {
			fit.fit();
			io.resize(terminal.cols, terminal.rows);
		};
		const scheduleResize = () => {
			if (resizeFrame != null) window.cancelAnimationFrame(resizeFrame);
			resizeFrame = window.requestAnimationFrame(() => {
				resizeFrame = null;
				resize();
			});
		};
		const observer = new ResizeObserver(scheduleResize);
		observer.observe(container);
		resize();
		terminal.write(buffersRef.current[effectTabId] ?? "", () => {
			terminal.scrollToBottom();
			scheduleResize();
		});

		const focusFrame = window.requestAnimationFrame(() => {
			scheduleResize();
			focusWithoutStealingInput(terminal, containerRef.current);
		});
		return () => {
			io.dispose();
			if (ioRef.current === io) ioRef.current = null;
			// 用 SerializeAddon 导出可回放内容（含转义序列），写入缓存供下次挂载恢复。
			// 这替代了主进程 200k 裸字符串截断的乱码问题 —— 后者会切坏转义序列。
			// 主进程原始缓冲仍在（ensure 重水化用），平时 onData 也仍走 200k 截尾：
			// 只有同一次挂载生命周期内的 tab 切换才用序列化快照（见上）。
			// 关闭或换 owner 已删除的标签不能在 cleanup 中复活；切 tab/折叠仍保留快照。
			if (effectTabId && ownsTab(effectTabId)) {
				const snapshot = serializeRef.current?.serialize({ scrollback: props.terminalSettings.scrollback });
				if (snapshot) buffersRef.current[effectTabId] = snapshot;
			}
			if (resizeFrame != null) window.cancelAnimationFrame(resizeFrame);
			window.cancelAnimationFrame(focusFrame);
			observer.disconnect();
			dataDisposable.dispose();
			// 尽早归还 GPU 资源：上下文丢失路径可能已 dispose，这里只在仍持有时收尾。
			if (webglRef.current) {
				webglRef.current.dispose();
				webglRef.current = null;
			}
			terminal.dispose();
			// 右键复制等异步完成后可能再读 ref；卸载后不允许聚焦已销毁的 xterm。
			if (xtermRef.current === terminal) {
				xtermRef.current = null;
				fitRef.current = null;
				serializeRef.current = null;
			}
		};
	}

	// 字体/光标/主题热更新：xterm 6.0 支持运行时改 options（实测生效），
	// 无需销毁终端。改完必须 refit —— 字号变化会改变列数/行数，尺寸要同步给 PTY。
	useEffect(() => {
		const terminal = xtermRef.current;
		if (!terminal) return;
		const { fontFamily, fontSize } = resolveTerminalFont(props.terminalSettings);
		terminal.options.fontFamily = fontFamily;
		terminal.options.fontSize = fontSize;
		terminal.options.cursorStyle = props.terminalSettings.cursorStyle;
		terminal.options.cursorBlink = props.terminalSettings.cursorBlink;
		// theme 必须整体换新对象：xterm 按引用比较（实测热更新生效）
		terminal.options.theme = xtermTheme;
		fitRef.current?.fit();
		ioRef.current?.resize(terminal.cols, terminal.rows);
	}, [props.terminalSettings.fontFamily, props.terminalSettings.fontSize, props.terminalSettings.cursorStyle, props.terminalSettings.cursorBlink, xtermTheme, activeTab, props.terminal]);

	// 选区即复制（可选）：xterm 的 selection 是终端内部数据，只能靠事件回读。
	useEffect(() => {
		const terminal = xtermRef.current;
		if (!terminal || !props.terminalSettings.copyOnSelect) return;
		const disposable = terminal.onSelectionChange(() => {
			const selection = terminal.getSelection();
			if (selection) void writeClipboard(selection);
		});
		return () => disposable.dispose();
		// 必须与 xterm 创建条件同步；折叠、退出或重挂都会换实例，不只是换 tab id。
	}, [props.terminalSettings.copyOnSelect, activeTab, collapsed, contentReady, props.terminal]);
	useEffect(() => {
		fitRef.current?.fit();
		if (xtermRef.current) ioRef.current?.resize(xtermRef.current.cols, xtermRef.current.rows);
	}, [props.height, activeTab, props.terminal]);

	useEffect(() => {
		if (collapsed || !contentReady || !activeTab || activeTab.exited) return;
		const frame = requestAnimationFrame(() => {
			if (xtermRef.current) focusWithoutStealingInput(xtermRef.current, containerRef.current);
		});
		return () => cancelAnimationFrame(frame);
	}, [activeTab?.id, activeTab?.exited, collapsed, contentReady]);

	/* copyNotice cleanup 已禁用（改为 toast sonner） */
	async function addTabWithShell(shell: string) {
		setShellMenuOpen(false);
		await addTab(shell as TerminalShell);
	}

	async function copySelectionOnContextMenu(event: ReactMouseEvent<HTMLDivElement>) {
		const terminal = xtermRef.current;
		const selection = terminal?.getSelection();
		if (!selection) return;

		// xterm 默认右键会落到浏览器菜单；选区存在时直接复制，符合桌面终端的右键复制习惯。
		event.preventDefault();
		event.stopPropagation();
		const copied = await writeClipboard(selection);
		if (xtermRef.current !== terminal) return;
		if (copied) showNotice(t("terminal.copied"), 1200);
		terminal?.focus();
	}

	function focusTerminalSoon() {
		window.requestAnimationFrame(() => xtermRef.current?.focus());
	}

	// #115 U5：dock 高度由外层 react-resizable-panels 面板持有（分隔条拖拽），
	// 手写 pointer 拖拽与 .terminal-resize-handle 已删除；这里充满父面板即可。
	return (
		<section data-close-scope="local" ref={dockRef} className={`terminal-dock${collapsed ? " collapsed" : ""}`} data-theme={resolvedTheme.dataTheme} data-open={open} data-motion-state={props.closing || !motionOpen ? "hidden" : "visible"} style={{ height: "100%" }}>
			<header className="terminal-dock-header flex shrink-0 items-center justify-between gap-2 border-b px-2">
				{/* Shell 下拉菜单 absolute 向上弹出会超出 terminal-tabs（overflow-hidden）而被裁剪，
			    所以左侧整体包一层无 overflow 的容器，选择器独立于 tabs 滚动域之外 */}
				<div className="flex min-w-0 items-center">
					<div className="terminal-tabs flex min-w-0 items-center gap-0.5 overflow-hidden">
						{/* 关闭 Tab 用 RemovalList 淡出，剩余 Tab 自动收拢。 */}
						<RemovalList remainingIds={tabs.map((tab) => tab.id)}>
							{tabs.map((tab) => (
								<RemovalRow key={tab.id} itemId={tab.id} data-close-scope="local-tab" data-close-id={tab.id} className={`terminal-tab inline-flex max-w-[9rem] items-center gap-0.5 rounded-md px-0.5 pl-2${tab.id === activeTab?.id ? " active" : ""}`}>
									<Button
										variant="ghost"
										size="sm"
										className="terminal-tab-label h-auto min-w-0 flex-1 justify-start truncate px-2 py-0.5 max-w-[6.5rem] min-w-0 flex-1 truncate text-left"
										onClick={() => {
											setActiveTabId(tab.id);
											props.onCollapsedChange(false);
											focusTerminalSoon();
										}}
									>
										{tab.title}
										{tab.exited && (
											<>
												{` · ${t("terminal.exited")}`}
												{/* 退出态重开（Wave 5）：同归属/同 cwd/同 shell 新建一个 tab 再关掉旧壳。
														    span 而非 button，避免 button 嵌套；键盘 Enter/Space 触发。 */}
												<span
													role="button"
													tabIndex={pendingReopenTabIds.has(tab.id) ? -1 : 0}
													aria-busy={pendingReopenTabIds.has(tab.id)}
													aria-disabled={pendingCreates > 0 || pendingReopenTabIds.has(tab.id)}
													className="ml-1 inline-flex items-center gap-0.5 rounded px-1 text-micro text-muted-foreground underline-offset-2 transition-[color,background-color,transform] duration-fast ease-out-quint hover:bg-accent hover:text-foreground hover:underline active:scale-[0.98] focus-visible:ring-1 focus-visible:ring-ring"
													title={t("terminal.reopenTitle")}
													onClick={(event) => {
														event.stopPropagation();
														void reopenTab(tab);
													}}
													onKeyDown={(event) => {
														if (event.key === "Enter" || event.key === " ") {
															event.preventDefault();
															event.stopPropagation();
															void reopenTab(tab);
														}
													}}
												>
													{pendingReopenTabIds.has(tab.id) ? <Loader2 size={10} className="animate-pideck-spin" aria-hidden="true" /> : <RotateCcw size={10} aria-hidden="true" />}
													{t("terminal.reopen")}
												</span>
											</>
										)}
									</Button>
									<Button
										type="button"
										variant="ghost"
										size="icon-xs"
										className="terminal-tab-close size-5 grid size-5 shrink-0 place-items-center rounded-sm opacity-60"
										onClick={(event) => {
											event.stopPropagation();
											void closeTab(tab);
										}}
										title={t("terminal.closeCurrent")}
									>
										<X size={12} />
									</Button>
								</RemovalRow>
							))}
						</RemovalList>
						<Button type="button" variant="ghost" size="icon-xs" className="terminal-icon-btn size-6 inline-grid size-6 shrink-0 place-items-center rounded-md" onClick={() => void addTab()} title={t("terminal.new")} disabled={loading || !contentReady || pendingCreates > 0} aria-busy={pendingCreates > 0}>
							{pendingCreates > 0 ? <Loader2 size={14} className="animate-pideck-spin" aria-hidden="true" /> : <Plus size={14} />}
						</Button>
					</div>
					{/* Portal keeps the shell menu outside the clipped tab strip. */}
					{!remoteTerminal && (
						<Popover open={shellMenuOpen} onOpenChange={setShellMenuOpen}>
							<PopoverTrigger asChild>
								<Button type="button" variant="ghost" size="icon-xs" className="terminal-icon-btn size-6 inline-grid size-6 place-items-center rounded-md" title={t("terminal.selectShell")} disabled={loading || !contentReady || pendingCreates > 0} aria-busy={pendingCreates > 0}>
									{pendingCreates > 0 ? <Loader2 size={12} className="animate-pideck-spin" aria-hidden="true" /> : <ChevronDown size={12} />}
								</Button>
							</PopoverTrigger>
							<PopoverContent side="top" align="start" className="w-44 gap-0.5 p-1.5">
								<strong className="px-1 py-0.5 text-xs">{t("terminal.selectShell")}</strong>
								{shells.length === 0 && <span className="block px-1 py-1 text-micro text-muted-foreground">{t("terminal.shellEmpty")}</span>}
								{shells.map((s) => (
									<Button
										key={s.shell}
										type="button"
										variant="ghost"
										size="sm"
										className={`h-auto w-full justify-start rounded-md px-2 py-1 text-left text-xs hover:bg-accent${s.available ? "" : " unavailable opacity-50"}`}
										disabled={!s.available || pendingCreates > 0}
										onClick={() => {
											if (!s.available) return;
											void addTabWithShell(s.shell);
										}}
										title={s.available ? undefined : t("terminal.shellNotAvailable")}
									>
										{s.label}
									</Button>
								))}
							</PopoverContent>
						</Popover>
					)}
					{remoteTerminal && (
						<span className="px-2 text-xs text-muted-foreground" title={t("terminal.remoteShell")}>
							SSH · /bin/sh
						</span>
					)}
				</div>
				<div className="terminal-actions flex shrink-0 items-center gap-0.5">
					<Popover open={themeMenuOpen} onOpenChange={setThemeMenuOpen}>
						<PopoverTrigger asChild>
							<Button type="button" variant="ghost" size="icon-xs" className="terminal-icon-btn size-6 inline-grid size-6 place-items-center rounded-md" title={t("terminal.more")}>
								<MoreHorizontal size={14} />
							</Button>
						</PopoverTrigger>
						<PopoverContent side="top" align="end" className="w-48 gap-1 p-2">
							<strong className="px-1 text-xs">{t("terminal.theme")}</strong>
							<span className="px-1 text-micro text-muted-foreground">
								{t("terminal.themeCurrent")}: {themeOptions.find((option) => option.id === themeId)?.label ?? themeId}
							</span>
							{themeOptions.map((option) => (
								<Button
									key={option.id}
									type="button"
									variant="ghost"
									size="sm"
									className={`h-auto w-full justify-start rounded-md px-2 py-1 text-left text-xs hover:bg-accent${option.id === themeId ? " active bg-accent" : ""}`}
									onClick={() => {
										props.onThemeChange(option.id);
										setThemeMenuOpen(false);
									}}
								>
									{option.label}
								</Button>
							))}
						</PopoverContent>
					</Popover>
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						className="terminal-icon-btn size-6 inline-grid size-6 place-items-center rounded-md"
						onClick={() => {
							props.onCollapsedChange(!collapsed);
							focusTerminalSoon();
						}}
						title={collapsed ? t("terminal.expand") : t("terminal.collapse")}
					>
						{collapsed ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
					</Button>
					<Button type="button" variant="ghost" size="icon-xs" className="terminal-icon-btn size-6 inline-grid size-6 place-items-center rounded-md" onClick={() => void requestCloseAllTabs()} title={t("terminal.closeAll")} disabled={tabs.length === 0}>
						<X size={14} />
					</Button>
				</div>
			</header>
			{!collapsed && (
				<div className="terminal-pane-shell" style={{ paddingTop: props.terminalSettings.paddingY, paddingBottom: props.terminalSettings.paddingY }} onPointerDownCapture={focusTerminalSoon} onContextMenu={(event) => void copySelectionOnContextMenu(event)}>
					{(loading || !contentReady) && <div className="terminal-placeholder">{t("terminal.starting")}</div>}
					<div ref={containerRef} className="terminal-xterm" />
					{/* copyNotice 已改用 toast (sonner) 实现 */}
				</div>
			)}
			{confirmCloseAllOpen && <ConfirmDialog title={t("terminal.closeAllConfirm")} message={t("terminal.closeAllDescription")} confirmLabel={t("terminal.closeAll")} danger onConfirm={() => void closeAllTabs()} onCancel={cancelCloseAll} />}
			{pendingCloseTab && (
				<ConfirmDialog
					title={t("terminal.closeTabConfirm")}
					message={t("terminal.closeTabConfirmDesc")}
					confirmLabel={t("terminal.closeCurrent")}
					danger
					onConfirm={() => {
						const tab = pendingCloseTab;
						setPendingCloseTab(null);
						void performCloseTab(tab);
					}}
					onCancel={() => setPendingCloseTab(null)}
				/>
			)}
		</section>
	);
}
