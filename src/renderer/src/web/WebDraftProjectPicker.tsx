/**
 * 手机新建页的项目选择。会话一旦创建就不能改项目（更新记录没有 projectId），
 * 所以这个选择器只在还没有会话时出现。
 */
import { useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { t } from "@/i18n";
import { WebBottomSheet } from "./WebBottomSheet";
import { displayProjectName } from "./webProjectLabel";
import type { WebProject } from "./webTypes";

export function WebDraftProjectPicker(props: { projects: WebProject[]; projectId?: string; onSelect: (projectId: string) => void }) {
	const [open, setOpen] = useState(false);
	const current = props.projects.find((project) => project.id === props.projectId);
	if (!current) return null;
	const projects = [...props.projects].sort((a, b) => Number(b.kind === "chat") - Number(a.kind === "chat") || (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0));
	return (
		<>
			<button type="button" className="mx-3 mb-1 flex h-11 shrink-0 items-center gap-2 rounded-xl border border-border bg-bg-panel px-3 text-left text-sm" onClick={() => setOpen(true)} data-testid="draft-project-picker">
				<span className="shrink-0 text-muted-foreground">{t("web.draftProject")}</span>
				<span className="min-w-0 flex-1 truncate font-medium">{displayProjectName(current)}</span>
				<ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
			</button>
			<WebBottomSheet open={open} onOpenChange={setOpen} title={t("web.draftProjectPick")}>
				<div className="flex flex-col gap-1 p-2 pb-[max(var(--space-2),env(safe-area-inset-bottom))]">
					{projects.map((project) => {
						const selected = project.id === current.id;
						return (
							<button
								key={project.id}
								type="button"
								className="flex h-12 items-center gap-2 rounded-lg px-3 text-left text-sm hover:bg-muted/60 data-[current=true]:bg-muted"
								data-current={selected}
								aria-current={selected ? "true" : undefined}
								onClick={() => {
									props.onSelect(project.id);
									setOpen(false);
								}}
							>
								<span className="min-w-0 flex-1 truncate">{displayProjectName(project)}</span>
								{selected ? <Check className="size-4 shrink-0 text-primary" aria-hidden="true" /> : null}
							</button>
						);
					})}
				</div>
			</WebBottomSheet>
		</>
	);
}
