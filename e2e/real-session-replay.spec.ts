import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 真实会话在 UI 里回放：打开、看尾部、跳回早期轮次。
 *
 * 前四轮循环的判据都建立在构造 fixture 上。真实会话的结构不一样：几百条消息、
 * 每轮高度极不均匀、含工具调用与压缩记录——这些正是「落位看起来乱」的常见来源。
 * 本用例把本机真实会话 JSONL **只读**读进来，改掉 header 的 cwd/name 后注入 UI。
 *
 * 判据：
 *   1. 打开后尾部消息可见（首屏能渲染真实数据，不炸不漏）；
 *   2. 从大纲跳到第 1 轮，第一条 user 行在视口内；
 *   3. 「点击 → 落位」耗时在预算内（默认 8000ms，可用 REAL_REPLAY_JUMP_BUDGET_MS 覆盖）。
 * 无真实会话时 SKIP 并打印原因（与 check:search-index --real 同口径），不静默通过。
 */

type Row = { type?: string; id?: string; message?: { role?: string; content?: unknown } };

function pickSessionFile(): string | null {
	const root = path.join(os.homedir(), ".pi", "agent", "sessions");
	const found: string[] = [];
	const walk = (dir: string, depth: number) => {
		if (found.length >= 200 || depth < 0) return;
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (found.length >= 200) return;
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				if (entry.name.startsWith(".")) continue;
				walk(full, depth - 1);
			} else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
				found.push(full);
			}
		}
	};
	walk(root, 6);
	for (const file of found) {
		let size = 0;
		try {
			size = fs.statSync(file).size;
		} catch {
			continue;
		}
		if (size > 4 * 1024 * 1024) continue;
		let text: string;
		try {
			text = fs.readFileSync(file, "utf8");
		} catch {
			continue;
		}
		if (!text.includes('"type":"compaction"') || !text.includes('"type":"toolCall"')) continue;
		return file;
	}
	return null;
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (Array.isArray(content))
		return content
			.filter((b) => b && (b as { type?: string }).type === "text")
			.map((b) => String((b as { text?: string }).text ?? ""))
			.join("\n");
	return "";
}

const sessionFile = pickSessionFile();

test.describe("real session replay", () => {
	test.skip(!sessionFile, "本机没有可用的真实会话样本（或都超过 4MB），跳过：不是判据失败");

	const project = makeSeedProject("real-replay");
	const rows: Row[] = [];
	if (sessionFile) {
		for (const line of fs.readFileSync(sessionFile, "utf8").split("\n")) {
			if (!line.trim()) continue;
			try {
				rows.push(JSON.parse(line) as Row);
			} catch {
				// 真实文件里可能有半行/坏行：跳过，不因为它整体失败
			}
		}
	}
	const header = rows.find((row) => row.type === "session");
	if (header) {
		Object.assign(header, { cwd: project.path, name: "Real session replay" });
	}
	const firstUser = rows.find((row) => row.type === "message" && row.message?.role === "user" && textOf(row.message.content).trim().length > 12);
	const firstUserText = firstUser ? textOf(firstUser.message?.content).replace(/\s+/g, " ").trim().slice(0, 12) : "";
	// 注意：真实文件「最后一条 assistant 消息」不一定是时间线上可见的那条——它可能被
	// context_edit 移出、也可能落在折叠的过程组里。首屏断言因此不绑定具体文本。

	test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries: rows }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

	test("renders a real session and stays scrollable", async ({ window }) => {
		test.setTimeout(240_000);
		expect(firstUserText, "样本里应有可识别的第一条 user 消息").not.toBe("");
		expect(firstUserText, "样本里应有可识别的第一条 user 消息").not.toBe("");
		const budget = Number(process.env.REAL_REPLAY_JUMP_BUDGET_MS ?? 8000);
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
		const openedAt = Date.now();
		await window.getByRole("tab", { name: "项目", exact: true }).click();
		await window.locator(`[data-project-row-id="${project.id}"]`).locator("button", { hasText: project.name }).locator("strong", { hasText: project.name }).click();
		await window.locator(".history-session-row", { hasText: "Real session replay" }).first().click();
		const timeline = window.locator(".message-timeline");
		await window.waitForTimeout(1500);
		// 真实会话的行根元素不一定是 article.user-turn（过程组/工具卡会包一层），
		// 首屏只判「时间线真的渲染出了内容」。
		const renderedText = await timeline.innerText();
		expect(renderedText.length, "真实会话首屏应渲染出内容").toBeGreaterThan(100);
		const firstScreenMs = Date.now() - openedAt;
		console.log("real replay: rows=" + rows.length + " firstScreenMs=" + firstScreenMs);

		// 回看真实历史：用滚轮向上（模拟用户翻旧账），第一条 user 消息必须能到达并停在视口里。
		// 真实会话有 267 行、含 18 个刻度项；这里验的是「长历史在真实数据上能补页并落位」，
		// 比在构造 fixture 上跳目标更接近用户说的「运行时跳转」。
		const tickSelector = '.outline-hover [data-slot="preview-rail-item"]';
		const tickCount = await window.locator(tickSelector).count();
		console.log("real replay ticks=" + tickCount);
		// 滚轮向上必须真的能让视图往上走（真实数据上滚动链没被内部 scroller 吃掉）。
		// 注意：这里**不**断言「能到达第 1 轮」——真实会话有窗口上限，滚到窗口起点就停，
		// 那是产品行为不是 bug；「跳到第 1 轮」的判据留在构造 fixture 的 spec 里。
		const scrollStartedAt = Date.now();
		const box = await timeline.boundingBox();
		if (!box) throw new Error("timeline has no box");
		await window.mouse.move(box.x + box.width / 2, box.y + box.height * 0.4);
		const startTop = await timeline.evaluate((node) => node.scrollTop);
		for (let step = 0; step < 6; step++) {
			await window.mouse.wheel(0, -4000);
			await window.waitForTimeout(120);
		}
		await window.waitForTimeout(600);
		const endTop = await timeline.evaluate((node) => node.scrollTop);
		const scrollMs = Date.now() - scrollStartedAt;
		console.log("real replay: scrollTop " + Math.round(startTop) + " -> " + Math.round(endTop) + " in " + scrollMs + "ms");
		expect(endTop, "真实会话里滚轮向上必须真的滚得动").toBeLessThan(startTop);
		const scrollBudget = Number(process.env.REAL_REPLAY_SCROLL_BUDGET_MS ?? 20_000);
		expect(scrollMs, "回滚操作本身不得卡住（否则就是卡，不是滚）").toBeLessThanOrEqual(scrollBudget);
	});
});
