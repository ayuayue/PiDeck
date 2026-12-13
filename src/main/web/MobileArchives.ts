import { createHash } from "node:crypto";
import type { WebServiceContext } from "../startup/webServiceContext";

export type ArchiveActions = ReturnType<typeof import("../ipc/sessionCatalogArchiveIpc").registerSessionCatalogArchiveIpc> & ReturnType<typeof import("../ipc/sessionDshIpc").registerSessionDshIpc>;

const archiveId = (backend: string, key: string) => createHash("sha256").update(`${backend}:${key}`).digest("hex");

export class MobileArchives {
	private actions?: ArchiveActions;
	private busy = false;
	get revision() {
		return this.actions ? this.actions.catalogArchiveRevision() + this.actions.dshArchiveRevision() : 0;
	}

	constructor(private readonly ctx: WebServiceContext) {}

	bind(actions: ArchiveActions) {
		this.actions = actions;
	}

	private async rows() {
		const actions = this.actions;
		if (!actions) throw new Error("Archive unavailable");
		const local = await actions.listArchived();
		const dsh = (await actions.listArchivedDshSessions?.()) ?? [];
		return [
			...local
				.filter((row) => row.archivedRemoteSessionId || row.originalPath)
				.map(({ summary, archivedRemoteSessionId }) => {
					const backend = archivedRemoteSessionId ? "ssh" : "pi";
					const project = summary.projectId ? this.ctx.projectStore.get(summary.projectId) : summary.projectPath ? this.ctx.projectStore.findByPath(summary.projectPath) : undefined;
					return {
						archiveId: archiveId(backend, archivedRemoteSessionId ?? summary.filePath),
						backend,
						projectId: project?.id,
						title: summary.name,
						updatedAt: summary.updatedAt,
						restore: async () => {
							if (archivedRemoteSessionId) return actions.restoreRemote(archivedRemoteSessionId);
							if (!project) return false;
							await actions.restore(summary.filePath);
							const scanner = await this.ctx.sessionScannerForProject(project);
							await this.ctx.getSessionCatalog().mergeScanned(project.id, await scanner.list(project.path));
							return true;
						},
					};
				}),
			...dsh.map((row) => ({ archiveId: archiveId("dsh", row.dshSessionId), backend: "dsh", projectId: this.ctx.projectStore.findByPath(row.cwd)?.id, title: row.title, updatedAt: row.archivedAt, restore: () => actions.restoreDsh(row.dshSessionId) })),
		];
	}

	async list() {
		return (await this.rows()).map(({ restore, ...row }) => row);
	}

	async change(action: "archive" | "restore", id: string) {
		if (this.busy || !this.actions) return false;
		this.busy = true;
		try {
			const row = action === "restore" ? (await this.rows()).find((candidate) => candidate.archiveId === id) : undefined;
			const projectId = action === "archive" ? this.ctx.getSessionCatalog().get(id)?.projectId : row?.projectId;
			const changed = action === "archive" ? await this.actions.archive(id) : await row?.restore();
			if (!changed) return false;
			if (projectId) this.ctx.notifyCatalogRefreshed([projectId]);
			return { ok: true, leftoverCount: typeof changed === "object" ? changed.leftoverCount : 0 };
		} finally {
			this.busy = false;
		}
	}
}
