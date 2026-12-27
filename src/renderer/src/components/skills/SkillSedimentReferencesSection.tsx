/** 可选附件逐项审核，只对勾选文件执行写入。 */
import { useState } from "react";
import { ChevronDown, FileText } from "lucide-react";
import type { SkillSedimentReferenceFile } from "../../../../shared/types/skillSediment";
import { t } from "../../i18n";
import { Button } from "../ui-shadcn/button";
import { Checkbox } from "../ui-shadcn/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui-shadcn/collapsible";

export function SkillSedimentReferencesSection({
	references,
	selectedNames,
	onToggle,
	disabled,
	baseHashes,
}: {
	baseHashes?: Record<string, string | null>;
	references: readonly SkillSedimentReferenceFile[];
	selectedNames: ReadonlySet<string>;
	onToggle: (filename: string, checked: boolean) => void;
	disabled: boolean;
}) {
	const [expanded, setExpanded] = useState<string | null>(null);
	if (!references.length) return null;
	return (
		<Collapsible defaultOpen data-testid="skill-sediment-references" className="border-t border-border-subtle pt-4">
			<CollapsibleTrigger asChild>
				<Button variant="ghost" size="sm" className="group w-full justify-between px-0 hover:bg-transparent">
					{t("skillSediment.references.title", { selected: selectedNames.size, total: references.length })}
					<ChevronDown className="size-4 text-muted-foreground group-data-[state=open]:rotate-180" aria-hidden="true" />
				</Button>
			</CollapsibleTrigger>
			<CollapsibleContent className="space-y-2">
				<p className="mb-3 text-caption leading-relaxed text-muted-foreground">{t("skillSediment.references.hint")}</p>
				{references.map(({ filename, content }) => {
					const open = filename === expanded;
					return (
						<div key={filename} className="rounded-md border border-border-subtle bg-background px-3 py-2">
							<div className="flex min-w-0 items-center gap-2">
								<Checkbox disabled={disabled} aria-label={filename} checked={selectedNames.has(filename)} onCheckedChange={(checked) => onToggle(filename, checked === true)} />
								<FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
								<span className="min-w-0 flex-1 truncate font-mono text-caption" title={"references/" + filename}>
									references/{filename}
								</span>
								<Button type="button" size="xs" variant="ghost" aria-expanded={open} onClick={() => setExpanded(open ? null : filename)}>
									{t(open ? "skillSediment.references.hide" : "skillSediment.references.preview")}
								</Button>
							</div>
							{baseHashes?.[filename] && selectedNames.has(filename) ? <p className="mt-1 text-caption text-muted-foreground">{t("skillSediment.references.replace")}</p> : null}
							{/* scroll-ok: bounded */}
							{open ? <pre className="mt-2 max-h-60 overflow-auto border-t border-border-subtle pt-2 font-mono text-caption leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{content}</pre> : null}
						</div>
					);
				})}
			</CollapsibleContent>
		</Collapsible>
	);
}
