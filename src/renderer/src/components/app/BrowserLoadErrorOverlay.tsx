import { RefreshCw, TriangleAlert } from "lucide-react";
import { browserHtmlPreviewFileName } from "../../../../shared/htmlPreview";
import { t } from "../../i18n";
import { Button } from "../ui-shadcn/button";

/** 浏览器主框架加载失败覆盖层（与批注选择层分离，单独文件控制 BrowserPanel 体量）。 */
export function BrowserLoadErrorOverlay(props: { error: { code: number; description: string; url: string }; onRetry: () => void }) {
	const { error, onRetry } = props;
	return (
		<div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-bg-page px-6 text-center" role="alert">
			<TriangleAlert className="text-text-secondary" size={28} aria-hidden="true" />
			<div className="text-sm font-medium text-text-primary">{t("browser.loadFailedTitle")}</div>
			<div className="max-w-md break-all text-xs text-text-tertiary" title={browserHtmlPreviewFileName(error.url) ?? error.url}>
				{browserHtmlPreviewFileName(error.url) ?? error.url}
				{error.description ? <span className="ml-1 text-text-quaternary">({error.description})</span> : null}
			</div>
			<Button type="button" variant="outline" size="sm" className="h-7 gap-1 px-2 text-xs" onClick={onRetry}>
				<RefreshCw size={12} aria-hidden="true" />
				{t("common.retry")}
			</Button>
		</div>
	);
}
