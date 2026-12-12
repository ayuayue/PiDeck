import test from "node:test";
import assert from "node:assert/strict";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

/**
 * 判据：导轨合并结果里，同一 entryId（或无 entryId 时的同 id）只能出现一次。
 *
 * 事故（真机 2026-11-27，用户原话「末尾有两个的 bug，还是没修好」）：
 * 面板末尾两条一模一样的条目。盘上只有一条 user 消息、目录 112 条无重复、
 * buildOutline 单跑也正常 —— 重复发生在**追加分支**：旧代码的 usedEntryIds
 * 只在「已加载项匹配到目录项」时写入，未匹配的 live 项一律追加，于是同键两条都进去了。
 *
 * 反例（能红）：把追加分支改回 `if (!usedEntryIds.has(...)) merged.push(item)` 且不 add，
 * 同一 live 条目给两份 → 输出 2 条。
 */

const rail = () => loadTsCommonJs("src/renderer/src/components/session/timeline/outlineRailTicks.ts");

test("同一条 live 消息给两份：合并结果只留一条", () => {
	const { mergeOutlineRailItems } = rail();
	const live = { id: "m1", entryId: "e1", role: "user", title: "跳转还是很慢", time: "" };
	const merged = mergeOutlineRailItems([live, { ...live }], []);
	assert.equal(merged.length, 1, "同一 entryId 两条 -> " + merged.length + " 条（应为 1）");
});

test("有目录时，重复的 live 项也只追加一条（这才是真机那条路径）", () => {
	const { mergeOutlineRailItems } = rail();
	const dir = [{ entryId: "e1", title: "目录里的旧提问", time: "" }];
	const live = { id: "m2", entryId: "e2", role: "user", title: "跳转还是很慢", time: "" };
	const merged = mergeOutlineRailItems([live, { ...live }], dir);
	assert.equal(merged.length, 2, "1 条目录 + 1 条唯一 live，得到 " + merged.length + " 条");
	assert.equal(merged[1].entryId, "e2");
});
test("无 entryId 的 live 项按 messageId 去重", () => {
	const { mergeOutlineRailItems } = rail();
	const live = { id: "m2", role: "user", title: "末尾有两个", time: "" };
	const merged = mergeOutlineRailItems([live, { ...live }], []);
	assert.equal(merged.length, 1, "同 id 两条 -> " + merged.length + " 条（应为 1）");
});

test("目录里同一 entryId 出现两次：只画一条", () => {
	const { mergeOutlineRailItems } = rail();
	const dir = [
		{ entryId: "e1", title: "跳转还是很慢", time: "" },
		{ entryId: "e1", title: "跳转还是很慢", time: "" },
	];
	assert.equal(mergeOutlineRailItems([], dir).length, 1, "重复目录项应合并成一条");
});

test("已加载项与目录项重叠时，不额外追加（原行为不变）", () => {
	const { mergeOutlineRailItems } = rail();
	const loaded = [{ id: "m1", entryId: "e1", role: "user", title: "已加载的标题", time: "" }];
	const dir = [{ entryId: "e1", title: "目录的标题", time: "" }];
	const merged = mergeOutlineRailItems(loaded, dir);
	assert.equal(merged.length, 1);
	assert.equal(merged[0].title, "已加载的标题", "重叠时用已加载项的标题");
});

test("目录命中用带前缀的键：跨空间撞键时不许归错、丢条、重复", () => {
	const { mergeOutlineRailItems } = rail();
	// 已加载项 entryId="X"，另一条消息的 messageId 恰好也是 "X"（两个空间撞车）。
	const loaded = [
		{ id: "A", entryId: "X", role: "user", title: "真正属于目录X的那条", time: "" },
		{ id: "X", role: "user", title: "另一条无关消息", time: "" },
	];
	const dir = [{ entryId: "X", title: "目录里的X", time: "" }];
	const merged = mergeOutlineRailItems(loaded, dir);

	// 三件后果各自断言，否则修好一件、另两件还会静默留着。
	assert.equal(merged.length, 2, "总条数");
	assert.ok(
		merged.some((m) => m.id === "A"),
		"真正属于目录 X 的那条不能消失：" + JSON.stringify(merged.map((m) => m.id)),
	);
	const titles = merged.map((m) => m.title);
	assert.notEqual(titles[0], titles[1], "两条不能是同一标题（用户看到的「末尾两个」就是它）");
});
test("entryId 与 messageId 字面相同：两个空间，不许判成同一条", () => {
	const { mergeOutlineRailItems } = rail();
	// 一条已加载项的 entryId 恰好等于另一条的 messageId —— 这正是两个空间撞车的形态。
	const loaded = [
		{ id: "m1", entryId: "X", role: "user", title: "有 entryId 的那条", time: "" },
		{ id: "X", role: "user", title: "只有 messageId 的那条", time: "" },
	];
	const merged = mergeOutlineRailItems(loaded, []);
	assert.equal(merged.length, 2, "两条不同来源 -> " + merged.length + " 条（应为 2）");
});
test("目录里没有的 live 项仍要追加（否则刚发的提问从刻度上消失）", () => {
	const { mergeOutlineRailItems } = rail();
	const loaded = [{ id: "m2", entryId: "e2", role: "user", title: "刚发的", time: "" }];
	const dir = [{ entryId: "e1", title: "旧的", time: "" }];
	const merged = mergeOutlineRailItems(loaded, dir);
	assert.equal(merged.length, 2);
	assert.equal(merged[1].title, "刚发的");
});

