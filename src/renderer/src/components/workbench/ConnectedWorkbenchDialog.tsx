import { useAtom, useSetAtom } from "jotai";
import { Folder, LoaderCircle, MessageSquare, Monitor } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { TranslationKey } from "../../i18n/rendererCopy.zh-CN";
import { openSettingsAtom } from "../../atoms";
import { connectedWorkbenchOpenAtom } from "../../atoms/connected-workbench-atoms";
import { useRemoteHostConnection } from "../../config/useRemoteHostConnection";
import { desktopApi } from "../../desktopApi";
import { t } from "../../i18n";
import {
	CONNECTED_WORKBENCH_CAPABILITY_ORDER,
	connectedWorkbenchCapabilitiesFor,
	type ConnectedWorkbenchCapability,
	type ConnectedWorkbenchCapabilitySet,
	type ConnectedWorkbenchMode,
} from "../../../../shared/types/remoteWorkbench";
import { Button } from "../ui-shadcn/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui-shadcn/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui-shadcn/select";
import { DirectoryBrowser, type DirectoryLoadResult } from "../sidebar/DirectoryBrowser";
import {
	createWorkbenchGenerationFence,
	localWorkbenchProjects,
	projectsForRemoteDirectory,
	readWorkbenchHistory,
	readWorkbenchHosts,
	readWorkbenchProjects,
	readWorkbenchSessions,
	readWorkbenchThrownCode,
	sessionsForLocalProject,
	sessionsForRemoteProject,
	type WorkbenchGenerationFence,
	type WorkbenchHost,
	type WorkbenchMessage,
	type WorkbenchProject,
	type WorkbenchSession,
} from "./connectedWorkbenchState";

type LoadError = { kind: "code"; code: string } | { kind: "rejected" };

type HostsState =
	| { status: "idle" }
	| { status: "loading" }
	| { status: "empty" }
	| { status: "ready"; hosts: WorkbenchHost[] }
	| { status: "error"; error: LoadError };

type ConnectionState =
	| { status: "idle" }
	| { status: "connecting" }
	| { status: "ready" }
	| { status: "error"; error: LoadError };

type ProjectsState =
	| { status: "idle" }
	| { status: "loading" }
	| { status: "ready"; projects: WorkbenchProject[] }
	| { status: "error"; error: LoadError };

type SessionsState =
	| { status: "idle" }
	| { status: "loading" }
	| { status: "ready"; sessions: WorkbenchSession[] }
	| { status: "error"; error: LoadError };

type HistoryState =
	| { status: "idle" }
	| { status: "loading" }
	| { status: "unavailable"; reason: string }
	| { status: "error"; error: LoadError }
	| {
			status: "ready";
			messages: WorkbenchMessage[];
			nextBefore: number | null;
			loadingOlder: boolean;
			olderError: LoadError | null;
	  };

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

function loadErrorFromUnknown(error: unknown): LoadError {
	const code = readWorkbenchThrownCode(error);
	return code === null ? { kind: "rejected" } : { kind: "code", code };
}

function codeOrRejected(result: { kind: "rejected" } | { kind: "error"; code: string }): LoadError {
	return result.kind === "error" ? { kind: "code", code: result.code } : { kind: "rejected" };
}

function errorText(error: LoadError, codeKey: TranslationKey, rejectedKey: TranslationKey): string {
	return error.kind === "code" ? t(codeKey, { code: error.code }) : t(rejectedKey);
}

