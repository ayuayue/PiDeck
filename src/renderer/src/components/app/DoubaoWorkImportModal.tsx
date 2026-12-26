import type { DoubaoWorkImportReport, DoubaoWorkSessionSummary, Project } from "../../../../shared/types";
import { t } from "../../i18n";
import { SessionImportModal } from "./ImportModals";

function formatDoubaoWorkStatus(status: DoubaoWorkSessionSummary["status"]) {
	if (status === "current") return t("doubaowork.status.current");
	if (status === "outdated") return t("doubaowork.status.outdated");
	return t("doubaowork.status.new");
}

/** 豆包工作（DoubaoWork）会话导入弹窗：数据目录固定在应用 User Data 下，与其它简单源同构。 */
export function DoubaoWorkImportModal(props: {
	project: Project;
	sessions: DoubaoWorkSessionSummary[];
	selectedPaths: string[];
	loading: boolean;
	importing: boolean;
	report: DoubaoWorkImportReport | null;
	onClose: () => void;
	onRefresh: () => void;
	onToggle: (sourcePath: string) => void;
	onToggleAll: () => void;
	onImport: () => void;
}) {
	return <SessionImportModal copyPrefix="doubaowork" formatStatus={formatDoubaoWorkStatus} {...props} />;
}
