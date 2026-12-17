import { Folder, LoaderCircle, MessageSquare } from "lucide-react";
import type { TranslationKey } from "../../i18n/rendererCopy.zh-CN";
import { t } from "../../i18n";
import { CONNECTED_WORKBENCH_CAPABILITY_ORDER, connectedWorkbenchCapabilitiesFor, type ConnectedWorkbenchCapability, type ConnectedWorkbenchCapabilitySet, type ConnectedWorkbenchMode } from "../../../../shared/types/remoteWorkbench";
import type { WorkbenchProject, WorkbenchSession } from "./connectedWorkbenchState";

export type WorkbenchLoadError = { kind: "code"; code: string } | { kind: "rejected" };

export type WorkbenchProjectsState = { status: "idle" } | { status: "loading" } | { status: "ready"; projects: WorkbenchProject[] } | { status: "error"; error: WorkbenchLoadError };

export type WorkbenchSessionsState = { status: "idle" } | { status: "loading" } | { status: "ready"; sessions: WorkbenchSession[] } | { status: "error"; error: WorkbenchLoadError };

const CAPABILITY_KEYS: Record<ConnectedWorkbenchCapability, TranslationKey> = {
	browseDirectories: "connectedWorkbench.capability.browseDirectories",
	listProjects: "connectedWorkbench.capability.listProjects",
	readSessions: "connectedWorkbench.capability.readSessions",
	readHistory: "connectedWorkbench.capability.readHistory",
	sendMessage: "connectedWorkbench.capability.sendMessage",
	runRuntime: "connectedWorkbench.capability.runRuntime",
	terminal: "connectedWorkbench.capability.terminal",
	writeFiles: "connectedWorkbench.capability.writeFiles",
	git: "connectedWorkbench.capability.git",
	deleteData: "connectedWorkbench.capability.deleteData",
};

function errorText(error: WorkbenchLoadError, codeKey: TranslationKey, rejectedKey: TranslationKey): string {
	return error.kind === "code" ? t(codeKey, { code: error.code }) : t(rejectedKey);
}

export function CapabilitySummary(props: { mode: ConnectedWorkbenchMode }) {
	const capabilities: ConnectedWorkbenchCapabilitySet = connectedWorkbenchCapabilitiesFor(props.mode);
	return (
		<div data-testid="connected-workbench-capabilities" data-mode={props.mode} className="flex flex-col gap-1 rounded-lg border border-border-subtle bg-bg-panel px-3 py-2">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<span className="text-label font-medium text-foreground">{t("connectedWorkbench.capabilities.title")}</span>
				<span className={props.mode === "remote" ? "text-label text-muted-foreground" : "text-label text-foreground"}>{props.mode === "remote" ? t("connectedWorkbench.capabilities.executionDisabled") : t("connectedWorkbench.capabilities.localFull")}</span>
			</div>
			<div className="flex flex-wrap gap-x-3 gap-y-1">
				{CONNECTED_WORKBENCH_CAPABILITY_ORDER.map((capability) => {
					const enabled = capabilities[capability];
					return (
						<span key={capability} data-testid="connected-workbench-capability" data-capability={capability} data-enabled={enabled ? "true" : "false"} className={enabled ? "text-label text-foreground" : "text-label text-muted-foreground line-through"}>
							{t(CAPABILITY_KEYS[capability])} · {enabled ? t("connectedWorkbench.capability.enabled") : t("connectedWorkbench.capability.disabled")}
						</span>
					);
				})}
			</div>
		</div>
	);
}

export function ProjectList(props: { state: WorkbenchProjectsState; selectedProjectId: string | null; onSelect: (project: WorkbenchProject) => void; emptyKey: TranslationKey }) {
	const { state } = props;
	if (state.status === "idle" || state.status === "loading") {
		return (
			<p className="flex items-center gap-1 py-2 text-label text-muted-foreground">
				<LoaderCircle className="size-3.5 animate-pideck-spin" aria-hidden="true" />
				{t("connectedWorkbench.projects.loading")}
			</p>
		);
	}
	if (state.status === "error") {
		return (
			<p role="alert" className="py-2 text-label text-destructive">
				{errorText(state.error, "connectedWorkbench.projects.failed", "connectedWorkbench.projects.rejected")}
			</p>
		);
	}
	if (state.projects.length === 0) {
		return <p className="py-2 text-label text-muted-foreground">{t(props.emptyKey)}</p>;
	}
	// scroll-ok: transient —— 一次性弹窗里的项目列表，随关闭结束，不是随数据增长的无限流。
	return (
		<ul className="flex min-h-0 flex-col gap-1 overflow-y-auto">
			{state.projects.map((project) => {
				const selected = project.id === props.selectedProjectId;
				return (
					<li key={project.id}>
						<button
							type="button"
							data-testid="connected-workbench-project"
							aria-pressed={selected}
							className={selected ? "flex w-full min-w-0 items-center gap-1 rounded-md bg-bg-active px-2 py-1 text-left text-body text-foreground" : "flex w-full min-w-0 items-center gap-1 rounded-md px-2 py-1 text-left text-body hover:bg-bg-hover"}
							onClick={() => props.onSelect(project)}
						>
							<Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
							<span className="min-w-0 flex-1 truncate">{project.name}</span>
						</button>
					</li>
				);
			})}
		</ul>
	);
}

export function SessionList(props: { state: WorkbenchSessionsState; selectedSessionId: string | null; onSelect: (session: WorkbenchSession) => void; hasProject: boolean }) {
	const { state } = props;
	if (!props.hasProject) return <p className="py-2 text-label text-muted-foreground">{t("connectedWorkbench.sessions.selectProject")}</p>;
	if (state.status === "idle" || state.status === "loading") {
		return (
			<p className="flex items-center gap-1 py-2 text-label text-muted-foreground">
				<LoaderCircle className="size-3.5 animate-pideck-spin" aria-hidden="true" />
				{t("connectedWorkbench.sessions.loading")}
			</p>
		);
	}
	if (state.status === "error") {
		return (
			<p role="alert" className="py-2 text-label text-destructive">
				{errorText(state.error, "connectedWorkbench.sessions.failed", "connectedWorkbench.sessions.rejected")}
			</p>
		);
	}
	if (state.sessions.length === 0) return <p className="py-2 text-label text-muted-foreground">{t("connectedWorkbench.sessions.empty")}</p>;
	// scroll-ok: transient —— 一次性弹窗里的会话列表，随关闭结束，不是随数据增长的无限流。
	return (
		<ul className="flex min-h-0 flex-col gap-1 overflow-y-auto">
			{state.sessions.map((session) => {
				const selected = session.id === props.selectedSessionId;
				return (
					<li key={session.id}>
						<button
							type="button"
							data-testid="connected-workbench-session"
							aria-pressed={selected}
							className={selected ? "flex w-full min-w-0 items-center gap-1 rounded-md bg-bg-active px-2 py-1 text-left text-body text-foreground" : "flex w-full min-w-0 items-center gap-1 rounded-md px-2 py-1 text-left text-body hover:bg-bg-hover"}
							onClick={() => props.onSelect(session)}
						>
							<MessageSquare className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
							<span className="min-w-0 flex-1">
								<span className="block truncate">{session.title}</span>
								<span className="block text-label text-muted-foreground">{t("connectedWorkbench.sessions.messageCount", { count: session.messageCount })}</span>
							</span>
						</button>
					</li>
				);
			})}
		</ul>
	);
}
