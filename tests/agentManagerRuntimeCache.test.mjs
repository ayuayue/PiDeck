import assert from "node:assert/strict";
import { mkdtemp, open, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PassThrough } from "node:stream";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { AgentManager } = loadTsCommonJs("src/main/pi/AgentManager.ts");

const entryLine = (id, parentId, role, text) =>
	JSON.stringify({
		id,
		parentId,
		type: "message",
		message: { id: `m-${id}`, role, content: [{ type: "text", text }] },
	});

/** 6 轮 × 每条 user/assistant，尾部 3 轮（e7..e12）在运行时缓存中。 */
async function createHarness() {
	const directory = await mkdtemp(join(tmpdir(), "pideck-runtime-cache-"));
	const sessionPath = join(directory, "session.jsonl");
	const ids = ["e1", "e2", "e3", "e4", "e5", "e6", "e7", "e8", "e9", "e10", "e11", "e12"];
	const lines = [];
	let parent = null;
	for (const id of ids) {
		lines.push(entryLine(id, parent, id.endsWith("e1") || id.endsWith("e3") || id.endsWith("e5") || id.endsWith("e7") || id.endsWith("e9") || id.endsWith("e11") ? "user" : "assistant", `${id} text`));
		parent = id;
	}
	await writeFile(sessionPath, lines.join("\n") + "\n", "utf8");

	const runtime = {
		tab: {
			id: "agent-1",
			projectId: "project-1",
			cwd: "C:/project",
			title: "Session",
			status: "idle",
			sessionPath,
			sessionEnvironment: "native",
			sessionSource: "pi",
			createdAt: 1,
		},
		process: { client: { request: async () => ({ success: true, data: {} }) } },
	};
	const manager = new AgentManager(
		() => ({ id: "project-1", name: "Project", path: "C:/project" }),
		() => null,
		{ get: () => ({}) },
		{},
	);
	manager.agents.set("agent-1", runtime);
	// 运行时缓存 = 尾部 5 轮（e4..e12 = 9 条），模拟运行中 12 轮窗口的一部分；
	// 文件里完整 6 轮（e1..e12），缓存只覆盖尾部——翻历史时 e7 之前的 e4..e6 可从缓存命中
	manager.messages.set(
		"agent-1",
		["e4", "e5", "e6", "e7", "e8", "e9", "e10", "e11", "e12"].map((id) => ({
			id: `m-${id}`,
			agentId: "agent-1",
			role: id.endsWith("4") || id.endsWith("6") || id.endsWith("8") || id.endsWith("10") || id.endsWith("12") ? "user" : "assistant",
			text: `${id} text`,
			timestamp: 1,
			meta: { entryId: id },
		})),
	);
	return { manager, sessionPath, directory };
}

