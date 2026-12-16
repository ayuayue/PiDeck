import { Loader2 } from "lucide-react";
import { t } from "@/i18n";

export function WebReconnectNotice() {
	return (
		<div className="web-reconnect" role="status" data-testid="web-reconnect">
			<Loader2 className="size-4 animate-pideck-spin" aria-hidden="true" />
			<span>{t("web.reconnecting")}</span>
		</div>
	);
}
