import { opendir } from "node:fs/promises";
import { basename, join } from "node:path";
import { getFamilyProjectDir } from "../sessions/codebuddyFamilySessionSource";
import { readSessionSourceHead } from "../sessions/sessionSourceHead";
import type { DiscoveredAcpSession } from "./AcpSessionDiscovery";

const HEAD_BYTES = 64 * 1024;
const HEAD_LINES = 16;
const MAX_DIRECTORY_ENTRIES = 4096;

type CodeBuddyHeader = Pick<DiscoveredAcpSession, "sessionId" | "cwd" | "createdAt" | "updatedAt">;

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseEnvelope(line: string): Record<string, unknown> {
	try {
		const value: unknown = JSON.parse(line);
		return isRecord(value) ? value : {};
	} catch {
		return {};
	}
}

async function openDirectory(path: string) {
	try {
		return await opendir(path);
	} catch (error) {
		if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return undefined;
		throw error;
	}
}

/** Older CodeBuddy ACP tools can load but cannot enumerate their default local store. */
export async function listCodeBuddySessionHeaders(root: string, projectPath: string, acceptsCwd: (cwd: string) => boolean, signal?: AbortSignal): Promise<CodeBuddyHeader[]> {
	const normalize = (value: string) => (process.platform === "win32" ? value.toLowerCase() : value);
	const slug = normalize(basename(getFamilyProjectDir(root, projectPath)));
	const projects = await openDirectory(root);
	if (!projects) return [];
	const sessions = new Map<string, CodeBuddyHeader>();
	let entries = 0;
	const checkBudget = () => {
		signal?.throwIfAborted();
		if (++entries > MAX_DIRECTORY_ENTRIES) throw new Error("CodeBuddy session discovery exceeded the directory entry limit");
	};
	for await (const project of projects) {
		checkBudget();
		const name = normalize(project.name);
		// Directory slugs are lossy; they narrow the scan but do not prove the cwd.
		if (!project.isDirectory() || (name !== slug && !name.startsWith(`${slug}-`))) continue;
		const directory = join(root, project.name);
		const files = await openDirectory(directory);
		if (!files) continue;
		for await (const file of files) {
			checkBudget();
			if (!file.isFile() || !file.name.endsWith(".jsonl")) continue;
			const sessionId = file.name.slice(0, -".jsonl".length);
			if (!sessionId || sessions.has(sessionId)) continue;
			// The first record names the session; cwd is in the following record envelopes.
			// Only extract IDs/cwd/times from a bounded prefix, never use message contents.
			const { head, mtimeMs } = await readSessionSourceHead(join(directory, file.name), HEAD_BYTES);
			const [first, ...lines] = head.split(/\r?\n/, HEAD_LINES);
			const meta = parseEnvelope(first);
			if (meta.type !== "session-meta" || meta.sessionId !== sessionId) continue;
			for (const line of lines) {
				const { sessionId: id, cwd, isSidechain } = parseEnvelope(line);
				if (id !== sessionId || isSidechain === true || typeof cwd !== "string" || !acceptsCwd(cwd) || normalize(getFamilyProjectDir(root, cwd)) !== normalize(directory)) continue;
				const createdAt = typeof meta.timestamp === "string" ? Date.parse(meta.timestamp) : meta.timestamp;
				sessions.set(sessionId, { sessionId, cwd, createdAt: typeof createdAt === "number" && Number.isFinite(createdAt) && createdAt >= 0 ? createdAt : undefined, updatedAt: mtimeMs });
				break;
			}
		}
	}
	return [...sessions.values()];
}
