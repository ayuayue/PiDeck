import { mkdtempSync } from "./helpers/tempDir.mjs";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import * as realFs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readFileSync } from "node:fs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { sessionIpcSource } from "./helpers/sessionIpcSources.mjs";
import { preloadSource } from "./helpers/preloadSources.mjs";

/**
 * 导轨目录数据面（计划 §6 S4）：活动索引派生用户检查点 + 按需标题。
 * 判定目标：messageIndex 是 activeMessageEntries 坐标、context_edit 移出的条目不出现、
 * 超预算保留首项与最近项并标记 truncated、标题只读一行且截 80 字。
 */

const { SessionHistoryReader } = loadTsCommonJs("src/main/pi/SessionHistoryReader.ts");

function entry(type, id, parentId, extra) {
	return JSON.stringify({ type, id, ...(parentId ? { parentId } : {}), timestamp: "2026-01-01T00:00:00.000Z", ...extra });
}

function userEntry(id, parentId, text) {
	return entry("message", id, parentId, { message: { role: "user", content: [{ type: "text", text }] } });
}

function assistantEntry(id, parentId) {
	return entry("message", id, parentId, { message: { role: "assistant", content: [{ type: "text", text: "ok" }] } });
}

function makeReader() {
	return new SessionHistoryReader({
		toHostPath: (sessionPath) => sessionPath,
		convertMessages: () => [],
		trimMessages: (raw) => raw,
		translate: (key) => String(key),
	});
}

function writeSession(lines) {
	const dir = mkdtempSync(join(tmpdir(), "pideck-outline-"));
	const file = join(dir, "session.jsonl");
	writeFileSync(file, `${lines.join("\n")}\n`, "utf8");
	return file;
}

test("目录只列用户检查点，messageIndex 是活动消息坐标", async () => {
	const file = writeSession([entry("session", "s1", undefined, { cwd: "/repo" }), userEntry("u1", "s1", "第一条提问"), assistantEntry("a1", "u1"), userEntry("u2", "a1", "第二条提问")]);
	const snapshot = await makeReader().readSessionOutline(file);
	assert.equal(snapshot.total, 2);
	assert.equal(snapshot.truncated, false);
	assert.equal(snapshot.entries.map((item) => item.entryId).join(","), "u1,u2");
	assert.equal(snapshot.entries[0].messageIndex, 0);
	assert.equal(snapshot.entries[1].messageIndex, 2, "u2 前面有一条 assistant，坐标必须是活动消息下标");
	assert.equal(snapshot.entries.map((item) => item.turnOrdinal).join(","), "0,1");
	// 索引预览随目录一起返回：导轨靠它显示真实提问，未加载时也不回读正文。
	assert.equal(snapshot.entries[0].preview, "第一条提问");
	assert.equal(snapshot.entries[1].preview, "第二条提问");
});

test("预览在建索引时带走：不读正文也有值，且压空白", async () => {
	const noisy = `  第一行

  第二行  `;
	const file = writeSession([entry("session", "s1", undefined, { cwd: "/repo" }), userEntry("u1", "s1", noisy)]);
	// 只取目录（不调用 readSessionFactLines）：证明预览来自索引而不是回读正文。
	const snapshot = await makeReader().readSessionOutline(file);
	assert.equal(snapshot.entries[0].preview, "第一行 第二行");
});

test("超长用户消息的预览按导轨口径截断（不整段回传）", async () => {
	const file = writeSession([entry("session", "s1", undefined, { cwd: "/repo" }), userEntry("u1", "s1", `开头${"长".repeat(500)}`)]);
	const preview = (await makeReader().readSessionOutline(file)).entries[0].preview;
	assert.ok(preview);
	assert.equal(preview.length, 81, "目录返回时按导轨卡片口径截 80 字 + 省略号");
	assert.match(preview, /…$/);
	assert.match(preview, /^开头/);
});
test("按需检索读完整用户正文，且不受目录预览条数限制", async () => {
	const full = "起始\n" + "铺垫".repeat(200) + "\n末尾 901277";
	const file = writeSession([entry("session", "s1", undefined, { cwd: "/repo" }), userEntry("a", "s1", "首条"), userEntry("b", "a", full), userEntry("c", "b", "末条")]);
	const reader = makeReader();
	assert.equal(
		(await reader.readSessionOutline(file, 2)).entries.some((item) => item.entryId === "b"),
		false,
	);
	const result = await reader.readSessionOutline(file, 2, true);
	assert.equal(result.entries.map((item) => item.entryId).join(","), "a,b,c");
	assert.equal(result.entries[1].searchText, full);
});
test("开头的注入引用块被剥掉：导轨标题是用户自己打的字", async () => {
	const withRef = '<quoted_context label="模型：打开远端项目" message_id="db59">\n引用正文一大段\n</quoted_context>\n真正的问题在这里';
	const file = writeSession([entry("session", "s1", undefined, { cwd: "/repo" }), userEntry("u1", "s1", withRef)]);
	const preview = (await makeReader().readSessionOutline(file)).entries[0].preview;
	assert.equal(preview, "真正的问题在这里");
});

test("未闭合的引用块不产预览（宁缺勿脏）", async () => {
	const broken = '<quoted_context label="x" message_id="y">\n未闭合';
	const file = writeSession([entry("session", "s1", undefined, { cwd: "/repo" }), userEntry("u1", "s1", broken)]);
	const preview = (await makeReader().readSessionOutline(file)).entries[0].preview;
	assert.equal(preview, undefined);
});

test("context_edit 改写过的用户消息以改写文本为准", async () => {
	const file = writeSession([entry("session", "s1", undefined, { cwd: "/repo" }), userEntry("u1", "s1", "原始提问"), entry("context_edit", "e1", "u1", { targetId: "u1", replacement: { content: [{ type: "text", text: "改写后的提问" }] } })]);
	const snapshot = await makeReader().readSessionOutline(file);
	assert.equal(snapshot.entries[0].preview, "改写后的提问");
});

