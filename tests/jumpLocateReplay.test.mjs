import assert from "node:assert/strict";
import { readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { mkdtemp } from "./helpers/tempDir.mjs";

const { createPiSessionShareReader } = loadTsCommonJs("src/main/pi/piSessionShareReader.ts");

function entryIdOf(message) {
	if (typeof message.meta?.entryId === "string") return message.meta.entryId;
	return message.id.split("-history-")[1];
}

async function createFixture(t, count, excludedPositions) {
	const dir = await mkdtemp(join(tmpdir(), "jump-locate-replay-"));
	t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
	const path = join(dir, "session.jsonl");
	const entries = [{ type: "session", version: 3, id: "header", parentId: null, cwd: dir }];
	const visible = [];
	const hidden = [];
	const excluded = new Set(excludedPositions);
	let parentId = "header";
	for (let position = 0; position < count; position += 1) {
		const id = `m${position}`;
		const text = `message ${position}`;
		const kind = position % 101;
		let message = { role: position % 2 === 0 ? "user" : "assistant", content: [{ type: "text", text }] };
		if (kind === 0) message = { role: "system", content: [{ type: "text", text }] };
		else if (kind === 1) message = { role: "user", content: [] };
		else if (kind === 2) message = { role: "assistant", content: [] };
		else if (kind === 3) message = { role: "assistant", content: [{ type: "toolCall", id: `call${position}`, name: "read", arguments: { path: "fixture.txt" } }] };
		entries.push({ type: "message", id, parentId, message });
		parentId = id;
		(kind >= 4 && !excluded.has(position) ? visible : hidden).push({ id, position, text });
	}
	for (const position of excludedPositions) {
		const id = `exclude${position}`;
		entries.push({ type: "context_edit", id, parentId, targetId: `m${position}`, replacement: null });
		parentId = id;
	}
	const original = entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
	await writeFile(path, original);
	return { path, original, visible, hidden };
}

test("万条会话回灌：可见 entryId 双向定位后一次取页必须包含目标", async (t) => {
	// 固定大样本覆盖跨页和不可显示条目，避免正在追加的本机会话改变锚点语义。
	const fixture = await createFixture(t, 12_000, [50, 6050]);
	const reader = createPiSessionShareReader((key) => key);
	assert.equal(await reader.getActiveEntryCount(fixture.path), 12_000);
	const sampleIndices = [0, 1, 198, 199, 200, 399, 400, 401, ...[0.25, 0.5, 0.75].map((ratio) => Math.floor(fixture.visible.length * ratio)), fixture.visible.length - 1];
	let indexVersion;
	for (const sampleIndex of sampleIndices) {
		const target = fixture.visible[sampleIndex];
		assert.equal(await reader.resolveEntryIdAtPosition(fixture.path, target.position), target.id);
		const resolved = await reader.resolveEntryPosition(fixture.path, target.id);
		assert.equal(resolved, target.position);
		// before 是排他游标；position + 1 才包含目标，不能退回第二次取页补救。
		const page = await reader.readSessionDisplayTurnPage(fixture.path, "_viewer", resolved + 1, 3);
		assert.equal(page.total, 12_000);
		const message = page.messages.find((entry) => entryIdOf(entry) === target.id);
		assert.ok(message, `一次取页必须包含 ${target.id}（position ${target.position}）`);
		assert.equal(message.text, target.text);
		if (indexVersion === undefined) indexVersion = page.indexVersion;
		assert.equal(page.indexVersion, indexVersion);
	}
	const target = fixture.visible[Math.floor(fixture.visible.length / 2)];
	const beforeTarget = await reader.readSessionDisplayTurnPage(fixture.path, "_viewer", target.position, 3);
	assert.ok(!beforeTarget.messages.some((message) => entryIdOf(message) === target.id), "排他游标必须排除目标，防止测试掩盖 off-by-one");
	assert.equal(await readFile(fixture.path, "utf8"), fixture.original);
});

test("非显示条目仍有文件位置，但不作为可见跳转目标或挤占后续消息的 entryId", async (t) => {
	const fixture = await createFixture(t, 64, [6]);
	const reader = createPiSessionShareReader((key) => key);
	const page = await reader.readSessionDisplayTurnPage(fixture.path, "_viewer", undefined, 200);
	assert.deepEqual(
		Array.from(page.messages, entryIdOf),
		fixture.visible.map((entry) => entry.id),
	);
	for (const target of fixture.hidden) {
		assert.equal(await reader.resolveEntryPosition(fixture.path, target.id), target.position);
		assert.equal(await reader.resolveEntryIdAtPosition(fixture.path, target.position), target.id);
		const locatedPage = await reader.readSessionDisplayTurnPage(fixture.path, "_viewer", target.position + 1, 3);
		assert.ok(!locatedPage.messages.some((message) => entryIdOf(message) === target.id));
	}
	assert.equal(await reader.resolveEntryPosition(fixture.path, "missing-entry"), undefined);
	assert.equal(await reader.resolveEntryIdAtPosition(fixture.path, 64), undefined);
	assert.equal(await readFile(fixture.path, "utf8"), fixture.original);
});
