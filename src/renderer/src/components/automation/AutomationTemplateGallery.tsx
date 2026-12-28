import { useAtomValue } from "jotai";
import { Sparkles } from "lucide-react";
import type { AutomationDraftProposal } from "../../../../shared/types";
import { projectInventoryAtom } from "../../atoms/project-atoms";
import { t } from "../../i18n";
import { showNotice } from "../../utils/notice";
import { Badge } from "../ui-shadcn/badge";
import { AUTOMATION_STARTER_TEMPLATES, buildDraftFromTemplate, formatScheduleHuman } from "./automationPresentation";

interface AutomationTemplateGalleryProps {
	projectId?: string;
	onSelectDraft?: (draft: AutomationDraftProposal) => void;
}

/** 高频场景模板画廊：空态下供用户一键载入草稿，无需从空白表单起步。 */
export function AutomationTemplateGallery({ projectId, onSelectDraft }: AutomationTemplateGalleryProps) {
	const projects = useAtomValue(projectInventoryAtom);
	const targetProjectId = projectId ?? projects[0]?.id ?? "";

	if (!onSelectDraft || !targetProjectId) return null;

	return (
		<div className="flex flex-col gap-2">
			<div className="flex items-center gap-1 text-caption font-semibold text-text-secondary">
				<Sparkles className="size-3.5 text-primary" aria-hidden="true" />
				{t("automation.templatesHeading")}
			</div>
			<div className="grid grid-cols-1 gap-3 md:grid-cols-2">
				{AUTOMATION_STARTER_TEMPLATES.map((template) => (
					<button
						key={template.id}
						type="button"
						onClick={() => {
							onSelectDraft(buildDraftFromTemplate(template, targetProjectId));
							showNotice(t("automation.templateLoaded"), 2000);
						}}
						className="flex flex-col gap-2 rounded-md border border-border-subtle bg-bg-panel p-3 text-left transition-[border-color,background-color] duration-fast ease-out-quint hover:border-primary/50 hover:bg-bg-hover/40"
					>
						<div className="flex items-center justify-between gap-2">
							<span className="truncate text-control font-semibold text-foreground">{t(template.nameKey)}</span>
							<Badge variant="neutral" size="sm">
								{formatScheduleHuman(template.schedule)}
							</Badge>
						</div>
						<p className="text-caption leading-5 text-text-secondary">{t(template.descKey)}</p>
						<div className="flex items-center gap-2 text-micro text-text-tertiary">
							<span className="font-mono">{template.schedule.type === "cron" ? template.schedule.expression : t("automation.manualTrigger")}</span>
							{template.quietWhenClean && (
								<>
									<span>·</span>
									<span>{t("automation.quietBadge")}</span>
								</>
							)}
						</div>
					</button>
				))}
			</div>
		</div>
	);
}
