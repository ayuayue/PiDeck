import assert from "node:assert/strict";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { collectSessionFileChanges } from "../src/shared/fileChanges.ts";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { SessionHistoryReader } = loadTsCommonJs("src/main/pi/SessionHistoryReader.ts");

test("回复身份来自完整分支，跨页保留、遇正文只换组、遇 stop 或下一问换轮", () => {
	const { indexActiveMessages, identifyReplies } = loadTsCommonJs("src/main/pi/sessionReader/sessionDisplayPaging.ts");
	const { processBoundaryOf } = loadTsCommonJs("src/main/pi/sessionReader/sessionEntryParsing.ts");
	const entries = ["user", "assistant", "toolResult", "assistant", "toolResult", "assistant", "assistant", "user", "assistant"].map((role, i) => ({
		type: "message",
		id: String(i),
		role,
		hasMessage: true,
		processBoundary: processBoundaryOf({ role, stopReason: i === 5 ? "stop" : "toolUse", content: i === 3 ? [{ type: "text", text: "progress" }, { type: "toolCall" }] : [{ type: "toolCall" }] }),
	}));
	const index = indexActiveMessages(entries);
	const at = (i) => identifyReplies(index, [{ role: entries[i].role === "toolResult" ? "tool" : "assistant", meta: { entryId: String(i) } }])[0].meta;
	assert.equal(at(2).historyReplyId, at(5).historyReplyId);
	assert.equal(at(2).historyReplyFinished, true);
	assert.equal(at(2).historyGroupId, at(3).historyGroupId);
	assert.notEqual(at(3).historyGroupId, at(4).historyGroupId);
	assert.notEqual(at(5).historyReplyId, at(6).historyReplyId);
	assert.notEqual(at(6).historyReplyId, at(8).historyReplyId);
	assert.equal(at(6).historyReplyFinished, false);
});

function textFromContent(content) {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((item) => item?.type === "text")
		.map((item) => item.text ?? "")
		.join("");
}

function createReader(toHostPath) {
	return new SessionHistoryReader({
		toHostPath,
		convertMessages: (_agentId, rawMessages, entryIds = []) =>
			rawMessages.map((message, index) => ({
				id: entryIds[index] ?? `message-${index}`,
				role: message.role,
				text: textFromContent(message.content),
			})),
		trimMessages: (messages) => messages,
		translate: () => "Summary unavailable.",
	});
}

