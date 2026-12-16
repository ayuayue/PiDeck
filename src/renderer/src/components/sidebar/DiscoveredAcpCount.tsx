import { useEffect, useState } from "react";
import type { Project } from "../../../../shared/types";
import { desktopApi } from "../../desktopApi";
import { t } from "../../i18n";
import { worktreeFamilyProjects } from "../../sessionManagerModel";

export function DiscoveredAcpCount(props: { projects: readonly Project[]; projectId: string }) {
	const [count, setCount] = useState(0);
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
	if (count === 0) return null;
	return <span className="ml-2 text-caption text-muted-foreground">{t("acp.discoveredSessionsCount", { count })}</span>;
}
