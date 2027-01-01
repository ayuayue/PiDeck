import { TriangleAlert } from "lucide-react";
import { t } from "../../../i18n";
import { Button } from "../../ui-shadcn/button";

export function GitStatusNotice({ shown, total, busy, loadMore }: { shown: number; total: number; busy: boolean; loadMore: () => void }) {
	return (
		<div data-testid="git-status-truncated" role="status" className="flex shrink-0 flex-wrap items-center gap-x-2 px-2 py-1 text-control text-[var(--git-desc-fg)]">
			<div className="flex min-w-0 flex-1 items-center gap-1">
				<TriangleAlert size={13} aria-hidden className="shrink-0" />
				<span>{t("git.statusTruncated", { shown, total })}</span>
			</div>
			<Button type="button" size="xs" variant="outline" disabled={busy} onClick={loadMore}>
				{t("git.loadMore")}
			</Button>
		</div>
	);
}
