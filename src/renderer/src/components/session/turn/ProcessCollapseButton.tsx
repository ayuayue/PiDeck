import { ChevronUp } from "lucide-react";
import { t } from "../../../i18n";

export function ProcessCollapseButton(props: { stepsVisible: boolean; onCollapse: () => void }) {
	return (
		<button type="button" disabled={!props.stepsVisible} className="execution-summary-collapse" onClick={props.onCollapse} title={t("common.collapse")}>
			<ChevronUp size={12} aria-hidden="true" />
			<span>{t("common.collapse")}</span>
		</button>
	);
}
