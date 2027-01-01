import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, link, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ChatMessage } from "../../shared/types";
import { automationMessageId, type AutomationSessionOwner } from "../../shared/automationSessionEntries";

function directory(root: string, sessionId: string) {
	return join(root, "automation-history", createHash("sha256").update(sessionId).digest("hex"));
}

/** One durable session. Immutable run segments are never submitted as model context. */
export async function saveAutomationTurn(root: string, sessionId: string, owner: AutomationSessionOwner, messages: readonly ChatMessage[]) {
	const dir = directory(root, sessionId);
	await mkdir(dir, { recursive: true });
	const part = join(dir, randomUUID() + ".tmp");
	const name = String(owner.queuedAt).padStart(16, "0") + "-" + createHash("sha256").update(owner.id).digest("hex") + ".json";
	await writeFile(part, JSON.stringify({ owner, messages }), { flag: "wx", mode: 0o600 });
	try {
		// Atomic publish without replacing an earlier result for the same run.
		await link(part, join(dir, name));
	} finally {
		await unlink(part);
	}
}

export async function readAutomationTurns(root: string, sessionId: string, runId?: string): Promise<ChatMessage[]> {
	const dir = directory(root, sessionId);
	let files: string[];
	try {
		files = await readdir(dir);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw err;
	}
	const result: ChatMessage[] = [];
	for (const file of files.sort()) {
		if (!file.endsWith(".json")) continue;
		if (runId && !file.endsWith("-" + createHash("sha256").update(runId).digest("hex") + ".json")) continue;
		const { owner, messages }: { owner: AutomationSessionOwner; messages: ChatMessage[] } = JSON.parse(await readFile(join(dir, file), "utf8"));
		if (runId && owner.id !== runId) continue;
		for (const [i, message] of messages.entries()) {
			const id = automationMessageId(owner.id, i);
			result.push({ ...message, id, meta: { ...message.meta, entryId: id, automationRunId: owner.id } });
		}
	}
	return result;
}
