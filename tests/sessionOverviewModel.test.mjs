import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const { collectOverviewToolActivities, isOverviewActiveStatus, overviewContextTone, overviewStatusDotClass, overviewStatusLabelKey, resolveOverviewSessionFile, todoProgressBadge } = loadTsCommonJs("src/renderer/src/components/session/sessionOverviewModel.ts");

const plain = (value) => JSON.parse(JSON.stringify(value));

/** 最小工具卡消息（与 pi/ACP/DSH 投影后的 meta 同构）。 */
function toolCard(meta, extra = {}) {
	return { id: meta.toolCallId ?? `msg-${Math.random()}`, agentId: "a1", role: "tool", text: meta.toolName ?? "tool", timestamp: 1_000, meta: { status: "done", ...meta }, ...extra };
}

function textMessage(role, text, id = `msg-${Math.random()}`) {
	return { id, agentId: "a1", role, text, timestamp: 2_000 };
}

test("后台任务只汇总本会话：运行中工具、后台命令与团队任务，子代理与控制工具不重复列出", () => {
	const result = collectOverviewToolActivities({
		live: true,
		messages: [
			toolCard({ toolCallId: "t-run", toolName: "read", status: "running", args: { path: "src/a.ts" }, startedAt: 100 }),
			toolCard({ toolCallId: "t-done", toolName: "write", status: "done", args: { filePath: "src/b.ts" } }),
			toolCard({ toolCallId: "bg-dsh", toolName: "bash", status: "done", startedAt: 200, args: { description: "启动开发服务器", command: "npm run dev" } }, { text: "bash: started background job job-abc" }),
			toolCard({ toolCallId: "bg-claude", toolName: "Bash", status: "done", startedAt: 300, args: { command: "node server.js", run_in_background: true } }, { text: "Command running in background with ID: bash_123. Output is being written to: /tmp/out.log" }),
			toolCard({ toolCallId: "sub", toolName: "Task", status: "running", args: { description: "子代理", subagent_type: "Explore" } }),
			toolCard({ toolCallId: "ctl", toolName: "job_output", status: "done", args: { job_id: "job-abc" } }),
		],
		teamTasks: [
			{ id: "team-1", subject: "整理文档", status: "in_progress" },
			{ id: "team-2", subject: "已完成", status: "completed" },
		],
	});
	assert.equal(result.total, 4);
	assert.deepEqual(
		plain(result.rows).map((row) => `${row.kind}:${row.id}`),
		["background-command:bg-claude", "background-command:bg-dsh", "tool:t-run", "team-task:team-1"],
	);
	const dsh = result.rows.find((row) => row.id === "bg-dsh");
	assert.equal(dsh.title, "npm run dev");
	assert.equal(dsh.detail, "启动开发服务器");
	assert.equal(dsh.jobId, "job-abc");
	assert.equal(dsh.toolName, "bash");
	const claude = result.rows.find((row) => row.id === "bg-claude");
	assert.equal(claude.jobId, "bash_123");
	assert.equal(claude.title, "node server.js");
});

test("后台命令被停止/完成通知/job_output/job_list 收口后不再留在后台任务", () => {
	const launch = (id, jobId, startedAt) => toolCard({ toolCallId: id, toolName: "bash", status: "done", startedAt, args: { command: `cmd-${id}`, run_in_background: true } }, { text: `started background job ${jobId}` });

	const byNotice = collectOverviewToolActivities({
		live: true,
		messages: [launch("a", "job-a", 100), textMessage("user", "background job job-a (bash: cmd-a) finished [status: completed]. Read its output with job_output.")],
	});
	assert.equal(byNotice.total, 0);

	const assistantProseIgnored = collectOverviewToolActivities({
		live: true,
		messages: [launch("a2", "job-a2", 100), textMessage("assistant", "background job job-a2 finished in prose should not be trusted alone")],
	});
	assert.equal(assistantProseIgnored.total, 1, "assistant 正文提及不应当作完成通知");

	const byKill = collectOverviewToolActivities({
		live: true,
		messages: [launch("b", "job-b", 100), toolCard({ toolCallId: "kill", toolName: "job_kill", status: "done", args: { job_id: "job-b" } })],
	});
	assert.equal(byKill.total, 0);

	const byOutput = collectOverviewToolActivities({
		live: true,
		messages: [launch("c", "job-c", 100), toolCard({ toolCallId: "out", toolName: "job_output", status: "done", args: { job_id: "job-c" } }, { text: "done\n[status: completed]" })],
	});
	assert.equal(byOutput.total, 0);

	const byXml = collectOverviewToolActivities({
		live: true,
		messages: [
			toolCard({ toolCallId: "d", toolName: "Bash", status: "done", args: { command: "serve", run_in_background: true } }, { text: "Command running in background with ID: shell_9" }),
			toolCard({ toolCallId: "tout", toolName: "TaskOutput", status: "done", args: { task_id: "shell_9" } }, { text: "<task_id>shell_9</task_id><status>completed</status>" }),
		],
	});
	assert.equal(byXml.total, 0);

	const byList = collectOverviewToolActivities({
		live: true,
		messages: [launch("e", "job-e", 100), toolCard({ toolCallId: "list", toolName: "job_list", status: "done" }, { text: "job-e [bash] completed — cmd-e\njob-f [bash] running — cmd-f" })],
	});
	assert.equal(byList.total, 0);
});