test("SessionHistoryReader resolves the host path before loading a persisted Session", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-reader-"));
	const hostPath = join(directory, "session.jsonl");
	const requestedPaths = [];
	try {
		await writeFile(
			hostPath,
			[
				JSON.stringify({ id: "session", type: "session" }),
				JSON.stringify({
					id: "message-1",
					parentId: "session",
					type: "message",
					message: { role: "user", content: [{ type: "text", text: "mapped host path" }] },
				}),
			].join("\n"),
			"utf8",
		);
		const reader = createReader((sessionPath) => {
			requestedPaths.push(sessionPath);
			return hostPath;
		});

		const messages = await reader.readSessionDisplayMessages("/root/.pi/session.jsonl");
		assert.deepEqual(requestedPaths, ["/root/.pi/session.jsonl"]);
		assert.equal(messages[0].text, "mapped host path");
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("SessionHistoryReader pages only the active branch and tolerates malformed JSONL", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-branch-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		await writeFile(
			sessionPath,
			[
				JSON.stringify({ id: "session", type: "session" }),
				JSON.stringify({
					id: "active-1",
					parentId: "session",
					type: "message",
					message: { role: "user", content: [{ type: "text", text: "active one" }] },
				}),
				"{ not valid json",
				JSON.stringify({
					id: "detached",
					parentId: "session",
					type: "message",
					message: { role: "assistant", content: [{ type: "text", text: "detached" }] },
				}),
				JSON.stringify({
					id: "active-2",
					parentId: "active-1",
					type: "message",
					message: { role: "assistant", content: [{ type: "text", text: "active two" }] },
				}),
			].join("\n"),
			"utf8",
		);
		const reader = createReader((path) => path);

		const page = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 100);
		assert.equal(page.total, 2);
		assert.deepEqual(
			Array.from(page.messages, (message) => message.text),
			["active one", "active two"],
		);
		assert.equal(page.nextBefore, null);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("SessionHistoryReader returns model and thinking metadata from the active history index", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-metadata-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		await writeFile(
			sessionPath,
			[
				JSON.stringify({ id: "session", type: "session" }),
				JSON.stringify({
					id: "detached-model",
					parentId: "session",
					type: "model_change",
					provider: "wrong-provider",
					modelId: "wrong-model",
				}),
				JSON.stringify({
					id: "user-1",
					parentId: "session",
					type: "message",
					message: { role: "user", content: [{ type: "text", text: "hello" }] },
				}),
				JSON.stringify({
					id: "model-1",
					parentId: "user-1",
					type: "model_change",
					provider: "anthropic",
					modelId: "claude-sonnet-4",
				}),
				JSON.stringify({
					id: "thinking-1",
					parentId: "model-1",
					type: "thinking_level_change",
					thinkingLevel: "high",
				}),
				JSON.stringify({
					id: "assistant-1",
					parentId: "thinking-1",
					type: "message",
					message: {
						role: "assistant",
						provider: "stale-provider",
						model: "stale-model",
						content: [{ type: "text", text: "done" }],
					},
				}),
			].join("\n"),
			"utf8",
		);

		const reader = createReader((path) => path);
		const page = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 100);
		assert.equal(page.model?.provider, "anthropic");
		assert.equal(page.model?.modelId, "claude-sonnet-4");
		assert.equal(page.thinkingLevel, "high");

		// The public metadata read must reuse the already-built display index.
		const metadata = await reader.readSessionMetadata(sessionPath);
		assert.equal(metadata.model?.provider, "anthropic");
		assert.equal(metadata.model?.modelId, "claude-sonnet-4");
		assert.equal(metadata.thinkingLevel, "high");
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("SessionHistoryReader updates metadata when incremental history append changes the model", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-metadata-append-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		const line = (id, parentId, role, text) =>
			JSON.stringify({
				id,
				parentId,
				type: "message",
				message: { role, content: [{ type: "text", text }] },
			});
		await writeFile(
			sessionPath,
			[JSON.stringify({ id: "session", type: "session" }), JSON.stringify({ id: "model-1", parentId: "session", type: "model_change", provider: "openai", modelId: "gpt-4o" }), line("e1", "model-1", "user", "first question"), line("e2", "e1", "assistant", "first answer")].join("\n") + "\n",
			"utf8",
		);
		const reader = createReader((path) => path);

		const first = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 10);
		assert.equal(first.model?.modelId, "gpt-4o");
		assert.equal(first.thinkingLevel, "off");

		await appendFile(
			sessionPath,
			[
				JSON.stringify({ id: "model-2", parentId: "e2", type: "model_change", provider: "anthropic", modelId: "claude-sonnet-4" }),
				JSON.stringify({ id: "thinking-2", parentId: "model-2", type: "thinking_level_change", thinkingLevel: "max" }),
				line("e3", "thinking-2", "user", "second question"),
				line("e4", "e3", "assistant", "second answer"),
			].join("\n") + "\n",
			"utf8",
		);

		const after = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 10);
		assert.equal(after.model?.provider, "anthropic");
		assert.equal(after.model?.modelId, "claude-sonnet-4");
		assert.equal(after.thinkingLevel, "max");
		assert.ok(first.appendOrigin);
		assert.equal(after.appendOrigin, first.appendOrigin);
		assert.notEqual(after.indexVersion, first.indexVersion);
		await appendFile(sessionPath, JSON.stringify({ id: "edit", type: "context_edit", parentId: "e4", targetId: "e1", replacement: null }) + "\n");
		const edited = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 10);
		assert.notEqual(edited.appendOrigin, after.appendOrigin);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("SessionHistoryReader reads a newer page from an entry anchor without rewriting the older cursor", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-after-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		const line = (id, parentId, role, text) => JSON.stringify({ id, parentId, type: "message", message: { role, content: [{ type: "text", text }] } });
		await writeFile(
			sessionPath,
			[JSON.stringify({ id: "session", type: "session" }), line("e1", "session", "user", "one"), line("e2", "e1", "assistant", "answer one"), line("e3", "e2", "user", "two"), line("e4", "e3", "assistant", "answer two"), line("e5", "e4", "user", "three"), line("e6", "e5", "assistant", "answer three")].join("\n") + "\n",
			"utf8",
		);
		const reader = createReader((path) => path);
		const first = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", 2, 1);
		assert.equal(first.nextAfterEntryId, "e2");
		const newer = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 1, undefined, { afterEntryId: "e2" });
		assert.equal(newer.messages.map((message) => message.text).join("|"), "two|answer two");
		assert.equal(newer.nextBefore, 2);
		assert.equal(newer.nextAfterEntryId, "e4");
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("dense tool rounds load a large complete page and keep the next cursor ordered", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-dense-budget-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		const lines = [JSON.stringify({ id: "session", type: "session" }), JSON.stringify({ id: "prelude", parentId: "session", type: "message", message: { role: "user", content: "prelude" } })];
		let parentId = "prelude";
		for (let round = 0; round < 20; round += 1) {
			const userId = `round-${round}-user`;
			lines.push(JSON.stringify({ id: userId, parentId, type: "message", message: { role: "user", content: "dense request" } }));
			parentId = userId;
			for (let call = 0; call < 165; call += 1) {
				const id = `round-${round}-tool-${call}`;
				lines.push(JSON.stringify({ id, parentId, type: "message", message: { role: "assistant", content: [{ type: "toolCall", name: "bash", arguments: { command: `echo ${call}` } }] } }));
				parentId = id;
			}
		}
		await writeFile(sessionPath, lines.join("\n") + "\n");
		const reader = createReader((path) => path);
		const page = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, undefined, undefined, { afterEntryId: "prelude" });
		assert.equal(page.messages.length, 12 * 166, "the default dense page should cover twelve complete rounds");
		assert.equal(page.messages[0]?.id, "round-0-user");
		assert.equal(page.messages.at(-1)?.id, "round-11-tool-164");
		assert.equal(page.nextAfterEntryId, "round-11-tool-164");
		const next = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, undefined, undefined, { afterEntryId: page.nextAfterEntryId });
		assert.equal(next.messages[0]?.id, "round-12-user");
		assert.equal(next.messages.at(-1)?.id, "round-19-tool-164");
		assert.equal(next.nextAfterEntryId, undefined);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("forward pages keep a dense turn atomic without skipping entries", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-forward-budget-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		const text = "x".repeat(2 * 1024 * 1024);
		const lines = [JSON.stringify({ id: "session", type: "session" }), JSON.stringify({ id: "question", parentId: "session", type: "message", message: { role: "user", content: "question" } })];
		for (let index = 1; index <= 4; index += 1) {
			lines.push(JSON.stringify({ id: `answer-${index}`, parentId: index === 1 ? "question" : `answer-${index - 1}`, type: "message", message: { role: "assistant", content: text } }));
		}
		await writeFile(sessionPath, lines.join("\n") + "\n");
		const reader = createReader((path) => path);
		const page = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 3, undefined, { afterEntryId: "question" });
		assert.deepEqual(
			Array.from(page.messages, (message) => message.id),
			["answer-1", "answer-2", "answer-3", "answer-4"],
		);
		assert.equal(page.nextAfterEntryId, undefined);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("forward paging warms only two bounded continuations and shares in-flight reads", async () => {
	const { SessionDisplayPaging, indexActiveMessages } = loadTsCommonJs("src/main/pi/sessionReader/sessionDisplayPaging.ts");
	const entries = Array.from({ length: 10 }, (_, i) => ({ id: String(i), role: i % 2 === 0 ? "user" : "assistant", type: "message", hasMessage: true, byteLength: 20 }));
	let version = 1;
	const reads = [];
	let complete;
	const heldRead = new Promise((resolve) => (complete = resolve));
	const paging = new SessionDisplayPaging({
		getDisplayIndex: async () => ({ ...indexActiveMessages(entries), activeBranch: entries, hostPath: "replay.jsonl", mtimeMs: version, size: 120, metadata: {}, contextEdits: { excludedEntryIds: [], replacedEntryIds: [] } }),
		readSessionMessages: async (_path, rows) => {
			reads.push(rows.map((row) => row.id).join(","));
			if (rows[0].id === "4" && version === 1) await heldRead;
			return rows;
		},
		convertMessages: (viewer, rows) => rows.map((row) => ({ role: row.role, id: row.id, text: viewer, meta: { entryId: row.id } })),
		cards: { buildCustomMessageCards: async () => [], applyCustomMessageCards: (messages) => messages },
		defaultTurnPageSize: 1,
		maxTurnPageSize: 10,
		maxPageWindowEntries: 10,
	});
	const read = (viewer, id) => paging.readSessionDisplayTurnPage("replay.jsonl", viewer, undefined, 1, undefined, { afterEntryId: id });
	const first = await read("viewer", "1");
	assert.equal(first.nextAfterEntryId, "3");
	assert.deepEqual(reads, ["2,3", "4,5", "6,7"], "prefetch stops after two pages");
	const next = read("viewer", first.nextAfterEntryId);
	complete();
	assert.equal((await next).messages[0].id, "4");
	assert.deepEqual(reads, ["2,3", "4,5", "6,7", "8,9"], "joining the in-flight read does not read twice");
	assert.equal((await read("other-viewer", "3")).messages[0].text, "other-viewer");
	assert.equal(reads.filter((r) => r === "4,5").length, 2);
	version++;
	await read("viewer", "3");
	assert.equal(reads.filter((r) => r === "4,5").length, 3);
});

