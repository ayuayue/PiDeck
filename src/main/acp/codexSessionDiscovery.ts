import { opendir } from "node:fs/promises";
import { join } from "node:path";
import { getCodexSessionThreadInfo } from "../../shared/codexSessionMeta";
import { readSessionSourceHead } from "../sessions/sessionSourceHead";
import type { DiscoveredAcpSession } from "./AcpSessionDiscovery";

const HEAD_BYTES = 256 * 1024;
const MAX_DIRECTORY_ENTRIES = 8192;
const MAX_DEPTH = 4;

type CodexHeader = Pick<DiscoveredAcpSession, "sessionId" | "cwd" | "createdAt" | "updatedAt">;

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Read only native identity metadata, never import or mutate a Codex transcript. */
export async function listCodexSessionHeaders(root: string, acceptsCwd: (cwd: string) => boolean, signal?: AbortSignal): Promise<CodexHeader[]> {
	const sessions = new Map<string, CodexHeader>();
	let entries = 0;
	const visit = async (directory: string, depth: number): Promise<void> => {
		let dir;
		try {
			dir = await opendir(directory);
		} catch (error) {
			if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return;
			throw error;
		}
		for await (const entry of dir) {
			signal?.throwIfAborted();
			if (++entries > MAX_DIRECTORY_ENTRIES) throw new Error("Codex session discovery exceeded the directory entry limit");
			const path = join(directory, entry.name);
			if (entry.isDirectory()) {
				if (depth < MAX_DEPTH && entry.name !== "rollouts" && entry.name !== "archived_sessions") await visit(path, depth + 1);
				continue;
			}
			if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
			// Modern session_meta can contain large instructions: a 4/8 KiB window truncates it.
			const source = await readSessionSourceHead(path, HEAD_BYTES).catch(() => undefined);
			if (!source) continue;
			let envelope: unknown;
			try {
				envelope = JSON.parse(source.head.split(/\r?\n/, 1)[0]);
			} catch {
				continue;
			}
			if (!isRecord(envelope) || envelope.type !== "session_meta" || !isRecord(envelope.payload)) continue;
			const meta = envelope.payload;
			if (typeof meta.id !== "string" || !meta.id.trim() || meta.id.length > 1024 || typeof meta.cwd !== "string" || meta.cwd.length > 32_768 || !acceptsCwd(meta.cwd)) continue;
			if (meta.ephemeral === true || getCodexSessionThreadInfo(meta).threadSource === "subagent") continue;
			const createdAt = typeof meta.timestamp === "string" ? Date.parse(meta.timestamp) : undefined;
			const header = { sessionId: meta.id, cwd: meta.cwd, createdAt: Number.isFinite(createdAt) ? createdAt : undefined, updatedAt: source.mtimeMs };
			const previous = sessions.get(meta.id);
			if (!previous || (previous.updatedAt ?? 0) < header.updatedAt) sessions.set(meta.id, header);
		}
	};
	await visit(root, 0);
	return [...sessions.values()];
}
