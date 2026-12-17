import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import type { AcpToolConfig } from "../../shared/types/acp";
import type { AcpSessionConnection } from "./AcpConnection";
import { spawnAcpProcess, shutdownAcpProcess, type AcpProcessHostDeps } from "./AcpProcessHost";
import { ACP_PROTOCOL_VERSION } from "./acpProtocol";
import { listCodeBuddySessionHeaders } from "./codeBuddySessionDiscovery";
import { listCodexSessionHeaders } from "./codexSessionDiscovery";
import { acpSessionNamespace, acpSessionNamespaces } from "./acpSessionNamespace";

export { acpSessionNamespace };

export type DiscoveredAcpSession = {
	namespace: string;
	toolId: string;
	sessionId: string;
	cwd: string;
	title?: string;
	createdAt?: number;
	updatedAt?: number;
};

export type AcpProjectScanResult = {
	sessions: DiscoveredAcpSession[];
	tools: AcpToolConfig[];
	errors: Array<{ toolId: string; toolName: string; message: string }>;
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
			const namespaces = acpSessionNamespaces(tools);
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

	/** 按需单次只读扫描（导入弹窗使用）：不写 catalog，不与其他项目长队列互斥，返回分工具结果与错误。 */
	async scanProject(projectPath: string, config: DiscoveryConfig, options: { toolId?: string; signal?: AbortSignal } = {}): Promise<AcpProjectScanResult> {
		if (this.stopped || !config.isEnabled()) return { sessions: [], tools: [], errors: [] };
		const selected = selectAcpDiscoveryTools(config.getTools());
		const targetTools = options.toolId ? selected.filter((tool) => tool.id === options.toolId) : selected;
		const byKey = new Map<string, DiscoveredAcpSession>();
		const errors: AcpProjectScanResult["errors"] = [];
		const mergeSession = (session: DiscoveredAcpSession) => {
			const key = JSON.stringify([session.namespace, session.sessionId]);
			const prev = byKey.get(key);
			if (!prev) {
				byKey.set(key, session);
				return;
			}
			byKey.set(key, {
				...prev,
				title: session.title || prev.title,
				createdAt: prev.createdAt ?? session.createdAt,
				updatedAt: Math.max(prev.updatedAt ?? 0, session.updatedAt ?? 0) || undefined,
			});
		};
		for (const tool of targetTools) {
			if (this.stopped || options.signal?.aborted) break;
			let diskCount = 0;
			if (acpSessionNamespace(tool) === "codex" && !process.env.CODEX_HOME) {
				const abort = new AbortController();
				const onOuterAbort = () => abort.abort(options.signal?.reason);
				options.signal?.addEventListener("abort", onOuterAbort, { once: true });
				const timer = setTimeout(() => abort.abort(new Error("Native Codex metadata discovery timed out")), TOOL_TIMEOUT_MS);
				try {
					const headers = await listCodexSessionHeaders(join(homedir(), ".codex", "sessions"), (cwd) => isAcpCwdInsideProject(projectPath, cwd), abort.signal);
					for (const header of headers) {
						mergeSession({ ...header, namespace: "codex", toolId: tool.id });
						diskCount += 1;
					}
				} catch {
					// 磁盘元数据失败继续尝试 CLI session/list
				} finally {
					clearTimeout(timer);
					options.signal?.removeEventListener("abort", onOuterAbort);
				}
			}
			if (this.stopped || options.signal?.aborted) break;
			try {
				const found = await this.scanTool(tool, projectPath, config.getProxySettings?.(), options.signal);
				for (const session of found) mergeSession(session);
			} catch (error) {
				if (options.signal?.aborted || this.stopped) break;
				// Codex 磁盘头已成功扫出时，CLI 枚举失败不掩盖已有结果；否则回报工具级错误。
				if (diskCount === 0) {
					errors.push({ toolId: tool.id, toolName: tool.name, message: error instanceof Error ? error.message : String(error) });
				}
			}
		}
		const sessions = [...byKey.values()].sort((left, right) => (right.updatedAt ?? right.createdAt ?? 0) - (left.updatedAt ?? left.createdAt ?? 0));
		return { sessions, tools: selected, errors };
	}

	private async scanTool(tool: AcpToolConfig, cwd: string, proxy: AcpProcessHostDeps["proxy"], outerSignal?: AbortSignal): Promise<DiscoveredAcpSession[]> {
		const { conn, proc, spawnFailure } = spawnAcpProcess(tool, cwd, { ...this.deps, proxy, discoveryOnly: true });
		const abort = new AbortController();
		const cancel = (reason: Error) => {
			abort.abort(reason);
			conn.close(reason);
		};
		const onOuterAbort = () => cancel(outerSignal?.reason instanceof Error ? outerSignal.reason : new Error("ACP session scan cancelled"));
		outerSignal?.addEventListener("abort", onOuterAbort, { once: true });
		const prevCancel = this.cancelActiveScan;
		if (!outerSignal) this.cancelActiveScan = cancel;
		const timer = setTimeout(() => cancel(new Error("ACP session discovery timed out")), TOOL_TIMEOUT_MS);
		try {
			const sessions = await Promise.race([listAcpSessionMetadata(conn, tool, cwd, abort.signal), spawnFailure]);
			abort.signal.throwIfAborted();
			return sessions;
		} finally {
			clearTimeout(timer);
			outerSignal?.removeEventListener("abort", onOuterAbort);
			abort.abort();
			conn.close();
			try {
				await shutdownAcpProcess(proc);
			} finally {
				if (!outerSignal && this.cancelActiveScan === cancel) this.cancelActiveScan = prevCancel;
			}
		}
	}

	async stop(): Promise<void> {
		this.stopped = true;
		this.cancelActiveScan?.(new Error("ACP session discovery stopped"));
		await this.queue;
	}
}
