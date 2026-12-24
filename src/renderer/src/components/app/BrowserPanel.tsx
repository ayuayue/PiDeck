import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Home, Maximize2, MessageSquarePlus, Minus, Plus, RefreshCw, Smartphone, Tablet, X } from "lucide-react";
import { browserHtmlPreviewFileName } from "../../../../shared/htmlPreview";
import { isAllowedLocalFileHtmlUrl, windowsPathToFileUrl } from "../../../../shared/browserLocalFile";
import { showNotice } from "../../utils/notice";
import { t } from "../../i18n";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui-shadcn/dropdown-menu";
import { Button } from "../ui-shadcn/button";
import { Input } from "../ui-shadcn/input";
import { useBrowserTabCloseShortcut } from "./useBrowserTabCloseShortcut";
import { BrowserLoadErrorOverlay } from "./BrowserLoadErrorOverlay";
import { BrowserAnnotationSurface } from "./browserAnnotation/BrowserAnnotationSurface";
import { useBrowserAnnotations } from "./browserAnnotation/useBrowserAnnotations";
import { clearAnnotationTab } from "./browserAnnotation/browserAnnotationStorage";

// Button 收口状态（P0）：工具栏/导航/UA 菜单按钮已换 shadcn Button（ghost/outline + 原尺寸 class 保留）。
// 保留原生：.browser-tab-close（16px 微型关闭钮，Button 最小档 icon-xs 24px 无法替代）。

/** 浏览器面板默认首页：空白页，避免打开浏览器时自动访问官网。 */
const DEFAULT_HOME = "about:blank";

type DeviceType = "pc" | "mobile" | "tablet";

interface TabEntry {
	id: string;
	title: string;
	url: string;
}

interface DevicePreset {
	id: DeviceType;
	label: string;
	userAgent: string | null;
}

const DEVICE_PRESETS: DevicePreset[] = [
	{ id: "pc", label: "browser.devicePC", userAgent: null },
	{
		id: "mobile",
		label: "browser.deviceMobile",
		userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
	},
	{
		id: "tablet",
		label: "browser.deviceTablet",
		userAgent: "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
	},
];

let nextTabId = 1;
function genTabId(): string {
	return `tab-${nextTabId++}`;
}

/** Chromium 用 -3 表示旧导航被新导航替换，这是 webview 正常生命周期，不应冒泡成全局异常。 */
export function isExpectedNavigationAbort(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);
	return /ERR_ABORTED|error code:?\s*-3|\(-3\)/i.test(message);
}

/**
 * 浏览器状态要跨"抽屉模式/弹框模式"保留。
 * 这里用模块级状态保存轻量 tab 元数据，避免切换容器时丢 URL/标题/设备模式。
 * 真正的 WebContents 仍随组件挂载重建，避免同时运行两个 webview 实例。
 */
export const moduleState: { tabs: TabEntry[]; activeTabId: string | null; device: DeviceType } = {
	tabs: [],
	activeTabId: null,
	device: "pc",
};

function ensureInitialTab() {
	if (moduleState.tabs.length > 0) return;
	const id = genTabId();
	moduleState.tabs = [{ id, title: "PiDeck", url: DEFAULT_HOME }];
	moduleState.activeTabId = id;
}

function getInitialActiveTab(): TabEntry {
	ensureInitialTab();
	return moduleState.tabs.find((tab) => tab.id === moduleState.activeTabId) ?? moduleState.tabs[0];
}

/** 待消费的外部导航 URL，由 navigateTo 写入、BrowserPanel 挂载时消费。 */
let pendingNavigateUrl: string | null = null;
/** 外部导航监听：navigateTo 直接触发一次消费尝试，替代旧 50ms 常驻轮询的空转。 */
let pendingNavigateListener: (() => void) | null = null;

/** 在内置浏览器新建 tab，保持其他标签页的内容。 */
export function navigateTo(url: string) {
	// 每次外部导航创建新 tab，避免多个链接复用同一个 tab
	const id = genTabId();
	// 初始 title 留空，tab 渲染 fallback 到 url，等 page-title-updated 更新真实标题
	moduleState.tabs.push({ id, title: "", url });
	moduleState.activeTabId = id;
	// 直接设 pendingUrl，面板挂载时会消费（监听器未注册时 URL 留存，挂载后立即补消费）
	pendingNavigateUrl = url;
	pendingNavigateListener?.();
}

