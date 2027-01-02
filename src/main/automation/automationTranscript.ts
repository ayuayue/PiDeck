import { validPageCursor, validPageSize, validAutomationRunId } from "../sessions/sessionPageValidation";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, link, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { ChatMessage } from "../../shared/types";
import { automationMessageId, type AutomationSessionOwner } from "../../shared/automationSessionEntries";

function directory(root: string, sessionId: string) {
	return join(root, "automation-history", createHash("sha256").update(sessionId).digest("hex"));
}

/** One durable session. Immutable run segments are never submitted as model context. */
export async function saveAutomationTurn(root: string, sessionId: string, owner: AutomationSessionOwner, messages: readonly ChatMessage[]) {
	const dir = directory(root, sessionId);
	await mkdir(join(root, "automation-history"), { recursive: true });
	if ((await lstat(join(root, "automation-history"))).isSymbolicLink()) throw new Error("Invalid automation directory");
	await mkdir(dir, { recursive: true });
	await safeDirectory(root, sessionId);
	const part = join(dir, randomUUID() + ".tmp");
	const name = nameFor(owner);
	await writeFile(part, JSON.stringify({ owner, messages }), { flag: "wx", mode: 0o600 });
	try {
		// Atomic publish without replacing an earlier result for the same run.
		await link(part, join(dir, name));
	} finally {
		// Cleanup must neither undo a committed link nor mask a publication error.
		await unlink(part).catch(() => process.emitWarning("Automation transcript temporary file cleanup failed"));
	}
}

type Segment = { owner: AutomationSessionOwner; messages: ChatMessage[] };
type StoredRun = AutomationSessionOwner & { sessionId: string };
const nameFor = (owner: AutomationSessionOwner) => String(owner.queuedAt).padStart(16, "0") + "-" + createHash("sha256").update(owner.id).digest("hex") + ".json";
const cache = new Map<string, { stamp: string; bytes: number; segment: Segment }>();
const cacheBudget = 32 * 1024 * 1024;
let cachedBytes = 0;
function evict(path: string) {
	const old = cache.get(path);
	if (old) {
		cache.delete(path);
		cachedBytes -= old.bytes;
	}
}
async function safeDirectory(root: string, sessionId: string) {
	const dir = directory(root, sessionId);
	for (const part of [join(root, "automation-history"), dir]) {
		const info = await lstat(part);
		if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Invalid automation history directory");
	}
	return dir;
}

