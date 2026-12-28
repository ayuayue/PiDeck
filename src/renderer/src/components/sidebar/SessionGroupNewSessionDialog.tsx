import { useMemo, useRef, useState } from "react";
import { Folder, Loader2, X } from "lucide-react";
import type { Project, SessionGroup, SessionGroupScope, SessionRecord } from "../../../../shared/types";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import { showNotice } from "../../utils/notice";
import { Button } from "../ui-shadcn/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui-shadcn/dialog";
import { VirtualStack } from "../ui-shadcn/virtual-stack";
import { addSessionToGroup } from "./sessionGroupClient";
import { projectsInSessionGroupScope } from "./sessionGroupsModel";

/**
 * 「在分组中新建会话」弹窗：新会话必须归属某个项目，先让用户选项目，
 * 再走侧栏同一条新建草稿链路（createDraft），成功后把新会话引用加入该分组。
 */
export function SessionGroupNewSessionDialog(props: { group: SessionGroup; scope: SessionGroupScope; projectsById: Readonly<Record<string, Project>>; activeProjectId?: string; createDraft: (projectId: string) => Promise<SessionRecord | undefined>; onClose: () => void }) {
	const projectScrollRef = useRef<HTMLDivElement>(null);
	const [creatingProjectId, setCreatingProjectId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const projects = useMemo(() => {
		const list = projectsInSessionGroupScope(props.projectsById, props.scope);
		if (!props.activeProjectId) return list;
		// 当前项目排最前，其余保持名称序：多数情况下用户直接点第一项即可。
		return [...list].sort((left, right) => {
			const leftActive = left.id === props.activeProjectId ? 0 : 1;
			const rightActive = right.id === props.activeProjectId ? 0 : 1;
			return leftActive - rightActive || left.name.localeCompare(right.name) || left.id.localeCompare(right.id);
		});
	}, [props.activeProjectId, props.projectsById, props.scope]);
	const busy = creatingProjectId !== null;

	const createInProject = async (project: Project) => {
		if (busy) return;
		setCreatingProjectId(project.id);
		setError(null);
		try {
			const session = await props.createDraft(project.id);
			if (!session) throw new Error(t("sidebar.sessionGroupNewSessionCreateEmpty"));
			await addSessionToGroup(props.group.id, session.id, session, project);
			showNotice(t("sidebar.sessionGroupSessionCreated", { name: props.group.name }), 2500);
			props.onClose();
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			setError(t("sidebar.sessionGroupNewSessionFailed", { error: message }));
			setCreatingProjectId(null);
		}
	};

	return (
		<Dialog
			open
			onOpenChange={(next) => {
				if (!next && !busy) props.onClose();
			}}
		>
			<DialogContent showCloseButton={false} className="flex max-h-[min(620px,calc(100vh-var(--space-12)))] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(460px,calc(100vw-var(--space-12)))]">
				<DialogHeader className="flex-row items-start justify-between gap-3 px-5 py-4">
					<div className="flex min-w-0 flex-col gap-1 text-left">
						<DialogTitle>{t("sidebar.sessionGroupNewSessionTitle", { name: props.group.name })}</DialogTitle>
						<DialogDescription className="text-label">{t("sidebar.sessionGroupNewSessionDesc")}</DialogDescription>
					</div>
					<Button variant="ghost" size="icon" className="-mt-1 shrink-0" aria-label={t("common.close")} title={t("common.close")} disabled={busy} onClick={props.onClose}>
						<X size={18} strokeWidth={2.2} aria-hidden="true" />
					</Button>
				</DialogHeader>

				<div ref={projectScrollRef} className="min-h-0 flex-1 overflow-y-auto border-y border-border-subtle bg-bg-muted p-3 [scrollbar-gutter:stable]">
					{projects.length === 0 ? (
						<p className="px-2 py-10 text-center text-body text-muted-foreground">{t("sidebar.sessionGroupNewSessionNoProjects")}</p>
					) : (
						<div className="flex flex-col gap-1.5">
							<VirtualStack
								scrollRef={projectScrollRef}
								items={projects}
								getKey={(project) => project.id}
								estimateHeight={60}
								rowClassName="pb-1.5"
								renderItem={(project) => {
									const path = "locator" in project ? project.locator.remotePath : project.path;
									const isActive = project.id === props.activeProjectId;
									const isCreating = creatingProjectId === project.id;
									return (
										<button
											type="button"
											disabled={busy}
											className={cn("flex w-full items-center gap-2.5 rounded-md border border-border-subtle bg-bg-panel px-3 py-2 text-left transition-colors duration-fast hover:border-border-strong hover:bg-bg-hover disabled:cursor-not-allowed disabled:opacity-60", isCreating && "border-primary/50 bg-bg-active")}
											onClick={() => void createInProject(project)}
										>
											<Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
											<span className="min-w-0 flex-1">
												<span className="flex items-center gap-1.5">
													<span className="truncate text-control font-medium text-text-primary">{project.name}</span>
													{isActive ? <span className="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-micro text-primary">{t("sidebar.sessionGroupNewSessionCurrent")}</span> : null}
												</span>
												<span className="block truncate font-mono text-micro text-muted-foreground" title={path}>
													{path}
												</span>
											</span>
											{isCreating ? <Loader2 className="size-4 shrink-0 animate-pideck-spin text-muted-foreground" aria-hidden="true" /> : null}
										</button>
									);
								}}
							/>
						</div>
					)}
				</div>

				{error ? (
					<p role="alert" className="shrink-0 border-b border-border-subtle px-5 py-2 text-caption text-destructive">
						{error}
					</p>
				) : null}
				<DialogFooter className="px-5 py-3">
					<Button variant="ghost" onClick={props.onClose} disabled={busy}>
						{t("common.cancel")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
