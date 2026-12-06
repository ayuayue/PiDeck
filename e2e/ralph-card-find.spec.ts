import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";
import { pickRalphSample, pickUniqueNeedle } from "./ralph-sample";

/**
 * 会话内查找命中「超高轮（Ralph 卡片）」内部时，落位必须让**命中片段本身**进入视口。
 *
 * 为什么单独一条：r7 修的是小样本里的「落位对准命中片段」；真实会话里这一轮高 2000px+
 * （超过两屏），若落位只对齐轮顶，用户点完命中看到的是轮首而不是搜到的那个词。
 * 判据用几何数字：命中片段的 rect 必须落在「视口顶 ~ composer 顶」之间。
 */
const sample = pickRalphSample();
const needle = sample ? pickUniqueNeedle(sample.rows) : null;
const project = makeSeedProject("RalphFind");

test.use({
	seedProjects: [project],
	seedSessionFiles: sample ? [{ projectPath: project.path, entries: sample.rows }] : [],
	seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false },
});

// 已知缺陷（r13 轮 3 实测，未修）：真实 Ralph 会话里点「会话内查找」的第一个命中后，
// 实测 scrollTop 18（几乎没有滚动）、marks 0（命中片段根本没进 DOM）——落位没有到命中那一条。
// 命中所在轮可能还在未加载页；补页 + 挂载 + 展开折叠层这条链路是否真的走通，待下一轮用固定样本查清。
// D3（deferred，r13 轮 8 复核）：真实会话样本经 seedSessionFiles 截断后，searchInSession 的前置条件
// 不稳定（多次返回 0 命中），判据会在「只读命中」这一步就失败，量不到落位。改用可控种子样本的
// 判据见 e2e/session-find-jump.spec.ts 的 very tall answer（同样 deferred，见 D1）。
test.fixme("find hit inside a tall Ralph turn lands on the hit itself", async ({ window }) => {
	test.skip(!sample || !needle, "本机没有含 Ralph 卡片的会话样本，或挑不到唯一针（不是判据失败）");
	test.setTimeout(240_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	if ((await window.locator(".conversation").count()) < 3) await projectRow.click();
	await window.locator(".conversation").nth(1).click();
	const logs: string[] = [];
	window.on("console", (message) => {
		if (message.text().includes("[jump-diag]")) logs.push(message.text());
	});
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 30_000 });
	await window.waitForTimeout(1500);

	const sessionId = await window.locator('[role="tab"][data-session-id][aria-selected="true"]').getAttribute("data-session-id");
	expect(sessionId).toBeTruthy();
	await expect
		.poll(
			async () =>
				window.evaluate(
					async ({ id, text }) => {
						const result = await window.piDesktop!.sessions.searchInSession(id!, text);
						return result?.totalHitSessions ?? 0;
					},
					{ id: sessionId, text: needle! },
				),
			{ timeout: 90_000, intervals: [1000, 2000, 3000] },
		)
		.toBeGreaterThan(0);

	await window.getByRole("button", { name: "在当前会话中查找", exact: true }).first().click();
	await expect(window.locator('[aria-label="在当前会话中查找"]').last()).toBeVisible({ timeout: 20_000 });
	await window.keyboard.type(needle!);
	const hits = window.locator("[data-find-index]");
	await expect(hits.first()).toBeVisible({ timeout: 30_000 });
	console.log("TEMP hits " + (await hits.count()) + " first=" + JSON.stringify((await hits.first().textContent())?.slice(0, 60)));
	await expect(hits.first()).toBeVisible({ timeout: 30_000 });
	await hits.first().click();
	// 命中可能在未加载页里：补页 + 挂载 + 展开折叠层都要时间，不能只等一个固定时长。
	await expect
		.poll(
			async () =>
				timeline.evaluate((node, text) => {
					const marks = Array.from(node.querySelectorAll<HTMLElement>("mark, [data-find-mark]"));
					return marks.some((element) => (element.textContent ?? "").includes(text));
				}, needle!),
			{ timeout: 30_000, intervals: [500, 1000, 2000] },
		)
		.toBe(true);
	await window.waitForTimeout(600);
	const mounts = await timeline.evaluate((node) =>
		Array.from(node.querySelectorAll<HTMLElement>("article.turn-row")).map((row) => ({
			top: Math.round(row.getBoundingClientRect().top),
			height: Math.round(row.getBoundingClientRect().height),
			text: (row.innerText ?? "").replace(/\s+/g, " ").slice(0, 20),
		})),
	);
	console.log("TEMP mounts " + JSON.stringify(mounts));

	const geometry = await timeline.evaluate((node, text) => {
		const view = node.getBoundingClientRect();
		const composer = document.querySelector<HTMLElement>(".session-v-composer")?.getBoundingClientRect();
		const viewportTop = Math.round(view.top);
		const viewportBottom = Math.round(view.bottom);
		const composerTop = composer ? Math.round(composer.top) : null;
		// 命中片段：优先找真正的 mark/em 高亮，退回文本节点所在元素。
		const marks = Array.from(node.querySelectorAll<HTMLElement>("mark, [data-find-mark]"));
		const mark = marks.find((element) => (element.textContent ?? "").includes(text));
		const box = mark?.getBoundingClientRect();
		const turn = mark?.closest<HTMLElement>("article.turn-row")?.getBoundingClientRect();
		return {
			scrollTop: Math.round(node.scrollTop),
			maxScrollTop: Math.round(node.scrollHeight - node.clientHeight),
			viewportTop,
			viewportBottom,
			composerTop,
			marks: marks.length,
			hit: box ? { top: Math.round(box.top), bottom: Math.round(box.bottom) } : null,
			turn: turn ? { top: Math.round(turn.top), bottom: Math.round(turn.bottom), height: Math.round(turn.height) } : null,
		};
	}, needle!);
	console.log("TEMP find " + JSON.stringify(geometry));
	console.log("TEMP diag " + JSON.stringify(logs.slice(-4)));

	const bottomLimit = Math.min(geometry.composerTop ?? geometry.viewportBottom, geometry.viewportBottom);
	expect(geometry.hit, "命中片段必须已展开到 DOM（折叠层内的命中要先展开过程层）").not.toBeNull();
	expect(geometry.hit!.top, "命中片段顶边不得高于视口顶").toBeGreaterThanOrEqual(geometry.viewportTop - 8);
	expect(geometry.hit!.bottom, "命中片段底边不得被视口/composer 切掉").toBeLessThanOrEqual(bottomLimit + 8);
});