function CapabilitySummary(props: { mode: ConnectedWorkbenchMode }) {
	const capabilities: ConnectedWorkbenchCapabilitySet = connectedWorkbenchCapabilitiesFor(props.mode);
	return (
		<div data-testid="connected-workbench-capabilities" data-mode={props.mode} className="flex flex-col gap-1.5 rounded-lg border border-border-subtle bg-bg-panel px-3 py-2">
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

function ProjectList(props: {
	state: ProjectsState;
	selectedProjectId: string | null;
	onSelect: (project: WorkbenchProject) => void;
	emptyKey: TranslationKey;
}) {
	const { state } = props;
	if (state.status === "idle" || state.status === "loading") {
		return (
			<p className="flex items-center gap-1.5 py-2 text-label text-muted-foreground">
				<LoaderCircle className="size-3.5 animate-pideck-spin" aria-hidden="true" />
				{t("connectedWorkbench.projects.loading")}
			</p>
		);
	}
	if (state.status === "error") {
		return <p role="alert" className="py-2 text-label text-destructive">{errorText(state.error, "connectedWorkbench.projects.failed", "connectedWorkbench.projects.rejected")}</p>;
	}
	if (state.projects.length === 0) {
		return <p className="py-2 text-label text-muted-foreground">{t(props.emptyKey)}</p>;
	}
	return (
		<ul className="flex min-h-0 flex-col gap-0.5 overflow-y-auto">
			{state.projects.map((project) => {
				const selected = project.id === props.selectedProjectId;
				return (
					<li key={project.id}>
						<button type="button" data-testid="connected-workbench-project" aria-pressed={selected} className={selected ? "flex w-full min-w-0 items-center gap-1.5 rounded-md bg-bg-active px-2 py-1.5 text-left text-body text-foreground" : "flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-body hover:bg-bg-hover"} onClick={() => props.onSelect(project)}>
							<Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
							<span className="min-w-0 flex-1 truncate">{project.name}</span>
						</button>
					</li>
				);
			})}
		</ul>
	);
}

function SessionList(props: {
	state: SessionsState;
	selectedSessionId: string | null;
	onSelect: (session: WorkbenchSession) => void;
	hasProject: boolean;
}) {
	const { state } = props;
	if (!props.hasProject) return <p className="py-2 text-label text-muted-foreground">{t("connectedWorkbench.sessions.selectProject")}</p>;
	if (state.status === "idle" || state.status === "loading") {
		return (
			<p className="flex items-center gap-1.5 py-2 text-label text-muted-foreground">
				<LoaderCircle className="size-3.5 animate-pideck-spin" aria-hidden="true" />
				{t("connectedWorkbench.sessions.loading")}
			</p>
		);
	}
	if (state.status === "error") {
		return <p role="alert" className="py-2 text-label text-destructive">{errorText(state.error, "connectedWorkbench.sessions.failed", "connectedWorkbench.sessions.rejected")}</p>;
	}
	if (state.sessions.length === 0) return <p className="py-2 text-label text-muted-foreground">{t("connectedWorkbench.sessions.empty")}</p>;
	return (
		<ul className="flex min-h-0 flex-col gap-0.5 overflow-y-auto">
			{state.sessions.map((session) => {
				const selected = session.id === props.selectedSessionId;
				return (
					<li key={session.id}>
						<button type="button" data-testid="connected-workbench-session" aria-pressed={selected} className={selected ? "flex w-full min-w-0 items-center gap-1.5 rounded-md bg-bg-active px-2 py-1.5 text-left text-body text-foreground" : "flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-body hover:bg-bg-hover"} onClick={() => props.onSelect(session)}>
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

function HistoryPanel(props: {
	state: HistoryState;
	hasSession: boolean;
	onLoadOlder: () => void;
}) {
	const { state } = props;
	if (!props.hasSession) return <p className="py-2 text-label text-muted-foreground">{t("connectedWorkbench.history.noSession")}</p>;
	if (state.status === "idle" || state.status === "loading") {
		return (
			<p className="flex items-center gap-1.5 py-2 text-label text-muted-foreground">
				<LoaderCircle className="size-3.5 animate-pideck-spin" aria-hidden="true" />
				{t("connectedWorkbench.history.loading")}
			</p>
		);
	}
	if (state.status === "unavailable") {
		return <p role="alert" className="py-2 text-label text-destructive">{t("connectedWorkbench.history.unavailable", { reason: state.reason })}</p>;
	}
	if (state.status === "error") {
		return <p role="alert" className="py-2 text-label text-destructive">{errorText(state.error, "connectedWorkbench.history.failed", "connectedWorkbench.history.rejected")}</p>;
	}
	return (
		<div data-testid="connected-workbench-history" className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
			{state.nextBefore !== null || state.olderError !== null ? (
				<div className="flex flex-wrap items-center gap-2">
					{state.nextBefore !== null ? (
						<Button type="button" variant="secondary" size="sm" disabled={state.loadingOlder} onClick={props.onLoadOlder}>
							{state.loadingOlder ? t("connectedWorkbench.history.loadingOlder") : t("connectedWorkbench.history.loadOlder")}
						</Button>
					) : null}
					{state.olderError !== null ? <span role="alert" className="text-label text-destructive">{errorText(state.olderError, "connectedWorkbench.history.olderFailed", "connectedWorkbench.history.olderRejected")}</span> : null}
				</div>
			) : null}
			{state.messages.length === 0 ? (
				<p className="py-2 text-label text-muted-foreground">{t("connectedWorkbench.history.empty")}</p>
			) : (
				state.messages.map((message) => (
					<article key={message.id} data-testid="connected-workbench-message" data-role={message.role} className="flex flex-col gap-1 rounded-lg border border-border-subtle bg-bg-panel p-2">
						<span className="text-label font-medium text-muted-foreground">{t(`connectedWorkbench.history.role.${message.role}` as TranslationKey)}</span>
						{message.thinking !== null ? (
							<details className="text-label text-muted-foreground">
								<summary className="cursor-pointer">{t("connectedWorkbench.history.thinking")}</summary>
								<p className="mt-1 whitespace-pre-wrap break-words">{message.thinking}</p>
							</details>
						) : null}
						<p className="whitespace-pre-wrap break-words text-body text-foreground">{message.text}</p>
					</article>
				))
			)}
		</div>
	);
}

function ConnectedWorkbenchDialogInner(props: { onClose: () => void }) {
	const openSettings = useSetAtom(openSettingsAtom);
	const { ensureConnected } = useRemoteHostConnection();
	const [mode, setMode] = useState<ConnectedWorkbenchMode>("local");
	const [hostsState, setHostsState] = useState<HostsState>({ status: "idle" });
	const [selectedHostId, setSelectedHostId] = useState<string | null>(null);
	const [connection, setConnection] = useState<ConnectionState>({ status: "idle" });
	const [selectedDirectory, setSelectedDirectory] = useState("");
	const [projectsState, setProjectsState] = useState<ProjectsState>({ status: "idle" });
	const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
	const [sessionsState, setSessionsState] = useState<SessionsState>({ status: "idle" });
	const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
	const [historyState, setHistoryState] = useState<HistoryState>({ status: "idle" });

	// One monotonic fence per async domain: late responses from a previous host/dir/project/session are dropped.
	const [hostsGate] = useState<WorkbenchGenerationFence>(createWorkbenchGenerationFence);
	const [connectGate] = useState<WorkbenchGenerationFence>(createWorkbenchGenerationFence);
	const [projectsGate] = useState<WorkbenchGenerationFence>(createWorkbenchGenerationFence);
	const [sessionsGate] = useState<WorkbenchGenerationFence>(createWorkbenchGenerationFence);
	const [historyGate] = useState<WorkbenchGenerationFence>(createWorkbenchGenerationFence);
	const [olderGate] = useState<WorkbenchGenerationFence>(createWorkbenchGenerationFence);

	const resetDownstream = useCallback(() => {
		projectsGate.invalidate();
		sessionsGate.invalidate();
		historyGate.invalidate();
		olderGate.invalidate();
		setProjectsState({ status: "idle" });
		setSelectedProjectId(null);
		setSessionsState({ status: "idle" });
		setSelectedSessionId(null);
		setHistoryState({ status: "idle" });
	}, [projectsGate, sessionsGate, historyGate, olderGate]);

	const loadHosts = useCallback(async () => {
		const token = hostsGate.begin();
		setHostsState({ status: "loading" });
		try {
			const raw = await desktopApi.remoteHosts.list();
			if (!hostsGate.isCurrent(token)) return;
			const result = readWorkbenchHosts(raw);
			if (result.kind === "ready") setHostsState(result.hosts.length === 0 ? { status: "empty" } : { status: "ready", hosts: result.hosts });
			else setHostsState({ status: "error", error: codeOrRejected(result) });
		} catch (error) {
			if (!hostsGate.isCurrent(token)) return;
			setHostsState({ status: "error", error: loadErrorFromUnknown(error) });
		}
	}, [hostsGate]);

	const loadLocalProjects = useCallback(async () => {
		const token = projectsGate.begin();
		setProjectsState({ status: "loading" });
		try {
			const raw = await desktopApi.projects.list();
			if (!projectsGate.isCurrent(token)) return;
			const result = readWorkbenchProjects(raw);
			if (result.kind === "ready") setProjectsState({ status: "ready", projects: localWorkbenchProjects(result.value) });
			else setProjectsState({ status: "error", error: codeOrRejected(result) });
		} catch (error) {
			if (!projectsGate.isCurrent(token)) return;
			setProjectsState({ status: "error", error: loadErrorFromUnknown(error) });
		}
	}, [projectsGate]);

	const loadRemoteProjects = useCallback(
		async (hostId: string, directory: string) => {
			const token = projectsGate.begin();
			setProjectsState({ status: "loading" });
			try {
				const raw = await desktopApi.projects.list();
				if (!projectsGate.isCurrent(token)) return;
				const result = readWorkbenchProjects(raw);
				if (result.kind !== "ready") {
					setProjectsState({ status: "error", error: codeOrRejected(result) });
					return;
				}
				setProjectsState({ status: "ready", projects: projectsForRemoteDirectory(result.value, hostId, directory) });
			} catch (error) {
				if (!projectsGate.isCurrent(token)) return;
				setProjectsState({ status: "error", error: loadErrorFromUnknown(error) });
			}
		},
		[projectsGate],
	);

	const loadLocalSessions = useCallback(
		async (projectId: string) => {
			const token = sessionsGate.begin();
			setSessionsState({ status: "loading" });
			try {
				const raw = await desktopApi.sessions.listCatalog(projectId);
				if (!sessionsGate.isCurrent(token)) return;
				const result = readWorkbenchSessions(raw);
				if (result.kind === "ready") setSessionsState({ status: "ready", sessions: sessionsForLocalProject(result.value, projectId) });
				else setSessionsState({ status: "error", error: codeOrRejected(result) });
			} catch (error) {
				if (!sessionsGate.isCurrent(token)) return;
				setSessionsState({ status: "error", error: loadErrorFromUnknown(error) });
			}
		},
		[sessionsGate],
	);

	const loadRemoteSessions = useCallback(
		async (hostId: string, projectId: string) => {
			const token = sessionsGate.begin();
			setSessionsState({ status: "loading" });
			try {
				const raw = await desktopApi.sessions.listCatalog(projectId);
				if (!sessionsGate.isCurrent(token)) return;
				const result = readWorkbenchSessions(raw);
				if (result.kind === "ready") setSessionsState({ status: "ready", sessions: sessionsForRemoteProject(result.value, hostId, projectId) });
				else setSessionsState({ status: "error", error: codeOrRejected(result) });
			} catch (error) {
				if (!sessionsGate.isCurrent(token)) return;
				setSessionsState({ status: "error", error: loadErrorFromUnknown(error) });
			}
		},
		[sessionsGate],
	);

	const loadHistory = useCallback(
		async (sessionId: string) => {
			const token = historyGate.begin();
			olderGate.invalidate();
			setHistoryState({ status: "loading" });
			try {
				const raw = await desktopApi.sessions.readRecordMessagePage(sessionId, undefined, 50);
				if (!historyGate.isCurrent(token)) return;
				const result = readWorkbenchHistory(raw);
				if (result.kind === "ready") {
					setHistoryState({ status: "ready", messages: result.page.messages, nextBefore: result.page.nextBefore, loadingOlder: false, olderError: null });
				} else if (result.kind === "unavailable") {
					setHistoryState({ status: "unavailable", reason: result.reason });
				} else {
					setHistoryState({ status: "error", error: codeOrRejected(result) });
				}
			} catch (error) {
				if (!historyGate.isCurrent(token)) return;
				setHistoryState({ status: "error", error: loadErrorFromUnknown(error) });
			}
		},
		[historyGate, olderGate],
	);

	const loadOlderHistory = useCallback(async () => {
		if (selectedSessionId === null) return;
		if (historyState.status !== "ready" || historyState.nextBefore === null || historyState.loadingOlder) return;
		const sessionId = selectedSessionId;
		const before = historyState.nextBefore;
		const token = olderGate.begin();
		setHistoryState((previous) => (previous.status === "ready" ? { ...previous, loadingOlder: true, olderError: null } : previous));
		try {
			const raw = await desktopApi.sessions.readRecordMessagePage(sessionId, before, 50);
			if (!olderGate.isCurrent(token)) return;
			const result = readWorkbenchHistory(raw);
			if (result.kind !== "ready") {
				const error: LoadError = result.kind === "unavailable" ? { kind: "rejected" } : codeOrRejected(result);
				setHistoryState((previous) => (previous.status === "ready" && previous.nextBefore === before ? { ...previous, loadingOlder: false, olderError: error } : previous));
				return;
			}
			setHistoryState((previous) => {
				if (previous.status !== "ready" || previous.nextBefore !== before) return previous;
				const seen = new Set(previous.messages.map((message) => message.id));
				const older = result.page.messages.filter((message) => !seen.has(message.id));
				return { status: "ready", messages: [...older, ...previous.messages], nextBefore: result.page.nextBefore, loadingOlder: false, olderError: null };
			});
		} catch (error) {
			if (!olderGate.isCurrent(token)) return;
			const loadError = loadErrorFromUnknown(error);
			setHistoryState((previous) => (previous.status === "ready" && previous.nextBefore === before ? { ...previous, loadingOlder: false, olderError: loadError } : previous));
		}
	}, [selectedSessionId, historyState, olderGate]);

	// Mount triggers the initial load for the selected mode; unmount invalidates every in-flight request.
	useEffect(() => {
		if (mode === "local") void loadLocalProjects();
		else void loadHosts();
		return () => {
			hostsGate.invalidate();
			connectGate.invalidate();
			projectsGate.invalidate();
			sessionsGate.invalidate();
			historyGate.invalidate();
			olderGate.invalidate();
		};
	}, [mode, hostsGate, connectGate, projectsGate, sessionsGate, historyGate, olderGate, loadLocalProjects, loadHosts]);

	const chooseMode = (next: ConnectedWorkbenchMode) => {
		if (next === mode) return;
		hostsGate.invalidate();
		connectGate.invalidate();
		resetDownstream();
		setHostsState({ status: "idle" });
		setSelectedHostId(null);
		setConnection({ status: "idle" });
		setSelectedDirectory("");
		setMode(next);
	};

	const chooseHost = async (hostId: string) => {
		if (hostId.trim() === "") return;
		connectGate.invalidate();
		resetDownstream();
		setSelectedHostId(hostId);
		setSelectedDirectory("");
		setConnection({ status: "connecting" });
		const token = connectGate.begin();
		try {
			const outcome = await ensureConnected(hostId);
			if (!connectGate.isCurrent(token)) return;
			if (!outcome.ok) {
				setConnection({ status: "error", error: { kind: "code", code: outcome.code } });
				return;
			}
			setConnection({ status: "ready" });
			void loadRemoteProjects(hostId, "");
		} catch (error) {
			if (!connectGate.isCurrent(token)) return;
			setConnection({ status: "error", error: loadErrorFromUnknown(error) });
		}
	};

	const handleDirectoryChange = (path: string) => {
		const hostId = selectedHostId;
		if (hostId === null) return;
		setSelectedDirectory(path);
		setSelectedProjectId(null);
		setSessionsState({ status: "idle" });
		setSelectedSessionId(null);
		setHistoryState({ status: "idle" });
		sessionsGate.invalidate();
		historyGate.invalidate();
		olderGate.invalidate();
		void loadRemoteProjects(hostId, path);
	};

	const chooseLocalProject = (project: WorkbenchProject) => {
		setSelectedProjectId(project.id);
		setSelectedSessionId(null);
		setHistoryState({ status: "idle" });
		historyGate.invalidate();
		olderGate.invalidate();
		void loadLocalSessions(project.id);
	};

	const chooseRemoteProject = (project: WorkbenchProject) => {
		const hostId = selectedHostId;
		if (hostId === null) return;
		setSelectedProjectId(project.id);
		setSelectedSessionId(null);
		setHistoryState({ status: "idle" });
		historyGate.invalidate();
		olderGate.invalidate();
		void loadRemoteSessions(hostId, project.id);
	};

	const chooseSession = (session: WorkbenchSession) => {
		setSelectedSessionId(session.id);
		void loadHistory(session.id);
	};

	const listHostDirs = useCallback(async (hostId: string, path?: string): Promise<DirectoryLoadResult> => {
		const result = await desktopApi.remoteHosts.listDirs(hostId, path);
		return result.ok ? { ok: true, page: { path: result.path, entries: result.entries, truncated: result.truncated } } : { ok: false, code: result.code };
	}, []);

	const describeDirectoryError = useCallback((code: string) => {
		if (code === "SSH_HOST_NOT_READY" || code === "SSH_HOST_DISCONNECTED" || code === "SSH_CONNECTION_FAILED") return t("sidebar.remoteEnroll.dirNotConnected");
		if (code === "REMOTE_LIST_DIRS_NOT_A_DIRECTORY") return t("sidebar.remoteEnroll.dirNotADirectory");
		return t("sidebar.remoteEnroll.dirFailed", { code });
	}, []);

	const selectedHost = hostsState.status === "ready" ? (hostsState.hosts.find((host) => host.id === selectedHostId) ?? null) : null;

	return (
		<Dialog
			open
			onOpenChange={(next) => {
				if (!next) props.onClose();
			}}
		>
			<DialogContent size="xl" className="grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden">
				<DialogHeader>
					<DialogTitle>{t("connectedWorkbench.title")}</DialogTitle>
					<DialogDescription>{t("connectedWorkbench.description")}</DialogDescription>
				</DialogHeader>

				<div className="flex min-h-0 flex-col gap-3 overflow-hidden">
					<div className="flex flex-wrap items-center gap-2">
						<span className="text-label text-muted-foreground">{t("connectedWorkbench.mode.label")}</span>
						<div role="group" aria-label={t("connectedWorkbench.mode.label")} className="inline-flex rounded-lg border border-border-subtle bg-bg-panel p-0.5">
							<Button type="button" size="sm" variant={mode === "local" ? "secondary" : "ghost"} aria-pressed={mode === "local"} data-testid="connected-workbench-mode-local" onClick={() => chooseMode("local")}>
								{t("connectedWorkbench.mode.local")}
							</Button>
							<Button type="button" size="sm" variant={mode === "remote" ? "secondary" : "ghost"} aria-pressed={mode === "remote"} data-testid="connected-workbench-mode-remote" onClick={() => chooseMode("remote")}>
								{t("connectedWorkbench.mode.remote")}
							</Button>
						</div>
						<span className="min-w-0 flex-1 text-label text-muted-foreground">{mode === "local" ? t("connectedWorkbench.mode.localHint") : t("connectedWorkbench.mode.remoteHint")}</span>
					</div>

					<CapabilitySummary mode={mode} />

					{mode === "local" ? (
						<div className="grid min-h-0 flex-1 grid-cols-[minmax(0,0.8fr)_minmax(0,0.9fr)_minmax(0,1.6fr)] gap-3 overflow-hidden">
							<section className="flex min-h-0 flex-col gap-1.5 rounded-lg border border-border-subtle p-2">
								<h3 className="text-label font-medium text-foreground">{t("connectedWorkbench.projects.title")}</h3>
								<ProjectList state={projectsState} selectedProjectId={selectedProjectId} onSelect={chooseLocalProject} emptyKey="connectedWorkbench.projects.emptyLocal" />
							</section>
							<section className="flex min-h-0 flex-col gap-1.5 rounded-lg border border-border-subtle p-2">
								<h3 className="text-label font-medium text-foreground">{t("connectedWorkbench.sessions.title")}</h3>
								<SessionList state={sessionsState} selectedSessionId={selectedSessionId} onSelect={chooseSession} hasProject={selectedProjectId !== null} />
							</section>
							<section className="flex min-h-0 flex-col gap-1.5 rounded-lg border border-border-subtle p-2">
								<div className="flex flex-wrap items-center justify-between gap-2">
									<h3 className="text-label font-medium text-foreground">{t("connectedWorkbench.history.title")}</h3>
									<span className="text-label text-muted-foreground">{t("connectedWorkbench.history.readOnlyBadge")}</span>
								</div>
								<HistoryPanel state={historyState} hasSession={selectedSessionId !== null} onLoadOlder={() => void loadOlderHistory()} />
							</section>
						</div>
					) : (
						<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden">
							<section className="flex flex-col gap-1.5 rounded-lg border border-border-subtle p-2">
								<h3 className="text-label font-medium text-foreground">{t("connectedWorkbench.host.label")}</h3>
								{hostsState.status === "idle" || hostsState.status === "loading" ? (
									<p className="flex items-center gap-1.5 text-label text-muted-foreground">
										<LoaderCircle className="size-3.5 animate-pideck-spin" aria-hidden="true" />
										{t("connectedWorkbench.host.loading")}
									</p>
								) : hostsState.status === "empty" ? (
									<div className="flex flex-col gap-2">
										<p className="text-label text-muted-foreground">{t("connectedWorkbench.host.none")}</p>
										<Button type="button" variant="secondary" size="sm" className="self-start" onClick={() => { props.onClose(); openSettings({ tab: "connections" }); }}>
											{t("connectedWorkbench.host.openSettings")}
										</Button>
									</div>
								) : hostsState.status === "error" ? (
									<div className="flex flex-col gap-2">
										<p role="alert" className="text-label text-destructive">{errorText(hostsState.error, "connectedWorkbench.host.loadFailed", "connectedWorkbench.host.rejected")}</p>
										<Button type="button" variant="secondary" size="sm" className="self-start" onClick={() => void loadHosts()}>
											{t("common.refresh")}
										</Button>
									</div>
								) : (
									<div className="flex flex-wrap items-center gap-2">
										<Select value={selectedHostId ?? ""} onValueChange={(hostId) => void chooseHost(hostId)} disabled={connection.status === "connecting"}>
											<SelectTrigger id="connected-workbench-host" className="min-w-56 max-w-full">
												<SelectValue placeholder={t("connectedWorkbench.host.placeholder")} />
											</SelectTrigger>
											<SelectContent>
												{hostsState.hosts.map((host) => (
													<SelectItem key={host.id} value={host.id}>
														<span className="flex min-w-0 items-center gap-1.5">
															<Monitor className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
															<span className="min-w-0 truncate">{host.label}</span>
															<span className="min-w-0 truncate text-label text-muted-foreground">{host.sshHost}</span>
														</span>
													</SelectItem>
												))}
											</SelectContent>
										</Select>
										{connection.status === "connecting" ? (
											<span className="flex items-center gap-1.5 text-label text-muted-foreground">
												<LoaderCircle className="size-3.5 animate-pideck-spin" aria-hidden="true" />
												{t("connectedWorkbench.host.connecting")}
											</span>
										) : null}
										{connection.status === "error" ? (
											<>
												<span role="alert" className="text-label text-destructive">{errorText(connection.error, "connectedWorkbench.host.connectFailed", "connectedWorkbench.host.connectRejected")}</span>
												<Button type="button" variant="secondary" size="sm" onClick={() => void chooseHost(selectedHostId ?? "")}>
													{t("common.refresh")}
												</Button>
											</>
										) : null}
									</div>
								)}
							</section>

							{selectedHostId !== null && connection.status === "ready" ? (
								<>
									<section className="flex flex-col gap-1.5 rounded-lg border border-border-subtle p-2">
										<div className="flex flex-wrap items-center justify-between gap-2">
											<h3 className="text-label font-medium text-foreground">{t("connectedWorkbench.directory.label")}</h3>
											<span className="text-label text-muted-foreground">{selectedHost?.label ?? selectedHostId}{selectedDirectory !== "" ? ` · ${selectedDirectory}` : ""}</span>
										</div>
										<DirectoryBrowser key={selectedHostId} value="" load={(path) => listHostDirs(selectedHostId, path)} describeError={describeDirectoryError} onChange={handleDirectoryChange} />
									</section>

									<div className="grid min-h-0 flex-1 grid-cols-[minmax(0,0.8fr)_minmax(0,0.9fr)_minmax(0,1.6fr)] gap-3 overflow-hidden">
										<section className="flex min-h-0 flex-col gap-1.5 rounded-lg border border-border-subtle p-2">
											<h3 className="text-label font-medium text-foreground">{t("connectedWorkbench.projects.title")}</h3>
											<ProjectList state={projectsState} selectedProjectId={selectedProjectId} onSelect={chooseRemoteProject} emptyKey="connectedWorkbench.projects.emptyRemote" />
										</section>
										<section className="flex min-h-0 flex-col gap-1.5 rounded-lg border border-border-subtle p-2">
											<h3 className="text-label font-medium text-foreground">{t("connectedWorkbench.sessions.title")}</h3>
											<SessionList state={sessionsState} selectedSessionId={selectedSessionId} onSelect={chooseSession} hasProject={selectedProjectId !== null} />
										</section>
										<section className="flex min-h-0 flex-col gap-1.5 rounded-lg border border-border-subtle p-2">
											<div className="flex flex-wrap items-center justify-between gap-2">
												<h3 className="text-label font-medium text-foreground">{t("connectedWorkbench.history.title")}</h3>
												<span className="text-label text-muted-foreground">{t("connectedWorkbench.history.readOnlyBadge")}</span>
											</div>
											<HistoryPanel state={historyState} hasSession={selectedSessionId !== null} onLoadOlder={() => void loadOlderHistory()} />
										</section>
									</div>
								</>
							) : null}
						</div>
					)}
				</div>

				<DialogFooter>
					<Button type="button" variant="ghost" onClick={props.onClose}>
						{t("common.close")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/**
 * Mount only while open: closed dialogs must not subscribe to host state or start any remote
 * probe, keeping the normal local workspace startup completely unaffected.
 */
export function ConnectedWorkbenchDialog() {
	const [open, setOpen] = useAtom(connectedWorkbenchOpenAtom);
	if (!open) return null;
	return <ConnectedWorkbenchDialogInner onClose={() => setOpen(false)} />;
}
