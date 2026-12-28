import { Compass, FileCode2, Globe, Maximize2, Minus, Plus, X } from "lucide-react";
import { browserHtmlPreviewFileName } from "../../../../shared/htmlPreview";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import { TAB_CLOSE_BUTTON_CLASS } from "../../utils/tabCloseButton";
import { Button } from "../ui-shadcn/button";

export type BrowserTabItem = {
	id: string;
	title: string;
	url: string;
};

function isLocalDocumentUrl(targetUrl: string): boolean {
	return Boolean(browserHtmlPreviewFileName(targetUrl)) || /^file:/i.test(targetUrl);
}

function tabDisplayLabel(tab: BrowserTabItem, defaultHome: string): string {
	if (tab.url === defaultHome && (!tab.title || tab.title === "PiDeck")) return t("browser.newTab");
	return tab.title || browserHtmlPreviewFileName(tab.url) || tab.url;
}

/** 内置浏览器顶部胶囊标签栏 + 右侧窗口控制。 */
export function BrowserTabBar(props: {
	tabs: readonly BrowserTabItem[];
	activeTabId: string | null;
	defaultHome: string;
	isFullscreen?: boolean;
	hideChromeClose?: boolean;
	onSwitchTab: (tabId: string) => void;
	onCloseTab: (tabId: string) => void;
	onAddTab: () => void;
	onToggleFullscreen?: () => void;
	onMinimize?: () => void;
	onClose?: () => void;
}) {
	const { tabs, activeTabId, defaultHome, isFullscreen, hideChromeClose, onSwitchTab, onCloseTab, onAddTab, onToggleFullscreen, onMinimize, onClose } = props;
	return (
		<div className="flex shrink-0 items-center gap-1 overflow-x-auto overflow-y-hidden bg-bg-page-raised px-2 pt-1.5 pb-1 [scrollbar-width:thin]" role="tablist" aria-label={t("browser.tabsAriaLabel")}>
			{tabs.map((tab) => {
				const active = tab.id === activeTabId;
				const tabIcon =
					tab.url === defaultHome ? <Compass size={12} className="shrink-0 text-text-tertiary" aria-hidden="true" /> : isLocalDocumentUrl(tab.url) ? <FileCode2 size={12} className="shrink-0 text-text-tertiary" aria-hidden="true" /> : <Globe size={12} className="shrink-0 text-text-tertiary" aria-hidden="true" />;
				const label = tabDisplayLabel(tab, defaultHome);
				return (
					<div
						key={tab.id}
						/* 标签页可键盘到达：tablist/tab 语义 + Enter/Space 激活（焦点环沿仓库惯例 shadow-[var(--focus-ring)]） */
						role="tab"
						data-close-scope="local-tab"
						data-close-id={tab.id}
						aria-selected={active}
						tabIndex={0}
						className={`flex h-7 max-w-[180px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-xs whitespace-nowrap transition-colors select-none focus-visible:shadow-[var(--focus-ring)] focus-visible:outline-none${active ? " bg-bg-panel text-text-primary shadow-[0_1px_2px_rgba(0,0,0,0.06)] ring-1 ring-border-subtle/70" : " text-text-tertiary hover:bg-bg-hover/70 hover:text-text-primary"}`}
						onKeyDown={(e) => {
							if (e.key === "Enter" || e.key === " ") {
								e.preventDefault();
								onSwitchTab(tab.id);
							}
						}}
						onClick={() => onSwitchTab(tab.id)}
						title={label}
					>
						{tabIcon}
						<span className="min-w-0 truncate">{label}</span>
						{/* 原生 button + 共用 TAB_CLOSE_BUTTON_CLASS：避免 Button 的 size-7 / rounded-md 覆盖圆形外观 */}
						<button
							type="button"
							aria-label={t("browser.closeTab")}
							className={cn("browser-tab-close", TAB_CLOSE_BUTTON_CLASS)}
							onClick={(event) => {
								event.stopPropagation();
								onCloseTab(tab.id);
							}}
							title={t("browser.closeTab")}
						>
							<X size={12} />
						</button>
					</div>
				);
			})}
			<Button variant="ghost" size="icon-sm" className="size-6 shrink-0 rounded-full text-text-tertiary hover:bg-bg-hover hover:text-text-primary" onClick={onAddTab} title={t("browser.newTab")}>
				<Plus size={13} />
			</Button>
			<div className="ml-auto flex shrink-0 items-center gap-0.5 pl-1">
				{isFullscreen ? (
					<>
						<Button variant="ghost" size="icon-sm" className="size-7 rounded-full text-text-tertiary hover:bg-bg-hover hover:text-text-primary" onClick={onMinimize} title={t("browser.minimize")}>
							<Minus size={14} />
						</Button>
						<Button variant="ghost" size="icon-sm" className="size-7 rounded-full text-text-tertiary hover:bg-bg-hover hover:text-text-primary" onClick={onClose} title={t("browser.close")}>
							<X size={14} />
						</Button>
					</>
				) : (
					<>
						<Button variant="ghost" size="icon-sm" className="size-7 rounded-full text-text-tertiary hover:bg-bg-hover hover:text-text-primary" onClick={onToggleFullscreen} title={t("browser.fullscreen")}>
							<Maximize2 size={13} />
						</Button>
						{/* 统一 drawer chrome 已提供关闭；此处仅在独立/旧布局时保留 */}
						{!hideChromeClose && (
							<Button variant="ghost" size="icon-sm" className="size-7 rounded-full text-text-tertiary hover:bg-bg-hover hover:text-text-primary" onClick={onClose} title={t("common.close")}>
								<X size={13} />
							</Button>
						)}
					</>
				)}
			</div>
		</div>
	);
}
