import { mkdtempSync } from "./helpers/tempDir.mjs";
/**
 * 记忆条目浏览器（设置页「记忆」tab）的读/删行为守卫。
 *
 * 这里守两件事，都是「删一条记忆」最容易出错的地方：
 *   1. 列出来的 key 必须能删掉它自己那一行 —— 列表和删除用同一套规范化，
 *      否则用户点了删除却没反应（历史上最容易被当成「UI 卡住」）。
 *   2. 删除只动一行：同文件其它条目原样保留，并且留下墓碑，
 *      否则从旧导出包导入会把刚删掉的记忆复活。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { addMemory } from "../resources/agent-memory/tools.mjs";
import { projectKeyFromPath, targetFilePath } from "../resources/agent-memory/paths.mjs";
import { readDeviceProfile } from "../resources/agent-memory/sync.mjs";
import { writeAtomic } from "../resources/agent-memory/files.mjs";
import { formatFailureEntry, renderEntries } from "../resources/agent-memory/format.mjs";
import { searchEntries } from "../resources/agent-memory/db.mjs";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const entries = loadTsCommonJs("src/main/agentMemory/agentMemoryEntries.ts");
const { readAgentMemoryStatus } = loadTsCommonJs("src/main/agentMemory/agentMemoryStatus.ts");

function makeRoot() {
	return mkdtempSync(join(tmpdir(), "pideck-memory-entries-"));
}

/** 造一份「全局 + 项目」都有条目的记忆目录，返回根目录与项目路径。 */
function seed() {
	const root = makeRoot();
	const projectPath = join(tmpdir(), "pideck-project-alpha");
	addMemory(root, { target: "memory", content: "构建用 npm run build 会触发全量编译，禁止" });
	addMemory(root, { target: "memory", content: "提交前必须跑针对性测试" });
	addMemory(root, { target: "user", content: "用户偏好中文回复" });
	addMemory(root, { target: "project", content: "项目里 pnpm 不能混用", projectId: projectKeyFromPath(projectPath) });
	return { root, projectPath };
}

test("列表：按作用域分组、带规范化 key 与字数，项目键能翻成项目名", () => {
	const { root, projectPath } = seed();
	const list = entries.readAgentMemoryEntries({ root, projects: () => [{ name: "Alpha", path: projectPath }] });

	assert.equal(list.total, 4);
	const globalMemory = list.groups.find((group) => group.scope === "global" && group.target === "memory");
	assert.ok(globalMemory, "缺全局记忆分组");
	assert.equal(globalMemory.file, "MEMORY.md");
	assert.equal(globalMemory.budget.maxChars, 32000, "写入闸门是 32KB/400 条（外部导入不再被默默裁掉）");
	assert.equal(globalMemory.overBudget, false);
	assert.equal(globalMemory.entries[0].chars, globalMemory.entries[0].content.length);
	assert.ok(globalMemory.entries[0].key.length > 0, "条目必须带能定位自己的 key");

	const project = list.groups.find((group) => group.scope === "project");
	assert.ok(project);
	assert.equal(project.projectName, "Alpha", "项目键应翻成用户认得的项目名");
	assert.equal(project.budget.maxEntries, 400, "项目/设备与全局同一套写入闸门，分组头要能显示预算与超限");
	assert.equal(project.overBudget, false);
});

test("设备记忆单独存在时，列表与用量都包含实际设备文件", () => {
	const root = makeRoot();
	addMemory(root, { target: "device", content: "设备记忆显示测试" });
	const { id } = readDeviceProfile(root);
	const relative = `devices/${id}/MEMORY.md`;
	const list = entries.readAgentMemoryEntries({ root });
	assert.equal(list.total, 1);
	assert.equal(list.groups[0].scope, "device");
	assert.equal(list.groups[0].projectId, `device:${id}`);
	assert.equal(list.groups[0].file, relative);
	assert.equal(list.groups[0].entries[0].file, relative);

	const status = readAgentMemoryStatus(root);
	assert.equal(status.files.length, 1);
	assert.equal(status.files[0].name, relative);
	assert.equal(status.files[0].entries, 1);
	assert.equal(status.files[0].budget.maxEntries, 400);
	assert.equal(status.totalBytes, Buffer.byteLength(readFileSync(join(root, relative), "utf8")));
	assert.equal(status.files[0].bytes, status.totalBytes);
});

