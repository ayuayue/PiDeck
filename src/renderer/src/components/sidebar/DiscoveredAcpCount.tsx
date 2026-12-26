import { useEffect, useState } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { isLocalProject } from "../../../../shared/projectLocation";
import type { Project } from "../../../../shared/types";
import { acpEnabledAtom, acpImportProjectAtom } from "../../atoms/acp-atoms";
import { desktopApi } from "../../desktopApi";
import { t } from "../../i18n";
import { worktreeFamilyProjects } from "../../sessionManagerModel";

export function DiscoveredAcpCount(props: { projects: readonly Project[]; projectId: string }) {
	const acpEnabled = useAtomValue(acpEnabledAtom);
	const setImportProject = useSetAtom(acpImportProjectAtom);
	const [count, setCount] = useState(0);
	const targetProject = props.projects.find((project) => project.id === props.projectId);
	const canImportAcp = Boolean(acpEnabled && targetProject && targetProject.kind !== "chat" && isLocalProject(targetProject) && targetProject.environment !== "wsl");
	useEffect(() => {
		let current = true;
		const projects = worktreeFamilyProjects(props.projects, props.projectId);
		void Promise.all(projects.map((project) => desktopApi.sessions.countDiscoveredAcp(project.id)))
			.then((counts) => {
				if (current) setCount(counts.reduce((total, value) => total + value, 0));
			})
			.catch(() => {
				if (current) setCount(0);
			});
		return () => {
			current = false;
		};
	}, [props.projects, props.projectId]);
	if (!canImportAcp && count === 0) return null;
	return (
		<span className="ml-2 inline-flex items-center gap-1 text-caption text-muted-foreground">
			{count > 0 ? <span>{t("acp.discoveredSessionsCount", { count })}</span> : null}
			{canImportAcp && targetProject ? (
				<button type="button" className="cursor-pointer underline decoration-border underline-offset-[var(--space-1)] hover:text-foreground" onClick={() => setImportProject(targetProject)}>
					{t("acp.importEntryButton")}
				</button>
			) : null}
		</span>
	);
}
