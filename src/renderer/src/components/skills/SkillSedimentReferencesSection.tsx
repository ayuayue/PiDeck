/**
 * 技能沉淀预览弹窗中的 references/ 附件列表：默认全选，支持勾选排除与展开预览正文。
 */

import { useState } from "react";
import { ChevronDown, FileText } from "lucide-react";
import type { SkillSedimentReferenceFile } from "../../../../shared/types/skillSediment";
import { t } from "../../i18n";
import { Badge } from "../ui-shadcn/badge";
import { Button } from "../ui-shadcn/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui-shadcn/collapsible";

export function SkillSedimentReferencesSection(props: { references: readonly SkillSedimentReferenceFile[]; selectedNames: ReadonlySet<string>; onToggle: (filename: string, checked: boolean) => void }) {
	const [open, setOpen] = useState(true);
	const [expandedName, setExpandedName] = useState<string | null>(null);

	if (props.references.length === 0) return null;

	const selectedCount = props.references.filter((ref) => props.selectedNames.has(ref.filename)).length;

	return (
		<Collapsible open={open} onOpenChange={setOpen} data-testid="skill-sediment-references">
			<CollapsibleTrigger asChild>
				<Button type="button" variant="ghost" size="xs" className="w-fit gap-1 px-1 text-muted-foreground">
					<ChevronDown className={open ? "size-3.5 rotate-180 transition-transform duration-fast" : "size-3.5 transition-transform duration-fast"} aria-hidden="true" />
					{t("skillSediment.references.title", { selected: selectedCount, total: props.references.length })}
				</Button>
			</CollapsibleTrigger>
			<CollapsibleContent className="mt-1.5 flex flex-col gap-1.5 rounded-md border border-border-subtle bg-muted/30 p-2">
				<p className="text-micro text-muted-foreground">{t("skillSediment.references.hint")}</p>
				{props.references.map((ref) => {
					const checked = props.selectedNames.has(ref.filename);
					const bytes = new TextEncoder().encode(ref.content.replace(/\r\n/g, "\n")).byteLength;
					const lines = ref.content.replace(/\r\n/g, "\n").split("\n").length;
					const isExpanded = expandedName === ref.filename;
					return (
						<div key={ref.filename} className="rounded-md border border-border-subtle bg-card px-2.5 py-1.5">
							<div className="flex items-center justify-between gap-2">
								<label className="flex min-w-0 cursor-pointer items-center gap-2 text-caption text-foreground">
									<input type="checkbox" checked={checked} onChange={(e) => props.onToggle(ref.filename, e.target.checked)} />
									<FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
									<span className="truncate font-mono text-micro">references/{ref.filename}</span>
								</label>
								<div className="flex shrink-0 items-center gap-1.5">
									<Badge variant="outline" className="font-mono text-micro font-normal tabular-nums">
										{bytes} B · {lines} L
									</Badge>
									<Button type="button" variant="ghost" size="xs" onClick={() => setExpandedName(isExpanded ? null : ref.filename)}>
										{t(isExpanded ? "skillSediment.references.hide" : "skillSediment.references.preview")}
									</Button>
								</div>
							</div>
							{isExpanded ? (
								/* scroll-ok: bounded */
								<pre className="mt-2 max-h-40 overflow-auto rounded bg-muted/50 p-2 font-mono text-micro leading-relaxed text-foreground">{ref.content}</pre>
							) : null}
						</div>
					);
				})}
			</CollapsibleContent>
		</Collapsible>
	);
}