test("全局、同名项目与设备并存时，列表、统计和批量删除不串作用域", () => {
	const root = makeRoot();
	const { id } = readDeviceProfile(root);
	for (const scopeId of ["", id, `device:${id}`]) {
		writeAtomic(targetFilePath(root, "memory", scopeId), renderEntries(["共同条目", "保留条目"]));
	}
	const before = entries.readAgentMemoryEntries({ root });
	assert.equal(before.total, 6);
	assert.deepEqual(
		Array.from(before.groups, (group) => group.projectId),
		["", id, `device:${id}`],
	);
	assert.deepEqual(
		Array.from(before.groups, (group) => group.file),
		["MEMORY.md", `projects/${id}/MEMORY.md`, `devices/${id}/MEMORY.md`],
	);
	const status = readAgentMemoryStatus(root);
	assert.equal(
		status.files.reduce((sum, file) => sum + file.entries, 0),
		6,
	);
	assert.equal(
		status.totalBytes,
		before.groups.reduce((sum, group) => sum + group.bytes, 0),
	);

	const selected = before.groups.map((group) => group.entries[0]);
	const result = entries.deleteAgentMemoryEntries(root, selected);
	assert.equal(result.removed, 3);
	assert.equal(result.missing, 0);
	const after = entries.readAgentMemoryEntries({ root });
	assert.equal(after.total, 3);
	assert.ok(after.groups.every((group) => group.entries[0].content === "保留条目"));
	const tombstones = JSON.parse(readFileSync(join(root, "tombstones.json"), "utf8"));
	assert.deepEqual(tombstones.map((item) => item.scope).sort(), ["global", "project"]);
});

test("其他设备的记忆与失败记录删除后撤销，仍写回原设备并保留分类", () => {
	const root = makeRoot();
	const device = readDeviceProfile(root);
	const otherId = "other-device";
	const scopeId = `device:${otherId}`;
	for (const [target, content] of [
		["memory", "其他设备的运行环境"],
		["failure", formatFailureEntry("tool-quirk", "其他设备的路径教训")],
	]) {
		const file = targetFilePath(root, target, scopeId);
		const raw = renderEntries([content]);
		writeAtomic(file, raw);
		const row = entries.readAgentMemoryEntries({ root }).groups.find((group) => group.projectId === scopeId && group.target === target)?.entries[0];
		assert.ok(row, target);
		assert.equal(entries.deleteAgentMemoryEntry(root, row).removed, 1);
		assert.equal(entries.restoreAgentMemoryEntry(root, row).restored, true);
		assert.equal(readFileSync(file, "utf8"), raw);
		assert.equal(entries.restoreAgentMemoryEntry(root, row).restored, false);
		assert.equal(existsSync(targetFilePath(root, target, `device:${device.id}`)), false, "撤销不能写入当前设备");
		assert.equal(existsSync(targetFilePath(root, target, otherId)), false, "撤销不能写入同名项目");
		assert.equal(existsSync(targetFilePath(root, target, "")), false, "撤销不能写入全局记录");
	}
	assert.deepEqual(readDeviceProfile(root), device);
	assert.equal(existsSync(join(root, "tombstones.json")), false);
	const restoredFailure = entries.readAgentMemoryEntries({ root }).groups.find((group) => group.target === "failure");
	assert.equal(restoredFailure.entries[0].category, "tool-quirk");
});

