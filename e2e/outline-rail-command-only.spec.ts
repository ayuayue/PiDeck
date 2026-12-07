import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 纯斜杠命令不占刻度（真机 2026-12-07 截图：右侧 311~318 连续 8 根全是 /goal*）。
 *
 * 判据：种子会话里夹着 6 条纯命令，刻度数必须只等于真实提问数。
 * 反向检查：带正文的「/goal 任务：…」必须仍然占一根（它有内容可作标题）。
 */
const project = makeSeedProject("RailCommandOnly");
const TITLE = "Rail command only";

const message = (id: string, parentId: string, role: string, text: string) => ({
	type: "message",
	id,
	parentId,
	timestamp: "2026-12-07T07:00:00.000Z",
	message: { role, content: [{ type: "text", text }] },
});

const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: TITLE, cwd: project.path, timestamp: "2026-12-07T00:00:00.000Z" }];
let parent = "header";
const push = (id: string, role: string, text: string) => {
	entries.push(message(id, parent, role, text));
	parent = id;
};
push("u1", "user", "第一个真问题");
push("a1", "assistant", "回答一");
push("c1", "user", "/goal");
push("r1", "assistant", "目标已创建");
push("c2", "user", "/goal resume");
push("r2", "assistant", "已恢复");
push("c3", "user", "/goal resume");
push("r3", "assistant", "已恢复");
push("c4", "user", "/compact");
push("r4", "assistant", "已压缩");
push("u2", "user", "/goal 任务：证明考拉兹猜想");
push("a2", "assistant", "收到");
push("u3", "user", "第二个真问题");
push("a3", "assistant", "回答三");

test.use({
	seedProjects: [project],
	seedSessionFiles: async ({}, use) => use([{ projectPath: project.path, fileName: "rail-command-only.jsonl", entries }]),
});

test("纯斜杠命令不占刻度，带正文的命令仍占", async ({ window }) => {
	test.setTimeout(120_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	await window
		.getByRole("button", { name: new RegExp(project.name) })
		.first()
		.press("Enter");
	await window
		.getByRole("button", { name: new RegExp(TITLE) })
		.first()
		.click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 30_000 });
	await expect(timeline).toContainText("第二个真问题", { timeout: 30_000 });

	// 刻度项 = 面板入口 1 根 + 真实提问；纯命令不进。
	const labels = await window.locator('.outline-hover [data-slot="preview-rail-item"]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label") ?? ""));
	const turnTicks = labels.filter((label) => !label.includes("会话定位") && !/还有\s*\d+\s*条更早/.test(label));
	const joined = turnTicks.join(" | ");
	console.log("[rail-command-only] ticks=" + turnTicks.length + " [" + joined + "]");

	// 三条真提问：第一个真问题、/goal 任务…（带正文）、第二个真问题。
	expect(turnTicks.length, "纯命令不该占刻度，实际刻度：" + joined).toBe(3);
	expect(joined, "带正文的 /goal 任务：… 必须保留").toContain("考拉兹");
	// 再补一条：出现的斜杠项必须带正文（纯 "/goal"、"/goal resume" 不该出现）。
	for (const label of turnTicks) {
		if (!label.trim().startsWith("/")) continue;
		expect(label.trim(), "斜杠项必须带正文：" + joined).not.toMatch(/^\/[A-Za-z][\w-]*(?:\s+[A-Za-z0-9_.:-]+)*$/);
	}
});
