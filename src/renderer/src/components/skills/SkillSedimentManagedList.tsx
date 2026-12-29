import { Archive, BookOpen } from "lucide-react";
import type { SkillSedimentManagedEntry } from "../../../../shared/types/skillSediment";
import { t } from "../../i18n";
import { Badge } from "../ui-shadcn/badge";
import { Button } from "../ui-shadcn/button";

export function SkillSedimentManagedList({ entries, busyId, onMove }: { entries: SkillSedimentManagedEntry[]; busyId: string | null; onMove: (id: string, restore: boolean) => void }) {
	return (
		<div>
			{entries.map((entry) => {
				const archived = Boolean(entry.archivedAt),
					path = entry.archivePath ?? entry.path;
				return (
					<div key={entry.id} data-testid={"skill-sediment-managed-" + entry.name} className="flex flex-wrap items-start gap-3 border-b border-border-subtle py-4 last:border-b-0">
						{archived ? <Archive className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden="true" /> : <BookOpen className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
						<div className="min-w-0 flex-[1_1_240px] space-y-2">
							<div className="flex min-w-0 flex-wrap items-center gap-2">
								<span className="text-control font-semibold [overflow-wrap:anywhere]">{entry.name}</span>
								<Badge variant="neutral" size="sm">
									{t(archived ? "skillSediment.managed.archived" : "skillSediment.managed.active")}
								</Badge>
							</div>
							<div className="flex flex-wrap gap-x-3 gap-y-1 text-caption text-muted-foreground">
								<span>{t(entry.scope === "project" ? "common.project" : "common.global")}</span>
								<span>{t("skillSediment.managed.usage", { count: entry.useCount ?? 0 })}</span>
								{entry.hostId ? <span>{t("skillSediment.source.remote")}</span> : null}
								{entry.archivedAt ? <time>{new Date(entry.archivedAt).toLocaleString()}</time> : null}
							</div>
							<p className="font-mono text-caption text-muted-foreground select-text [overflow-wrap:anywhere]">{path}</p>
						</div>
						{!entry.hostId ? (
							<Button type="button" variant="outline" size="sm" disabled={busyId !== null} loading={busyId === entry.id} onClick={() => onMove(entry.id, archived)}>
								{t(archived ? "skillSediment.action.restore" : "skillSediment.action.archive")}
							</Button>
						) : null}
					</div>
				);
			})}
		</div>
	);
}