test("列表：删除用的 key 与列表给的 key 一致，删掉一条只影响它自己", () => {
	const { root } = seed();
	const before = entries.readAgentMemoryEntries({ root });
	const target = before.groups.find((group) => group.scope === "global" && group.target === "memory");
	assert.equal(target.entries.length, 2);

	const removed = entries.deleteAgentMemoryEntry(root, { target: "memory", key: target.entries[0].key });
	assert.equal(removed.removed, 1);

	const after = entries.readAgentMemoryEntries({ root });
	const keptTarget = after.groups.find((group) => group.scope === "global" && group.target === "memory");
	assert.equal(keptTarget.entries.length, 1, "同文件其它条目必须保留");
	assert.equal(keptTarget.entries[0].content, target.entries[1].content);
	assert.ok(!readFileSync(join(root, "MEMORY.md"), "utf8").includes(target.entries[0].content), "文件里不应再出现被删条目");
});

test("删除留下墓碑：旧导出包不能把删掉的记忆导回来", () => {
	const { root } = seed();
	const before = entries.readAgentMemoryEntries({ root });
	const target = before.groups.find((group) => group.scope === "global" && group.target === "user");
	entries.deleteAgentMemoryEntry(root, { target: "user", key: target.entries[0].key });

	const tombstones = JSON.parse(readFileSync(join(root, "tombstones.json"), "utf8"));
	assert.equal(tombstones.length, 1);
	assert.equal(tombstones[0].target, "user");
	assert.equal(tombstones[0].scope, "global");
});

test("删不存在的 key 是空操作，不会把文件写坏", () => {
	const { root } = seed();
	const path = join(root, "MEMORY.md");
	const raw = readFileSync(path, "utf8");
	const result = entries.deleteAgentMemoryEntry(root, { target: "memory", key: "not-a-real-key" });
	assert.equal(result.removed, 0);
	assert.equal(readFileSync(path, "utf8"), raw, "没命中就不该重写文件");
	assert.ok(!existsSync(join(root, "tombstones.json")), "没删成功也没必要写墓碑");
});

test("缺 key 或 target 非法时明确报错（IPC 层据此回安全错误码）", () => {
	const { root } = seed();
	assert.throws(() => entries.deleteAgentMemoryEntry(root, { target: "memory", key: "  " }), /entry-key-required/);
	assert.throws(() => entries.deleteAgentMemoryEntry(root, { target: "nope", key: "x" }), /target-invalid/);
});

test("批量删除：跨作用域一次删完，墓碑逐条落，没选中的条目原样保留", () => {
	const { root, projectPath } = seed();
	const projectId = projectKeyFromPath(projectPath);
	const before = entries.readAgentMemoryEntries({ root });
	const globalMemory = before.groups.find((group) => group.scope === "global" && group.target === "memory");
	const project = before.groups.find((group) => group.scope === "project");

	const result = entries.deleteAgentMemoryEntries(root, [
		{ target: "memory", projectId: "", key: globalMemory.entries[0].key },
		{ target: "memory", projectId, key: project.entries[0].key },
		// 列表可能已经过期（别处删过）：没命中的键计入 missing，不能被当成删成功，也不能去别的文件里找补。
		{ target: "memory", projectId: "", key: "not-a-real-key" },
	]);
	assert.equal(result.removed, 2);
	assert.equal(result.missing, 1);

	const after = entries.readAgentMemoryEntries({ root });
	const keptGlobal = after.groups.find((group) => group.scope === "global" && group.target === "memory");
	assert.equal(keptGlobal.entries.length, 1, "同文件里没被选中的条目必须保留");
	assert.equal(keptGlobal.entries[0].content, globalMemory.entries[1].content);
	const keptProject = after.groups.find((group) => group.scope === "project");
	assert.equal(keptProject?.entries.length ?? 0, 0, "项目文件里唯一一条被删后整组清空");

	const tombstones = JSON.parse(readFileSync(join(root, "tombstones.json"), "utf8"));
	assert.equal(tombstones.length, 2, "每条被删的都要有墓碑，缺一条旧导出包就能复活它");
	assert.deepEqual(tombstones.map((tombstone) => tombstone.scope).sort(), ["global", "project"]);
});

