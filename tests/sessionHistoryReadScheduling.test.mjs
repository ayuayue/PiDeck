import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { mkdtempSync } from "./helpers/tempDir.mjs";

test("warm history reload yields to the event loop between batches of tool results", async () => {
	const path = join(mkdtempSync(join(tmpdir(), "pideck-reload-")), "session.jsonl");
	const rows = Array.from({ length: 48 }, (_, i) => ({
		id: `e${i}`,
		parentId: i ? `e${i - 1}` : null,
		type: "message",
		message: { role: i ? "toolResult" : "user", content: `${i}:${"x".repeat(65536)}` },
	}));
	await writeFile(path, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
	// 只观察暖索引后的正文解析；用真实事件循环轮次而非机器相关的毫秒阈值。
	let observe = false;
	let firstBatchEnded = false;
	let parsed = 0;
	const json = Object.create(JSON);
	json.parse = (line, ...args) => {
		const value = JSON.parse(line, ...args);
		if (observe && value?.type === "message") {
			if (++parsed === 1) setImmediate(() => (firstBatchEnded = true));
			if (parsed === rows.length) assert.ok(firstBatchEnded, "all history parsed without yielding");
		}
		return value;
	};
	const { SessionHistoryReader } = loadTsCommonJs("src/main/pi/SessionHistoryReader.ts", { globals: { JSON: json } });
	const reader = new SessionHistoryReader({ toHostPath: (p) => p, trimMessages: (messages) => messages });
	await reader.getActiveEntryCount(path);
	observe = true;
	const { data } = await reader.readRecentMessages(path, 1);
	assert.equal(parsed, rows.length);
	assert.deepEqual(
		Array.from(data.messages, (message) => message.content),
		rows.map((row) => row.message.content),
	);
});
