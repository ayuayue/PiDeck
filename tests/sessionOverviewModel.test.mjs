import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { collectOverviewBackgroundRows, isOverviewActiveStatus, overviewContextTone, overviewStatusDotClass, overviewStatusLabelKey, resolveOverviewSessionDirectory, todoProgressBadge } = loadTsCommonJs("src/renderer/src/components/session/sessionOverviewModel.ts");

const record = (id, overrides = {}) => ({ id, projectId: "p1", title: `会话 ${id}`, status: "active", updatedAt: 100, ...overrides });
const runtime = (status, overrides = {}) => ({ runtimeGeneration: 1, status, updatedAt: 100, ...overrides });

test("后台任务只收当前会话之外的活跃会话与侧边任务，活跃项在前并受上限约束", () => {
	const rows = collectOverviewBackgroundRows({
		currentSessionId: "current",
		records: {
			current: record("current"),
			active: record("active", { title: "后台搜索", updatedAt: 200 }),
			idle: record("idle"),
			side: record("side", { title: "侧边任务", sideTask: true, updatedAt: 50 }),
			closed: record("closed", { status: "closed" }),
		},
		runtimes: {
			current: runtime("running"),
			active: runtime("running", { projectId: "p2" }),
			idle: runtime("idle"),
			side: runtime("idle"),
			closed: runtime("closed"),
		},
		teamTasks: [
			{ id: "t1", subject: "修复测试", status: "in_progress" },
			{ id: "t2", subject: "已完成任务", status: "completed" },
		],
	});
	assert.equal(rows.map((row) => `${row.kind}:${row.id}`).join(","), "session:active,session:side,team-task:t1");
	assert.equal(rows[0].projectId, "p1");
	assert.equal(rows[0].title, "后台搜索");
	assert.equal(rows[1].sideTask, true);
});

test("后台任务上限只取前 N 条", () => {
	const records = {};
	const runtimes = {};
	for (let i = 0; i < 8; i += 1) {
		records[`s${i}`] = record(`s${i}`, { updatedAt: i });
		runtimes[`s${i}`] = runtime("running");
	}
	const rows = collectOverviewBackgroundRows({ currentSessionId: "current", records, runtimes, limit: 3 });
	assert.equal(rows.length, 3);
	assert.equal(rows[0].id, "s7");
});

test("上下文色阶与状态映射复用既有语义", () => {
	assert.equal(overviewContextTone(45), "normal");
	assert.equal(overviewContextTone(70), "warning");
	assert.equal(overviewContextTone(90), "danger");
	assert.equal(isOverviewActiveStatus("running"), true);
	assert.equal(isOverviewActiveStatus("starting"), true);
	assert.equal(isOverviewActiveStatus("idle"), false);
	assert.equal(overviewStatusLabelKey("running"), "sessionSubagents.status.running");
	assert.equal(overviewStatusLabelKey("starting"), "agent.loading.activating");
	assert.equal(overviewStatusLabelKey("in_progress"), "sessionTeam.task.in_progress");
	assert.match(overviewStatusDotClass("running"), /bg-warning/);
	assert.match(overviewStatusDotClass("completed"), /bg-success/);
	assert.match(overviewStatusDotClass("error"), /bg-danger/);
	assert.equal(todoProgressBadge([]), null);
	assert.equal(todoProgressBadge([{ status: "completed" }, { status: "in-progress" }]), "1/2");
});

test("会话目录优先取会话文件所在目录，其次取运行时 cwd", () => {
	assert.equal(resolveOverviewSessionDirectory({ filePath: "D:/project/java/T6/.pi/sessions/s1.jsonl" }, undefined), "D:/project/java/T6/.pi/sessions");
	assert.equal(resolveOverviewSessionDirectory(undefined, { sessionPath: "C:\\work\\.pi\\sessions\\a.jsonl" }), "C:\\work\\.pi\\sessions");
	assert.equal(resolveOverviewSessionDirectory(undefined, { cwd: "D:/project/java/T6" }), "D:/project/java/T6");
	assert.equal(resolveOverviewSessionDirectory(undefined, undefined), undefined);
});