type WebviewEvent<T extends string> = T extends "did-fail-load"
	? { errorCode: number; errorDescription: string; validatedURL: string; isMainFrame: boolean }
	: T extends "did-navigate"
		? { url: string }
		: T extends "did-navigate-in-page"
			? { url: string; isMainFrame: boolean }
			: T extends "page-title-updated"
				? { title: string }
				: T extends "new-window"
					? { url: string; preventDefault: () => void }
					: T extends "load-progress"
						? { progress: number }
						: Event;

export function BrowserPanel(props: {
	isFullscreen?: boolean;
	onClose?: () => void;
	onToggleFullscreen?: () => void;
	/** 最小化：关闭全屏弹框，回到抽屉模式。 */
	onMinimize?: () => void;
	/** 嵌入右侧统一 Tab 栏时隐藏关闭按钮，避免与 drawer-chrome 重复 */
	hideChromeClose?: boolean;
}) {
	const { onClose, onMinimize, onToggleFullscreen } = props;
	const [initialTab] = useState(() => getInitialActiveTab());
	const webviewRef = useRef<WebviewElement | null>(null);
	// DOM ref 就位不代表 Electron guest 可用；就绪状态只随该 webview 挂载生命周期重置。
	const webviewReadyRef = useRef(false);
	const defaultUARef = useRef<string | null>(null);
	const [tabs, setTabs] = useState<TabEntry[]>(() => [...moduleState.tabs]);
	const [activeTabId, setActiveTabId] = useState<string | null>(() => moduleState.activeTabId);
	const [url, setUrl] = useState(initialTab.url);
	const [inputValue, setInputValue] = useState(() => (browserHtmlPreviewFileName(initialTab.url) ? "" : initialTab.url));
	const [canGoBack, setCanGoBack] = useState(false);
	const [canGoForward, setCanGoForward] = useState(false);
	const [isLoading, setIsLoading] = useState(false);
	const [loadProgress, setLoadProgress] = useState(0);
	const [device, setDevice] = useState<DeviceType>(() => moduleState.device);
	// 主框架加载失败（DNS/SSL/超时等非 -3）：显示错误页替代空白 webview，附重试
	const [loadError, setLoadError] = useState<{ code: number; description: string; url: string } | null>(null);
	const annotation = useBrowserAnnotations({ webviewRef, tabId: activeTabId, url, device, fullscreen: Boolean(props.isFullscreen), disabled: isLoading || Boolean(loadError) || url === DEFAULT_HOME || !activeTabId });

	const persistTabs = useCallback((nextTabs: TabEntry[], nextActiveId: string | null) => {
		moduleState.tabs = nextTabs;
		moduleState.activeTabId = nextActiveId;
		setTabs([...nextTabs]);
		setActiveTabId(nextActiveId);
	}, []);

	const applyDeviceUserAgent = useCallback((wv: WebviewElement | null, nextDevice: DeviceType) => {
		if (!wv?.isConnected || !webviewReadyRef.current) return;
		const preset = DEVICE_PRESETS.find((item) => item.id === nextDevice);
		if (preset?.userAgent) {
			wv.setUserAgent(preset.userAgent);
		} else if (defaultUARef.current) {
			wv.setUserAgent(defaultUARef.current);
		}
	}, []);

	const updateActiveTab = useCallback((patch: Partial<TabEntry>) => {
		if (!moduleState.activeTabId) return;
		const nextTabs = moduleState.tabs.map((tab) => (tab.id === moduleState.activeTabId ? { ...tab, ...patch } : tab));
		moduleState.tabs = nextTabs;
		setTabs([...nextTabs]);
	}, []);

	const loadUrl = useCallback(
		(targetUrl: string, nextDevice = moduleState.device) => {
			const wv = webviewRef.current;
			if (!wv?.isConnected || !webviewReadyRef.current) return;
			applyDeviceUserAgent(wv, nextDevice);
			setUrl(targetUrl);
			setInputValue(browserHtmlPreviewFileName(targetUrl) ? "" : targetUrl);
			// loadURL 返回 Promise；切 tab、刷新或连续跳转会让旧请求以 ERR_ABORTED reject。
			// 这里必须在 webview 边界消费该可预期取消，否则会触发 renderer unhandledrejection。
			void wv.loadURL(targetUrl).catch((error: unknown) => {
				if (!isExpectedNavigationAbort(error)) {
					setIsLoading(false);
				}
			});
		},
		[applyDeviceUserAgent],
	);

	useEffect(() => {
		const wv = webviewRef.current;
		if (!wv) return;

		const updateNavigationState = () => {
			if (!wv.isConnected || !webviewReadyRef.current) return;
			setCanGoBack(wv.canGoBack());
			setCanGoForward(wv.canGoForward());
		};
		const onDomReady = () => {
			if (!wv.isConnected) return;
			webviewReadyRef.current = true;
			// UA 与历史查询同样依赖 guest；恢复移动设备模式时也必须等 dom-ready。
			if (!defaultUARef.current) defaultUARef.current = wv.getUserAgent();
			applyDeviceUserAgent(wv, moduleState.device);
			updateNavigationState();
			pendingNavigateListener?.();
		};
		wv.addEventListener("dom-ready", onDomReady);

		const onDidNavigate = (event: Event) => {
			const nextUrl = (event as unknown as WebviewEvent<"did-navigate">).url;
			// 导航成功即清除错误页（重试/新导航生效）
			setLoadError(null);
			setUrl(nextUrl);
			setInputValue(browserHtmlPreviewFileName(nextUrl) ? "" : nextUrl);
			updateNavigationState();
			updateActiveTab({ url: nextUrl });
		};
		const onDidNavigateInPage = (event: Event) => {
			const evt = event as unknown as WebviewEvent<"did-navigate-in-page">;
			if (!evt.isMainFrame) return;
			setLoadError(null);
			setUrl(evt.url);
			setInputValue(browserHtmlPreviewFileName(evt.url) ? "" : evt.url);
			updateActiveTab({ url: evt.url });
		};
		const onDidStartLoading = () => setIsLoading(true);
		const onDidStopLoading = () => {
			setIsLoading(false);
			setLoadProgress(0);
			updateNavigationState();
			pendingNavigateListener?.();
		};
		const onDidFailLoad = (event: Event) => {
			const failure = event as unknown as WebviewEvent<"did-fail-load">;
			if (!failure.isMainFrame) return;
			// -3 是导航被替换/取消，不展示错误页，也不向全局异常处理器传播。
			if (failure.errorCode === -3) {
				setIsLoading(false);
				setLoadProgress(0);
				return;
			}
			// 其它主框架失败（DNS 解析失败/连接拒绝/SSL 错误/超时）显示错误页：
			// webview 自己渲染 Chromium 默认错误页，但背景色与站点无关、无重试入口；
			// 这里记录错误态，用带重试按钮的统一错误页覆盖。
			setIsLoading(false);
			setLoadProgress(0);
			setLoadError({ code: failure.errorCode, description: failure.errorDescription, url: failure.validatedURL });
		};
		const onProgress = (event: Event) => {
			const progress = (event as unknown as WebviewEvent<"load-progress">).progress;
			setLoadProgress(progress);
		};
		// page-title-updated 只接收真实 title，不 fallback 到 url/DEFAULT_HOME，
		// 避免 tab 标题闪烁。初始空 title 由 tab 渲染 fallback 到 url。
		const onPageTitleUpdated = (event: Event) => {
			const title = (event as unknown as WebviewEvent<"page-title-updated">).title;
			if (title) {
				updateActiveTab({ title });
			}
		};
		const onNewWindow = (event: Event) => {
			const evt = event as unknown as WebviewEvent<"new-window">;
			// 始终阻止默认弹窗行为，由我们接管分发
			evt.preventDefault();
			if (/^https?:\/\//i.test(evt.url) || isAllowedLocalFileHtmlUrl(evt.url)) {
				// 页面内 target="_blank" 或 window.open 链接在浏览器新 tab 中打开（HTTP(S) 或本地 HTML 文件）
				navigateTo(evt.url);
			} else {
				// 非 http / 本地 HTML 协议（mailto: 等）走系统默认浏览器
				void window.piDesktop.browser.openExternal(evt.url);
			}
		};

		wv.addEventListener("did-navigate", onDidNavigate);
		wv.addEventListener("did-navigate-in-page", onDidNavigateInPage);
		wv.addEventListener("did-start-loading", onDidStartLoading);
		wv.addEventListener("did-stop-loading", onDidStopLoading);
		wv.addEventListener("did-fail-load", onDidFailLoad);
		wv.addEventListener("load-progress", onProgress);
		wv.addEventListener("page-title-updated", onPageTitleUpdated);
		wv.addEventListener("new-window", onNewWindow);

		return () => {
			wv.removeEventListener("dom-ready", onDomReady);
			wv.removeEventListener("did-navigate", onDidNavigate);
			wv.removeEventListener("did-navigate-in-page", onDidNavigateInPage);
			wv.removeEventListener("did-start-loading", onDidStartLoading);
			wv.removeEventListener("did-stop-loading", onDidStopLoading);
			wv.removeEventListener("did-fail-load", onDidFailLoad);
			wv.removeEventListener("load-progress", onProgress);
			wv.removeEventListener("page-title-updated", onPageTitleUpdated);
			wv.removeEventListener("new-window", onNewWindow);
			webviewReadyRef.current = false;
		};
	}, [applyDeviceUserAgent, updateActiveTab]);

	// 不再在卸载时清空 moduleState：折叠抽屉、切换面板后重新打开仍保留之前的 tab 状态。
	// 关闭最后一个 tab 时 closeTab 已处理 moduleState 清理并调用 onClose。
	// 组件首次挂载时如果 tabs 为空，ensureInitialTab 会创建默认页面。

	const navigate = useCallback(
		(targetUrl?: string) => {
			let finalUrl = (targetUrl ?? inputValue).trim();
			if (!finalUrl) return;
			const winFileUrl = windowsPathToFileUrl(finalUrl);
			if (winFileUrl) {
				finalUrl = winFileUrl;
			} else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(finalUrl)) {
				finalUrl = `https://${finalUrl}`;
			}
			if (/^file:/i.test(finalUrl) && !isAllowedLocalFileHtmlUrl(finalUrl)) {
				showNotice(t("browser.localFileNotAllowed"), 5000, "warning");
				return;
			}
			// 面板刚挂载、webview 未 dom-ready 时 loadUrl 会静默丢弃——用户敲的地址无声丢失。
			// 复用外部导航的 pendingNavigate 队列：就绪后自动补导航（e2e 实测单次回车不可靠）。
			const wv = webviewRef.current;
			if (!wv?.isConnected || !webviewReadyRef.current) {
				pendingNavigateUrl = finalUrl;
				pendingNavigateListener?.();
				return;
			}
			loadUrl(finalUrl);
		},
		[inputValue, loadUrl],
	);

	const switchTab = useCallback(
		(tabId: string) => {
			const tab = moduleState.tabs.find((item) => item.id === tabId);
			if (!tab) return;
			moduleState.activeTabId = tabId;
			setActiveTabId(tabId);
			loadUrl(tab.url);
		},
		[loadUrl],
	);

	const addTab = useCallback(() => {
		const id = genTabId();
		const newTab = { id, title: t("browser.newTab"), url: DEFAULT_HOME };
		persistTabs([...moduleState.tabs, newTab], id);
		loadUrl(DEFAULT_HOME);
	}, [loadUrl, persistTabs]);

	// 外部导航消费：navigateTo 经监听器触发（module 变量不触发 React 重渲染）；
	// webview 未挂载/加载中时 50ms 自重试，替代旧 50ms 常驻轮询——空转时钟归零。
	useEffect(() => {
		let alive = true;
		let retryTimer = 0;
		const consumePendingNavigate = () => {
			// 链接及就绪事件可能连续到达，只保留一条重试链，卸载时才能完整取消。
			window.clearTimeout(retryTimer);
			retryTimer = 0;
			if (!alive || !pendingNavigateUrl) return;
			const url = pendingNavigateUrl;
			const wv = webviewRef.current;
			// 必须先确认 DOM 连接和 dom-ready，再调用 isLoading；否则 Electron 会同步抛错。
			// 未就绪或加载中时保留 URL，等事件唤醒或重试后再消费，不能静默丢请求。
			if (!wv?.isConnected || !webviewReadyRef.current || wv.isLoading()) {
				retryTimer = window.setTimeout(() => {
					if (alive) consumePendingNavigate();
				}, 50);
				return;
			}
			// 通过加载检查后才消费 URL，防止加载中时丢请求
			pendingNavigateUrl = null;
			const activeTab = moduleState.tabs.find((t) => t.id === moduleState.activeTabId);
			if (activeTab) {
				applyDeviceUserAgent(wv, moduleState.device);
				setTabs([...moduleState.tabs]);
				setActiveTabId(moduleState.activeTabId);
				wv.loadURL(url).catch(() => {});
			}
		};
		pendingNavigateListener = consumePendingNavigate;
		// 面板刚挂载时可能已有待消费 URL（navigateTo 在面板未挂载时到达过）
		consumePendingNavigate();
		return () => {
			alive = false;
			pendingNavigateListener = null;
			window.clearTimeout(retryTimer);
		};
	}, [applyDeviceUserAgent]);

	const closeTab = useCallback(
		(tabId: string) => {
			const current = moduleState.tabs;
			if (!current.some((tab) => tab.id === tabId)) return;
			if (current.length <= 1) {
				// 关闭最后一个 tab：清空 moduleState、批注缓存与本地 tabs 状态，避免旧 tab 残留显示
				// （onClose 触发的 state 更新可能是同值 no-op，React 会跳过重渲染，必须显式同步）。
				// onClose 语义 = 关闭整个浏览器面板：抽屉模式收起侧边栏，全屏模式退出全屏并收起侧边栏。
				for (const tab of current) clearAnnotationTab(tab.id);
				void window.piDesktop.browser.annotation.setPins({ pins: [] }).catch(() => {});
				moduleState.tabs = [];
				moduleState.activeTabId = null;
				pendingNavigateUrl = null;
				setTabs([]);
				setActiveTabId(null);
				onClose?.();
				return;
			}
			clearAnnotationTab(tabId);
			const index = current.findIndex((tab) => tab.id === tabId);
			const nextTabs = current.filter((tab) => tab.id !== tabId);
			let nextActiveId = moduleState.activeTabId;
			if (nextActiveId === tabId) {
				nextActiveId = nextTabs[Math.min(index, nextTabs.length - 1)]?.id ?? null;
			}
			persistTabs(nextTabs, nextActiveId);
			const nextTab = nextTabs.find((tab) => tab.id === nextActiveId);
			if (tabId === activeTabId && nextTab) loadUrl(nextTab.url);
		},
		[activeTabId, loadUrl, onClose, persistTabs],
	);

	const { panelRef, confirmClose } = useBrowserTabCloseShortcut(activeTabId, isLoading, closeTab);

	const selectDevice = useCallback(
		(nextDevice: DeviceType) => {
			moduleState.device = nextDevice;
			setDevice(nextDevice);
			// 仅改 UA 不会触发布局变化；同时切换 browser-panel 的 device class 限制 webview 视口宽度。
			loadUrl(url || DEFAULT_HOME, nextDevice);
		},
		[loadUrl, url],
	);

	const handleKeyDown = useCallback(
		(event: React.KeyboardEvent) => {
			if (event.key !== "Enter") return;
			event.preventDefault();
			navigate();
		},
		[navigate],
	);

	const panelClass = `browser-panel${props.isFullscreen ? " is-fullscreen" : ""} device-${device}`;
	const activeDevicePreset = DEVICE_PRESETS.find((preset) => preset.id === device) ?? DEVICE_PRESETS[0];
	const deviceIcon = device === "mobile" ? <Smartphone size={13} /> : device === "tablet" ? <Tablet size={13} /> : null;

	return (
		<div ref={panelRef} data-close-scope="local" className={panelClass} onClick={(event) => event.stopPropagation()}>
			{confirmClose}
			<div className="flex shrink-0 items-center gap-1 overflow-x-auto overflow-y-hidden border-b border-border/40 px-2 py-1 [scrollbar-width:thin]" role="tablist" aria-label={t("browser.tabsAriaLabel")}>
				{tabs.map((tab) => (
					<div
						key={tab.id}
						/* 标签页可键盘到达：tablist/tab 语义 + Enter/Space 激活（焦点环沿仓库惯例 shadow-[var(--focus-ring)]） */
						role="tab"
						data-close-scope="local-tab"
						data-close-id={tab.id}
						aria-selected={tab.id === activeTabId}
						tabIndex={0}
						/* 外观对齐中间栏文件 tab（rounded + 选中底色，不用侧边框/下缘指示条） */
						className={`flex max-w-48 shrink-0 cursor-pointer items-center gap-1 rounded px-2 py-1 text-xs whitespace-nowrap select-none focus-visible:shadow-[var(--focus-ring)] focus-visible:outline-none${tab.id === activeTabId ? " bg-bg-active text-text-primary" : " text-muted-foreground hover:bg-bg-hover hover:text-text-primary"}`}
						onKeyDown={(e) => {
							if (e.key === "Enter" || e.key === " ") {
								e.preventDefault();
								switchTab(tab.id);
							}
						}}
						onClick={() => switchTab(tab.id)}
					>
						<span className="min-w-0 truncate">{tab.title || browserHtmlPreviewFileName(tab.url) || tab.url}</span>
						<Button
							variant="ghost"
							size="icon-sm"
							className="browser-tab-close"
							onClick={(event) => {
								event.stopPropagation();
								closeTab(tab.id);
							}}
							title={t("browser.closeTab")}
						>
							<X size={12} />
						</Button>
					</div>
				))}
				<Button variant="ghost" size="icon-sm" className="size-7 text-text-tertiary hover:text-text-primary" onClick={addTab} title={t("browser.newTab")}>
					<Plus size={14} />
				</Button>
				{!props.isFullscreen && (
					<div className="ml-auto flex shrink-0 items-center gap-1 pr-1">
						<Button variant="ghost" size="icon-sm" className="size-7 rounded-md text-text-tertiary hover:bg-bg-hover hover:text-text-primary" onClick={onToggleFullscreen} title={t("browser.fullscreen")}>
							<Maximize2 size={13} />
						</Button>
						{/* 统一 drawer chrome 已提供关闭；此处仅在独立/旧布局时保留 */}
						{!props.hideChromeClose && (
							<Button variant="ghost" size="icon-sm" className="size-7 rounded-md text-text-tertiary hover:bg-bg-hover hover:text-text-primary" onClick={onClose} title={t("common.close")}>
								<X size={14} />
							</Button>
						)}
					</div>
				)}
			</div>

			<div className="flex shrink-0 items-center gap-1 border-b border-border/40 px-2 py-1">
				<Button variant="ghost" size="icon-sm" className="size-7 rounded-md text-text-secondary hover:bg-bg-hover hover:text-text-primary disabled:opacity-30" disabled={!canGoBack} onClick={() => webviewReadyRef.current && webviewRef.current?.isConnected && webviewRef.current.goBack()} title={t("browser.back")}>
					<ArrowLeft size={14} />
				</Button>
				<Button
					variant="ghost"
					size="icon-sm"
					className="size-7 rounded-md text-text-secondary hover:bg-bg-hover hover:text-text-primary disabled:opacity-30"
					disabled={!canGoForward}
					onClick={() => webviewReadyRef.current && webviewRef.current?.isConnected && webviewRef.current.goForward()}
					title={t("browser.forward")}
				>
					<ArrowRight size={14} />
				</Button>
				<Button variant="ghost" size="icon-sm" className="size-7 rounded-md text-text-secondary hover:bg-bg-hover hover:text-text-primary disabled:opacity-30" onClick={() => webviewReadyRef.current && webviewRef.current?.isConnected && webviewRef.current.reload()} title={t("browser.reload")}>
					<RefreshCw size={14} />
				</Button>
				<Button variant="ghost" size="icon-sm" className="size-7 rounded-md text-text-secondary hover:bg-bg-hover hover:text-text-primary disabled:opacity-30" onClick={() => loadUrl(DEFAULT_HOME)} title={t("browser.home")}>
					<Home size={14} />
				</Button>
				<div className="min-w-0 flex-1">
					<Input
						type="text"
						className="h-[30px] w-full rounded-md border border-border-subtle bg-bg-input px-2 text-sm text-text-primary outline-none focus-visible:border-[var(--color-accent)] focus-visible:ring-[3px] focus-visible:ring-ring/50"
						value={inputValue}
						onChange={(event) => setInputValue(event.target.value)}
						onKeyDown={handleKeyDown}
						onFocus={(event) => event.target.select()}
						placeholder={browserHtmlPreviewFileName(url) ?? t("browser.urlPlaceholder")}
					/>
				</div>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button
							type="button"
							variant="outline"
							size="sm"
							className="h-7 min-w-[68px] gap-1 border border-border-subtle bg-bg-panel px-2 text-xs text-text-secondary outline-none focus-visible:shadow-[var(--focus-ring)] hover:border-[var(--color-accent)] hover:bg-bg-hover hover:text-[color:var(--color-accent)] data-[state=open]:border-[var(--color-accent)] data-[state=open]:bg-bg-hover data-[state=open]:text-[color:var(--color-accent)]"
							title={t("browser.deviceLabel")}
						>
							{deviceIcon}
							<span>{t(activeDevicePreset.label as Parameters<typeof t>[0])}</span>
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="min-w-[112px]">
						{DEVICE_PRESETS.map((preset) => (
							<DropdownMenuItem key={preset.id} className={`h-[30px] items-center gap-2 rounded-sm px-2 text-xs text-text-secondary text-left${preset.id === device ? " bg-bg-active text-[color:var(--color-accent)]" : ""}`} onClick={() => selectDevice(preset.id)}>
								{preset.id === "mobile" ? <Smartphone size={13} /> : preset.id === "tablet" ? <Tablet size={13} /> : <span className="size-[13px] rounded-[3px] border border-current" />}
								<span>{t(preset.label as Parameters<typeof t>[0])}</span>
							</DropdownMenuItem>
						))}
					</DropdownMenuContent>
				</DropdownMenu>
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					className={`size-7 rounded-md ${annotation.phase !== "idle" ? "bg-[var(--color-accent)] text-white hover:bg-[var(--color-accent-strong)] hover:text-white" : "text-text-secondary hover:bg-bg-hover hover:text-text-primary"} disabled:opacity-30`}
					disabled={isLoading || Boolean(loadError) || url === DEFAULT_HOME || !activeTabId}
					onClick={annotation.togglePicking}
					title={annotation.phase !== "idle" ? t("browser.annotation.exit") : t("browser.annotation.toggle")}
					aria-pressed={annotation.phase !== "idle"}
					data-testid="browser-annotation-toggle"
				>
					<MessageSquarePlus size={14} aria-hidden="true" />
				</Button>
				{props.isFullscreen ? (
					<>
						<Button variant="ghost" size="icon-sm" className="size-7 rounded-md text-text-secondary hover:bg-bg-hover hover:text-text-primary disabled:opacity-30" onClick={onMinimize} title={t("browser.minimize")}>
							<Minus size={15} />
						</Button>
						<Button variant="ghost" size="icon-sm" className="size-7 rounded-md text-text-secondary hover:bg-bg-hover hover:text-text-primary disabled:opacity-30" onClick={onClose} title={t("browser.close")}>
							<X size={15} />
						</Button>
					</>
				) : null}
			</div>

			{isLoading && (
				<div className="h-0.5 shrink-0 overflow-hidden bg-bg-subtle">
					<div className="h-full bg-[var(--color-accent)] transition-[width] duration-fast" style={{ width: `${Math.max(5, loadProgress * 100)}%` }} />
				</div>
			)}

			<div className="relative flex min-h-0 flex-1 justify-center overflow-hidden bg-bg-subtle">
				<webview
					ref={(el) => {
						webviewRef.current = el;
					}}
					className="browser-webview"
					src={initialTab.url}
				/>
				{loadError ? (
					<BrowserLoadErrorOverlay
						error={loadError}
						onRetry={() => {
							setLoadError(null);
							webviewReadyRef.current && webviewRef.current?.isConnected && webviewRef.current.reload();
						}}
					/>
				) : null}
				<BrowserAnnotationSurface annotation={annotation} webviewRef={webviewRef} layoutKey={`${activeTabId ?? ""}:${device}:${url}:${Boolean(props.isFullscreen)}`} />
			</div>
		</div>
	);
}
