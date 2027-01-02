import { closeSync, fstatSync, openSync, readSync } from "node:fs";

const MAX_APPENDED_BYTES = 512 * 1024;

type Block = { type?: string; id?: string; text?: string };
type Entry = { type?: string; id?: string; parentId?: string; message?: { role?: string; toolCallId?: string; content?: Block[]; stopReason?: string } };
export type ReplayToolMarker = { callId: string; resultEntryId: string };

export function readRealHistoryReplayAppend(file: string, from: number): string {
	if (!Number.isSafeInteger(from) || from < 1) throw new Error("Invalid replay start offset");
	const fd = openSync(file, "r");
	try {
		const size = fstatSync(fd).size;
		if (size < from || size - from > MAX_APPENDED_BYTES) throw new Error("Replay append is truncated or over budget");
		const lastBefore = Buffer.alloc(1);
		if (readSync(fd, lastBefore, 0, 1, from - 1) !== 1 || lastBefore[0] !== 10) throw new Error("Replay offset is not a JSONL boundary");
		const bytes = Buffer.allocUnsafe(size - from);
		let read = 0;
		while (read < bytes.length) {
			const got = readSync(fd, bytes, read, bytes.length - read, from + read);
			if (!got) throw new Error("Replay append changed while reading");
			read += got;
		}
		const complete = bytes.lastIndexOf(10);
		return complete < 0 ? "" : new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, complete + 1));
	} finally {
		closeSync(fd);
	}
}

/** Independent of timeline projection: the scripted tool tick must persist both the call and exact result. */
export function inspectRealHistoryReplayAppend(jsonl: string, expectedCalls: readonly string[]) {
	if (Buffer.byteLength(jsonl) > MAX_APPENDED_BYTES || (jsonl && !jsonl.endsWith("\n"))) throw new Error("Append oracle requires complete bounded JSONL records");
	const expected = new Set(expectedCalls);
	if (!expected.size || expected.size !== expectedCalls.length) throw new Error("Expected tool calls must be unique and nonempty");
	const seenRows = new Set<string>();
	const calls = new Map<string, string>();
	const results: ReplayToolMarker[] = [];
	let prior: string | undefined;
	for (const line of jsonl.split("\n")) {
		if (!line) continue;
		const entry: Entry = JSON.parse(line);
		if (entry?.type !== "message" || typeof entry.id !== "string" || !entry.id || seenRows.has(entry.id) || (prior !== undefined && entry.parentId !== prior)) throw new Error("Appended replay entries are duplicated or out of chain order");
		prior = entry.id;
		seenRows.add(entry.id);
		const { message } = entry;
		if (message?.role === "assistant" && Array.isArray(message.content)) {
			for (const block of message.content) {
				if (block?.type !== "toolCall" || !block.id || !expected.has(block.id)) continue;
				if (calls.has(block.id)) throw new Error("Repeated expected tool call");
				calls.set(block.id, entry.id);
			}
		}
		const id = message?.toolCallId;
		if (message?.role !== "toolResult" || !id || !expected.has(id)) continue;
		if (id !== expectedCalls[results.length] || !calls.has(id) || entry.parentId !== calls.get(id)) throw new Error("Unexpected or detached tool result");
		if (!Array.isArray(message.content) || !message.content.some((block) => block?.type === "text" && block.text === id)) throw new Error("Tool result payload missing");
		results.push({ callId: id, resultEntryId: entry.id });
	}
	return { resultMarkers: results, missingCalls: expectedCalls.slice(results.length) };
}

export function requireRealHistoryReplayResults(jsonl: string, expectedCalls: readonly string[]): ReplayToolMarker[] {
	const { resultMarkers, missingCalls } = inspectRealHistoryReplayAppend(jsonl, expectedCalls);
	if (missingCalls.length) throw new Error("Missing required tool result: " + missingCalls[0]);
	return resultMarkers;
}

export function requireRealHistoryReplayTurn(jsonl: string, prompt: string, expectedCalls: readonly string[]) {
	const results = requireRealHistoryReplayResults(jsonl, expectedCalls);
	const entries: Entry[] = jsonl
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line));
	const question = entries[0]!;
	const answer = entries.at(-1)!;
	const questionText = question.message?.content?.find((block) => block?.type === "text")?.text;
	const answerText = answer.message?.content?.find((block) => block?.type === "text")?.text;
	if (question.message?.role !== "user" || questionText !== prompt) throw new Error("Required replay question must precede the tools");
	if (answer.message?.role !== "assistant" || typeof answerText !== "string" || !answerText.trim()) throw new Error("Required replay answer must follow the tools");
	// This script writes one call entry and one result entry per tick; extra
	// prompt/answer records or tools must not be hidden by matching a subset.
	if (entries.length !== 2 * expectedCalls.length + 2 || results.some((result, i) => entries[2 * i + 2]?.id !== result.resultEntryId || entries[2 * i + 1]?.message?.role !== "assistant")) {
		throw new Error("Replay turn contains missing, extra or misplaced records");
	}
	return { question: { id: question.id!, text: prompt }, answer: { id: answer.id!, text: answerText }, results };
}