test("one streamed prompt and its indexed copy make one checkpoint with the live jump target", () => {
	const { mergeOutlineRailItems } = rail();
	const old = { entryId: "old", title: "same prompt", messageTimestamp: 1_000 };
	const persisted = { entryId: "current", title: "same prompt", messageTimestamp: 2_000 };
	const live = { id: "request-1", role: "user", title: "same prompt", time: "12/04 13:51", persistedTimestamp: 2_000 };
	const merged = mergeOutlineRailItems([live], [old, persisted]);
	assert.equal(rail().sessionTurnCountOf([live], [old, persisted]), 2);
	assert.deepEqual(
		Array.from(merged, (item) => [item.id, item.entryId]),
		[
			["outline-pending:old", "old"],
			["request-1", "current"],
		],
	);
});

test("same prompt in two real sends stays two checkpoints, even in the same display minute", () => {
	const { mergeOutlineRailItems } = rail();
	const live = { id: "request-2", role: "user", title: "same prompt", time: "12/04 13:51", persistedTimestamp: 2_001 };
	assert.equal(mergeOutlineRailItems([live], [{ entryId: "first", title: live.title, messageTimestamp: 2_000 }]).length, 2);
});

test("an ambiguous event timestamp never drops a checkpoint", () => {
	const { mergeOutlineRailItems } = rail();
	const live = { id: "request", role: "user", title: "same prompt", time: "", persistedTimestamp: 2_000 };
	const directory = [
		{ entryId: "first", title: live.title, messageTimestamp: 2_000 },
		{ entryId: "second", title: live.title, messageTimestamp: 2_000 },
	];
	assert.equal(mergeOutlineRailItems([live], directory).length, 3);
	assert.equal(mergeOutlineRailItems([live, { ...live, id: "other" }], directory.slice(0, 1)).length, 3);
});

test("写盘时间戳与 live 时间戳差几毫秒到一秒：同一条提问只画一根刻度", () => {
	const { mergeOutlineRailItems } = rail();
	// 数字取自 2026-12-06 e2e 实测（e2e/rail-tick-dedup.spec.ts 的 __railDiag）：
	// live 8 条，目录前 3 条分别差 4ms / 643ms / 1469ms —— 写盘落后于渲染。
	const liveTs = [1796556269626, 1796556269982, 1796556270176, 1796556270364, 1796556270529, 1796556270818, 1796556271095, 1796556271430];
	const live = liveTs.map((ts, index) => ({ id: "request-" + (index + 1), role: "user", title: "去重第" + (index + 1) + "问：一句话回答", time: "", persistedTimestamp: ts }));
	const directory = [
		{ entryId: "e2", title: "去重第1问：一句话回答", time: "", messageTimestamp: 1796556269630 },
		{ entryId: "e4", title: "去重第2问：一句话回答", time: "", messageTimestamp: 1796556270625 },
		{ entryId: "e6", title: "去重第3问：一句话回答", time: "", messageTimestamp: 1796556271645 },
	];
	const merged = mergeOutlineRailItems(live, directory);
	assert.equal(merged.length, 8, "8 条提问应得 8 根刻度，实际 " + merged.length + "：" + JSON.stringify(merged.map((item) => item.title)));
	assert.equal(new Set(merged.map((item) => item.title)).size, 8, "刻度不能重复：" + JSON.stringify(merged.map((item) => item.title)));
});

test("长会话：目录远多于已加载项时，已加载的轮次仍要与目录项配对（否则刻度停在 pending）", () => {
	const { mergeOutlineRailItems } = rail();
	// 真实会话形态：目录 130 条（索引全量），页面只加载尾部 9 条，两侧时间戳相等。
	const directory = Array.from({ length: 130 }, (_, index) => ({
		entryId: "e" + (index + 1),
		title: "第" + (index + 1) + "问：说明一下当前进展",
		time: "",
		messageTimestamp: 1_000_000 + index * 1000,
	}));
	const live = Array.from({ length: 9 }, (_, index) => ({
		id: "msg-" + (index + 122),
		role: "user",
		title: "第" + (index + 122) + "问：说明一下当前进展",
		time: "",
		persistedTimestamp: 1_000_000 + (index + 121) * 1000,
	}));
	const merged = mergeOutlineRailItems(live, directory);
	assert.equal(merged.length, 130, "刻度数应等于目录条数，实际 " + merged.length);
	// 尾部 9 条必须已经和目录项合成一条（带 entryId，且 id 仍是 live 的 messageId，
	// 这样点击刻度才能用 messageId 直接跳转，而不是走「补页找 entryId」的 pending 路径）。
	for (let index = 0; index < 9; index += 1) {
		const item = merged[121 + index];
		assert.equal(item.entryId, "e" + (122 + index), "第 " + (122 + index) + " 问应配上目录项 e" + (122 + index) + "，实际 " + String(item.entryId));
		assert.equal(item.pending, undefined, "已配对的刻度不该还是 pending：" + JSON.stringify(item));
		assert.equal(item.id, "msg-" + (122 + index), "已配对刻度要保留 live 的 messageId，实际 " + item.id);
	}
});
