import { useEffect, useState } from "react";
import { desktopApi } from "../../desktopApi";
import { t } from "../../i18n";
import type { WebSession, WebState } from "../../web/webTypes";
import { remoteComputerIdFromScope, type ComputerScope } from "./computerScope";

export function RemoteComputerTree(props: { scope: ComputerScope; onOpenSession: (projectId: string, sessionId: string) => void }) {
	const computerId = remoteComputerIdFromScope(props.scope);
	const [state, setState] = useState<WebState | null>(null);
	const [error, setError] = useState("");

	useEffect(() => {
		if (!computerId) return;
		let cancelled = false;
		setState(null);
		setError("");
		void desktopApi.settings
			.remoteComputerState(computerId)
			.then((next) => {
				if (!cancelled) setState(next);
			})
			.catch((cause: unknown) => {
				if (!cancelled) setError(cause instanceof Error ? cause.message : t("sidebar.computer.unreachable"));
			});
		return () => {
			cancelled = true;
		};
	}, [computerId]);

	if (!state && !error) return <p className="px-2 py-3 text-label text-muted-foreground">{t("sidebar.computer.loading")}</p>;
	if (error || !state) return <p className="px-2 py-3 text-label text-destructive">{error || t("sidebar.computer.unreachable")}</p>;
	if (state.projects.length === 0) return <p className="px-2 py-3 text-label text-muted-foreground">{t("sidebar.computer.emptyRemote")}</p>;

	const sessionsByProject = new Map<string, WebSession[]>();
	for (const session of state.sessions) {
		const list = sessionsByProject.get(session.projectId) ?? [];
		list.push(session);
		sessionsByProject.set(session.projectId, list);
	}

	return (
		<div className="flex min-w-0 flex-col gap-2 py-1">
			{state.projects.map((project) => (
				<section key={project.id} className="min-w-0">
					<h3 className="truncate px-2 py-1 text-label text-muted-foreground">{project.name}</h3>
					<ul>
						{(sessionsByProject.get(project.id) ?? []).map((session) => (
							<li key={session.id}>
								<button type="button" className="flex h-8 w-full min-w-0 items-center rounded-lg px-2 text-left text-control hover:bg-bg-hover" onClick={() => props.onOpenSession(project.id, session.id)}>
									<span className="truncate">{session.title || session.id}</span>
								</button>
							</li>
						))}
					</ul>
				</section>
			))}
		</div>
	);
}
