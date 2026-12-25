import { Globe } from "lucide-react";
import { t } from "../../i18n";
import { Button } from "../ui-shadcn/button";

const LOCAL_DEV_SHORTCUTS = [
	{ label: "localhost:3000", url: "http://localhost:3000" },
	{ label: "localhost:5173", url: "http://localhost:5173" },
	{ label: "localhost:8080", url: "http://localhost:8080" },
] as const;

/**
 * 空白页起始视图：仅在 `about:blank` 且无加载/错误时浮在 `<webview>` 上方，
 * 不卸载 guest，保持抽屉与全屏切换时的 WebContents 稳定性。
 */
export function BrowserStartOverlay(props: { onNavigate: (url: string) => void; onFocusUrl: () => void }) {
	const { onNavigate, onFocusUrl } = props;
	return (
		<div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-bg-page px-6 text-center select-none" data-browser-start-overlay="">
			<div className="flex size-12 items-center justify-center rounded-2xl bg-bg-subtle text-text-secondary ring-1 ring-border-subtle/70">
				<Globe size={22} strokeWidth={1.75} aria-hidden="true" />
			</div>
			<h2 className="mt-4 text-sm font-medium text-text-primary">{t("browser.startTitle")}</h2>
			<p className="mt-1.5 max-w-[280px] text-xs leading-relaxed text-text-tertiary">{t("browser.startSubtitle")}</p>
			<div className="mt-5 flex flex-wrap items-center justify-center gap-1.5">
				{LOCAL_DEV_SHORTCUTS.map((item) => (
					<Button key={item.url} type="button" variant="outline" size="sm" className="h-7 rounded-full border-border-subtle/80 bg-bg-panel px-3 text-xs font-normal text-text-secondary hover:border-[var(--color-accent)]/40 hover:bg-bg-hover hover:text-text-primary" onClick={() => onNavigate(item.url)}>
						{item.label}
					</Button>
				))}
			</div>
			<button type="button" className="mt-4 cursor-pointer rounded-md px-2 py-1 text-[11px] text-text-tertiary transition-colors hover:bg-bg-hover hover:text-text-secondary focus-visible:shadow-[var(--focus-ring)] focus-visible:outline-none" onClick={onFocusUrl}>
				{t("browser.urlPlaceholder")}
			</button>
		</div>
	);
}
