import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import type { AcpToolConfig } from "../../shared/types/acp";
import type { AcpSessionConnection } from "./AcpConnection";
import { spawnAcpProcess, shutdownAcpProcess, type AcpProcessHostDeps } from "./AcpProcessHost";
import { ACP_PROTOCOL_VERSION } from "./acpProtocol";
import { listCodeBuddySessionHeaders } from "./codeBuddySessionDiscovery";
import { listCodexSessionHeaders } from "./codexSessionDiscovery";

export type DiscoveredAcpSession = {
	namespace: string;
	toolId: string;
	sessionId: string;
	cwd: string;
	title?: string;
	createdAt?: number;
	updatedAt?: number;
};

export type AcpDiscoveryBatchHandler = (sessions: readonly DiscoveredAcpSession[], namespaces: ReadonlyMap<string, string>) => Promise<void>;
type DiscoveryConfig = { isEnabled(): boolean; getTools(): readonly AcpToolConfig[]; getProxySettings?(): AcpProcessHostDeps["proxy"] };

const MAX_PAGES = 100;
const MAX_PAGE_SESSIONS = 1000;
const REQUEST_TIMEOUT_MS = 30_000;
const TOOL_TIMEOUT_MS = 90_000;
const WINDOWS_ABSOLUTE = /^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i;

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> {
	return isRecord(value) ? value : {};
}

/** Only known adapters in the default data directory share an identity with the Pi importers. */
export function acpSessionNamespace(tool: AcpToolConfig): string {
	const isolated = `tool:${tool.id}`;
	if (Object.keys(tool.env ?? {}).some((key) => /^(HOME|USERPROFILE|CODEX_HOME|CLAUDE_CONFIG_DIR)$/i.test(key))) return isolated;
	const command = win32
		.basename(tool.command)
		.toLowerCase()
		.replace(/\.(?:exe|cmd|bat|ps1)$/, "");
	if (tool.protocol === "codex-app-server") {
		return command === "codex" && tool.args.length === 1 && tool.args[0] === "app-server" && !process.env.CODEX_HOME ? "codex" : isolated;
	}
	const isCodeBuddy = (command === "codebuddy" && tool.args.length === 1 && tool.args[0] === "--acp") || (command === "npx" && tool.args.length === 3 && tool.args[0] === "-y" && /^@tencent-ai\/codebuddy-code(?:@[^\s]+)?$/.test(tool.args[1]) && tool.args[2] === "--acp");
	if (isCodeBuddy) {
		const customHome = Object.keys(tool.env ?? {}).some((key) => /^CODEBUDDY_(?:HOME|CONFIG_DIR)$/i.test(key)) || process.env.CODEBUDDY_HOME || process.env.CODEBUDDY_CONFIG_DIR;
		return customHome ? isolated : "codebuddy";
	}
	// Extra arguments or wrappers may redirect storage; only default invocations share import identities.
	const adapter = command === "npx" && tool.args.length === 2 && tool.args[0] === "-y" && /^@agentclientprotocol\/(?:codex-acp|claude-agent-acp)(?:@[^\s]+)?$/.test(tool.args[1]) ? tool.args[1].split("/")[1].split("@")[0] : tool.args.length === 0 ? command : undefined;
	if (adapter === "codex-acp" && !process.env.CODEX_HOME) return "codex";
	if (adapter === "claude-agent-acp" && !process.env.CLAUDE_CONFIG_DIR) return "claude";
	return isolated;
}

export function selectAcpDiscoveryTools(tools: readonly AcpToolConfig[]): AcpToolConfig[] {
	const enabled = tools.filter((tool) => tool.enabled);
	const native = enabled.filter((tool) => tool.protocol === "codex-app-server");
	const hasNativeCodex = native.some((tool) => acpSessionNamespace(tool) === "codex");
	return [...native, ...enabled.filter((tool) => tool.protocol !== "codex-app-server" && (!hasNativeCodex || acpSessionNamespace(tool) !== "codex"))];
}