const loading = new Map<string, { stamp: string; work: Promise<Segment> }>();
async function segmentInfo(path: string) {
	const info = await lstat(path, { bigint: true });
	if (!info.isFile() || info.isSymbolicLink()) throw new Error("Invalid automation history file");
	const stamp = [info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
	return { stamp, bytes: Number(info.size) };
}
async function segmentAt(path: string): Promise<Segment> {
	const { stamp, bytes } = await segmentInfo(path);
	const old = cache.get(path);
	if (old?.stamp === stamp) return old.segment;
	const pending = loading.get(path);
	if (pending?.stamp === stamp) return pending.work;
	evict(path);
	const work = readSegment(path, stamp, bytes);
	loading.set(path, { stamp, work });
	try {
		return await work;
	} finally {
		if (loading.get(path)?.work === work) loading.delete(path);
	}
}
async function readSegment(path: string, stamp: string, bytes: number): Promise<Segment> {
	const segment: Segment = JSON.parse(await readFile(path, "utf8"));
	if (!segment.owner || !Array.isArray(segment.messages) || basename(path) !== nameFor(segment.owner)) throw new Error("Invalid automation transcript");
	if ((await segmentInfo(path)).stamp !== stamp) throw new Error("Automation transcript changed during read");
	if (loading.get(path)?.stamp !== stamp) return segment;
	evict(path);
	if (bytes <= cacheBudget) {
		while (cachedBytes + bytes > cacheBudget && cache.size) evict(cache.keys().next().value!);
		cache.set(path, { stamp, segment, bytes });
		cachedBytes += bytes;
	}
	return segment;
}
function matches(owner: AutomationSessionOwner, expected: AutomationSessionOwner) {
	return owner.id === expected.id && owner.taskId === expected.taskId && owner.projectId === expected.projectId && owner.queuedAt === expected.queuedAt;
}
export function runMessages(owner: AutomationSessionOwner, messages: readonly ChatMessage[], offset = 0) {
	return messages.map((message, i) => {
		const id = automationMessageId(owner.id, offset + i);
		return { ...message, id, meta: { ...message.meta, entryId: id, automationRunId: owner.id } };
	});
}

// Direct lookup avoids scanning other transcripts. Only materialize the requested slice.
export async function readRunSlice(root: string, sessionId: string, run: AutomationSessionOwner, before?: number, size?: number, live?: () => readonly ChatMessage[] | undefined) {
	let rows: readonly ChatMessage[];
	try {
		const dir = await safeDirectory(root, sessionId);
		const segment = await segmentAt(join(dir, nameFor(run)));
		if (!matches(segment.owner, run)) throw new Error("Automation transcript ownership mismatch");
		rows = segment.messages;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
		rows = live?.() ?? [];
	}
	const end = Math.min(before ?? rows.length, rows.length);
	const start = Math.max(0, end - Math.min(128, Math.max(1, size ?? 64)));
	return { messages: runMessages(run, rows.slice(start, end), start), total: rows.length, nextBefore: start || null };
}

export async function readAutomationTurns(root: string, sessionId: string, runId?: string, allowed?: readonly AutomationSessionOwner[]): Promise<ChatMessage[]> {
	const expected = allowed?.filter((row) => !runId || row.id === runId);
	if (expected && !expected.length) return [];
	const result: ChatMessage[] = [];
	let dir: string, files: string[];
	const byFile = expected && new Map(expected.map((row) => [nameFor(row), row]));
	try {
		dir = await safeDirectory(root, sessionId);
		files = byFile ? [...byFile.keys()] : await readdir(dir);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw err;
	}
	const suffix = runId ? "-" + createHash("sha256").update(runId).digest("hex") + ".json" : ".json";
	for (const file of files.sort()) {
		if (!file.endsWith(suffix)) continue;
		let segment: Segment;
		try {
			segment = await segmentAt(join(dir, file));
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
			throw err;
		}
		const { owner, messages } = segment;
		if ((runId && owner.id !== runId) || (byFile && !matches(owner, byFile.get(file)!))) continue;
		for (const row of runMessages(owner, messages)) result.push(row);
	}
	return result;
}

// Called only after the run removal is durable. Never sweep unknown files.
export async function retireAutomationTurn(root: string, run: StoredRun) {
	try {
		const dir = await safeDirectory(root, run.sessionId);
		const path = join(dir, nameFor(run));
		const { owner } = await segmentAt(path);
		if (!matches(owner, run)) throw new Error("Automation owner mismatch");
		await unlink(path);
		evict(path);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
	}
}

export class AutomationTranscriptReader {
	constructor(
		private readonly rootDir: string,
		private readonly get: (id: string) => Pick<import("../sessions/SessionCatalog").SessionCatalogEntry, "id" | "projectId" | "automationRun"> | undefined,
		private readonly runs?: () => readonly import("../../shared/types").AutomationRun[],
		private readonly executionAddress?: (sessionId: string, runId: string) => string,
	) {}
	private matchingRuns(sessionId: string, runId?: string) {
		const entry = this.get(sessionId);
		const owner = entry?.automationRun;
		if (!entry || entry.id !== sessionId || !owner || owner.projectId !== entry.projectId) return [];
		return this.runs?.().filter((run) => run.sessionId === sessionId && run.projectId === entry.projectId && run.taskId === owner.taskId && (!runId || run.id === runId));
	}
	async readAutomationTurns(sessionId: string, runId?: string) {
		const allowed = this.matchingRuns(sessionId, runId);
		const rows = await readAutomationTurns(this.rootDir, sessionId, runId, allowed);
		if (!allowed) return rows;
		const retained = new Set(this.matchingRuns(sessionId, runId)?.map((run) => run.id));
		return rows.filter((row) => retained.has(String(row.meta?.automationRunId)));
	}

	async readAutomationRunPage(sessionId: string, runId: string, before: number | undefined, pageSize: number | undefined, runtime: Pick<import("../sessions/SessionRuntimeCoordinator").SessionRuntimeCoordinator, "getRuntimeMessages">): Promise<import("../../shared/types").SessionMessagePage> {
		// Do not distinguish a missing session from a run outside this session.
		const unavailable = { messages: [], total: 0, nextBefore: null, unavailable: "automation-unavailable" as const };
		if (!validAutomationRunId(runId) || !validPageCursor(before) || !validPageSize(pageSize)) throw new Error("INVALID_SESSION_PAGE_OPTIONS");
		const matches = this.matchingRuns(sessionId, runId);
		if (matches?.length !== 1) return unavailable;
		const [run] = matches;
		const page = await readRunSlice(this.rootDir, sessionId, run, before, pageSize, () => {
			if (run.status !== "running" || this.get(sessionId)?.automationRun?.id !== runId) return;
			const address = this.executionAddress?.(sessionId, runId) ?? sessionId;
			const live = runtime.getRuntimeMessages(address);
			if (live && live.target.sessionId === address && live.target.agentId === run.agentId && live.target.runtimeGeneration === run.runtimeGeneration) return live.value;
		});
		const retained = this.matchingRuns(sessionId, runId);
		if (retained?.length !== 1 || retained[0].queuedAt !== run.queuedAt || retained[0].taskId !== run.taskId || retained[0].projectId !== run.projectId) return unavailable;
		return page;
	}
}
