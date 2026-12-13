import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";

// findTurnPageStart：轮次分页起点（2026-08 激活分页）。
// 核心契约：页边界永远对齐完整轮次（user 消息为轮次起点），
// 字节预算只从旧侧整轮丢弃，最新一轮永不拆分。

function loadFindTurnPageStart() {
	const source = readFileSync("src/main/pi/sessionReader/sessionTurnWindow.ts", "utf8");
	const output = ts.transpileModule(source, {
		compilerOptions: {
			module: ts.ModuleKind.CommonJS,
			target: ts.ScriptTarget.ES2022,
			esModuleInterop: true,
		},
		fileName: "sessionTurnWindow.ts",
	}).outputText;
	const module = { exports: {} };
	vm.runInNewContext(
		output,
		{
			module,
			exports: module.exports,
			require: () => ({}),
		},
		{ filename: "sessionTurnWindow.ts" },
	);
	return module.exports.findTurnPageStart;
}

const findTurnPageStart = loadFindTurnPageStart();

// 构造测试数据：role 序列 + 每条 100 字节
function entries(roles, byteLength = 100) {
	return roles.map((role) => ({ role, byteLength }));
}

test("pages align to whole turns: Nth user message from the end becomes the page start", () => {
	// user@0 (0-2), user@3 (3-5), user@6 (6-9) 共 3 轮
	const e = entries(["user", "assistant", "assistant", "user", "assistant", "tool", "user", "assistant", "assistant", "assistant"]);
	assert.equal(findTurnPageStart(e, 10, 2), 3, "last 2 turns start at the 2nd user from end");
	assert.equal(findTurnPageStart(e, 10, 3), 0, "3 turns = whole session");
	assert.equal(findTurnPageStart(e, 10, 1), 6, "single turn page");
});

test("fewer turns than requested falls back to session head", () => {
	const e = entries(["user", "assistant", "user", "assistant"]);
	assert.equal(findTurnPageStart(e, 4, 5), 0);
});

test("leading non-user fragments attach to the first turn", () => {
	// system 碎片在首个 user 之前：翻到最后时整体归首轮
	const e = entries(["system", "user", "assistant", "user", "assistant"]);
	assert.equal(findTurnPageStart(e, 5, 2), 0);
});

test("degenerate inputs return session head", () => {
	const e = entries(["user", "assistant"]);
	assert.equal(findTurnPageStart(e, 0, 3), 0);
	assert.equal(findTurnPageStart(e, 2, 0), 0);
});

test("consecutive user messages each count as their own turn (no filtering of command messages)", () => {
	// 每条 user 都是一轮：/goal resume 这类指令消息不再被并入上一轮。
	const e = entries(["user", "user", "user", "assistant", "user", "assistant"]);
	// 全部 4 轮（0,1,2,4）：取 2 轮 → 起点在下标 2
	assert.equal(findTurnPageStart(e, 6, 2), 2, "last two user messages are two turns");
	// 取 1 轮：最后一轮从 u4 起
	assert.equal(findTurnPageStart(e, 6, 1), 4, "last turn starts at u4");
	// before=4 已知 u1..u3：取 1 轮 → 起点 2
	assert.equal(findTurnPageStart(e, 4, 1), 2, "consecutive users are separate turns");
});

test("misc entries between consecutive users do not hide a turn", () => {
	// error/system 卡片夹在连发 user 之间：两条 user 仍各算一轮。
	const e = entries(["user", "system", "user", "assistant", "user", "assistant"]);
	// 轮起点 0、2、4：取 1 轮（before=4）→ 2；取 2 轮（全部）→ 2；取最后 1 轮 → 4
	assert.equal(findTurnPageStart(e, 4, 1), 2);
	assert.equal(findTurnPageStart(e, 6, 2), 2);
	assert.equal(findTurnPageStart(e, 6, 1), 4);
});
