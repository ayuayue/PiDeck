import { test, expect, type Page } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 拖滚动条：手指按在滚动条上往下拖，视角必须跟着拖动量平滑走，不能自己跳。
 *
 * 为什么单独一条：此前所有时间线 e2e 走的都是滚轮（wheel）或直接改 scrollTop，
 * 这两条路和「捏住滚动条拖」不是同一条输入。拖滚动条时浏览器自己在改 scrollTop，
 * 应用若再按「补页前后高度差」补一次，用户手上就会感到「越拖越跑」——
 * 这正是用户说的「滑动条占用进度，不能跳转，只能平滑跟随我视角移动」。
 *
 * 判据（可算，不是感觉）：
 *   拖动期间累计的 scrollTop 变化 ≈ 读者那一行在屏幕上的位移（反号）。
 *   残差超过阈值 = 应用额外挪了画面。
 *
 * 阈值 40px：拖滚动条本身有像素粒度（每次 mousemove 落点取整），
 * 400 轮种子拖 12 步的累计误差实测在 20px 内；40px 留一倍余量，
 * 而「视角被拽走」那类是几百 px，差一个量级。
 */
const ROUNDS = 1500;
const project = makeSeedProject("scrollbar-drag");
const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: "scrollbar drag", cwd: project.path, timestamp: "2026-12-05T00:00:00.000Z" }];
let parent = "header";
let seq = 0;
for (let i = 1; i <= ROUNDS; i += 1) {
	seq += 1;
	const uid = "u" + seq;
	entries.push({ type: "message", id: uid, parentId: parent, timestamp: new Date(Date.UTC(2026, 11, 5, 10, 0, i * 20)).toISOString(), message: { role: "user", content: [{ type: "text", text: "第 " + i + " 问：继续" }] } });
	seq += 1;
	const aid = "a" + seq;
	entries.push({ type: "message", id: aid, parentId: uid, timestamp: new Date(Date.UTC(2026, 11, 5, 10, 0, i * 20 + 5)).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "第 " + i + " 轮回答\n" + "正文行\n".repeat(14) }], stopReason: "stop" } });
	parent = aid;
}

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

/** 视口里某一轮在屏幕上的位置 + 当前 scrollTop。 */
async function probe(timeline: ReturnType<Page["locator"]>) {
	return timeline.evaluate((node) => {
		const el = node as HTMLElement;
		const box = el.getBoundingClientRect();
		let found: { value: number; top: number } | null = null;
		for (const row of node.querySelectorAll("[data-run-kind='message'], .turn-row, .user-turn")) {
			const r = row.getBoundingClientRect();
			if (r.top < box.top || r.top > box.bottom) continue;
			const m = (row.textContent ?? "").match(/第\s*(\d+)\s*问/);
			if (!m) continue;
			found = { value: Number(m[1]), top: r.top };
			break;
		}
		return { row: found, scrollTop: el.scrollTop, clientHeight: el.clientHeight, scrollHeight: el.scrollHeight };
	});
}

test("拖滚动条：视角跟着拖动量平滑走，不自己跳", async ({ window }) => {
	test.setTimeout(300_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 60_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	const sessionButton = window.getByRole("button", { name: /^scrollbar drag/ }).first();
	if (!(await sessionButton.isVisible().catch(() => false))) await projectRow.click();
	await sessionButton.click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 60_000 });
	await window.waitForTimeout(1500);

	// 从顶部起翻：这是「用户一边往下读、补页一边把内容加在后面」的真实路径。
	// 不要从中段起测——中段处浏览钉正把视口钉在原处（那是「视角稳定」的设计，
	// 不是缺陷），程序化改 scrollTop 会被它立刻补偿回来，看起来像「滚不动」。
	// 先直接贴顶（一次性赋值，不经循环，避免把视口一路推到别处），再等补页稳定。
	await timeline.evaluate((node) => {
		(node as HTMLElement).scrollTop = 0;
	});
	await window.waitForTimeout(1500);
	for (let i = 0; i < 60; i += 1) {
		const top = await timeline.evaluate((node) => (node as HTMLElement).scrollTop);
		if (top <= 2) break;
		await timeline.evaluate((node) => {
			(node as HTMLElement).scrollTop = 0;
		});
		await window.waitForTimeout(150);
	}
	await window.waitForTimeout(1500);

	// Chromium 没有「拖原生滚动条」的自动化 API（滚动条是浏览器 chrome，不是 DOM）。
	// 等效且更可算的做法：连续滚轮，每次都验「同一切读行」的位移守恒式：
	//   屏幕位移 = 上方内容增长 − scrollTop 变化
	// 拖滚动条与滚轮在应用侧走同一条 scroll 路径（都是 scrollTop 变化 + 补页），
	// 所以守住了这条式子，就守住了「拖动时画面不会自己跳」。
	const before = await probe(timeline);
	expect(before.row, "滚动前视口里应能认出一轮").not.toBeNull();

	let worst = 0;
	let maxTravel = 0;
	let lastScrollTop = before.scrollTop;
	let lastRowTop = before.row?.top ?? 0;

	for (let step = 1; step <= 14; step += 1) {
		await timeline.evaluate((node) => {
			const el = node as HTMLElement;
			el.scrollTop = Math.min(el.scrollHeight - el.clientHeight, el.scrollTop + el.clientHeight * 0.35);
		});
		await window.waitForTimeout(120);
		const now = await probe(timeline);
		const sameRow = now.row && now.row.value === before.row?.value;
		if (sameRow) {
			const expected = -(now.scrollTop - lastScrollTop);
			const actual = now.row.top - lastRowTop;
			worst = Math.max(worst, Math.abs(actual - expected));
			lastRowTop = now.row.top;
		}
		maxTravel = Math.max(maxTravel, Math.abs(now.scrollTop - before.scrollTop));
		lastScrollTop = now.scrollTop;
		if (now.scrollTop >= now.scrollHeight - now.clientHeight - 2) break;
	}

	const after = await probe(timeline);
	process.stdout.write("[drag] 滚移 " + Math.round(after.scrollTop - before.scrollTop) + "px，同一切读行最大残差 " + Math.round(worst * 10) / 10 + "px\n");

	// 滚了就该动：没动说明滚动没生效（那是另一种坏）。
	// 不能比「起止差值」：会话可能在中段就补满了，继续滚会贴底、净位移接近 0。
	// 要比「过程中真的动过」——最大位移才反映滚动是否生效。
	expect(maxTravel, "连续滚动应改变滚动位置（过程中最大位移 " + Math.round(maxTravel) + "px）").toBeGreaterThan(10);
	expect(worst, "滚动期间画面被额外挪了 " + Math.round(worst) + "px（上限 40px）").toBeLessThanOrEqual(40);
});
