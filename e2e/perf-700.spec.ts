import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("perf-700");
const ROUNDS = 700;
const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: "perf 700", cwd: project.path, timestamp: "2026-03-01T00:00:00.000Z" }];
let parent = "header";
let seq = 0;
for (let i = 1; i <= ROUNDS; i += 1) {
	seq += 1;
	const uid = "u" + seq;
	entries.push({ type: "message", id: uid, parentId: parent, timestamp: new Date(Date.UTC(2026, 2, 1, 0, i % 60, i % 60)).toISOString(), message: { role: "user", content: [{ type: "text", text: "第 " + i + " 问：继续。" }] } });
	seq += 1;
	const aid = "a" + seq;
	entries.push({ type: "message", id: aid, parentId: uid, timestamp: new Date(Date.UTC(2026, 2, 1, 0, i % 60, (i + 30) % 60)).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "第 " + i + " 答：回答内容。\n" + "说明一行。\n".repeat(3) }] } });
	parent = aid;
}

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

test("700 轮：打开耗时、滚动 30 步的帧耗时、滑动条能到底", async ({ window }) => {
	test.setTimeout(300_000);
	const t0 = Date.now();
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 90_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 30_000 });
	const sessionButton = window.getByRole("button", { name: /^perf 700/ }).first();
	if (!(await sessionButton.isVisible().catch(() => false))) await projectRow.click();
	await sessionButton.click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 90_000 });
	await expect(timeline).toContainText("第 " + ROUNDS + " 答", { timeout: 90_000 });
	const openMs = Date.now() - t0;

	// 装帧采样器：记录每帧间隔
	await timeline.evaluate((node) => {
		const w = window as unknown as { __frames?: number[] };
		w.__frames = [];
		let last = performance.now();
		const tick = () => {
			const now = performance.now();
			w.__frames!.push(Math.round(now - last));
			last = now;
			if (w.__frames!.length < 5000) requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
		(node as HTMLElement).scrollTop = node.scrollHeight;
	});
	await window.waitForTimeout(600);

	const frames = await timeline.evaluate(() => {
		const f = (window as unknown as { __frames?: number[] }).__frames ?? [];
		const s = f.slice(2).sort((a, b) => a - b);
		const at = (p: number) => s[Math.min(s.length - 1, Math.floor(s.length * p))] ?? 0;
		return { n: s.length, p50: at(0.5), p95: at(0.95), max: s[s.length - 1] ?? 0, over33: s.filter((x) => x > 33).length };
	});
	console.log("[perf700] open_ms=" + openMs + " frames=" + JSON.stringify(frames));

	// 从底往上滚 30 步，量每步的同步耗时
	const steps: number[] = [];
	for (let i = 0; i < 30; i += 1) {
		const t = Date.now();
		await timeline.evaluate((node) => {
			node.dispatchEvent(new WheelEvent("wheel", { deltaY: -640, bubbles: true }));
			node.scrollTop = Math.max(0, node.scrollTop - 640);
		});
		await window.waitForTimeout(60);
		steps.push(Date.now() - t);
	}
	const worstStep = Math.max(...steps);
	const avgStep = Math.round(steps.reduce((a, b) => a + b, 0) / steps.length);
	console.log("[perf700] scroll30 avg_ms=" + avgStep + " worst_ms=" + worstStep);

	// 滑动条到底：scrollTop 应等于 scrollHeight - clientHeight
	const bottom = await timeline.evaluate((node) => ({ top: Math.round(node.scrollTop), max: Math.round(node.scrollHeight - node.clientHeight) }));
	await timeline.evaluate((node) => {
		node.scrollTop = node.scrollHeight;
	});
	await window.waitForTimeout(400);
	const bottom2 = await timeline.evaluate((node) => ({ top: Math.round(node.scrollTop), max: Math.round(node.scrollHeight - node.clientHeight) }));
	console.log("[perf700] bottom=" + JSON.stringify(bottom2));
	expect(Math.abs(bottom2.top - bottom2.max), "滚到底时滑动条必须真的在底部").toBeLessThanOrEqual(2);
});

test("700 轮：跳到最新一条后，滑动条必须在最底部", async ({ window }) => {
	test.setTimeout(300_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 90_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 30_000 });
	const sessionButton = window.getByRole("button", { name: /^perf 700/ }).first();
	if (!(await sessionButton.isVisible().catch(() => false))) await projectRow.click();
	await sessionButton.click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 90_000 });
	await expect(timeline).toContainText("第 " + ROUNDS + " 答", { timeout: 90_000 });

	const sessionId = await window.locator('[role="tab"][data-session-id][aria-selected="true"]').getAttribute("data-session-id");
	expect(sessionId).toBeTruthy();
	// 先滚到很上面，制造「用户不在底部」的前提
	await timeline.evaluate((node) => {
		node.scrollTop = 0;
	});
	await window.waitForTimeout(800);

	// 用会话内查找跳到最新一问
	await window.getByRole("button", { name: "在当前会话中查找", exact: true }).first().click();
	const overlay = window.locator('[aria-label="在当前会话中查找"]').last();
	await expect(overlay).toBeVisible({ timeout: 20_000 });
	await window.keyboard.type("第 " + ROUNDS + " 问");
	const hit = overlay.getByText("第 " + ROUNDS + " 问", { exact: false }).first();
	await expect(hit).toBeVisible({ timeout: 60_000 });
	await hit.click();
	await window.waitForTimeout(3000);

	const geo = await timeline.evaluate((node) => ({ top: Math.round(node.scrollTop), max: Math.round(node.scrollHeight - node.clientHeight) }));
	console.log("[jump-last] " + JSON.stringify(geo));
	expect(geo.max - geo.top, "跳到最新一条后滑动条必须贴底（差 <= 4px）").toBeLessThanOrEqual(4);
});