test("context_edit 移出的用户消息不进目录", async () => {
	const file = writeSession([entry("session", "s1", undefined, { cwd: "/repo" }), userEntry("u1", "s1", "会被删掉"), assistantEntry("a1", "u1"), userEntry("u2", "a1", "保留"), entry("context_edit", "e1", "u2", { targetId: "u1", replacement: null })]);
	const snapshot = await makeReader().readSessionOutline(file);
	assert.equal(snapshot.entries.map((item) => item.entryId).join(","), "u2");
	assert.equal(snapshot.entries[0].turnOrdinal, 0, "剔除后序号重新连续");
});

test("超预算保留首个与最近项，并标记 truncated", async () => {
	const lines = [entry("session", "s1", undefined, { cwd: "/repo" })];
	let parent = "s1";
	for (let index = 0; index < 12; index += 1) {
		lines.push(userEntry(`u${index}`, parent, `问题 ${index}`));
		parent = `u${index}`;
	}
	const file = writeSession(lines);
	const snapshot = await makeReader().readSessionOutline(file, 5);
	assert.equal(snapshot.total, 12);
	assert.equal(snapshot.truncated, true);
	assert.equal(snapshot.entries.length, 5);
	assert.equal(snapshot.entries[0].entryId, "u0", "首个检查点必须保留");
	assert.equal(snapshot.entries[4].entryId, "u11", "最近检查点必须保留");
});

test("未传上限时目录仍截断到 10000，不返回无限条目", async () => {
	const lines = [entry("session", "s1", undefined, { cwd: "/repo" })];
	let parent = "s1";
	for (let index = 0; index < 10_001; index += 1) {
		lines.push(userEntry(`u${index}`, parent, `q${index}`));
		parent = `u${index}`;
	}
	const file = writeSession(lines);
	const snapshot = await makeReader().readSessionOutline(file);
	assert.equal(snapshot.total, 10_001);
	assert.equal(snapshot.truncated, true);
	assert.equal(snapshot.entries.length, 10_000);
	assert.equal(snapshot.entries[0].entryId, "u0");
	assert.equal(snapshot.entries.at(-1).entryId, "u10000");
});

test("搜索跳过超限用户行，且不把该行读进内存", async () => {
	const outlineText = loadTsCommonJs("src/main/pi/sessionReader/sessionOutlineText.ts");
	const reads = [];
	const historyReader = loadTsCommonJs("src/main/pi/SessionHistoryReader.ts", {
		stubs: {
			"node:fs/promises": {
				...realFs,
				readFile: async () => {
					throw new Error("SessionHistoryReader must not read a whole session file into memory");
				},
				open: async (...args) => {
					const handle = await realFs.open(...args);
					const read = handle.read.bind(handle);
					handle.read = async (buffer, offset, length, position) => {
						reads.push(length);
						return read(buffer, offset, length, position);
					};
					return handle;
				},
			},
		},
	});
	const reader = new historyReader.SessionHistoryReader({
		toHostPath: (sessionPath) => sessionPath,
		convertMessages: () => [],
		trimMessages: (raw) => raw,
		translate: (key) => String(key),
	});
	const huge = "H".repeat(outlineText.OUTLINE_SEARCH_MAX_LINE_BYTES + 64);
	const file = writeSession([entry("session", "s1", undefined, { cwd: "/repo" }), userEntry("big", "s1", huge), userEntry("small", "big", "找得到的短句")]);
	const snapshot = await reader.readSessionOutline(file, undefined, true);
	assert.equal(snapshot.entries.map((item) => item.entryId).join(","), "big,small");
	assert.equal(snapshot.entries[0].searchText, undefined);
	assert.equal(snapshot.entries[1].searchText, "找得到的短句");
	assert.ok(
		reads.every((length) => length <= outlineText.OUTLINE_SEARCH_MAX_LINE_BYTES),
		`search read ${Math.max(...reads, 0)} bytes`,
	);
});

test("搜索文本预算用尽后不再读取后续用户行", async () => {
	const { hydrateOutlineText, OUTLINE_SEARCH_MAX_LINE_BYTES, OUTLINE_SEARCH_MAX_TEXT_BYTES } = loadTsCommonJs("src/main/pi/sessionReader/sessionOutlineText.ts");
	const entry = { byteLength: OUTLINE_SEARCH_MAX_LINE_BYTES };
	const active = Array.from({ length: 5 }, () => ({ ...entry }));
	const all = active.map((_, index) => ({ entryId: `u${index}`, messageIndex: index, turnOrdinal: index }));
	const seen = [];
	await hydrateOutlineText(all, active, new Map(), async (batch) => {
		seen.push(...batch);
		return batch.map((item) => JSON.stringify({ id: all[active.indexOf(item)].entryId, message: { role: "user", content: "x" } }));
	});
	assert.equal(seen.length, OUTLINE_SEARCH_MAX_TEXT_BYTES / OUTLINE_SEARCH_MAX_LINE_BYTES);
	assert.equal(all.at(-1).searchText, undefined);
	assert.equal(all[0].searchText, "x");
});

test("通道、handler、preload 三处同步", () => {
	const ipc = readFileSync("src/shared/ipc.ts", "utf8");
	const handler = sessionIpcSource;
	const preload = preloadSource;
	assert.match(ipc, /sessionsCatalogReadOutline:\s*"sessions:catalog-read-outline"/);
	assert.match(handler, /ipcMain\.handle\(\s*ipcChannels\.sessionsCatalogReadOutline,/);
	assert.match(preload, /readOutline:\s*\(/);
});