test("批量删除：重复键只算一次，空批次直接拒绝", () => {
	const { root } = seed();
	const before = entries.readAgentMemoryEntries({ root });
	const globalMemory = before.groups.find((group) => group.scope === "global" && group.target === "memory");
	const key = globalMemory.entries[0].key;
	const result = entries.deleteAgentMemoryEntries(root, [
		{ target: "memory", key },
		{ target: "memory", key },
	]);
	assert.equal(result.removed, 1, "同一个键在入参里重复出现时只删一条，removed 不重复计数");
	assert.equal(result.missing, 0);
	assert.throws(() => entries.deleteAgentMemoryEntries(root, []), /entries-required/);
});

test("批量删除：任一条非法就整批拒绝，不会删掉一半", () => {
	const { root } = seed();
	const before = entries.readAgentMemoryEntries({ root });
	const globalMemory = before.groups.find((group) => group.scope === "global" && group.target === "memory");
	const raw = readFileSync(join(root, "MEMORY.md"), "utf8");

	assert.throws(
		() =>
			entries.deleteAgentMemoryEntries(root, [
				{ target: "memory", key: globalMemory.entries[0].key },
				{ target: "nope", key: "x" },
			]),
		/target-invalid/,
	);
	assert.equal(readFileSync(join(root, "MEMORY.md"), "utf8"), raw, "校验失败时文件一个字都不能动");
	assert.ok(!existsSync(join(root, "tombstones.json")), "整批被拒时不该留下墓碑");
});

test("STANDING：读缺失文件为空串，保存整文件替换并同步索引", () => {
	const root = makeRoot();
	assert.equal(entries.readStandingEntry(root), "", "没有 STANDING.md 时读出来是空串");

	entries.writeStandingEntry(root, "回答保持简洁\r\n发布前先列步骤");
	assert.equal(entries.readStandingEntry(root), "回答保持简洁\n发布前先列步骤", "CRLF 归一成 LF，尾部补换行");

	// 写路径强制穿透了 mtime 短路：检索索引里要能立刻搜到新内容（走 db 的 LIKE 通道）。
	const hits = searchEntries(root, "发布前先列步骤", { limit: 5 });
	assert.ok(
		hits.hits.some((hit) => hit.target === "standing"),
		"保存后索引应包含新常驻指令",
	);
});

test("STANDING：超预算拒绝保存，空串清空文件", () => {
	const root = makeRoot();
	entries.writeStandingEntry(root, "先写一条");
	assert.throws(() => entries.writeStandingEntry(root, "长".repeat(4001)), /standing-too-long/);
	assert.equal(entries.readStandingEntry(root), "先写一条", "被拒的保存不能动原文件");

	entries.writeStandingEntry(root, "");
	assert.equal(entries.readStandingEntry(root), "");
});

test("设备档案：改名只动 name，id 保持稳定", () => {
	const { renameDevice, readDeviceProfile } = loadTsCommonJs("resources/agent-memory/sync.mjs");
	const root = makeRoot();

	const before = readDeviceProfile(root);
	const renamed = renameDevice(root, "工作笔记本");
	assert.equal(renamed.id, before.id, "改名不能换 id，否则设备记忆全部失联");
	assert.equal(renamed.name, "工作笔记本");
	assert.equal(readDeviceProfile(root).name, "工作笔记本");

	// 空名拒绝（UI 侧已禁用保存，这里守数据层最后一线）；再次读档不丢配置。
	assert.throws(() => renameDevice(root, "   "), /device-name-required/);
	assert.equal(readDeviceProfile(root).name, "工作笔记本");
});