test("读文件或检索到后台启动字面量时不误判为运行中后台命令，只认命令工具独立回执行", () => {
	const messages = [
		toolCard({ toolCallId: "read-fixture", toolName: "read", status: "done", args: { path: "tests/sessionOverviewModel.test.mjs" } }, { text: 'toolCard({ toolCallId: "bg-dsh" }, { text: "bash: started background job job-abc" })' }),
		toolCard({ toolCallId: "bash-cat", toolName: "bash", status: "done", args: { command: "cat tests/sessionOverviewPanel.test.mjs" } }, { text: 'messages: [toolMessage("bg-cmd", { text: "bash: started background job job-7" })]' }),
		toolCard({ toolCallId: "real-bg", toolName: "bash", status: "done", startedAt: 400, args: { command: "npm run dev" } }, { text: "build ok\nbash: started background job job-real" }),
	];
	const result = collectOverviewToolActivities({ live: true, messages });
	assert.equal(result.total, 1);
	assert.equal(result.rows[0].id, "real-bg");
	assert.equal(result.rows[0].jobId, "job-real");
});

test("无活性 runtime 时返回空，不把历史残留 running 卡片当后台任务", () => {
	const result = collectOverviewToolActivities({
		live: false,
		messages: [toolCard({ toolCallId: "stale", toolName: "bash", status: "running", args: { command: "npm run dev" } })],
		teamTasks: [{ id: "t", subject: "任务", status: "in_progress" }],
	});
	assert.deepEqual(plain(result), { rows: [], total: 0 });
});

test("后台任务受 limit 约束，total 保留真实总数并优先展示后台命令", () => {
	const messages = [
		toolCard({ toolCallId: "run1", toolName: "read", status: "running", args: { path: "a" }, startedAt: 900 }),
		toolCard({ toolCallId: "run2", toolName: "grep", status: "running", args: { pattern: "todo" }, startedAt: 800 }),
		toolCard({ toolCallId: "bg1", toolName: "bash", status: "done", startedAt: 300, args: { command: "sleep 1", run_in_background: true } }),
		toolCard({ toolCallId: "bg2", toolName: "bash", status: "done", startedAt: 400, args: { command: "sleep 2", run_in_background: true } }),
		toolCard({ toolCallId: "bg3", toolName: "bash", status: "done", startedAt: 500, args: { command: "sleep 3", run_in_background: true } }),
	];
	const result = collectOverviewToolActivities({ live: true, messages, limit: 3 });
	assert.equal(result.total, 5);
	assert.deepEqual(
		plain(result.rows).map((row) => row.id),
		["bg3", "bg2", "bg1"],
	);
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

test("会话文件优先取运行时 sessionPath，其次取记录 filePath，不回退到 cwd 目录", () => {
	assert.equal(resolveOverviewSessionFile({ filePath: "D:/project/java/T6/.pi/sessions/s1.jsonl" }, undefined), "D:/project/java/T6/.pi/sessions/s1.jsonl");
	assert.equal(resolveOverviewSessionFile(undefined, { sessionPath: "C:\\work\\.pi\\sessions\\a.jsonl" }), "C:\\work\\.pi\\sessions\\a.jsonl");
	assert.equal(resolveOverviewSessionFile(undefined, { cwd: "D:/project/java/T6" }), undefined);
	assert.equal(resolveOverviewSessionFile(undefined, undefined), undefined);
});
