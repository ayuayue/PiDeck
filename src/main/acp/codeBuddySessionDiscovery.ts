import { opendir } from "node:fs/promises";
import { basename, join } from "node:path";
import { getFamilyProjectDir } from "../sessions/codebuddyFamilySessionSource";
import { readSessionSourceHead } from "../sessions/sessionSourceHead";
import { readLocalFileSuffix } from "../sessions/scanner/sessionSummaryRead";
import type { DiscoveredAcpSession } from "./AcpSessionDiscovery";

const HEAD_BYTES = 64 * 1024;
const HEAD_LINES = 16;
const MAX_DIRECTORY_ENTRIES = 4096;

type CodeBuddyHeader = Pick<DiscoveredAcpSession, "sessionId" | "cwd" | "title" | "createdAt" | "updatedAt">;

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

/** 只接受显式标题元数据；半行、其他会话与消息正文均不作为标题。 */
function latestMetadataTitle(text: string, sessionId: string): string | undefined {
	let title: string | undefined;
	for (const line of text.split(/\r?\n/)) {
		const entry = parseEnvelope(line);
		if (entry.type !== "ai-title" || (entry.sessionId !== undefined && entry.sessionId !== sessionId) || entry.isSidechain === true || typeof entry.aiTitle !== "string") continue;
		const candidate = entry.aiTitle.replace(/\s+/g, " ").trim().slice(0, 500);
		if (candidate) title = candidate;
	}
	return title;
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
	// The CLI's directory slugs are canonical even when cwd metadata uses Windows verbatim paths.
	const projectDirectory = (cwd: string) =>
		getFamilyProjectDir(
			root,
			cwd
				.replace(/\\/g, "/")
				.replace(/^\/\/\?\/UNC\//i, "//")
				.replace(/^\/\/\?\/(?=[a-z]:\/)/i, ""),
		);
	const slug = normalize(basename(projectDirectory(projectPath)));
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
			// 身份只取有界前缀；标题另查头尾元数据，不读取/投影消息正文。
			const filePath = join(directory, file.name);
			const { head, size, mtimeMs, truncated } = await readSessionSourceHead(filePath, HEAD_BYTES);
			const [first, ...lines] = head.split(/\r?\n/, HEAD_LINES);
			const meta = parseEnvelope(first);
			if (meta.type !== "session-meta" || meta.sessionId !== sessionId) continue;
			for (const line of lines) {
				const { sessionId: id, cwd, isSidechain } = parseEnvelope(line);
				if (id !== sessionId || isSidechain === true || typeof cwd !== "string" || !acceptsCwd(cwd) || normalize(projectDirectory(cwd)) !== normalize(directory)) continue;
				const createdAt = typeof meta.timestamp === "string" ? Date.parse(meta.timestamp) : meta.timestamp;
				// 新标题可追加在尾部：复用同一 size 快照的 64KiB 尾窗，绝不为找名全量扫历史。
				const tail = truncated ? await readLocalFileSuffix(filePath, HEAD_BYTES, size) : "";
				const title = latestMetadataTitle(tail, sessionId) ?? latestMetadataTitle(head, sessionId);
				sessions.set(sessionId, { sessionId, cwd, ...(title ? { title } : {}), createdAt: typeof createdAt === "number" && Number.isFinite(createdAt) && createdAt >= 0 ? createdAt : undefined, updatedAt: mtimeMs });
				break;
			}
		}
	}
	return [...sessions.values()];
}