test("tryReadRuntimeTurnPage serves cache-resident turns without reading the file", async () => {
	const { manager, sessionPath, directory } = await createHarness();
	try {
		// 请求 e7（运行时窗口首条）之前的 3 轮 → 命中缓存：返回 e4..e6（文件里存在但缓存没有的部分）
		const page = await manager.tryReadRuntimeTurnPage(sessionPath, "agent-1", {
			beforeEntryId: "e7",
			turnCount: 3,
		});
		assert.ok(page, "cache hit expected");
		assert.equal(page.messages.length, 3);
		assert.equal(page.messages[0].meta.entryId, "e4");
		assert.equal(page.messages[2].meta.entryId, "e6");
		// 游标换算回文件下标空间：e4 在文件里的位置 = 3
		assert.equal(page.nextBefore, 3);
		assert.equal(page.nextBeforeEntryId, "e4");
		assert.equal(page.total, 12);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("tryReadRuntimeTurnPage strips tool results on cache-hit pages", async () => {
	const { manager, sessionPath, directory } = await createHarness();
	try {
		const cached = manager.messages.get("agent-1");
		// 把 e6 伪装成工具消息：主进程缓存必须保留完整 result，但翻页回包必须剥离。
		cached[2] = {
			...cached[2],
			role: "tool",
			meta: { ...cached[2].meta, result: "full tool output that must not reach the renderer" },
		};
		const page = await manager.tryReadRuntimeTurnPage(sessionPath, "agent-1", {
			beforeEntryId: "e7",
			turnCount: 3,
		});
		assert.ok(page, "cache hit expected");
		const deliveredTool = page.messages.find((message) => message.meta?.entryId === "e6");
		assert.ok(deliveredTool, "tool message is part of the cached page");
		assert.equal(deliveredTool.meta.result, undefined, "cache-hit pages must match file-path payloads");
		assert.equal(cached[2].meta.result, "full tool output that must not reach the renderer", "main cache stays intact");
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("tryReadRuntimeTurnPage misses when anchor is outside the runtime cache", async () => {
	const { manager, sessionPath, directory } = await createHarness();
	try {
		// e2 不在缓存中 → 未命中，调用方回退读文件
		const miss = await manager.tryReadRuntimeTurnPage(sessionPath, "agent-1", {
			beforeEntryId: "e2",
			turnCount: 3,
		});
		assert.equal(miss, null);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("tryReadRuntimeTurnPage misses for inactive agents (history viewer path)", async () => {
	const { manager, sessionPath, directory } = await createHarness();
	try {
		manager.agents.delete("agent-1");
		const miss = await manager.tryReadRuntimeTurnPage(sessionPath, "agent-1", {
			beforeEntryId: "e7",
			turnCount: 3,
		});
		assert.equal(miss, null);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("tryReadRuntimeTurnPage misses when the runtime switched to another session", async () => {
	const { manager, sessionPath, directory } = await createHarness();
	try {
		// 运行时已切到别的会话（替换/重绑）：不得用其缓存应答本会话翻页
		const otherPath = join(directory, "other.jsonl");
		await writeFile(otherPath, "{}", "utf8");
		manager.agents.get("agent-1").tab.sessionPath = otherPath;
		const miss = await manager.tryReadRuntimeTurnPage(sessionPath, "agent-1", {
			beforeEntryId: "e7",
			turnCount: 3,
		});
		assert.equal(miss, null);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("tryReadRuntimeTurnPage cache pages carry the file indexVersion and cursor equivalence", async () => {
	const { manager, sessionPath, directory } = await createHarness();
	try {
		const version = await stat(sessionPath);
		const page = await manager.tryReadRuntimeTurnPage(sessionPath, "agent-1", {
			beforeEntryId: "e7",
			turnCount: 3,
		});
		assert.ok(page, "cache hit expected");
		// 与文件路径同口径的版本串：渲染层据此检测压缩/外部改写
		assert.equal(page.indexVersion, await manager.sessionHistoryReader.getSessionIndexVersion(sessionPath));
		assert.equal(page.indexVersion.replace(/:g[a-f0-9]{64}:/, ":"), `${version.mtimeMs}:${version.size}`);
		// 数值游标（文件消息下标）与 entryId 游标解析到同一页；
		// 注意：before 落在缓存最旧条目（pos===0）时正确行为是返回 null 交给文件路径。
		const byBefore = await manager.tryReadRuntimeTurnPage(sessionPath, "agent-1", {
			before: 5,
			turnCount: 3,
		});
		assert.ok(byBefore, "numeric cursor cache hit expected");
		assert.equal(byBefore.messages[0].meta.entryId, "e4");
		const byEntryId = await manager.tryReadRuntimeTurnPage(sessionPath, "agent-1", {
			beforeEntryId: "e6",
			turnCount: 3,
		});
		assert.ok(byEntryId);
		assert.deepEqual(
			byBefore.messages.map((m) => m.meta.entryId),
			byEntryId.messages.map((m) => m.meta.entryId),
		);
		assert.equal(byBefore.nextBefore, byEntryId.nextBefore);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("cache-miss edit/delete/resend locate the file entry via synthetic ids and restore the text draft", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-runtime-cache-miss-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		const lines = [];
		let parent = null;
		for (const id of ["e1", "e2", "e3", "e4", "e5", "e6"]) {
			lines.push(entryLine(id, parent, id.endsWith("1") || id.endsWith("3") || id.endsWith("5") ? "user" : "assistant", `${id} text`));
			parent = id;
		}
		await writeFile(sessionPath, lines.join("\n") + "\n", "utf8");

		const runtime = {
			tab: {
				id: "agent-1",
				projectId: "project-1",
				cwd: "C:/project",
				title: "Session",
				status: "idle",
				sessionPath,
				sessionEnvironment: "native",
				sessionSource: "pi",
				createdAt: 1,
			},
			process: { client: { request: async () => ({ success: true, data: {} }) } },
		};
		const calls = [];
		const editorStub = {
			editMessage: async (input) => {
				calls.push(["edit", input.target]);
				return {};
			},
			deleteMessage: async (input) => {
				calls.push(["delete", input.target]);
				return {};
			},
			truncateForResend: async (input) => {
				calls.push(["resend", input.target]);
				return {};
			},
		};
		const manager = new AgentManager(
			() => ({ id: "project-1", name: "Project", path: "C:/project" }),
			() => null,
			{ get: () => ({}) },
			{},
			undefined,
			undefined,
			editorStub,
		);
		manager.agents.set("agent-1", runtime);
		// 运行时缓存只覆盖尾部 e4..e6 → e1 全部走缓存未命中文件定位
		manager.messages.set(
			"agent-1",
			["e4", "e5", "e6"].map((id) => ({
				id: `m-${id}`,
				agentId: "agent-1",
				role: id.endsWith("4") || id.endsWith("6") ? "user" : "assistant",
				text: `${id} text`,
				timestamp: 1,
				meta: { entryId: id },
			})),
		);
		manager.loadMessages = async () => {}; // 文件编辑后的重载不属于本测试范围

		await manager.editMessage("agent-1", "agent-1-history-e1", "edited");
		assert.equal(calls[0][0], "edit");
		assert.equal(calls[0][1].entryId, "e1", "synthetic id must resolve to the real file entry");

		await manager.deleteMessage("agent-1", "agent-1-history-e1");
		assert.equal(calls[1][0], "delete");
		assert.equal(calls[1][1].entryId, "e1");

		// 纯文本 cache-miss 重发：截断前必须把草稿完整取回（修复前返回空文本）
		const draft = await manager.prepareResendFromMessage("agent-1", "agent-1-history-e1");
		assert.equal(calls[2][0], "resend");
		assert.equal(calls[2][1].entryId, "e1");
		assert.equal(draft.text, "e1 text");
		assert.equal(draft.images, undefined);

		// 缓存命中重发仍走缓存草稿
		const hit = await manager.prepareResendFromMessage("agent-1", "m-e4");
		assert.equal(hit.text, "e4 text");
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("loadMessages aligns trimmed runtime messages with their real entry ids", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-runtime-cache-align-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		const messages = [];
		const entries = [];
		let parent = null;
		for (let i = 1; i <= 15; i += 1) {
			const uid = `u${i}`;
			const aid = `a${i}`;
			messages.push({ role: "user", content: [{ type: "text", text: `q${i}` }], id: `msg-u${i}` });
			entries.push({ id: uid, parentId: parent, type: "message", message: { role: "user", id: `msg-u${i}` } });
			parent = uid;
			messages.push({ role: "assistant", content: [{ type: "text", text: `a${i}` }], id: `msg-a${i}` });
			entries.push({ id: aid, parentId: parent, type: "message", message: { role: "assistant", id: `msg-a${i}` } });
			parent = aid;
		}
		// 有 sessionPath 的 loadMessages 走 JSONL 安全读取；夹具必须提供真实文件内容，
		// 否则生产路径会正确读到空历史，而不会使用被禁用的 get_messages mock。
		await writeFile(
			sessionPath,
			entries
				.map((entry, index) =>
					JSON.stringify({
						...entry,
						message: messages[index],
					}),
				)
				.join("\n") + "\n",
			"utf8",
		);
		const runtime = {
			tab: {
				id: "agent-1",
				projectId: "project-1",
				cwd: "C:/project",
				title: "Session",
				status: "idle",
				sessionPath,
				sessionEnvironment: "native",
				sessionSource: "pi",
				createdAt: 1,
			},
			process: {
				client: {
					request: async ({ type }) => (type === "get_entries" ? { success: true, data: { entries, leafId: "a15" } } : { success: true, data: { messages } }),
				},
			},
		};
		const manager = new AgentManager(
			() => ({ id: "project-1", name: "Project", path: "C:/project" }),
			() => null,
			{ get: () => ({}) },
			{},
		);
		manager.agents.set("agent-1", runtime);
		const payloads = [];
		manager.onOutput((channel, payload) => {
			if (channel === "agents:message") payloads.push(payload);
		});

		await manager.loadMessages("agent-1");
		const cached = manager.messages.get("agent-1");
		// 15 轮裁到 12 轮：首条保留 q4，其 entryId 必须是 u4（修复前被错配成 u1）
		assert.equal(cached[0].text, "q4");
		assert.equal(cached[0].meta.entryId, "u4");
		assert.equal(cached[cached.length - 1].meta.entryId, "a15");
		// 全量 flush 携带 windowStartFilePos：DOM 3 / atom 9 / main 12 模型下窗口 = 尾部 9 轮，
		// 窗口首条（q7）在裁剪后数组下标 6，文件消息下标 = headOffset(6) + 6 = 12
		const full = payloads.find((p) => p.windowStart !== undefined);
		assert.ok(full, "windowed full flush expected");
		assert.equal(full.windowStart, 6);
		assert.equal(full.windowStartFilePos, 12);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("loadMessages keeps entryId slots aligned when the window contains pi 0.86 system entries", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-runtime-cache-system-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		// 0.86 会话：首条 entry 是系统提示 sections，会话中段再插一条工具清单变更
		// （两者都是 type:"message" + role:"system"，落在尾部 12 轮窗口内）。
		const entries = [];
		let parent = null;
		const push = (id, role, text, extra = {}) => {
			entries.push({ id, parentId: parent, type: "message", message: { role, content: [{ type: "text", text }], ...extra } });
			parent = id;
		};
		push("sys0", "system", "", { sections: { preamble: "You are pi." } });
		for (let i = 1; i <= 15; i += 1) {
			push(`u${i}`, "user", `q${i}`);
			push(`a${i}`, "assistant", `a${i}`);
			if (i === 7) push("sys7", "system", "", { toolsRemoved: [{ name: "edit" }] });
		}
		await writeFile(sessionPath, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n", "utf8");
		const runtime = {
			tab: {
				id: "agent-1",
				projectId: "project-1",
				cwd: "C:/project",
				title: "Session",
				status: "idle",
				sessionPath,
				sessionEnvironment: "native",
				sessionSource: "pi",
				createdAt: 1,
			},
			process: { client: { request: async () => ({ success: true, data: {} }) } },
		};
		const manager = new AgentManager(
			() => ({ id: "project-1", name: "Project", path: "C:/project" }),
			() => null,
			{ get: () => ({}) },
			{},
		);
		manager.agents.set("agent-1", runtime);
		const payloads = [];
		manager.onOutput((channel, payload) => {
			if (channel === "agents:message") payloads.push(payload);
		});

		await manager.loadMessages("agent-1");
		const cached = manager.messages.get("agent-1");
		const entryIdOf = (text) => cached.find((message) => message.text === text)?.meta?.entryId;
		// 窗口首条 q4 必须绑回 u4：修复前 sys7 会占掉一个 id 槽位，导致 q4→a4、q7→sys7。
		assert.equal(cached[0].text, "q4");
		assert.equal(cached[0].meta.entryId, "u4");
		assert.equal(entryIdOf("q7"), "u7");
		assert.equal(entryIdOf("q8"), "u8");
		assert.equal(cached[cached.length - 1].meta.entryId, "a15");
		// windowStartFilePos 用 message 条目空间：sys0 与 sys7 各占 1 条，窗口首条 q4 的文件下标
		// 从 6 变为 7，显示窗口（尾部 9 轮）起点偏移 6 ⇒ 13（无 system 的 15 轮用例是 12）。
		const full = payloads.find((p) => p.windowStart !== undefined);
		assert.ok(full, "windowed full flush expected");
		assert.equal(full.windowStart, 6);
		assert.equal(full.windowStartFilePos, 13);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("trimRuntimeCache keeps leading compaction summary cards", async () => {
	const { manager, sessionPath, directory } = await createHarness();
	try {
		const many = [];
		for (let i = 1; i <= 15; i += 1) {
			many.push({ id: `m-u${i}`, agentId: "agent-1", role: "user", text: `q${i}`, timestamp: 1, meta: { entryId: `u${i}` } });
			many.push({ id: `m-a${i}`, agentId: "agent-1", role: "assistant", text: `a${i}`, timestamp: 1, meta: { entryId: `a${i}` } });
		}
		manager.messages.set("agent-1", [{ id: "sum-1", agentId: "agent-1", role: "system", text: "compacted", timestamp: 1, meta: { type: "compaction" } }, ...many]);
		const payloads = [];
		manager.onOutput((channel, payload) => {
			if (channel === "agents:message") payloads.push(payload);
		});
		manager.trimRuntimeCache("agent-1");
		const after = manager.messages.get("agent-1");
		// 卡片保留在头部且不重复；尾部保留最近 12 轮（24 条）
		assert.equal(after.filter((m) => m.role === "system").length, 1);
		assert.equal(after[0].meta.type, "compaction");
		assert.equal(after.length, 25);
		assert.equal(after[1].text, "q4");
		assert.equal(after[24].text, "a15");
		// 数值游标不被卡片污染：窗口 = 尾部 9 轮（q7 起），裁剪后数组下标 7（卡片占 1 位），
		// 文件消息下标 = headOffset(6) + (7 − 卡片数 1) = 12
		const full = payloads.find((p) => p.windowStart !== undefined);
		assert.ok(full, "windowed full flush expected");
		assert.equal(full.windowStart, 7);
		assert.equal(full.windowStartFilePos, 12);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("flushMessageEmit slides the 9-turn window and carries slideOut, keeping anonymous headOffset (H2+M2 regression)", async () => {
	const { manager, sessionPath, directory } = await createHarness();
	try {
		const many = [];
		for (let i = 1; i <= 15; i += 1) {
			many.push({ id: `m-u${i}`, agentId: "agent-1", role: "user", text: `q${i}`, timestamp: 1, meta: { entryId: `u${i}` } });
			many.push({ id: `m-a${i}`, agentId: "agent-1", role: "assistant", text: `a${i}`, timestamp: 1, meta: { entryId: `a${i}` } });
		}
		// 新轮 q16 追加到尾部：窗口从 q7 起（下标 12）右移到 q8 起（下标 14）
		many.push({ id: "m-u16", agentId: "agent-1", role: "user", text: "q16", timestamp: 1, meta: { entryId: "u16" } });
		many.push({ id: "m-a16", agentId: "agent-1", role: "assistant", text: "a16", timestamp: 1, meta: { entryId: "a16" } });
		manager.messages.set("agent-1", many);
		// 旧窗口 = q7 起（DOM 3 / atom 9 / main 12 模型的尾部 9 轮起点）；窗口游标收口在 MessageEmitBatcher
		manager.messageEmit.displayWindowStartByAgent.set("agent-1", 12);
		// 匿名会话（无文件路径/无 entryId 映射）：headOffset 未知 = -1，flush 后必须保持 -1（M2）
		manager.messageHeadOffsetByAgent.set("agent-1", -1);
		const payloads = [];
		manager.onOutput((channel, payload) => {
			if (channel === "agents:message") payloads.push(payload);
		});
		manager.flushMessageEmit("agent-1");
		// H2：窗口右移滑出的旧窗口头部轮随全量 flush 下发（渲染层并入历史前缀，锚点轮不消失）
		const slidePayload = payloads.find((p) => p.slideOut !== undefined);
		assert.ok(slidePayload, "full flush must carry slideOut");
		assert.deepEqual(
			Array.from(slidePayload.slideOut, (m) => m.meta.entryId),
			["u7", "a7"],
		);
		assert.equal(slidePayload.windowStart, 14, "窗口右移到 q8 起（下标 14）");
		assert.equal(slidePayload.messages[0].meta.entryId, "u8");
		assert.equal(manager.messageEmit.pendingSlideOutByAgent.get("agent-1"), undefined, "flush 后待发滑出已清空");
		// M2：-1 保持 -1（修复前被递增成 5 的伪造游标）
		assert.equal(manager.messageHeadOffsetByAgent.get("agent-1"), -1);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("stale window cursor beyond array length is recomputed instead of emitting an empty snapshot", async () => {
	// 回归（用户反馈「编辑回退后显示正在执行，但会话流不加载」）：
	// 编辑重发会先截断会话文件再重新追加，消息数组长度来回跳（实测 946↔1072）；
	// 游标只在长度变化时重算，一旦长度恰好回到上次缓存值，旧游标（照更长数组算的）
	// 就被沿用，all.slice(windowStart) 切出空数组 —— 界面表现为「在跑但什么都没有」。
	// fork 换代（mutationFork 会换 agentId）也会让旧游标越界。
	const { manager, directory } = await createHarness();
	try {
		const many = [];
		for (let i = 1; i <= 4; i += 1) {
			many.push({ id: `m-u${i}`, agentId: "agent-1", role: "user", text: `q${i}`, timestamp: 1, meta: { entryId: `u${i}` } });
			many.push({ id: `m-a${i}`, agentId: "agent-1", role: "assistant", text: `a${i}`, timestamp: 1, meta: { entryId: `a${i}` } });
		}
		manager.messages.set("agent-1", many);
		// 模拟截断后残留的旧游标：比当前数组还靠后，且「长度」缓存值刻意写成当前长度，
		// 让 old 逻辑跳过重算（这正是真实缺陷的触发条件）。
		manager.messageEmit.displayWindowStartByAgent.set("agent-1", many.length + 20);
		manager.messageEmit.displayWindowComputedLengthByAgent.set("agent-1", many.length);

		const payloads = [];
		manager.onOutput((channel, payload) => {
			if (channel === "agents:message") payloads.push(payload);
		});
		manager.flushMessageEmit("agent-1");

		// 越界游标重算后可能落到 0：此时 payload 不带 windowStart 字段（全量），
		// 判定标准是「下发内容非空」而不是字段是否存在。
		assert.ok(payloads.length > 0, "必须发出快照");
		const last = payloads.at(-1);
		assert.ok(last.messages.length > 0, "游标越界时不能下发空快照");
		assert.equal(last.messages.at(-1).meta.entryId, "a4", "尾部内容必须可见");
		assert.ok((last.windowStart ?? 0) < many.length, "游标必须落回数组范围内");
		// 游标已修正并写回，后续 flush 不会再次越界
		assert.ok(manager.messageEmit.displayWindowStartByAgent.get("agent-1") < many.length);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("replacement getMessageWindow recomputes a stale out-of-range cursor instead of returning an empty snapshot", async () => {
	// fork/换绑后的 attach 快照走 getMessageWindow 独立路径，不复用 flush 的越界兜底：
	// 游标落在数组末尾时 Math.min 钳制后 all.slice(len) 为空——渲染层只能看到「正在执行」。
	const { manager, directory } = await createHarness();
	try {
		const many = [];
		for (let i = 1; i <= 3; i += 1) {
			many.push({ id: `m-u${i}`, agentId: "agent-1", role: "user", text: `q${i}`, timestamp: 1, meta: { entryId: `u${i}` } });
			many.push({ id: `m-a${i}`, agentId: "agent-1", role: "assistant", text: `a${i}`, timestamp: 1, meta: { entryId: `a${i}` } });
		}
		manager.messages.set("agent-1", many);
		manager.messageEmit.displayWindowStartByAgent.set("agent-1", many.length + 20);
		const snapshot = manager.getMessageWindow("agent-1");
		assert.ok(snapshot.messages.length > 0, "越界游标不得下发空快照");
		assert.equal(snapshot.messages.at(-1).meta.entryId, "a3", "尾部消息必须可见");
		assert.ok((snapshot.windowStart ?? 0) < many.length, "游标必须落回数组范围内");
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("trimRuntimeCache increments headOffset for file-backed sessions only (M2 regression)", async () => {
	const { manager, sessionPath, directory } = await createHarness();
	try {
		const many = [];
		for (let i = 1; i <= 15; i += 1) {
			many.push({ id: `m-u${i}`, agentId: "agent-1", role: "user", text: `q${i}`, timestamp: 1, meta: { entryId: `u${i}` } });
			many.push({ id: `m-a${i}`, agentId: "agent-1", role: "assistant", text: `a${i}`, timestamp: 1, meta: { entryId: `a${i}` } });
		}
		manager.messages.set("agent-1", many);
		manager.messageHeadOffsetByAgent.set("agent-1", 0);
		const payloads = [];
		manager.onOutput((channel, payload) => {
			if (channel === "agents:message") payloads.push(payload);
		});
		manager.trimRuntimeCache("agent-1");
		// 被裁 q1..a3 = 6 条角色消息 → 数值游标前移 6；
		// 窗口 = 尾部 9 轮（q7 起，trim 后数组下标 6），文件消息下标 = 6 + 6 = 12
		assert.equal(manager.messageHeadOffsetByAgent.get("agent-1"), 6);
		const full = payloads.find((p) => p.windowStart !== undefined);
		assert.ok(full, "windowed full flush expected");
		assert.equal(full.windowStart, 6);
		assert.equal(full.windowStartFilePos, 12);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("delete uses the JSONL leaf even when get_entries reports a foreign leaf", async () => {
	const { manager, directory } = await createHarness();
	const rpcCalls = [];
	const editorCalls = [];
	try {
		const runtime = manager.agents.get("agent-1");
		runtime.process.client.request = async (command) => {
			rpcCalls.push(command.type);
			if (command.type === "get_entries") {
				return { success: true, data: { leafId: "not-in-file" } };
			}
			return { success: true, data: {} };
		};
		manager.sessionFileEditor = {
			deleteMessage: async (input) => {
				editorCalls.push(input.target);
				return {};
			},
		};
		manager.loadMessages = async () => {};
		await manager.deleteMessage("agent-1", "m-e12");
		assert.equal(editorCalls.length, 1);
		assert.equal(editorCalls[0].entryId, "e12");
		// 文件活动分支末条是 e12；RPC 的陌生 leaf 不得传给 SessionFileEditor。
		assert.equal(editorCalls[0].activeLeafId, "e12");
		assert.equal(rpcCalls.includes("get_entries"), false);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("cache-miss delete of a message absent from the file rejects with Message not found", async () => {
	const { manager, sessionPath, directory } = await createHarness();
	try {
		manager.loadMessages = async () => {};
		await assert.rejects(manager.deleteMessage("agent-1", "agent-1-history-nope"), /Message not found/);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("delete after send+abort locates the user bubble by the renderer requestId", async () => {
	const { manager, directory } = await createHarness();
	const requestId = "optimistic-request-id";
	const editorCalls = [];
	try {
		const runtime = manager.agents.get("agent-1");
		runtime.tab.status = "idle";
		runtime.process.isRunning = () => true;
		runtime.process.client.request = async ({ type }) => {
			if (type === "prompt") return { success: true, data: {} };
			if (type === "abort") return { success: true, data: {} };
			if (type === "get_entries") return { success: true, data: { leafId: "e12" } };
			return { success: true, data: {} };
		};
		manager.sessionFileEditor = {
			deleteMessage: async (input) => {
				editorCalls.push(input.target);
				return {};
			},
		};
		manager.loadMessages = async () => {};

		const sent = await manager.sendPrompt({
			agentId: "agent-1",
			message: "send-then-abort-then-delete",
			requestId,
		});
		assert.equal(sent.accepted, true);
		await manager.abort("agent-1");

		// 渲染层乐观气泡 id = requestId；中断后用户立刻删这条，必须命中同一条缓存，不能再抛 Message not found
		await manager.deleteMessage("agent-1", requestId);
		assert.equal(editorCalls.length, 1);
		assert.equal(editorCalls[0].legacyMessageId, requestId);
		assert.equal(editorCalls[0].role, "user");
		assert.equal(editorCalls[0].text, "send-then-abort-then-delete");
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("delete after abort drops an unpersisted turn from runtime cache instead of failing", async () => {
	const { manager, directory } = await createHarness();
	try {
		manager.messages.set("agent-1", [
			{
				id: "optimistic-request-id",
				agentId: "agent-1",
				role: "user",
				text: "unpersisted prompt",
				timestamp: 1,
				meta: { requestId: "optimistic-request-id" },
			},
			{
				id: "aborted-assistant",
				agentId: "agent-1",
				role: "assistant",
				text: "partial",
				timestamp: 2,
			},
		]);
		manager.sessionFileEditor = {
			deleteMessage: async () => {
				const error = new Error("Message was not found on the active session branch");
				error.code = "SESSION_ENTRY_NOT_FOUND";
				throw error;
			},
		};
		manager.loadMessages = async () => {
			throw new Error("unpersisted delete must not reload from file");
		};
		// 中断后 JSONL 还没这条：不能把「文件未命中」当成用户可见的删除失败
		await manager.deleteMessage("agent-1", "optimistic-request-id");
		const remaining = manager.messages.get("agent-1");
		assert.equal(
			remaining.some((message) => message.text === "unpersisted prompt"),
			false,
		);
		assert.equal(
			remaining.some((message) => message.id === "aborted-assistant"),
			false,
		);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("loadMessages applies context_edit so deleted messages stay deleted after runtime restart", async () => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-runtime-context-edit-"));
	const sessionPath = join(directory, "session.jsonl");
	try {
		// 会话文件语义与 pi 一致：删除/编辑只追加 context_edit，原文行保留。
		const lines = [
			entryLine("u1", null, "user", "q1"),
			entryLine("a1", "u1", "assistant", "answer to delete"),
			entryLine("u2", "a1", "user", "q2"),
			entryLine("a2", "u2", "assistant", "answer 2"),
			JSON.stringify({ type: "context_edit", id: "ce1", parentId: "a2", targetId: "a1", replacement: null, timestamp: "2026-11-02T09:09:52.794Z" }),
			JSON.stringify({ type: "context_edit", id: "ce2", parentId: "ce1", targetId: "u2", replacement: { content: "edited question" }, timestamp: "2026-11-02T09:09:53.000Z" }),
		];
		await writeFile(sessionPath, lines.join("\n") + "\n", "utf8");
		const runtime = {
			tab: {
				id: "agent-1",
				projectId: "project-1",
				cwd: "C:/project",
				title: "Session",
				status: "idle",
				sessionPath,
				sessionEnvironment: "native",
				sessionSource: "pi",
				createdAt: 1,
			},
			process: { client: { request: async () => ({ success: true, data: {} }) } },
		};
		const manager = new AgentManager(
			() => ({ id: "project-1", name: "Project", path: "C:/project" }),
			() => null,
			{ get: () => ({}) },
			{},
		);
		manager.agents.set("agent-1", runtime);

		await manager.loadMessages("agent-1");
		const cached = manager.messages.get("agent-1");
		// 运行时窗口必须与停止态/历史页同一套 context_edit 投影：被删条目不再出现，
		// 编辑条目显示改写后的正文（修复前两者都会从原始行回显成原文）。
		assert.equal(cached.map((message) => message.meta?.entryId).join(","), "u1,u2,a2");
		assert.equal(
			cached.some((message) => message.meta?.entryId === "a1"),
			false,
		);
		assert.equal(cached.find((message) => message.meta?.entryId === "u2").text, "edited question");
		// 槽位对齐不被过滤打乱：a2 仍是自己那条消息
		assert.equal(cached.find((message) => message.meta?.entryId === "a2").text, "answer 2");
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("a resident runtime anchor no longer on disk cannot label an obsolete prefix with the active index version", async () => {
	const { manager, sessionPath, directory } = await createHarness();
	try {
		manager.sessionFileVersionByAgent.set("agent-1", await manager.sessionHistoryReader.getSessionIndexVersion(sessionPath));
		const valid = await manager.tryReadRuntimeTurnPage(sessionPath, "agent-1", { beforeEntryId: "e9", turnCount: 2 });
		assert.ok(valid);
		await writeFile(sessionPath, entryLine("new-root", "e3", "user", "branch") + "\n" + entryLine("new-end", "new-root", "assistant", "done") + "\n", { flag: "a" });
		assert.equal(await manager.sessionHistoryReader.resolveEntryPosition(sessionPath, "e9"), undefined);
		const stale = await manager.tryReadRuntimeTurnPage(sessionPath, "agent-1", { beforeEntryId: "e9", turnCount: 2 });
		assert.equal(stale, null);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

for (const scenario of ["overlap", "prefetch", "single", "append", "shorten", "failure", "abort", "unstable", "clock", "earlyOnly"]) {
	test("history ownership and file provenance: " + scenario, async () => {
		const { manager: m, sessionPath: file, directory } = await createHarness();
		const id = "agent-1",
			reader = m.sessionHistoryReader,
			frames = [];
		const gate = Promise.withResolvers(),
			seen = Promise.withResolvers();
		const initial = m.messages.get(id);
		if (scenario === "clock") initial.at(-1).timestamp = Date.now() + 5000;
		const firstEdits = reader.getSessionContextEdits.bind(reader);
		let calls = 0;
		try {
			m.onOutput((channel, p) => {
				if (channel === "agents:message") frames.push([p.fileVersion, p.messages.at(-1)?.text]);
			});
			const delayed = scenario === "prefetch" || scenario === "abort" || scenario === "earlyOnly";
			reader.getSessionContextEdits = async (...args) => {
				const data = await firstEdits(...args);
				if (++calls === 1 && !delayed) {
					seen.resolve();
					await gate.promise;
				}
				if (scenario === "unstable") await writeFile(file, "\n", { flag: "a" });
				return data;
			};
			const original = delayed ? await m.readRecentMessagesFromSessionFile(file, 10) : undefined;
			const old = m.loadMessages(id, true, delayed ? gate.promise : undefined).then(
				() => null,
				(e) => e,
			);
			if (!delayed) await seen.promise;
			const n = scenario === "shorten" ? 8 : 12;
			if (scenario === "append") await writeFile(file, entryLine("e13", "e12", "user", "added") + "\n", { flag: "a" });
			else await writeFile(file, Array.from({ length: n }, (_, i) => entryLine("e" + (i + 1), i ? "e" + i : null, i % 2 ? "assistant" : "user", "new " + (i + 1))).join("\n") + "\n");
			if (scenario === "failure") {
				await assert.rejects(m.loadMessages(id, true, Promise.reject(new Error("new read failed"))), /new read failed/);
			} else if (["overlap", "prefetch", "abort"].includes(scenario)) await m.loadMessages(id, true);
			if (scenario === "single") m.messages.get(id).push({ agentId: id, id: "live", role: "user", text: "unsaved", timestamp: Date.now() });
			if (scenario === "abort") gate.reject(new Error("aborted"));
			else gate.resolve(original);
			const error = await old;
			if (scenario === "abort") assert.match(error.message, /superseded/);
			if (scenario === "failure" || scenario === "unstable") {
				assert.ok(error);
				assert.equal(m.messages.get(id), initial);
				assert.deepEqual(frames, []);
				assert.ok(calls <= 2);
				return;
			}
			const st = await stat(file),
				expected = scenario === "append" ? "added" : "new " + n;
			const list = m.messages.get(id);
			assert.equal(list.filter((x) => x.meta?.entryId).at(-1)?.text, expected);
			if (scenario === "single") assert.equal(list.at(-1)?.text, "unsaved");
			assert.equal(frames[0][0].replace(/:g[a-f0-9]{64}:/, ":"), st.mtimeMs + ":" + st.size);
			assert.deepEqual(frames, [[await reader.getSessionIndexVersion(file), scenario === "single" ? "unsaved" : expected]]);
			assert.equal(m.sessionFileVersionByAgent.get(id), frames[0][0]);
		} finally {
			gate.resolve();
			await rm(directory, { recursive: true, force: true });
		}
	});
}

test("history generation: an equal-size rewrite between real batches never publishes a mixed window", async () => {
	const { manager, sessionPath, directory } = await createHarness();
	const stamp = 1700000000;
	const old = Array.from({ length: 70 }, (_, i) => entryLine("k" + i, i ? "k" + (i - 1) : null, i ? "assistant" : "user", "old-" + i)).join("\n") + "\n";
	const handle = await open(sessionPath, "r"),
		proto = Object.getPrototypeOf(handle),
		read = proto.read;
	await handle.close();
	const frames = [];
	try {
		await writeFile(sessionPath, old);
		await utimes(sessionPath, stamp, stamp);
		await manager.loadMessages("agent-1");
		manager.onOutput((ch, p) => {
			if (ch === "agents:message") frames.push(p.messages.map((m) => m.text).join("|"));
		});
		let changed = false;
		proto.read = async function (...args) {
			const result = await read.apply(this, args);
			if (!changed && Buffer.isBuffer(args[0]) && args[0].toString("utf8", 0, result.bytesRead).includes("old-0")) {
				changed = true;
				await writeFile(sessionPath, old.replaceAll("old-", "new-"));
				await utimes(sessionPath, stamp, stamp);
			}
			return result;
		};
		await manager.loadMessages("agent-1");
		assert.ok(changed);
		assert.deepEqual(frames, [Array.from({ length: 70 }, (_, i) => "new-" + i).join("|")]);
	} finally {
		proto.read = read;
		await rm(directory, { recursive: true, force: true });
	}
});

for (const mode of ["early", "edits", "explicit", "before", "equal", "after", "replace"]) {
	test("history generation: disk wins over old projection while retaining pending requests " + mode, async () => {
		const { manager: m, sessionPath: file, directory } = await createHarness(),
			id = "agent-1";
		const stamp = 1700000000,
			now = Date.now() - 5000;
		try {
			await utimes(file, stamp, stamp);
			await m.loadMessages(id);
			const initial = m.messages.get(id);
			initial.at(-1).timestamp = now + (mode === "before" ? -1 : mode === "equal" ? 0 : 1);
			const change = async () => {
				const path = mode === "replace" ? file + ".new" : file;
				await writeFile(path, (await readFile(file, "utf8")).replace("e12 text", "NEW TEXT"));
				await utimes(path, stamp, stamp);
				if (path !== file) await rename(path, file);
			};
			const early = mode === "early" ? await m.readRecentMessagesFromSessionFile(file, 10) : undefined;
			if (early) await change();
			const add = () => initial.push({ id: "live", agentId: id, role: "user", text: "LIVE", timestamp: mode === "edits" ? Date.now() : now, meta: { requestId: "req" } });
			if (mode !== "edits") add();
			const reader = m.sessionHistoryReader,
				orig = reader.getSessionContextEdits.bind(reader);
			let calls = 0;
			reader.getSessionContextEdits = async (...args) => {
				const result = await orig(...args);
				if (++calls === 1 && !early) {
					await change();
					if (mode === "edits") add();
				}
				return result;
			};
			if (["equal", "before", "after"].includes(mode)) {
				m.historyLoader.reloadMessagesAfterCompaction(id);
				for (let i = 0; i < 400 && m.historyLoader.compactionReloadInFlight.has(id); i++) await new Promise((resolve) => setTimeout(resolve, 5));
				assert.ok(!m.historyLoader.compactionReloadInFlight.has(id));
			} else await m.loadMessages(id, false, early ? Promise.resolve(early) : undefined, mode === "edits" ? undefined : { preserveMessagesAfter: now });
			const rows = m.messages.get(id);
			assert.equal(rows.length, 13);
			assert.equal(new Set(rows.map((m) => m.id)).size, 13);
			assert.equal(rows.at(-2).text, "NEW TEXT");
			assert.equal(rows.at(-1).meta.requestId, "req");
			assert.ok(calls <= 2);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
}

for (const scenario of ["spaced", "same tick", "reject", "defer", "delayed", "handled", "retry"]) {
	test("compaction reconciles repeated prompts one by one: " + scenario, async () => {
		const { manager, directory, sessionPath } = await createHarness();
		const id = "agent-1";
		try {
			const runtime = manager.agents.get(id);
			runtime.process.isRunning = () => true;
			await manager.loadMessages(id, true);
			const frames = [];
			manager.onOutput((channel, payload) => {
				if (channel === "agents:message" && payload.messages) frames.push(payload.messages);
			});
			const expected = [];
			let release;
			const gate = new Promise((resolve) => {
				release = resolve;
			});
			for (let i = 0; i < 3; i++) {
				const requestId = "req-" + (scenario === "retry" && i === 2 ? 1 : i);
				const skip = i === 1 && ["reject", "defer", "handled", "retry"].includes(scenario);
				runtime.process.client.request = async (request) => {
					if (request.type !== "prompt") return { success: true, data: {} };
					if (i === 1 && scenario === "delayed") await gate;
					if (skip && scenario !== "handled") return { success: false, error: scenario === "reject" ? "unsupported" : "Cannot submit a prompt while compaction is in progress. Wait for compaction to finish and retry." };
					return { success: true, data: { disposition: skip ? "handled" : i ? "queued" : "started" } };
				};
				const sent = manager.sendPrompt({ agentId: id, requestId, message: "again" });
				if (i === 1 && scenario === "delayed") {
					await reload();
					release();
				}
				const result = await sent;
				assert.equal(result.accepted, !skip || scenario === "handled");
				if (skip && (scenario === "defer" || scenario === "retry")) assert.equal(result.deferral, "compaction-in-progress");
				if (!result.accepted) {
					const userIds = (rows) =>
						Array.from(rows)
							.filter((row) => row.role === "user" && row.text === "again")
							.map((row) => row.id);
					assert.deepEqual(userIds(manager.messages.get(id)), ["req-0"]);
					assert.deepEqual(userIds(frames.at(-1)), ["req-0"]);
				}
				if (!skip) expected.push(manager.messages.get(id).findLast((row) => row.id === requestId));
				if (scenario !== "same tick") await new Promise((resolve) => setTimeout(resolve, 12));
			}
			if (scenario === "same tick") for (const row of expected) row.timestamp = expected[0].timestamp;
			runtime.process.client.request = async () => ({ success: true, data: {} });
			let parentId = "e12";
			async function reload() {
				manager.handlePiEvent(id, { type: "compaction_start", reason: "threshold" });
				manager.handlePiEvent(id, { type: "compaction_end", result: true, aborted: false });
				for (let j = 0; j < 400 && manager.historyLoader.compactionReloadInFlight.has(id); j++) await new Promise((resolve) => setTimeout(resolve, 5));
				assert.equal(manager.historyLoader.compactionReloadInFlight.has(id), false);
			}
			for (let count = 0; count <= expected.length; count++) {
				if (count) {
					const row = expected[count - 1];
					const e = JSON.parse(entryLine("new-" + count, parentId, "user", row.text));
					e.timestamp = new Date(row.timestamp).toISOString();
					e.message.timestamp = row.timestamp;
					await writeFile(sessionPath, JSON.stringify(e) + "\n", { flag: "a" });
					parentId = e.id;
				}
				const compact = { type: "compaction", id: "c-" + count, parentId, timestamp: new Date().toISOString(), firstKeptEntryId: "e1", tokensBefore: 2500, summary: "summary" };
				await writeFile(sessionPath, JSON.stringify(compact) + "\n", { flag: "a" });
				parentId = compact.id;
				frames.length = 0;
				await reload();
				for (const rows of [manager.messages.get(id), frames.at(-1)]) {
					assert.deepEqual(
						Array.from(
							rows.filter((row) => row.role === "user" && row.text === "again"),
							(row) => [row.id, row.meta?.entryId],
						),
						expected.map((row, i) => [row.id, i < count ? "new-" + (i + 1) : undefined]),
					);
				}
			}
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
}

for (const mode of ["early", "early tied", "late receipt", "all queued", "split queue", "overlapping preflights"]) {
	test("compaction respects the dequeue boundary: " + mode, async () => {
		const { manager, directory, sessionPath } = await createHarness();
		const id = "agent-1";
		try {
			const runtime = manager.agents.get(id);
			runtime.process.isRunning = () => true;
			await manager.loadMessages(id, true);
			const frames = [];
			const deltas = [];
			let visible = [];
			manager.onOutput((channel, payload) => {
				if (channel !== "agents:message" || !payload.messages) return;
				const previous = visible;
				visible = [...previous.slice(0, payload.upsertFrom ?? 0), ...structuredClone(payload.messages)];
				if (payload.upsertFrom === undefined) frames.push(visible);
				else deltas.push({ previous, visible, payload });
			});
			const gate = Promise.withResolvers();
			const queued = Promise.withResolvers();
			const overlap = mode === "overlapping preflights";
			let submissions = 0;
			runtime.process.client.request = async (request) => {
				if (request.type !== "prompt") return { success: true, data: {} };
				if (++submissions === 1 && (mode === "late receipt" || overlap)) {
					queued.resolve();
					await gate.promise;
				}
				return { success: true, data: { disposition: "queued" } };
			};
			const stamps = [0, 1, 2].map((i) => Date.now() + (mode === "early tied" ? 0 : i * 8));
			const send = (i) => manager.sendPrompt({ agentId: id, requestId: "r" + i, message: "repeat", streamingBehavior: i || overlap ? "steer" : "followUp" });
			const saved = [];
			let parent = "e12";
			async function drain(i) {
				const entry = JSON.parse(entryLine("u" + i, parent, "user", "repeat"));
				entry.message.timestamp = stamps[i];
				entry.timestamp = new Date(stamps[i]).toISOString();
				manager.handlePiEvent(id, { type: "message_start", message: entry.message });
				await writeFile(sessionPath, JSON.stringify(entry) + "\n", { flag: "a" });
				manager.handlePiEvent(id, { type: "message_end", message: entry.message });
				saved.push(i);
				parent = entry.id;
			}
			async function check() {
				const summary = { type: "compaction", id: "c" + saved.length, parentId: parent, timestamp: new Date().toISOString(), firstKeptEntryId: "e1", tokensBefore: 5, summary: "test" };
				manager.handlePiEvent(id, { type: "compaction_start", reason: "threshold" });
				await writeFile(sessionPath, JSON.stringify(summary) + "\n", { flag: "a" });
				parent = summary.id;
				// Force the 50 ms timestamp patch before the full history snapshot.
				// It must preserve every identity in the previous visible window.
				if (manager.messageEmit.dirtyFromByAgent.has(id)) manager.messageEmit.flush(id);
				frames.length = 0;
				manager.handlePiEvent(id, { type: "compaction_end", result: true, aborted: false });
				for (let j = 0; j < 400 && manager.historyLoader.compactionReloadInFlight.has(id); j++) await new Promise((resolve) => setTimeout(resolve, 5));
				assert.ok(frames.length > 0 && !manager.historyLoader.compactionReloadInFlight.has(id));
				const expected = [...saved, ...[0, 1, 2].filter((i) => !saved.includes(i))].map((i) => ["r" + i, saved.includes(i) ? "u" + i : undefined]);
				for (const rows of [...frames, manager.messages.get(id)])
					assert.deepEqual(
						Array.from(
							rows.filter((row) => row.role === "user" && row.text === "repeat"),
							(row) => [row.id, row.meta?.entryId],
						),
						expected,
					);
			}
			const first = send(0);
			if (mode === "late receipt" || overlap) await queued.promise;
			else assert.ok((await first).accepted);
			if (mode.startsWith("early")) await drain(0);
			assert.ok((await send(1)).accepted);
			if (mode === "split queue") {
				await drain(1);
				await drain(0);
			}
			assert.ok((await send(2)).accepted);
			if (overlap) {
				gate.resolve();
				await first;
			}
			if (!saved.length) await drain(1);
			await check();
			gate.resolve();
			assert.ok((await first).accepted);
			for (const i of [1, 2, 0]) {
				if (saved.includes(i)) continue;
				await drain(i);
				await check();
			}
			assert.ok(deltas.length > 0);
			const identities = (rows) => rows.map((row) => [row.id, row.meta?.entryId]);
			for (const patch of deltas) {
				assert.equal(patch.payload.windowStart ?? 0, 0);
				assert.equal(patch.visible.length, patch.payload.totalLength);
				assert.deepEqual(identities(patch.visible), identities(patch.previous));
			}
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
}

for (const count of [31, 32, 40, "deleted", "edited", "early start", "early pair"]) {
	test("reload after a tool-heavy turn keeps delivered and queued requests distinct: " + count, async () => {
		const { manager, directory, sessionPath } = await createHarness();
		const id = "agent-1";
		try {
			const runtime = manager.agents.get(id);
			runtime.process.isRunning = () => true;
			await manager.loadMessages(id, true);
			const stamp = Date.now();
			const user = { role: "user", content: [{ type: "text", text: "again" }], timestamp: stamp };
			const early = count === "early start" || count === "early pair";
			let first = true;
			runtime.process.client.request = async (request) => {
				if (request.type !== "prompt") return { success: true, data: {} };
				if (first && early) {
					manager.handlePiEvent(id, { type: "message_start", message: user });
					if (count === "early pair") manager.handlePiEvent(id, { type: "message_end", message: user });
				}
				first = false;
				return { success: true, data: { disposition: "queued" } };
			};
			const send = async (requestId) => assert.ok((await manager.sendPrompt({ agentId: id, requestId, message: "again", streamingBehavior: "steer" })).accepted);
			await send("first");
			const lines = [];
			let parent = "e12";
			const record = (key, message) => {
				if (key !== "u" || !early) manager.handlePiEvent(id, { type: "message_start", message });
				lines.push(JSON.stringify({ id: key, parentId: parent, type: "message", timestamp: new Date(stamp).toISOString(), message }));
				parent = key;
				if (key !== "u" || count !== "early pair") manager.handlePiEvent(id, { type: "message_end", message });
			};
			record("u", user);
			for (let j = 0; j < (typeof count === "number" ? count : 40); j++) {
				const call = "call" + j;
				record("a" + j, { role: "assistant", content: [{ type: "toolCall", id: call, name: "example", arguments: {} }], stopReason: "toolUse", timestamp: stamp });
				record("t" + j, { role: "toolResult", toolCallId: call, toolName: "example", content: [{ type: "text", text: "ok" }], isError: false, timestamp: stamp });
			}
			if (count === "deleted" || count === "edited") {
				lines.push(JSON.stringify({ type: "context_edit", id: "edit", parentId: parent, targetId: "u", replacement: count === "deleted" ? null : { content: "updated" }, timestamp: new Date(stamp).toISOString() }));
				parent = "edit";
			}
			await send("second");
			manager.handlePiEvent(id, { type: "compaction_start", reason: "threshold" });
			lines.push(JSON.stringify({ type: "compaction", id: "compact", parentId: parent, timestamp: new Date(stamp).toISOString(), firstKeptEntryId: "e1", tokensBefore: 5, summary: "test" }));
			await writeFile(sessionPath, lines.join("\n") + "\n", { flag: "a" });
			const frames = [];
			manager.onOutput((channel, payload) => {
				if (channel === "agents:message" && payload.messages) frames.push(payload);
			});
			manager.handlePiEvent(id, { type: "compaction_end", result: true, aborted: false });
			for (let j = 0; j < 400 && manager.historyLoader.compactionReloadInFlight.has(id); j++) await new Promise((resolve) => setTimeout(resolve, 5));
			assert.ok(frames.length && !manager.historyLoader.compactionReloadInFlight.has(id));
			const expected = count === "deleted" ? [] : [["first", "u", count === "edited" ? "updated" : "again"]];
			expected.push(["second", undefined, "again"]);
			for (const { messages, upsertFrom } of [...frames, { messages: manager.messages.get(id) }]) {
				assert.equal(upsertFrom, undefined);
				assert.deepEqual(
					Array.from(
						messages.filter((x) => x.role === "user" && (x.text === "again" || x.text === "updated")),
						(x) => [x.id, x.meta?.entryId, x.text],
					),
					expected,
				);
			}
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
}

test("same-stamp rewrites invalidate runtime cache and both page directions", async () => {
	const { manager: m, sessionPath: file, directory } = await createHarness(),
		id = "agent-1",
		reader = m.sessionHistoryReader;
	try {
		const stamp = 1700000000;
		await utimes(file, stamp, stamp);
		const versions = [];
		m.onOutput((ch, p) => {
			if (ch === "agents:message" && p.messages) versions.push(p.fileVersion);
		});
		await m.loadMessages(id);
		const before = await reader.getSessionIndexVersion(file);
		const page = () => reader.readSessionDisplayTurnPage(file, id, undefined, 1, undefined, { afterEntryId: "e6" });
		const earlier = () => reader.readSessionDisplayTurnPage(file, id, 8, 1);
		assert.equal((await page()).indexVersion, before);
		await reader.readSessionDisplayTurnPage(file, id, 10, 1);
		assert.equal((await earlier()).indexVersion, before);
		const old = await stat(file);
		await writeFile(file, (await readFile(file, "utf8")).replace("e7 text", "E7 TEXT"));
		await utimes(file, stamp, stamp);
		const now = await stat(file);
		assert.equal(now.mtimeMs, old.mtimeMs);
		assert.equal(now.size, old.size);
		const after = await reader.getSessionIndexVersion(file);
		assert.notEqual(before, after);
		assert.equal(await m.tryReadRuntimeTurnPage(file, id, { beforeEntryId: "e9", turnCount: 1 }), null);
		for (const result of [await earlier(), await page()]) {
			assert.equal(result.indexVersion, after);
			assert.equal(result.messages.find((row) => row.meta?.entryId === "e7")?.text, "E7 TEXT");
		}
		await m.loadMessages(id);
		assert.deepEqual(versions, [before, after]);
		assert.equal((await m.tryReadRuntimeTurnPage(file, id, { beforeEntryId: "e9", turnCount: 1 })).indexVersion, after);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

for (const mode of ["same batch", "next batch", "empty", "same phase", "replacement", "generation", "new process"]) {
	test("idle probe respects later activity: " + mode, async () => {
		const { manager, directory } = await createHarness();
		const id = "agent-1";
		const { PiRpcClient } = loadTsCommonJs("src/main/pi/PiRpcClient.ts");
		const input = new PassThrough();
		const output = new PassThrough();
		const client = new PiRpcClient(input, output);
		try {
			const runtime = manager.agents.get(id);
			runtime.tab.status = "running";
			runtime.process.client = client;
			runtime.process.isRunning = () => true;
			let notices = 0;
			manager.notifyAgentSettled = () => notices++;
			if (mode === "same phase") manager.advanceActivity(id, "processing_request");
			client.on("event", (event) => manager.handlePiEvent(id, event));
			const events = [{ type: "agent_start" }, { type: "message_start", message: { role: "assistant", content: [{ type: "text", text: "next" }], timestamp: Date.now() } }];
			const write = (items) => output.write(items.map((item) => JSON.stringify(item)).join("\n") + "\n");
			let first = true;
			input.on("data", (chunk) => {
				const request = JSON.parse(chunk.toString());
				const response = { type: "response", command: request.type, id: request.id, success: true, data: { isStreaming: !first, pendingMessageCount: 0 } };
				if (!first) return setImmediate(() => write([response]));
				first = false;
				assert.equal(request.type, "get_state");
				setImmediate(() => {
					if (mode === "replacement") manager.agents.set(id, { ...runtime, tab: { ...runtime.tab } });
					if (mode === "generation") runtime.tab.runtimeGeneration = 7;
					if (mode === "new process") runtime.process = { ...runtime.process };
					write(mode === "same batch" ? [response, ...events] : mode === "same phase" ? [response, { type: "turn_start" }] : [response]);
					if (mode === "next batch") setImmediate(() => write(events));
				});
			});
			await manager.markIdleIfPiReportsNoWork(id);
			await new Promise((resolve) => setImmediate(resolve));
			const newRun = mode === "same batch" || mode === "next batch";
			assert.equal(manager.activeAssistantMessageIds.has(id), newRun);
			assert.equal(runtime.tab.status, mode === "empty" ? "idle" : "running");
			assert.equal(notices, mode === "empty" || mode === "next batch" ? 1 : 0);
		} finally {
			client.close();
			await rm(directory, { recursive: true, force: true });
		}
	});
}

test("idle confirmation during compaction does not republish the previous window or swallow pending updates", async () => {
	const { manager, directory } = await createHarness();
	const id = "agent-1";
	const gate = Promise.withResolvers();
	try {
		const runtime = manager.agents.get(id);
		runtime.process.isRunning = () => true;
		await manager.loadMessages(id, true);
		const frames = [];
		manager.onOutput((channel, payload) => {
			if (channel === "agents:message" && payload.messages) frames.push(payload);
		});
		const loader = manager.historyLoader;
		const load = loader.loadMessages.bind(loader);
		loader.loadMessages = async (...args) => {
			await gate.promise;
			return load(...args);
		};
		loader.reloadMessagesAfterCompaction(id);
		runtime.tab.status = "running";
		await manager.markIdleIfPiReportsNoWork(id);
		assert.equal(runtime.tab.status, "idle");
		assert.equal(frames.length, 0);
		runtime.tab.status = "running";
		const rows = manager.messages.get(id);
		rows.at(-1).text = "pending edit";
		manager.messageEmit.markDirtyFrom(id, rows.length - 1);
		await manager.markIdleIfPiReportsNoWork(id);
		assert.equal(frames.at(-1).messages.at(-1).text, "pending edit");
		gate.resolve();
		for (let j = 0; j < 400 && loader.compactionReloadInFlight.has(id); j++) await new Promise((resolve) => setTimeout(resolve, 5));
		assert.ok(!loader.compactionReloadInFlight.has(id));
		assert.equal(frames.at(-1).upsertFrom, undefined);
		assert.equal(frames.at(-1).messages.at(-1).meta.entryId, "e12");
	} finally {
		gate.resolve();
		for (let j = 0; j < 400 && manager.historyLoader.compactionReloadInFlight.has(id); j++) await new Promise((resolve) => setTimeout(resolve, 5));
		await rm(directory, { recursive: true, force: true });
	}
});

test("deferred tenth prompt restores the nine-turn window with a full snapshot", async () => {
	const { manager, sessionPath, directory } = await createHarness();
	const id = "agent-1";
	try {
		const runtime = manager.agents.get(id);
		runtime.process.isRunning = () => true;
		const extra = Array.from({ length: 6 }, (_, i) => entryLine("e" + (13 + i), "e" + (12 + i), i % 2 ? "assistant" : "user", "extra " + i));
		await writeFile(sessionPath, extra.join("\n") + "\n", { flag: "a" });
		await manager.loadMessages(id, true);
		const expected = Array.from(manager.messages.get(id), (row) => row.id);
		assert.equal(expected.length, 18);
		const frames = [];
		manager.onOutput((channel, payload) => {
			if (channel === "agents:message" && payload.messages) frames.push(payload);
		});
		runtime.process.client.request = async (request) => (request.type === "prompt" ? { success: false, error: "Cannot submit a prompt while compaction is in progress." } : { success: true, data: {} });
		const result = await manager.sendPrompt({ agentId: id, requestId: "deferred", message: "try later" });
		assert.equal(result.deferral, "compaction-in-progress");
		assert.ok(frames.some((frame) => frame.windowStart === 2 && frame.messages.at(-1).id === "deferred"));
		const restored = frames.at(-1);
		// An offset-zero patch cannot be applied relative to the shifted window.
		assert.equal(restored.upsertFrom, undefined);
		assert.equal(restored.windowStart ?? 0, 0);
		assert.deepEqual(
			Array.from(restored.messages, (row) => row.id),
			expected,
		);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test("an outstanding identical request can still own a queued receipt's apparent disk match", async () => {
	const { manager: m, directory, sessionPath: file } = await createHarness();
	const id = "agent-1",
		runtime = m.agents.get(id);
	try {
		runtime.process.isRunning = () => true;
		await m.loadMessages(id, true);
		const pending = [];
		runtime.process.client.request = async (r) => (r.type === "prompt" ? new Promise((resolve) => pending.push(resolve)) : { success: true, data: { isStreaming: true } });
		const send = (requestId) => m.sendPrompt({ agentId: id, requestId, message: "same" });
		const a = send("A"),
			b = send("B");
		await new Promise((resolve) => setImmediate(resolve));
		const entry = JSON.parse(entryLine("D0", "e12", "user", "same"));
		entry.message.timestamp = Date.now();
		await writeFile(file, JSON.stringify(entry) + "\n", { flag: "a" });
		pending[0]({ success: true, data: { disposition: "queued" } });
		await a;
		const snapshot = await m.readSessionOutline(file, undefined, false, m.getMessages(id));
		pending[1]({ success: true, data: { disposition: "started" } });
		await b;
		assert.equal(snapshot.entries.at(-1).liveMessageId, undefined);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
test("ambiguous receipts and lookalike titles never claim another submission", async () => {
	const { manager: m, sessionPath: file, directory } = await createHarness();
	const id = "agent-1",
		runtime = m.agents.get(id);
	try {
		runtime.process.isRunning = () => true;
		await m.loadMessages(id, true);
		const text = "x".repeat(150);
		let stamp;
		runtime.process.client.request = async (r) => {
			if (r.type !== "prompt") return { success: true, data: { isStreaming: false } };
			stamp = Date.now();
			return { success: true, data: { disposition: "started" } };
		};
		await m.sendPrompt({ agentId: id, requestId: "a", message: text });
		const append = async (key, parent, body, timestamp) => {
			const row = JSON.parse(entryLine(key, parent, "user", body));
			row.message.timestamp = timestamp;
			await writeFile(file, JSON.stringify(row) + "\n", { flag: "a" });
		};
		const aliases = async () =>
			Array.from(
				(await m.readSessionOutline(file, undefined, false, m.getMessages(id))).entries.filter((e) => e.liveMessageId),
				(e) => e.entryId,
			);
		await append("other", "e12", text + "!", stamp);
		await append("later", "other", text, stamp + 60000);
		assert.deepEqual(await aliases(), []);
		await append("first", "later", text, stamp);
		assert.deepEqual(await aliases(), ["first"]);
		await append("second", "first", text, stamp);
		assert.deepEqual(await aliases(), []);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
test("an early user event publishes the binding when the RPC receipt arrives", async () => {
	const { manager: m, directory } = await createHarness();
	const id = "agent-1",
		runtime = m.agents.get(id);
	try {
		runtime.process.isRunning = () => true;
		await m.loadMessages(id, true);
		let published;
		m.onOutput((ch, p) => {
			if (ch === "agents:message" && p.messages) {
				const row = p.messages.find((x) => x.id === "early");
				if (row) published = structuredClone(row);
			}
		});
		runtime.process.client.request = async (r) => {
			if (r.type !== "prompt") return { success: true, data: { isStreaming: true } };
			for (const type of ["message_start", "message_end"]) m.handlePiEvent(id, { type, message: { role: "user", content: "early question", timestamp: 12345 } });
			return { success: true, data: { disposition: "queued" } };
		};
		assert.ok((await m.sendPrompt({ agentId: id, requestId: "early", message: "early question" })).accepted);
		assert.equal(published.meta.persistedTimestamp, 12345);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
test("outline joins delayed disk writes to the two acknowledged requests without a replayed user event", async () => {
	const { manager: m, sessionPath: file, directory } = await createHarness();
	const id = "agent-1",
		runtime = m.agents.get(id);
	const { mergeOutlineRailItems } = loadTsCommonJs("src/renderer/src/components/session/timeline/outlineRailTicks.ts");
	try {
		runtime.process.isRunning = () => true;
		await m.loadMessages(id, true);
		let parent = "e12",
			n = 0;
		const saved = [];
		runtime.process.client.request = async (r) => {
			if (r.type !== "prompt") return { success: true, data: { isStreaming: false } };
			const stamp = Date.now(),
				key = "new-" + ++n;
			const entry = JSON.parse(entryLine(key, parent, "user", r.message));
			entry.timestamp = new Date(stamp + 19500).toISOString();
			entry.message.timestamp = stamp;
			saved.push(entry);
			parent = key;
			return { success: true, data: { disposition: "started" } };
		};
		const read = async () => {
			const outline = await m.readSessionOutline(file, undefined, false, m.getMessages(id));
			const live = m
				.getMessages(id)
				.filter((x) => x.meta?.requestId)
				.map((x) => ({ id: x.id, role: x.role, title: x.text, time: "local", ...x.meta }));
			return Array.from(
				mergeOutlineRailItems(
					live,
					outline.entries.map((e) => ({ ...e, title: e.preview, time: e.timestamp })),
				),
				(e) => e.id,
			);
		};
		for (const [requestId, message] of [
			["first", "review"],
			["second", "handoff"],
		]) {
			assert.ok((await m.sendPrompt({ agentId: id, requestId, message })).accepted);
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		assert.deepEqual((await read()).slice(6), ["first", "second"]);
		await writeFile(file, saved.map((x) => JSON.stringify(x) + "\n").join(""), { flag: "a" });
		assert.deepEqual((await read()).slice(6), ["first", "second"]);
		assert.ok((await m.sendPrompt({ agentId: id, requestId: "third", message: "review" })).accepted);
		assert.deepEqual((await read()).slice(6), ["first", "second", "third"]);
		const third = saved.at(-1);
		await writeFile(file, JSON.stringify(third) + "\n", { flag: "a" });
		assert.deepEqual((await read()).slice(6), ["first", "second", "third"]);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

for (const mode of ["wrong start", "wrong end", "early event", "reject", "defer", "unknown"]) {
	test("prompt identity across RPC and user events: " + mode, async () => {
		const { manager: m, sessionPath: file, directory } = await createHarness(),
			id = "agent-1";
		try {
			const runtime = m.agents.get(id);
			runtime.process.isRunning = () => true;
			await m.loadMessages(id, true);
			const stamp = Date.now();
			const event = (type, timestamp) => m.handlePiEvent(id, { type, message: { role: "user", content: [{ type: "text", text: "same" }], timestamp } });
			const frames = [];
			let visible = m.messages.get(id).slice();
			m.onOutput((ch, p) => {
				if (ch === "agents:message" && p.messages) {
					visible = [...visible.slice(0, p.upsertFrom ?? 0), ...p.messages];
					frames.push(visible.filter((x) => x.text === "same").map((x) => [x.id, x.meta?.entryId]));
				}
			});
			let attempt = 0;
			runtime.process.client.request = async (r) => {
				if (r.type !== "prompt") return { success: true, data: { isStreaming: true } };
				if (++attempt === 1) {
					if (mode === "reject") return { success: false, error: "unsupported" };
					if (mode === "defer") return { success: false, error: "Cannot submit a prompt while compaction is in progress. Wait for compaction to finish and retry." };
					if (mode === "unknown") throw Error("delivery uncertain");
					if (mode === "early event") event("message_start", 12345);
				}
				return { success: true, data: { disposition: "queued" } };
			};
			const send = () => m.sendPrompt({ agentId: id, requestId: "first", message: "same", streamingBehavior: "steer" });
			const initial = await send();
			if (mode === "unknown") {
				assert.equal(initial.delivery, "unknown");
				assert.equal(visible.filter((x) => x.id === "first").length, 1);
				return;
			}
			if (mode === "reject" || mode === "defer") {
				assert.equal(initial.accepted, false);
				assert.deepEqual(frames.at(-1), []);
				assert.ok(frames.every((frame) => frame.length <= 1));
				frames.length = 0;
				assert.ok((await send()).accepted);
			} else assert.ok(initial.accepted);
			assert.equal(m.messages.get(id).find((x) => x.id === "first").meta.persistedTimestamp, undefined);
			event("message_start", stamp + (mode === "wrong start" ? 777 : 0));
			const line = JSON.parse(entryLine("saved", "e12", "user", "same"));
			line.message.timestamp = stamp;
			line.timestamp = new Date(stamp).toISOString();
			await writeFile(file, JSON.stringify(line) + "\n", { flag: "a" });
			event("message_end", stamp + (mode === "wrong end" ? 777 : 0));
			await m.loadMessages(id);
			assert.ok(frames.length);
			for (const frame of frames) assert.equal(frame.length, 1);
			assert.deepEqual(frames.at(-1), [["first", "saved"]]);
			assert.equal(m.messages.get(id).filter((x) => x.id === "first").length, 1);
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
}

for (const split of [0, 1, 2, 3, 4, 5]) {
	test("queued prompt identities survive an RPC split after line " + split, async () => {
		const { manager, sessionPath, directory } = await createHarness();
		const id = "agent-1";
		const { PiRpcClient } = loadTsCommonJs("src/main/pi/PiRpcClient.ts");
		const input = new PassThrough();
		const output = new PassThrough();
		const client = new PiRpcClient(input, output);
		try {
			const runtime = manager.agents.get(id);
			runtime.process.client = client;
			runtime.process.isRunning = () => true;
			await manager.loadMessages(id, true);
			client.on("event", (event) => manager.handlePiEvent(id, event));
			const lines = [];
			const write = (batch) => {
				if (batch.length) output.write(batch.map((item) => JSON.stringify(item)).join("\n") + "\n");
			};
			input.on("data", (chunk) => {
				const request = JSON.parse(chunk.toString());
				const response = { type: "response", command: request.type, id: request.id, success: true };
				if (request.type === "prompt") lines.push({ ...response, data: { disposition: "queued" } });
				else write([{ ...response, data: { isStreaming: true } }]);
			});
			const ids = ["first", "second"];
			const sends = ids.map((requestId) => manager.sendPrompt({ agentId: id, requestId, message: "same", streamingBehavior: "steer" }));
			await new Promise((resolve) => setImmediate(resolve));
			assert.equal(lines.length, 2);
			const stamp = Date.now();
			const entries = ids.map((key, index) => {
				const entry = JSON.parse(entryLine(key + "-entry", index ? "first-entry" : "e12", "user", "same"));
				entry.message.timestamp = stamp + index;
				entry.timestamp = new Date(stamp + index).toISOString();
				for (const type of ["message_start", "message_end"]) lines.push({ type, message: entry.message });
				return JSON.stringify(entry);
			});
			write(lines.slice(0, split));
			await new Promise((resolve) => setImmediate(resolve));
			write(lines.slice(split));
			assert.ok((await Promise.all(sends)).every((result) => result.accepted));
			const users = () => Array.from(manager.messages.get(id)).filter((row) => row.text === "same");
			assert.deepEqual(
				users().map((row) => [row.id, row.meta?.persistedTimestamp]),
				[
					["first", stamp],
					["second", stamp + 1],
				],
			);
			await writeFile(sessionPath, entries.join("\n") + "\n", { flag: "a" });
			await manager.loadMessages(id);
			assert.deepEqual(
				users().map((row) => [row.id, row.meta?.entryId]),
				[
					["first", "first-entry"],
					["second", "second-entry"],
				],
			);
		} finally {
			client.close();
			await rm(directory, { recursive: true, force: true });
		}
	});
}

for (const evicted of [false, true])
	for (const rejected of [0, 1])
		for (const acceptFirst of [false, true]) {
			test("partial reload followed by a late rejection keeps one delivery: " + rejected + "/" + acceptFirst + "/evicted=" + evicted, async () => {
				const { manager, directory, sessionPath } = await createHarness();
				const id = "agent-1",
					text = "same pending";
				const gates = [Promise.withResolvers(), Promise.withResolvers()];
				try {
					const runtime = manager.agents.get(id);
					runtime.process.isRunning = () => true;
					await manager.loadMessages(id, true);
					let calls = 0,
						visible = [];
					manager.onOutput((channel, payload) => {
						if (channel === "agents:message" && payload.messages) visible = [...visible.slice(0, payload.upsertFrom ?? 0), ...structuredClone(payload.messages)];
					});
					runtime.process.client.request = async (req) => (req.type === "prompt" && calls < 2 ? gates[calls++].promise : { success: true, data: { disposition: "queued" } });
					const send = (i) => manager.sendPrompt({ agentId: id, requestId: "req" + i, message: text, streamingBehavior: "steer" });
					const pending = [send(0), send(1)];
					for (let i = 0; i < 400 && calls < 2; i++) await new Promise((resolve) => setTimeout(resolve, 5));
					assert.equal(calls, 2);
					const matching = (rows) => Array.from(rows).filter((r) => r.role === "user" && r.text === text);
					const current = () => matching(manager.messages.get(id));
					const names = () => current().map((row) => [row.id, row.meta?.entryId]);
					const entry = JSON.parse(entryLine("delivery", "e12", "user", text));
					entry.message.timestamp = Date.now();
					manager.handlePiEvent(id, { type: "message_start", message: entry.message });
					await writeFile(sessionPath, JSON.stringify(entry) + "\n", { flag: "a" });
					manager.handlePiEvent(id, { type: "message_end", message: entry.message });
					await manager.loadMessages(id, true);
					if (acceptFirst) await manager.loadMessages(id, false);
					const partial = names();
					assert.equal(partial.length, 2);
					assert.equal(partial[0][1], "delivery");
					assert.equal(partial[1][1], undefined);
					if (evicted) {
						let parent = "delivery";
						const entries = [];
						for (let i = 0; i < 64; i++) {
							const key = "extra" + i;
							entries.push(entryLine(key, parent, i % 2 ? "assistant" : "user", key));
							parent = key;
						}
						await writeFile(sessionPath, entries.join("\n") + "\n", { flag: "a" });
						await manager.loadMessages(id, false);
						assert.deepEqual(names(), [["req1", undefined]]);
					}
					for (const i of acceptFirst ? [1 - rejected, rejected] : [rejected, 1 - rejected]) {
						gates[i].resolve(i === rejected ? { success: false, error: "fixture rejection" } : { success: true, data: { disposition: "queued" } });
						assert.equal((await pending[i]).accepted, i !== rejected);
					}
					if (manager.messageEmit.dirtyFromByAgent.has(id)) manager.messageEmit.flush(id);
					const after = names();
					const emitted = matching(visible).map((row) => [row.id, row.meta?.entryId]);
					await manager.loadMessages(id, true);
					const again = names();

					for (const list of [after, emitted, again]) assert.deepEqual(list, evicted ? [] : [partial[0]]);
					if (evicted) return;
					assert.ok((await send(rejected)).accepted);
					await manager.loadMessages(id, true);
					assert.deepEqual(names(), [
						[partial[0][0], "delivery"],
						["req" + rejected, undefined],
					]);
					const retry = JSON.parse(entryLine("retry", "delivery", "user", text));
					retry.message.timestamp = entry.message.timestamp + 1;
					manager.handlePiEvent(id, { type: "message_start", message: retry.message });
					await writeFile(sessionPath, JSON.stringify(retry) + "\n", { flag: "a" });
					manager.handlePiEvent(id, { type: "message_end", message: retry.message });
					await manager.loadMessages(id, false);
					assert.deepEqual(names(), [
						[partial[0][0], "delivery"],
						["req" + rejected, "retry"],
					]);
				} finally {
					for (const gate of gates) gate.resolve({ success: false, error: "cleanup" });
					await rm(directory, { recursive: true, force: true });
				}
			});
		}

for (const mode of ["handled", "plain", "queued", "started", "persisted", "legacy", "expanded", "padded early", "padded args", "padded empty", "inner spaces", "different args", "different name", "busy retry"]) {
	test("prompt consumption and persisted skill: " + mode, async () => {
		const { manager, directory, sessionPath } = await createHarness();
		const id = "agent-1",
			text = mode === "plain" ? "plain input" : mode === "padded args" || mode === "padded early" ? "/skill:demo   args  " : mode === "padded empty" ? "/skill:demo    " : mode === "inner spaces" ? "/skill:demo one  two" : "/skill:demo args";
		try {
			const runtime = manager.agents.get(id);
			runtime.process.isRunning = () => true;
			await manager.loadMessages(id, true);
			let visible = [],
				calls = 0;
			const pick = (rows) =>
				Array.from(rows)
					.filter((r) => r.role === "user" && !r.text.endsWith(" text"))
					.map((r) => [r.id, r.meta?.entryId]);
			manager.onOutput((ch, p) => {
				if (ch === "agents:message" && p.messages) visible = [...visible.slice(0, p.upsertFrom ?? 0), ...structuredClone(p.messages)];
			});
			const expansion = mode.startsWith("padded") || mode === "inner spaces" || mode === "expanded" || mode.startsWith("different");
			const real = expansion
				? '<skill name="' + (mode === "different name" ? "other" : "demo") + '" location="sample/SKILL.md">\nReferences are relative to sample.\n\nExample\n</skill>' + (mode === "padded empty" ? "" : "\n\n" + (mode === "different args" ? "other" : mode === "inner spaces" ? "one two" : "args"))
				: text;
			async function save() {
				const entry = JSON.parse(entryLine("saved", "e12", "user", real));
				entry.message.timestamp = Date.now();
				entry.timestamp = new Date(entry.message.timestamp).toISOString();
				manager.handlePiEvent(id, { type: "message_start", message: entry.message });
				await writeFile(sessionPath, JSON.stringify(entry) + "\n", { flag: "a" });
				manager.handlePiEvent(id, { type: "message_end", message: entry.message });
			}
			const handled = ["handled", "plain", "persisted", "busy retry"].includes(mode);
			runtime.process.client.request = async (req, timeout, register) => {
				if (req.type !== "prompt") return { success: true, data: {} };
				if (mode === "padded early") await save();
				calls++;
				if (mode === "busy retry" && calls === 1) return { success: false, error: "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message." };
				if (mode === "persisted") {
					await save();
					await manager.loadMessages(id, true);
				}
				const response = { success: true, data: { disposition: handled ? "handled" : mode === "legacy" ? undefined : mode === "queued" ? "queued" : "started" } };
				if (mode !== "plain") register?.(response);
				return response;
			};
			const send = (requestId) => manager.sendPrompt({ agentId: id, message: text, requestId });
			if (mode === "handled") {
				runtime.process.client.request = async () => ({ success: true, data: { disposition: "queued" } });
				await send("other");
				runtime.process.client.request = async (req, timeout, register) => {
					const response = { success: true, data: { disposition: "handled" } };
					if (req.type === "prompt") register?.(response);
					return response;
				};
			}
			assert.equal((await send("client")).accepted, true);
			const expected = mode === "handled" ? [["other", undefined]] : mode === "persisted" ? [["client", "saved"]] : handled ? [] : [["client", undefined]];
			assert.deepEqual(pick(manager.messages.get(id)), expected);
			assert.deepEqual(pick(visible), expected);
			if (mode === "busy retry") assert.equal(calls, 2);
			if (!handled && mode !== "legacy" && mode !== "padded early") await save();
			for (let pass = 0; pass < 2; pass++) {
				await manager.loadMessages(id, true);
				const rows = pick(manager.messages.get(id));
				if (mode.startsWith("different") || mode === "inner spaces") {
					assert.equal(rows.length, 2);
					assert.deepEqual(rows[1], ["client", undefined]);
				} else assert.deepEqual(rows, handled || mode === "legacy" ? expected : [["client", "saved"]]);
			}
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
}

test("isolated automation keeps the full execution while anonymous chat stays bounded", async () => {
	for (const isolated of [false, true]) {
		const { manager, directory } = await createHarness();
		try {
			const id = "agent-1";
			const runtime = manager.agents.get(id);
			Object.assign(runtime.tab, { noSession: true, sessionPath: undefined, ...(isolated ? { automationRunId: "run" } : {}) });
			const rows = Array.from({ length: 1802 }, (_, i) => ({ id: "msg" + i, role: i % 2 ? "assistant" : "user", agentId: id, text: "line" + i, timestamp: i + 1 }));
			manager.messages.set(id, rows);
			manager.trimRuntimeCache(id);
			if (isolated) {
				assert.equal(manager.getMessages(id).length, 1802);
				manager.historyLoader.reloadMessagesAfterCompaction(id);
				assert.equal(manager.historyLoader.compactionReloadInFlight.has(id), false);
				assert.equal(manager.getMessages(id)[0].text, "line0");
			} else assert.ok(manager.getMessages(id).length <= 24);
			assert.equal(manager.getMessages(id).at(-1).text, "line1801");
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	}
});

// One fixture drives both paths. The tests differ in what the receipt can prove.
async function withExpandedEvent(commands, check) {
	const { manager, directory, sessionPath } = await createHarness(),
		id = "agent-1",
		text = '<skill name="demo" location="sample/SKILL.md">\nReferences are relative to sample.\n\nExample\n</skill>\n\nargs';
	const gates = commands.map(() => Promise.withResolvers());
	try {
		const runtime = manager.agents.get(id);
		runtime.process.isRunning = () => true;
		await manager.loadMessages(id, true);
		let calls = 0,
			visible = [];
		manager.onOutput((channel, payload) => {
			if (channel === "agents:message" && payload.messages) visible = [...visible.slice(0, payload.upsertFrom ?? 0), ...structuredClone(payload.messages)];
		});
		runtime.process.client.request = async (req) => (req.type === "prompt" && calls < gates.length ? gates[calls++].promise : { success: true, data: { disposition: "queued" } });
		const send = (i) => manager.sendPrompt({ agentId: id, requestId: "req" + i, message: commands[i], streamingBehavior: "steer" });
		const pending = commands.map((_, i) => send(i));
		for (let i = 0; i < 400 && calls < gates.length; i++) await new Promise((resolve) => setTimeout(resolve, 5));
		assert.equal(calls, gates.length);
		const matching = (rows) => Array.from(rows).filter((r) => r.role === "user" && !r.text.endsWith(" text"));
		const current = () => matching(manager.messages.get(id));

		const entry = JSON.parse(entryLine("delivery", "e12", "user", text));
		entry.message.timestamp = Date.now();
		manager.handlePiEvent(id, { type: "message_start", message: entry.message });
		await writeFile(sessionPath, JSON.stringify(entry) + "\n", { flag: "a" });
		manager.handlePiEvent(id, { type: "message_end", message: entry.message });
		await check({ manager, id, text, current, visible: () => matching(visible), gates, pending });
	} finally {
		for (const gate of gates) gate.resolve({ success: false, error: "cleanup" });
		await rm(directory, { recursive: true, force: true });
	}
}
const padded = "/skill:demo  args  ";
for (const rejected of [0, 1])
	for (const acceptFirst of [true, false])
		for (const early of [false, true])
			test("expanded skill across opposite receipts: " + rejected + "/" + acceptFirst + "/" + early, async () => {
				await withExpandedEvent([padded, "/skill:demo args"], async ({ manager, id, current, visible, gates, pending }) => {
					const names = () => current().map((row) => [row.id, row.meta?.entryId]);
					if (early) await manager.loadMessages(id, true);

					if (early) assert.equal(names().length, 2);
					for (const i of acceptFirst ? [1 - rejected, rejected] : [rejected, 1 - rejected]) {
						gates[i].resolve(i === rejected ? { success: false, error: "fixture rejection" } : { success: true, data: { disposition: "queued" } });
						assert.equal((await pending[i]).accepted, i !== rejected);
					}
					if (manager.messageEmit.dirtyFromByAgent.has(id)) manager.messageEmit.flush(id);
					assert.equal(names().length, 1);
					assert.equal(visible().length, 1);
					for (const force of [true, false]) {
						await manager.loadMessages(id, force);
						const rows = names();
						assert.equal(rows.length, 1);
						assert.equal(rows[0][1], "delivery");
						assert.notEqual(rows[0][0], "req" + rejected);
						if (!early) assert.equal(rows[0][0], "req" + (1 - rejected));
					}
				});
			});
for (const disposition of ["queued", "started", "handled", "reject"]) {
	test("one expanded skill reloads before receipt: " + disposition, async () => {
		await withExpandedEvent([padded], async ({ manager, id, text, current, visible, gates, pending }) => {
			await manager.loadMessages(id, true);
			const verify = () => {
				const rows = current();
				assert.equal(rows.length, 1);
				assert.equal(rows[0].meta?.entryId, "delivery");
				assert.notEqual(rows[0].id, "req0");
				assert.equal(rows[0].text, text);
				assert.equal(visible().length, 1);
			};
			verify();
			gates[0].resolve(disposition === "reject" ? { success: false, error: "no" } : { success: true, data: { disposition } });
			assert.equal((await pending[0]).accepted, disposition !== "reject");
			verify();
			for (const force of [true, false, true]) {
				await manager.loadMessages(id, force);
				verify();
			}
		});
	});
}
