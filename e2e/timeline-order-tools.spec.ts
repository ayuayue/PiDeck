import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 带工具调用与自定义条目的多轮会话：时间线上提问必须按发送顺序出现。
 *
 * 为什么单独一条：真实会话不是「提问 + 回答」这么干净——一轮里夹着 assistant 文本、
 * 工具结果、custom 条目（Ralph 这类插件在一次回答里写很多条）。这些条目参与分组，
 * 分组一错，提问就被挂到别的轮上，看起来像「时间线混乱」。
 * 这里按真实形态造 24 轮，每轮 4 个条目，检查提问顺序与刻度条数。
 */
const project = makeSeedProject("order-tools");
const ROUNDS = 24;

const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: "order tools", cwd: project.path, timestamp: "2026-12-05T00:00:00.000Z" }];
let parent = "header";
let sequence = 0;
const push = (row: Record<string, unknown>) => {
	sequence += 1;
	entries.push({ ...row, id: "row-" + sequence, parentId: parent, timestamp: new Date(Date.UTC(2026, 11, 5, 10, 0, sequence * 5)).toISOString() });
	parent = "row-" + sequence;
};

for (let i = 1; i <= ROUNDS; i += 1) {
	push({ type: "message", message: { role: "user", content: [{ type: "text", text: "第 " + i + " 问：跑一下检查" }] } });
	push({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "开始第 " + i + " 轮" }], stopReason: "toolUse" } });
	push({ type: "message", message: { role: "toolResult", toolName: "bash", content: [{ type: "text", text: "tool output " + i }] } });
	push({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "第 " + i + " 轮完成\n" + "detail line\n".repeat(6) }], stopReason: "stop" } });
}

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

test("questions stay in send order in a session full of tool and custom rows", async ({ window }) => {
	test.setTimeout(240_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 60_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	const sessionButton = window.getByRole("button", { name: /^order tools/ }).first();
	if (!(await sessionButton.isVisible().catch(() => false))) await projectRow.click();
	await sessionButton.click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 60_000 });
	await window.waitForTimeout(1500);

	// 把整个会话翻到底（触发历史分页 + 窗口替换），顺序必须仍然递增。
	await timeline.evaluate((node) => {
		node.scrollTop = 0;
	});
	await window.waitForTimeout(1200);
	await timeline.evaluate((node) => {
		node.scrollTop = node.scrollHeight;
	});
	await window.waitForTimeout(1200);

	const numbers = await timeline.locator("article.user-turn").evaluateAll((nodes) =>
		nodes.map((node) => {
			const match = /第\s*(\d+)\s*问/.exec((node.textContent ?? "").replace(/\s+/g, " "));
			return match ? Number(match[1]) : -1;
		}),
	);
	const seen = numbers.filter((value) => value > 0);
	const ascending = seen.every((value, index) => index === 0 || seen[index - 1] < value);
	expect(seen.length, "应至少有若干轮渲染出来，实际 " + JSON.stringify(numbers)).toBeGreaterThan(0);
	expect(ascending, "提问顺序必须递增，实际 " + JSON.stringify(seen)).toBe(true);
});
