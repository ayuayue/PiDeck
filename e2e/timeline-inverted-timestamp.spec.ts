import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 时间戳倒挂时，时间线顺序必须跟发送顺序走。
 *
 * 现场（用户截图，会话「工作区整理0」）：第 117 条 /goal 是 23:56，第 118 条 /goal resume 是 23:55，
 * 第 119 条又是 23:56——命令注入时刻与用户输入时刻不同源，时间戳本来就不递增。
 * 渲染层如果按时间戳排序，23:55 那条会被提到 23:56 前面，看起来就是「时间线混乱」。
 *
 * 判据：界面上提问的出现顺序 = 种子里的发送顺序，与时间戳无关。
 */
const project = makeSeedProject("inverted-ts");
const prompts = [
	{ text: "第 1 问：时间戳 3000", ts: 3000 },
	{ text: "第 2 问：时间戳 2000（倒挂）", ts: 2000 },
	{ text: "第 3 问：时间戳 3000", ts: 3000 },
	{ text: "第 4 问：时间戳 4000", ts: 4000 },
];
const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: "inverted ts", cwd: project.path, timestamp: "2026-12-05T00:00:00.000Z" }];
let parent = "header";
let sequence = 0;
for (const [index, prompt] of prompts.entries()) {
	sequence += 1;
	const userId = "user-" + sequence;
	entries.push({ type: "message", id: userId, parentId: parent, timestamp: new Date(prompt.ts).toISOString(), message: { role: "user", timestamp: prompt.ts, content: [{ type: "text", text: prompt.text }] } });
	sequence += 1;
	const answerId = "answer-" + sequence;
	entries.push({ type: "message", id: answerId, parentId: userId, timestamp: new Date(prompt.ts + 1).toISOString(), message: { role: "assistant", timestamp: prompt.ts + 1, content: [{ type: "text", text: "回答 " + (index + 1) }], stopReason: "stop" } });
	parent = answerId;
}

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

test("turns keep send order even when timestamps go backwards", async ({ window }) => {
	test.setTimeout(180_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 60_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	const sessionButton = window.getByRole("button", { name: /^inverted ts/ }).first();
	if (!(await sessionButton.isVisible().catch(() => false))) await projectRow.click();
	await sessionButton.click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 60_000 });
	await window.waitForTimeout(1500);

	const order = await timeline.locator("article.user-turn").evaluateAll((nodes) =>
		nodes.map((node) => {
			const match = /第\s*(\d+)\s*问/.exec((node.textContent ?? "").replace(/\s+/g, " "));
			return match ? Number(match[1]) : -1;
		}),
	);
	const seen = order.filter((value) => value > 0);
	expect(seen, "四问都应渲染出来，实际 " + JSON.stringify(order)).toEqual([1, 2, 3, 4]);
});