export function isAcpCwdInsideProject(projectPath: string, cwd: string): boolean {
	const normalizeVerbatim = (path: string) =>
		path
			.replace(/\\/g, "/")
			.replace(/^\/\/\?\/UNC\//i, "//")
			.replace(/^\/\/\?\/(?=[a-z]:\/)/i, "");
	if (WINDOWS_ABSOLUTE.test(projectPath)) {
		projectPath = normalizeVerbatim(projectPath);
		cwd = normalizeVerbatim(cwd);
	}
	const windows = WINDOWS_ABSOLUTE.test(projectPath);
	const paths = windows ? win32 : posix;
	if (windows !== WINDOWS_ABSOLUTE.test(cwd) || !paths.isAbsolute(projectPath) || !paths.isAbsolute(cwd) || projectPath.includes("\0") || cwd.includes("\0")) return false;
	const relative = paths.relative(projectPath, cwd);
	return relative !== ".." && !relative.startsWith(`..${paths.sep}`) && !paths.isAbsolute(relative);
}

function timestamp(value: unknown): number | undefined {
	const time = typeof value === "string" ? Date.parse(value) : value;
	return typeof time === "number" && Number.isFinite(time) && time >= 0 && time <= 8.64e15 ? time : undefined;
}

/** Metadata only; the scan connection never registers client tools or opens a session. */
export async function listAcpSessionMetadata(conn: AcpSessionConnection, tool: AcpToolConfig, projectPath: string, signal?: AbortSignal): Promise<DiscoveredAcpSession[]> {
	const init = record(await conn.request("initialize", { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: {} }, REQUEST_TIMEOUT_MS));
	if (init.protocolVersion !== ACP_PROTOCOL_VERSION) throw new Error("Unsupported ACP discovery protocol version");
	const capabilities = record(init.agentCapabilities);
	if (capabilities.loadSession !== true) return [];
	const namespace = acpSessionNamespace(tool);
	if (!isRecord(record(capabilities.sessionCapabilities).list)) {
		if (namespace !== "codebuddy") return [];
		const headers = await listCodeBuddySessionHeaders(join(homedir(), ".codebuddy", "projects"), projectPath, (cwd) => isAcpCwdInsideProject(projectPath, cwd), signal);
		return headers.map((header) => ({ ...header, namespace, toolId: tool.id }));
	}
	const sessions = new Map<string, DiscoveredAcpSession>();
	const cursors = new Set<string>();
	let cursor: string | undefined;
	// ACP's cwd filter is exact. Enumerate metadata to also find sessions from subdirectories.
	for (let page = 0; page < MAX_PAGES; page += 1) {
		const result = record(await conn.request("session/list", cursor ? { cursor } : {}, REQUEST_TIMEOUT_MS));
		if (!Array.isArray(result.sessions) || result.sessions.length > MAX_PAGE_SESSIONS) throw new Error("Invalid ACP session/list page");
		for (const raw of result.sessions) {
			const { sessionId, cwd, title, createdAt, updatedAt } = record(raw);
			if (typeof sessionId !== "string" || !sessionId.trim() || sessionId.length > 1024 || typeof cwd !== "string" || cwd.length > 32_768 || !isAcpCwdInsideProject(projectPath, cwd)) continue;
			if (sessions.has(sessionId)) continue;
			sessions.set(sessionId, { namespace, toolId: tool.id, sessionId, cwd, title: typeof title === "string" ? title.trim().slice(0, 500) : undefined, createdAt: timestamp(createdAt), updatedAt: timestamp(updatedAt) });
		}
		if (result.nextCursor === undefined || result.nextCursor === null) return [...sessions.values()];
		if (typeof result.nextCursor !== "string" || !result.nextCursor || result.nextCursor.length > 8192 || cursors.has(result.nextCursor)) throw new Error("ACP session/list returned an invalid or repeated cursor");
		cursors.add(result.nextCursor);
		cursor = result.nextCursor;
	}
	throw new Error(`ACP session discovery exceeded the ${MAX_PAGES}-page limit; scan incomplete`);
}

/** One short-lived listing process at a time across projects, independent of chat runtimes. */
export class AcpSessionDiscovery {
	private queue: Promise<unknown> = Promise.resolve();
	private cancelActiveScan?: (reason: Error) => void;
	private stopped = false;

	constructor(private readonly deps: AcpProcessHostDeps) {}

	discover(projectPath: string, config: DiscoveryConfig, onBatch: AcpDiscoveryBatchHandler): Promise<void> {
		const task = this.queue.then(async () => {
			const tools = config.getTools();
			const namespaces = new Map(tools.map((tool) => [tool.id, acpSessionNamespace(tool)]));
			const enabled = (toolId: string) => !this.stopped && config.isEnabled() && config.getTools().some((tool) => tool.id === toolId && tool.enabled);
			for (const tool of selectAcpDiscoveryTools(tools)) {
				if (!enabled(tool.id)) continue;
				// Publish durable native identities before CLI listing: old adapters may lack
				// session/list, and a failed handshake must not hide existing or newly written threads.
				if (acpSessionNamespace(tool) === "codex" && !process.env.CODEX_HOME) {
					const abort = new AbortController();
					this.cancelActiveScan = (reason) => abort.abort(reason);
					const timer = setTimeout(() => abort.abort(new Error("Native Codex metadata discovery timed out")), TOOL_TIMEOUT_MS);
					try {
						const headers = await listCodexSessionHeaders(join(homedir(), ".codex", "sessions"), (cwd) => isAcpCwdInsideProject(projectPath, cwd), abort.signal);
						abort.signal.throwIfAborted();
						if (headers.length && enabled(tool.id))
							await onBatch(
								headers.map((header) => ({ ...header, namespace: "codex", toolId: tool.id })),
								namespaces,
							);
					} catch {
						if (!this.stopped) this.deps.logger?.warn("acp", "Native Codex metadata discovery failed; continuing CLI listing", { toolId: tool.id });
					} finally {
						clearTimeout(timer);
						this.cancelActiveScan = undefined;
					}
				}
				if (!enabled(tool.id)) continue;
				let found: DiscoveredAcpSession[];
				try {
					found = await this.scanTool(tool, projectPath, config.getProxySettings?.());
				} catch {
					// Never use incomplete pages from one tool, or block the others on its failure.
					if (!this.stopped) this.deps.logger?.warn("acp", "Session discovery failed for configured tool; existing catalog retained", { toolId: tool.id });
					continue;
				}
				if (found.length && enabled(tool.id)) await onBatch(found, namespaces);
			}
		});
		this.queue = task.catch(() => undefined);
		return task;
	}

	private async scanTool(tool: AcpToolConfig, cwd: string, proxy: AcpProcessHostDeps["proxy"]): Promise<DiscoveredAcpSession[]> {
		const { conn, proc, spawnFailure } = spawnAcpProcess(tool, cwd, { ...this.deps, proxy, discoveryOnly: true });
		const abort = new AbortController();
		const cancel = (reason: Error) => {
			abort.abort(reason);
			conn.close(reason);
		};
		this.cancelActiveScan = cancel;
		const timer = setTimeout(() => cancel(new Error("ACP session discovery timed out")), TOOL_TIMEOUT_MS);
		try {
			const sessions = await Promise.race([listAcpSessionMetadata(conn, tool, cwd, abort.signal), spawnFailure]);
			abort.signal.throwIfAborted();
			return sessions;
		} finally {
			clearTimeout(timer);
			abort.abort();
			conn.close();
			try {
				await shutdownAcpProcess(proc);
			} finally {
				this.cancelActiveScan = undefined;
			}
		}
	}

	async stop(): Promise<void> {
		this.stopped = true;
		this.cancelActiveScan?.(new Error("ACP session discovery stopped"));
		await this.queue;
	}
}