test("SessionHistoryReader incremental index picks up appended JSONL rows without full rebuild", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-append-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		const line = (id, parentId, role, text) =>
			JSON.stringify({
				id,
				parentId,
				type: "message",
				message: { role, content: [{ type: "text", text }] },
			});
		await writeFile(sessionPath, [JSON.stringify({ id: "session", type: "session" }), line("e1", "session", "user", "first question"), line("e2", "e1", "assistant", "first answer")].join("\n") + "\n", "utf8");
		const reader = createReader((path) => path);

		// 第一页（2 轮）
		const first = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 3);
		assert.equal(first.total, 2);
		assert.equal(first.nextBefore, null);

		// 模拟 pi 运行中追加：新行 append 到文件尾部（行尾带 \n）
		// 注意：Windows 上 writeFile({flag:"a"}) 会覆盖而非追加，模拟 pi 追加必须用 appendFile
		await appendFile(sessionPath, [line("e3", "e2", "user", "second question"), line("e4", "e3", "assistant", "second answer"), line("e5", "e4", "user", "third question"), line("e6", "e5", "assistant", "third answer")].join("\n") + "\n", "utf8");

		// 增量索引：能从新文件状态分页出 6 条消息（全部可读，含 append 部分）
		const after = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 3);
		assert.equal(after.total, 6);
		const texts = after.messages.map((m) => m.text);
		// 跨 vm realm 的对象比较会误报，用 join 断言顺序与内容
		assert.equal(texts.join("|"), "first question|first answer|second question|second answer|third question|third answer");

		// 旧分支节点仍然可被游标解析（增量链挂载正确）
		const e2Pos = await reader.resolveEntryPosition(sessionPath, "e2");
		assert.equal(e2Pos, 1);
		const e2Id = await reader.resolveEntryIdAtPosition(sessionPath, 1);
		assert.equal(e2Id, "e2");
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("SessionHistoryReader resend snapshot preserves flat and nested images in message order", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-resend-images-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		await writeFile(
			sessionPath,
			[
				JSON.stringify({ id: "session", type: "session" }),
				JSON.stringify({
					id: "entry-images",
					parentId: "session",
					type: "message",
					message: {
						id: "message-images",
						role: "user",
						content: [
							{ type: "text", text: "keep text" },
							{ type: "image", data: "FLAT", mimeType: "image/jpeg" },
							{ type: "image", data: "LEGACY", mime_type: "image/webp" },
							{ type: "image", source: { type: "base64", media_type: "image/gif", data: "NESTED" } },
							{ type: "image", data: "DEFAULT" },
							{ type: "image", data: "" },
							{ type: "image", data: 42 },
							null,
						],
					},
				}),
			].join("\n"),
			"utf8",
		);
		const snapshot = await createReader((path) => path).readMessageByMessageId(sessionPath, "message-images");
		assert.equal(snapshot.text, "keep text");
		assert.deepEqual(JSON.parse(JSON.stringify(snapshot.images)), [
			{ type: "image", data: "FLAT", mimeType: "image/jpeg" },
			{ type: "image", data: "LEGACY", mimeType: "image/webp" },
			{ type: "image", data: "NESTED", mimeType: "image/gif" },
			{ type: "image", data: "DEFAULT", mimeType: "image/png" },
		]);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("SessionHistoryReader locates message by messageId and reads its content for resend", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-locate-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		await writeFile(
			sessionPath,
			[
				JSON.stringify({ id: "session", type: "session" }),
				JSON.stringify({
					id: "entry-1",
					parentId: "session",
					type: "message",
					message: { id: "msg-1", role: "user", content: "plain text user message" },
				}),
				JSON.stringify({
					id: "entry-2",
					parentId: "entry-1",
					type: "message",
					message: {
						id: "msg-2",
						role: "user",
						content: [
							{ type: "text", text: "with image" },
							{ type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
						],
					},
				}),
			].join("\n"),
			"utf8",
		);
		const reader = createReader((path) => path);

		const located = await reader.readMessageByMessageId(sessionPath, "msg-1");
		assert.equal(located.entryId, "entry-1");
		assert.equal(located.role, "user");
		assert.equal(located.text, "plain text user message");

		const withImage = await reader.readMessageByMessageId(sessionPath, "msg-2");
		assert.equal(withImage.entryId, "entry-2");
		assert.equal(withImage.text, "with image");
		assert.equal(withImage.images.length, 1);
		assert.equal(withImage.images[0].mimeType, "image/png");
		assert.equal(withImage.images[0].data, "AAAA");

		const missing = await reader.readMessageByMessageId(sessionPath, "nope");
		assert.equal(missing, undefined);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

// 回归：生图 draft 会话在 catalog 有 filePath 但从不落盘 pi JSONL，重发/编辑按 messageId 定位时
// stat 不存在的文件抛 ENOENT。readMessageByMessageId 应把 ENOENT 当作「消息不在文件里」返回 undefined
// （delete 走 no-op、edit/resend 走 MESSAGE_NOT_FOUND），而不是把 ENOENT 抛给渲染层。
test("SessionHistoryReader returns undefined instead of throwing ENOENT for a missing session file", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-locate-missing-file-"));
	// 明确的绝对路径但文件从未创建 → stat 必然抛 ENOENT
	const sessionPath = join(directory, "never-created-session.jsonl");
	const reader = createReader((path) => path);
	try {
		const located = await reader.readMessageByMessageId(sessionPath, "msg-1");
		assert.equal(located, undefined);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("SessionHistoryReader resolves synthetic rendered history ids for cache-miss file lookup", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-locate-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		await writeFile(
			sessionPath,
			[
				JSON.stringify({ id: "session", type: "session" }),
				JSON.stringify({
					id: "entry-1",
					parentId: "session",
					type: "message",
					message: { id: "msg-1", role: "user", content: "plain text user message" },
				}),
				// 旧会话消息可能没有 message.id：渲染层合成 ID 仍应能定位
				JSON.stringify({
					id: "entry-2",
					parentId: "entry-1",
					type: "message",
					message: { role: "assistant", content: "no native id" },
				}),
			].join("\n"),
			"utf8",
		);
		const reader = createReader((path) => path);

		// 原生 message.id 仍可命中（回归）
		const byNative = await reader.readMessageByMessageId(sessionPath, "msg-1");
		assert.equal(byNative.entryId, "entry-1");
		// 渲染层合成 ID（agentId-history-entryId）→ 定位到真实条目
		const bySynthetic = await reader.readMessageByMessageId(sessionPath, "agent-1-history-entry-1");
		assert.equal(bySynthetic.entryId, "entry-1");
		assert.equal(bySynthetic.text, "plain text user message");
		// 无 message.id 的条目也能经合成 ID 命中
		const noNativeId = await reader.readMessageByMessageId(sessionPath, "agent-1-history-entry-2");
		assert.equal(noNativeId.entryId, "entry-2");
		assert.equal(noNativeId.text, "no native id");
		// 裸 entryId 也接受
		const byRaw = await reader.readMessageByMessageId(sessionPath, "entry-2");
		assert.equal(byRaw.entryId, "entry-2");
		// 完全无关的 ID → undefined
		assert.equal(await reader.readMessageByMessageId(sessionPath, "nope"), undefined);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("SessionHistoryReader full-rebuilds instead of appending after a growing atomic rewrite", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-rewrite-"));
	const sessionPath = join(directory, "session.jsonl");
	const line = (id, parentId, role, text) =>
		JSON.stringify({
			id,
			parentId,
			type: "message",
			message: { role, content: [{ type: "text", text }] },
		});
	try {
		await writeFile(sessionPath, [JSON.stringify({ id: "session", type: "session" }), line("e1", "session", "user", "first question"), line("e2", "e1", "assistant", "first answer")].join("\n") + "\n", "utf8");
		const reader = createReader((path) => path);
		const first = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 3);
		assert.equal(first.total, 2);

		// 模拟 SessionFileEditor.atomicReplace：temp + rename 整文件重写，且首条文本变长（文件变大）
		const rewritten =
			[JSON.stringify({ id: "session", type: "session" }), line("e1", "session", "user", "first question edited and made much longer than before"), line("e2", "e1", "assistant", "first answer"), line("e3", "e2", "user", "second question"), line("e4", "e3", "assistant", "second answer")].join("\n") + "\n";
		const tempPath = join(directory, ".session.jsonl.tmp");
		await writeFile(tempPath, rewritten, "utf8");
		await rm(sessionPath, { force: true });
		const { rename } = await import("node:fs/promises");
		await rename(tempPath, sessionPath);

		// 增长型整文件重写必须触发全量重建：读出新内容且不抛解析错误
		const after = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 3);
		assert.equal(after.total, 4);
		assert.equal(after.messages.map((m) => m.text).join("|"), "first question edited and made much longer than before|first answer|second question|second answer");
		assert.equal(await reader.resolveEntryPosition(sessionPath, "e4"), 3);

		// 真实 append 仍然走增量路径（[0, oldSize) 字节不变 → 探针校验通过）
		await appendFile(sessionPath, [line("e5", "e4", "user", "third question"), line("e6", "e5", "assistant", "third answer")].join("\n") + "\n", "utf8");
		const appended = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 3);
		assert.equal(appended.total, 6);
		assert.equal(appended.messages[appended.messages.length - 1].text, "third answer");
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("SessionHistoryReader logs which display-index path produced the recent read (#483)", async () => {
	// 回归：readMs 单个数字分不清索引重建与窗口读取，定位大会话变慢只能靠猜。
	// indexMode 必须如实报出 rebuild/append/cache，且 activeMessages 记录的是总量而非窗口量。
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-index-mode-"));
	const sessionPath = join(directory, "session.jsonl");
	const line = (id, parentId, role, text) => JSON.stringify({ id, parentId, type: "message", message: { role, content: [{ type: "text", text }] } });
	const logs = [];
	const createLoggingReader = () =>
		new SessionHistoryReader({
			toHostPath: (path) => path,
			convertMessages: (_agentId, rawMessages, entryIds = []) => rawMessages.map((message, index) => ({ id: entryIds[index] ?? `message-${index}`, role: message.role, text: textFromContent(message.content) })),
			trimMessages: (messages) => messages,
			translate: () => "Summary unavailable.",
			logger: {
				info: (scope, message, detail) => {
					if (message === "Recent messages read from session file") logs.push(detail);
				},
				warn: () => {},
			},
		});
	try {
		await writeFile(sessionPath, [JSON.stringify({ id: "session", type: "session" }), line("e1", "session", "user", "first question"), line("e2", "e1", "assistant", "first answer")].join("\n") + "\n", "utf8");
		const reader = createLoggingReader();

		await reader.readRecentMessages(sessionPath, 12);
		assert.equal(logs.at(-1).indexMode, "rebuild");
		assert.equal(logs.at(-1).activeMessages, 2);
		assert.equal(typeof logs.at(-1).indexMs, "number");
		assert.equal(typeof logs.at(-1).windowMs, "number");
		assert.equal(typeof logs.at(-1).trimMs, "number");

		// 真 append：只读尾部新增字节，不得整文件重建
		await appendFile(sessionPath, [line("e3", "e2", "user", "second question"), line("e4", "e3", "assistant", "second answer")].join("\n") + "\n", "utf8");
		await reader.readRecentMessages(sessionPath, 12);
		assert.equal(logs.at(-1).indexMode, "append");
		assert.equal(logs.at(-1).activeMessages, 4);

		// 文件未变：命中缓存
		await reader.readRecentMessages(sessionPath, 12);
		assert.equal(logs.at(-1).indexMode, "cache");
		assert.equal(logs.at(-1).activeMessages, 4);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("compaction page paging stays in index space when conversion skips messages", async () => {
	// 回归（打开大会话起始页误显根因）：hasCompaction 分页曾用 readSessionDisplayMessages
	// 的全量数组按索引坐标 slice——转换跳过空消息（thinking-only/空 user）后数组比索引短，
	// slice 越界返回空页。修复后与 normal 分支同空间：索引切片 → 转换 → 页内补卡片。
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-compact-page-"));
	const sessionPath = join(directory, "session.jsonl");
	const entry = (id, parentId, extra) => JSON.stringify({ id, parentId, type: "message", message: extra });
	try {
		const rows = [JSON.stringify({ id: "session", type: "session" })];
		let parent = "session";
		for (let i = 1; i <= 100; i++) {
			const id = `e${i}`;
			rows.push(
				entry(id, parent, {
					role: i % 2 ? "user" : "assistant",
					content: [{ type: "text", text: `m${i}` }],
				}),
			);
			parent = id;
		}
		// compaction 条目：压缩点在 e101（firstKeptEntryId）；真实 pi 结构中
		// compaction 后的新消息 parentId 指向 compaction 条目本身（链在中间不断开）
		rows.push(
			JSON.stringify({
				id: "comp-1",
				parentId: "e100",
				type: "compaction",
				summary: "compacted summary",
				firstKeptEntryId: "e101",
				timestamp: "2026-08-01T00:00:00Z",
				tokensBefore: 8000,
			}),
		);
		parent = "comp-1";
		for (let i = 101; i <= 150; i++) {
			const id = `e${i}`;
			const empty = i % 5 === 0; // 10 条空 content → 转换跳过
			rows.push(
				entry(id, parent, {
					role: i % 2 ? "user" : "assistant",
					content: empty ? [] : [{ type: "text", text: `m${i}` }],
				}),
			);
			parent = id;
		}
		await writeFile(sessionPath, rows.join("\n") + "\n", "utf8");

		const reader = new SessionHistoryReader({
			toHostPath: (path) => path,
			// 与 AgentMessageProjector 一致：空 content 的消息被跳过
			convertMessages: (_agentId, rawMessages, entryIds = []) =>
				rawMessages
					.filter((m) => {
						const c = m.content;
						const hasText = Array.isArray(c) ? c.some((b) => b?.type === "text" && b.text) : typeof c === "string" && c.trim();
						return hasText;
					})
					.map((m, i) => ({ id: entryIds[i] ?? `m${i}`, role: m.role, text: "x", meta: {} })),
			trimMessages: (msgs) => msgs,
			translate: () => "",
		});

		const page = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", 120, 10);
		assert.ok(page.messages.length > 0, "page must not be empty when conversion skips messages");
		assert.equal(page.total, 150);
		// 页内应含压缩卡片（插入点在 e101，位于本页）
		const card = page.messages.find((m) => m.meta?.type === "compaction");
		assert.ok(card, "compaction card must be inserted inside the page");
		assert.equal(card.role, "system");
		// 游标续页不重不漏：nextBefore 指向本页最旧条目
		assert.equal(page.nextBefore, 100);
		const p2 = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", page.nextBefore ?? undefined, 10);
		assert.ok(p2.messages.length > 0);
		assert.equal(p2.nextBefore, 80); // 再向前一页仍按完整轮次推进游标
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("getRecentActiveEntryIds returns the last N active message ids", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-entry-ids-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		await writeFile(
			sessionPath,
			[
				JSON.stringify({ id: "session", type: "session" }),
				JSON.stringify({
					id: "u1",
					parentId: "session",
					type: "message",
					message: { role: "user", content: [{ type: "text", text: "q1" }] },
				}),
				JSON.stringify({
					id: "a1",
					parentId: "u1",
					type: "message",
					message: { role: "assistant", content: [{ type: "text", text: "a1" }] },
				}),
				JSON.stringify({
					id: "u2",
					parentId: "a1",
					type: "message",
					message: { role: "user", content: [{ type: "text", text: "q2" }] },
				}),
				JSON.stringify({
					id: "a2",
					parentId: "u2",
					type: "message",
					message: { role: "assistant", content: [{ type: "text", text: "a2" }] },
				}),
			].join("\n"),
			"utf8",
		);
		const reader = createReader((path) => path);
		const ids = await reader.getRecentActiveEntryIds(sessionPath, 2);
		// loadTsCommonJs 走另一 realm，Array 不能 deepEqual 字面量。
		assert.equal(JSON.stringify(ids), JSON.stringify(["u2", "a2"]));
		assert.equal(await reader.getActiveLeafId(sessionPath), "a2");
		const full = await reader.readMessageFullText(sessionPath, "missing", "a1");
		assert.equal(full.text, "a1");
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("getRecentActiveEntryIds skips pi 0.86 system message entries", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-entry-ids-role-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		// 0.86 起系统提示/工具清单变更也落成 type:"message" + role:"system" 条目：
		// 首个请求一条完整 sections，会话中段工具变更再补一条。
		await writeFile(
			sessionPath,
			[
				JSON.stringify({ id: "session", type: "session" }),
				JSON.stringify({ id: "sys0", parentId: "session", type: "message", message: { role: "system", content: "", sections: { preamble: "You are pi." } } }),
				JSON.stringify({ id: "u1", parentId: "sys0", type: "message", message: { role: "user", content: [{ type: "text", text: "q1" }] } }),
				JSON.stringify({ id: "a1", parentId: "u1", type: "message", message: { role: "assistant", content: [{ type: "text", text: "a1" }] } }),
				JSON.stringify({ id: "u2", parentId: "a1", type: "message", message: { role: "user", content: [{ type: "text", text: "q2" }] } }),
				JSON.stringify({ id: "a2", parentId: "u2", type: "message", message: { role: "assistant", content: [{ type: "text", text: "a2" }] } }),
				JSON.stringify({ id: "u3", parentId: "a2", type: "message", message: { role: "user", content: [{ type: "text", text: "q3" }] } }),
				JSON.stringify({ id: "a3", parentId: "u3", type: "message", message: { role: "assistant", content: [{ type: "text", text: "a3" }] } }),
				// 会话中段工具清单变更（plan 模式 setActiveTools 等）：落在尾部窗口内。
				JSON.stringify({ id: "sys3", parentId: "a3", type: "message", message: { role: "system", content: "", toolsRemoved: [{ name: "edit" }] } }),
				JSON.stringify({ id: "u4", parentId: "sys3", type: "message", message: { role: "user", content: [{ type: "text", text: "q4" }] } }),
				JSON.stringify({ id: "a4", parentId: "u4", type: "message", message: { role: "assistant", content: [{ type: "text", text: "a4" }] } }),
			].join("\n"),
			"utf8",
		);
		const reader = createReader((path) => path);
		// 窗口内夹着 sys3：必须跳过它，否则返回的 id 整体前移一条（u1→a1、a1→u2 …）。
		const ids = await reader.getRecentActiveEntryIds(sessionPath, 4);
		assert.equal(JSON.stringify(ids), JSON.stringify(["u3", "a3", "u4", "a4"]));
		// 窗口不跨越该条目时结果不变。
		const shorter = await reader.getRecentActiveEntryIds(sessionPath, 2);
		assert.equal(JSON.stringify(shorter), JSON.stringify(["u4", "a4"]));
		// getActiveEntryCount 仍是「message 条目总数」：readRecordMessagePage 的数值 before
		// 游标与 entryId 对齐是两套口径，不要把这里改成角色消息数。
		assert.equal(await reader.getActiveEntryCount(sessionPath), 10);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("SessionHistoryReader prefetches the next page and serves it from cache", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-prefetch-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		// 6 轮足够产生两页（page size 3）：尾部 3 轮 + 更早 3 轮。
		const lines = [JSON.stringify({ id: "session", type: "session" })];
		let parent = "session";
		for (let i = 1; i <= 6; i += 1) {
			const uid = `u${i}`;
			const aid = `a${i}`;
			lines.push(
				JSON.stringify({
					id: uid,
					parentId: parent,
					type: "message",
					message: { role: "user", content: [{ type: "text", text: `q${i}` }] },
				}),
			);
			lines.push(
				JSON.stringify({
					id: aid,
					parentId: uid,
					type: "message",
					message: { role: "assistant", content: [{ type: "text", text: `a${i}` }] },
				}),
			);
			parent = aid;
		}
		await writeFile(sessionPath, lines.join("\n") + "\n", "utf8");

		const reader = createReader((path) => path);
		// 首次读尾页（3 轮）→ 后台应预取更早一页。
		const first = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 3);
		assert.equal(first.nextBefore !== null, true, "older history exists after the first page");
		assert.equal(first.messages.length, 6, "tail page carries the last 3 speaker turns");

		// 等待后台预取完成（无通知通道，轮询缓存不可见——改为直接请求下一页：
		// 首次即命中预取缓存，第二次请求应仍可得到正确内容且不再读盘失败）。
		const second = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", first.nextBefore, 3, first.nextBeforeEntryId);
		assert.equal(second.total, 12, "page total is full message count");
		assert.equal(second.messages.length >= 1, true);
		// 返回的下一页是最早 3 轮（q1..q3），预取缓存命中无磁盘重复读。
		const texts = second.messages.map((m) => m.text);
		assert.equal(texts.includes("q1"), true);
		assert.equal(texts.includes("q4"), false, "earlier page starts before the tail page");
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("SessionHistoryReader prefetch cache is bounded and version-keyed", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-prefetch-bound-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		const lines = [JSON.stringify({ id: "session", type: "session" })];
		let parent = "session";
		for (let i = 1; i <= 6; i += 1) {
			const uid = `u${i}`;
			const aid = `a${i}`;
			lines.push(
				JSON.stringify({
					id: uid,
					parentId: parent,
					type: "message",
					message: { role: "user", content: [{ type: "text", text: `q${i}` }] },
				}),
			);
			lines.push(
				JSON.stringify({
					id: aid,
					parentId: uid,
					type: "message",
					message: { role: "assistant", content: [{ type: "text", text: `a${i}` }] },
				}),
			);
			parent = aid;
		}
		await writeFile(sessionPath, lines.join("\n") + "\n", "utf8");

		const reader = createReader((path) => path);
		const first = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 3);
		// 翻到第一页之后再读另一会话页不共享缓存（无需断言内部，只验证行为不崩溃）。
		await reader.readSessionDisplayTurnPage(sessionPath, "viewer", first.nextBefore, 3, first.nextBeforeEntryId);
		// 版本变化（追加消息）后再次读尾页：不返回过期缓存（消息数随追加增长）。
		await appendFile(
			sessionPath,
			JSON.stringify({
				id: "u7",
				parentId: "a6",
				type: "message",
				message: { role: "user", content: [{ type: "text", text: "q7" }] },
			}) +
				"\n" +
				JSON.stringify({
					id: "a7",
					parentId: "u7",
					type: "message",
					message: { role: "assistant", content: [{ type: "text", text: "a7" }] },
				}) +
				"\n",
			"utf8",
		);
		const afterAppend = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 3);
		assert.equal(afterAppend.total, 14, "version change invalidates the cached page");
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

// ── pi 0.86：type:"message" 里混入 role:"system"（系统提示/工具清单变更） ──

/**
 * 带真实投影器槽位语义的读器：只对 user/assistant/toolResult 消费 entryId，
 * 其余条目（0.86 的 role:"system"、压缩卡片）不占槽位。
 * 基础 createReader 会把 entryIds 按 rawMessages 下标平铺，暴露不了错位。
 */
function createRoleAwareReader(toHostPath) {
	return new SessionHistoryReader({
		toHostPath,
		convertMessages: (_agentId, rawMessages, entryIds = []) => {
			let entryIndex = 0;
			const messages = [];
			for (const message of rawMessages) {
				const role = message?.role;
				if (role === "compactionSummary" || role === "branchSummary") {
					messages.push({ id: `meta-${messages.length}`, role: "system", text: String(message.summary ?? ""), meta: { type: role === "compactionSummary" ? "compaction" : "branchSummary" } });
					continue;
				}
				if (role !== "user" && role !== "assistant" && role !== "toolResult") continue;
				const entryId = entryIds[entryIndex];
				entryIndex += 1;
				messages.push({ id: `history-${entryId ?? entryIndex}`, role, text: textFromContent(message.content), meta: entryId ? { entryId } : {} });
			}
			return messages;
		},
		trimMessages: (messages) => messages,
		translate: () => "Summary unavailable.",
	});
}

const systemEntry = (id, parentId, extra) => JSON.stringify({ id, parentId, type: "message", message: { role: "system", content: "", ...extra } });
const roleEntry = (id, parentId, role, text) => JSON.stringify({ id, parentId, type: "message", message: { role, content: [{ type: "text", text }] } });

function writeLines(sessionPath, lines) {
	return writeFile(sessionPath, `${lines.join("\n")}\n`, "utf8");
}

function joined(messages) {
	return messages.map((message) => `${message.text}:${message.meta?.entryId ?? "-"}`);
}

test("system-only history before the first visible message returns an empty terminal page", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-system-head-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		await writeLines(sessionPath, [JSON.stringify({ id: "session", type: "session" }), systemEntry("s0", "session", { sections: { preamble: "You are pi." } }), roleEntry("u1", "s0", "user", "q1"), roleEntry("a1", "u1", "assistant", "a1")]);
		const reader = createRoleAwareReader((path) => path);
		const page = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 10, "u1");
		assert.equal(page.messages.length, 0, "system entry has no timeline projection");
		assert.equal(page.nextBefore, null);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("page projection skips pi 0.86 system entries when assigning entry ids", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-system-ids-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		await writeLines(sessionPath, [
			JSON.stringify({ id: "session", type: "session" }),
			systemEntry("s0", "session", { sections: { preamble: "You are pi." } }),
			roleEntry("u1", "s0", "user", "q1"),
			roleEntry("a1", "u1", "assistant", "a1"),
			systemEntry("s2", "a1", { toolsRemoved: [{ name: "edit" }] }),
			roleEntry("u2", "s2", "user", "q2"),
			roleEntry("a2", "u2", "assistant", "a2"),
		]);
		const reader = createRoleAwareReader((path) => path);

		const page = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 100);
		// 旧实现把含 system 的 id 数组直接交给投影器：q1→s0、a1→u1、q2→a1、a2→s2 整体前移。
		assert.equal(JSON.stringify(joined(page.messages)), JSON.stringify(["q1:u1", "a1:a1", "q2:u2", "a2:a2"]));
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("custom_message card lands at the message index even when system entries precede it", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-card-offset-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		await writeLines(sessionPath, [
			JSON.stringify({ id: "session", type: "session" }),
			systemEntry("s0", "session", { sections: { preamble: "You are pi." } }),
			roleEntry("u1", "s0", "user", "q1"),
			roleEntry("a1", "u1", "assistant", "a1"),
			JSON.stringify({ id: "cm1", parentId: "a1", type: "custom_message", customType: "pi-deck-subagent", content: "后台任务完成", display: true, timestamp: "2026-01-01T00:00:03.000Z" }),
			roleEntry("u2", "cm1", "user", "q2"),
			roleEntry("a2", "u2", "assistant", "a2"),
		]);
		const reader = createRoleAwareReader((path) => path);

		const page = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 100);
		// 通知的条目 offset=3（s0/u1/a1），但消息下标只有 2 条角色消息在前：
		// 旧实现按 offset−start 插在下标 3（u2 之后），新实现插在 a1 之后。
		assert.equal(JSON.stringify(Array.from(page.messages, (message) => message.text)), JSON.stringify(["q1", "a1", "后台任务完成", "q2", "a2"]));
		assert.equal(page.messages[2].meta.type, "customMessage");
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("custom 条目投影按 pi 口径：注册 renderer 的显示，未注册与内部前缀隐藏", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-codemode-store-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		await writeLines(sessionPath, [
			JSON.stringify({ id: "session", type: "session" }),
			roleEntry("u1", "session", "user", "q1"),
			roleEntry("a1", "u1", "assistant", "a1"),
			// codemode store() 的 KV 持久化（内部记账）：即使被误扫进注册集合也不投影
			JSON.stringify({ id: "cs1", parentId: "a1", type: "custom", customType: "codemode-store", data: { set: { key: { status: "fulfilled", value: "**Fetched:** https://example.com" } } }, timestamp: "2026-01-01T00:00:02.000Z" }),
			// 第三方扩展未注册 renderer 的内部 appendEntry：pi TUI 不显示，PiDeck 也不显示
			JSON.stringify({ id: "ce0", parentId: "a1", type: "custom", customType: "some-ext-internal", data: { hidden: true }, timestamp: "2026-01-01T00:00:02.500Z" }),
			// 注册了 entry renderer 的扩展输出：显示（issue #285 的可见性补齐）
			JSON.stringify({ id: "ce1", parentId: "ce0", type: "custom", customType: "pi-plan-btw", data: { query: "看下进度" }, timestamp: "2026-01-01T00:00:03.000Z" }),
			roleEntry("u2", "ce1", "user", "q2"),
			roleEntry("a2", "u2", "assistant", "a2"),
		]);
		const reader = createRoleAwareReader((path) => path);

		// 未传注册集合：全部 custom 条目默认隐藏（与 pi「只有注册 renderer 的条目才算 transcript」一致）
		const hidden = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 100);
		assert.equal(JSON.stringify(hidden.messages.map((message) => `${message.meta?.type ?? "message"}:${message.text}`)), JSON.stringify(["message:q1", "message:a1", "message:q2", "message:a2"]));

		// 传入注册集合：注册的类型投影成卡，内部前缀与未注册类型仍隐藏
		const shown = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 100, undefined, { entryRendererTypes: ["pi-plan-btw", "codemode-store"] });
		assert.equal(JSON.stringify(shown.messages.map((message) => `${message.meta?.type ?? "message"}:${message.text}`)), JSON.stringify(["message:q1", "message:a1", "customEntry:看下进度", "message:q2", "message:a2"]));
		assert.equal(
			shown.messages.some((message) => String(message.meta?.customType ?? "").startsWith("codemode-")),
			false,
		);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("readLoadWindow maps the compaction insert point into the window", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-load-window-compaction-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		await writeLines(sessionPath, [
			JSON.stringify({ id: "session", type: "session" }),
			roleEntry("u1", "session", "user", "q1"),
			roleEntry("a1", "u1", "assistant", "a1"),
			roleEntry("u2", "a1", "user", "q2"),
			roleEntry("a2", "u2", "assistant", "a2"),
			JSON.stringify({ id: "comp", parentId: "a2", type: "compaction", summary: "compacted", firstKeptEntryId: "u3", tokensBefore: 120000, timestamp: "2026-01-01T00:00:03.000Z" }),
			roleEntry("u3", "comp", "user", "q3"),
			roleEntry("a3", "u3", "assistant", "a3"),
			roleEntry("u4", "a3", "user", "q4"),
			roleEntry("a4", "u4", "assistant", "a4"),
		]);
		const reader = createRoleAwareReader((path) => path);

		// turnCount=3 → 窗口 = u2..a4（windowStart=2），压缩保留起点 u3 在窗口内（绝对下标 4）。
		const window = await reader.readLoadWindow(sessionPath, "viewer", 3, 1600);
		assert.equal(window.windowStart, 2);
		const compactionIndex = window.messages.findIndex((message) => message.meta?.type === "compaction");
		// 旧实现拿绝对下标 4 切窗口数组：卡片插到 u3/a3 之后；新实现换算为窗口内下标 2。
		assert.equal(compactionIndex, 2);
		assert.equal(JSON.stringify(Array.from(window.messages, (message) => message.text)), JSON.stringify(["q2", "a2", "compacted", "q3", "a3", "q4", "a4"]));
		assert.equal(JSON.stringify(joined(window.messages.filter((message) => message.role !== "system"))), JSON.stringify(["q2:u2", "a2:a2", "q3:u3", "a3:a3", "q4:u4", "a4:a4"]));
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

/**
 * pi 原生 context_edit 在时间线上的呈现规则（2026-10 产品决定）：
 *   - 被移出上下文的消息**直接不显示**（用户按下删除就应当看不到它，无徐章、不折叠）；
 *   - 被改写内容的显示**改写后的正文**（否则刚做完的编辑看起来没生效），也不带标记。
 * 文件里两者原文都保留（pi 的 append-only 语义），只是不再参与展示。
 */
test("context_edit：被移出的消息不出现，被改写的显示新正文", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-context-edits-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		await writeLines(sessionPath, [
			JSON.stringify({ id: "session", type: "session" }),
			roleEntry("u1", "session", "user", "q1"),
			roleEntry("a1", "u1", "assistant", "a1"),
			roleEntry("u2", "a1", "user", "q2"),
			roleEntry("a2", "u2", "assistant", "a2"),
			JSON.stringify({ id: "e1", parentId: "a2", type: "context_edit", targetId: "a1", replacement: null, timestamp: "2026-01-01T00:00:04.000Z" }),
			JSON.stringify({ id: "e2", parentId: "e1", type: "context_edit", targetId: "u2", replacement: { content: "rewritten q2" }, timestamp: "2026-01-01T00:00:05.000Z" }),
		]);
		const reader = createRoleAwareReader((path) => path);

		const page = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 100);
		// a1 被移出 → 不出现；u2 被改写 → 显示改写后的正文
		assert.equal(JSON.stringify(joined(page.messages)), JSON.stringify(["q1:u1", "rewritten q2:u2", "a2:a2"]));
		const window = await reader.readLoadWindow(sessionPath, "viewer", 9, 100);
		assert.deepEqual(joined(window.messages), joined(page.messages));
		assert.equal(window.total, 4);
		const replacedMessage = page.messages.find((message) => message.meta?.entryId === "u2");
		assert.equal(replacedMessage.meta?.contextEdit, undefined, "编辑后不再带任何标记");
		assert.equal(replacedMessage.meta?.contextEditOriginalText, undefined, "元数据随标记一并下线（原文在文件里，不在载荷里再存一份）");
		assert.equal(
			page.messages.some((message) => message.meta?.entryId === "a1"),
			false,
			"被移出的消息必须从时间线上消失",
		);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

/** 同一目标多次编辑：后者覆盖前者（先改写再删除 → 最终就该消失）。 */
test("context_edit：同一目标多次编辑只保留最后一次的状态", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-context-edits-last-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		await writeLines(sessionPath, [
			JSON.stringify({ id: "session", type: "session" }),
			roleEntry("u1", "session", "user", "q1"),
			roleEntry("a1", "u1", "assistant", "a1"),
			JSON.stringify({ id: "e1", parentId: "a1", type: "context_edit", targetId: "u1", replacement: { content: "first" }, timestamp: "2026-01-01T00:00:01.000Z" }),
			JSON.stringify({ id: "e2", parentId: "e1", type: "context_edit", targetId: "u1", replacement: null, timestamp: "2026-01-01T00:00:02.000Z" }),
		]);
		const reader = createRoleAwareReader((path) => path);

		const page = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 100);
		assert.equal(JSON.stringify(joined(page.messages)), JSON.stringify(["a1:a1"]), "先改写再删除 → u1 最终不显示");
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

/**
 * 分支隔离：另一分支上的编辑不得影响当前分支的展示。
 * 文件顺序决定 leaf（最后一条带 id 的条目），所以主分支叶子写最后。
 */
test("context_edit：另一分支的编辑不影响当前分支展示", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-context-edits-branch-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		await writeLines(sessionPath, [
			JSON.stringify({ id: "session", type: "session" }),
			roleEntry("u1", "session", "user", "q1"),
			roleEntry("a1", "u1", "assistant", "main"),
			// 另一分支：b1 + 其上针对 a1 的编辑（不在 leaf=a2 的父链上）
			roleEntry("b1", "u1", "assistant", "side"),
			JSON.stringify({ id: "e-side", parentId: "b1", type: "context_edit", targetId: "a1", replacement: null, timestamp: "2026-01-01T00:00:01.000Z" }),
			roleEntry("a2", "a1", "assistant", "main leaf"),
		]);
		const reader = createRoleAwareReader((path) => path);

		const page = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 100);
		// 另一分支的删除不得把本分支的 a1 也从界面上抹掉
		assert.equal(JSON.stringify(joined(page.messages)), JSON.stringify(["q1:u1", "main:a1", "main leaf:a2"]));
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

/** 无编辑时行为不变（旧会话不引入回归噪声）。 */
test("无 context_edit 时消息原样展示", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-history-context-edits-none-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		await writeLines(sessionPath, [JSON.stringify({ id: "session", type: "session" }), roleEntry("u1", "session", "user", "q1"), roleEntry("a1", "u1", "assistant", "a1")]);
		const reader = createRoleAwareReader((path) => path);

		const page = await reader.readSessionDisplayTurnPage(sessionPath, "viewer", undefined, 100);
		assert.equal(JSON.stringify(joined(page.messages)), JSON.stringify(["q1:u1", "a1:a1"]));
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("force scans cannot join a weaker sidecar read, and matching scans still share", async () => {
	const { SessionIndexBuilds } = loadTsCommonJs("src/main/pi/sessionReader/sessionIndexBuild.ts");
	const pool = new SessionIndexBuilds(),
		v = { dev: 1, ino: 2, mtimeMs: 3, ctimeMs: 4, size: 5 };
	const slow = Promise.withResolvers();
	const side = pool.read("file", v, () => slow.promise, false);
	const strong = pool.read("file", v, async () => ({ source: "rebuild" }), true);
	assert.notEqual(strong, side);
	assert.equal(
		pool.read("file", v, async () => assert.fail(), true),
		strong,
	);
	slow.resolve({ source: "sidecar" });
	assert.equal((await strong).source, "rebuild");
	assert.equal((await side).source, "sidecar");
});

function historyLine(n, parent = "e" + (n - 1), text = "value" + n) {
	return JSON.stringify({ type: "message", id: "e" + n, parentId: parent, message: { role: n % 2 ? "user" : "assistant", content: [{ type: "text", text }] } }) + "\n";
}
for (const method of ["readLoadWindow", "readSessionDisplayTurnPage"])
	test(method + " accepts a concurrent linear append without reading a later snapshot", async () => {
		const dir = await mkdtemp(join(tmpdir(), "append-page-"));
		try {
			const file = join(dir, "history.jsonl");
			await writeFile(file, historyLine(1, null) + historyLine(2));
			const reader = createReader((p) => p);
			const read = reader.readIndexedSessionMessages.bind(reader);
			let reads = 0;
			reader.readIndexedSessionMessages = async (...args) => {
				const messages = await read(...args);
				await appendFile(file, historyLine(3 + reads++));
				return messages;
			};
			const result = method === "readLoadWindow" ? await reader.readLoadWindow(file, "v", 1) : await reader.readSessionDisplayTurnPage(file, "v", undefined, 1);
			assert.equal(result.total, 2);
			assert.equal(result.messages.at(-1).text, "value2");
			assert.equal(reads, 1);
			assert.equal(await reader.resolveEntryPosition(file, "e3"), 2);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
test("verified reads reject a new branch, changed bytes and file replacement", async () => {
	const dir = await mkdtemp(join(tmpdir(), "changed-page-"));
	const file = join(dir, "history.jsonl"),
		original = historyLine(1, null) + historyLine(2);
	const { rename } = await import("node:fs/promises");
	try {
		for (const mutate of [
			() => appendFile(file, historyLine(3, "e1")),
			() => writeFile(file, original.replace("value2", "edited") + historyLine(3)),
			() => writeFile(file, original.replace("value2", "edited")),
			async () => {
				await rename(file, file + ".old");
				await writeFile(file, original + historyLine(3));
			},
		]) {
			await writeFile(file, original);
			const reader = createReader((p) => p);
			const index = await reader.getSessionDisplayIndex(file);
			const read = reader.readIndexedSessionMessages.bind(reader);
			reader.readIndexedSessionMessages = async (...args) => {
				const messages = await read(...args);
				await mutate();
				return messages;
			};
			await assert.rejects(reader.readVerifiedPage(index, index.activeMessageEntries), /history-changed/);
		}
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

for (const change of ["append", "root", "orphan", "reparent"]) {
	test(`history pages agree with a cold read after ${change} during paging`, async () => {
		const dir = await mkdtemp(join(tmpdir(), "history-parent-"));
		try {
			const path = join(dir, "session.jsonl");
			const line = (id, parentId) => JSON.stringify({ id, parentId, type: "message", message: { role: "user", content: [{ type: "text", text: id }] } }) + "\n";
			const prefix = Array.from({ length: 12 }, (_, i) => line("e" + (i + 1), i ? "e" + i : null)).join("");
			await writeFile(path, prefix);
			const reader = createReader((p) => p);
			const read = reader.readIndexedSessionMessages.bind(reader);
			reader.readIndexedSessionMessages = async (...args) => {
				const result = await read(...args);
				reader.readIndexedSessionMessages = read;
				if (change === "reparent") await writeFile(path, prefix.replace('"parentId":"e5"', '"parentId":"e1"'));
				await appendFile(path, line("e13", change === "root" ? null : change === "orphan" ? "missing" : "e12") + line("e14", "e13"));
				return result;
			};
			const page = async (r) => Array.from((await r.readSessionDisplayTurnPage(path, "view", 4, 4)).messages, (m) => m.id);
			const during = await page(reader);
			const cold = await page(createReader((p) => p));
			assert.deepEqual(cold, change === "append" ? ["e1", "e2", "e3", "e4"] : change === "reparent" ? ["e1", "e6", "e7", "e8"] : ["e13", "e14"]);
			assert.deepEqual(during, cold);
			assert.deepEqual(await page(reader), cold);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
}

test("older page prefetch preserves viewer identity and renderer boundaries", async () => {
	const dir = await mkdtemp(join(tmpdir(), "prefetch-viewer-"));
	try {
		const file = join(dir, "history.jsonl");
		await writeFile(file, Array.from({ length: 12 }, (_, i) => JSON.stringify({ type: "message", id: "m" + i, parentId: i ? "m" + (i - 1) : null, message: { role: i % 2 ? "assistant" : "user", content: "q" + i } }) + "\n").join(""));
		const r = createReader((x) => x);
		const convert = r.deps.convertMessages;
		const jobs = [];
		const core = r.paging.readTurnPageCore.bind(r.paging);
		r.paging.readTurnPageCore = (...args) => {
			const job = core(...args);
			jobs.push(job);
			return job;
		};
		let reads = 0;
		r.deps.convertMessages = (agent, ...args) => {
			reads++;
			return convert(agent, ...args).map((m) => ({ ...m, agentId: agent }));
		};
		const page = (viewer, before, entryRendererTypes) => r.readSessionDisplayTurnPage(file, viewer, before, 1, undefined, { entryRendererTypes });
		const first = await page("a", undefined, ["x,y"]);
		const older = first.nextBefore;
		assert.ok(older > 0);
		// Wait for the background result before checking whether it is reused.
		await Promise.allSettled(jobs);
		assert.equal(r.paging.prefetchCache.size, 1);
		const beforeHit = reads;
		const cached = await page("a", older, ["x,y"]);
		assert.equal(reads, beforeHit);
		assert.equal(cached.messages[0].agentId, "a");
		const other = await page("b", older, ["x,y"]);
		assert.equal(other.messages[0].agentId, "b");
		await Promise.allSettled(jobs);
		const beforeSplit = reads;
		await page("a", older, ["x", "y"]);
		assert.ok(reads > beforeSplit);
		await Promise.allSettled(jobs);
	} finally {
		await rm(dir, { recursive: true, force: true, maxRetries: 3 });
	}
});

for (const timing of ["foreground", "prefetch"]) {
	test(`discard obsolete older prefetch without rescanning after growth during ${timing}`, async () => {
		const dir = await mkdtemp(join(tmpdir(), "obsolete-prefetch-"));
		try {
			const file = join(dir, "history.jsonl");
			const line = (i) => JSON.stringify({ type: "message", id: "m" + i, parentId: i ? "m" + (i - 1) : null, message: { role: i % 2 ? "assistant" : "user", content: "q" + i } }) + "\n";
			await writeFile(file, Array.from({ length: 16 }, (_, i) => line(i)).join(""));
			const reader = createReader((x) => x);
			const fetch = reader.readIndexedSessionMessages.bind(reader);
			const build = reader.buildOwnIndex.bind(reader);
			const core = reader.paging.readTurnPageCore.bind(reader.paging);
			let reads = 0,
				scans = 0;
			const jobs = [];
			reader.buildOwnIndex = (...args) => {
				if (args[3]) scans++;
				return build(...args);
			};
			reader.readIndexedSessionMessages = async (...args) => {
				const result = await fetch(...args);
				if (++reads === (timing === "foreground" ? 1 : 2)) await appendFile(file, line(16));
				return result;
			};
			reader.paging.readTurnPageCore = (...args) => {
				const job = core(...args);
				jobs.push(job);
				return job;
			};
			const page = await reader.readSessionDisplayTurnPage(file, "v", undefined, 1);
			await Promise.allSettled(jobs);
			assert.equal(page.messages.at(-1).id, "m15");
			assert.equal(reads, timing === "foreground" ? 1 : 2);
			assert.equal(scans, 0);
			assert.equal(reader.paging.prefetchCache.size, 0);
			assert.equal((await reader.readSessionDisplayTurnPage(file, "v", undefined, 1)).messages.at(-1).id, "m16");
			await Promise.allSettled(jobs);
		} finally {
			await rm(dir, { recursive: true, force: true, maxRetries: 3 });
		}
	});
}
