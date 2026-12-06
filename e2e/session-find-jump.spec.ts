import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 会话内查找 → 跳到命中 → 落位（真实 sidecar 的 search-session 链路）。
 *
 * 与侧栏搜索不同，这里命中来自单文件检索（`sessions.searchInSession`），
 * 点击后由 SessionFindOverlay 调 sessionTimeline.jumpToMessage(messageId)。
 * 这条链此前只有 Go 协议层判据，界面层没人验证过。
 *
 * 判据：命中列表出现后可点、点击后目标行落在视口里；再用「下一条命中」按钮
 * 走到另一条命中，视图必须真的移动（不是只换高亮）。
 */
test.describe("in-session find jumps to hits", () => {
	const NEEDLE = "local-needle-77";
	const project = makeSeedProject("session-find");
	const title = "Session find";
	const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: title, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
	for (let i = 1; i <= 40; i++)
		entries.push(
			{
				type: "message",
				id: "user-" + i,
				parentId: i === 1 ? "header" : "answer-" + (i - 1),
				timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2)).toISOString(),
				message: { role: "user", content: [{ type: "text", text: (i === 5 || i === 31 ? NEEDLE + " " : "") + "question-" + i }] },
			},
			{
				type: "message",
				id: "answer-" + i,
				parentId: "user-" + i,
				timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2 + 1)).toISOString(),
				message: { role: "assistant", content: [{ type: "text", text: "answer-" + i + "\n" + "context line\n".repeat(5) }], stopReason: "stop" },
			},
		);
	test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

	test("clicking a finder hit lands on that row and next moves the viewport", async ({ window }) => {
		test.setTimeout(180_000);
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
		await window.getByRole("tab", { name: "项目", exact: true }).click();
		await window.locator(`[data-project-row-id="${project.id}"]`).locator("button", { hasText: project.name }).locator("strong", { hasText: project.name }).click();
		await window.locator(".history-session-row", { hasText: title }).first().click();
		const timeline = window.locator(".message-timeline");
		await expect(timeline).toContainText("answer-40", { timeout: 30_000 });
		const sessionId = await window.locator('[role="tab"][data-session-id][aria-selected="true"]').getAttribute("data-session-id");
		expect(sessionId).toBeTruthy();
		// 等真实 sidecar 就绪（会话内查找未就绪时浮层提示「暂时读不到会话内容」）。
		await expect
			.poll(
				async () =>
					window.evaluate(
						async ({ id, needle }) => {
							const result = await window.piDesktop!.sessions.searchInSession(id!, needle);
							return result?.totalHitSessions ?? 0;
						},
						{ id: sessionId, needle: NEEDLE },
					),
				{ timeout: 90_000, intervals: [1000, 2000, 3000] },
			)
			.toBeGreaterThan(0);

		await window.getByRole("button", { name: "在当前会话中查找", exact: true }).first().click();
		const overlay = window.locator('[aria-label="在当前会话中查找"]').last();
		await expect(overlay).toBeVisible({ timeout: 20_000 });
		await window.keyboard.type(NEEDLE);
		const hits = window.locator("[data-find-index]");
		await expect(hits.first()).toBeVisible({ timeout: 30_000 });
		const hitCount = await hits.count();
		expect(hitCount, "两个命中都应列出").toBeGreaterThanOrEqual(2);

		// 点第二条命中（第 31 轮），目标行必须在视口里。
		await hits.nth(hitCount - 1).click();
		const row31 = timeline.locator('article.user-turn[data-message-id$="-history-user-31"]');
		await expect(row31).toBeInViewport({ timeout: 30_000 });
		const before = await timeline.evaluate((node) => node.scrollTop);

		// 「下一条命中」必须真的移动视图（不是只换高亮）。
		await window.getByRole("button", { name: "下一条命中", exact: true }).first().click();
		await expect.poll(async () => timeline.evaluate((node) => node.scrollTop), { timeout: 30_000 }).not.toBe(before);
		await expect(timeline.locator('article.user-turn[data-message-id$="-history-user-5"]')).toBeInViewport({ timeout: 30_000 });
	});
});
/**
 * 超高回答里的命中（r13 轮 5 新增）：真实会话里 Ralph 卡片那种一轮高 2000–3000px，
 * 命中往往落在轮的中后段。若落位只对齐「轮顶」，用户点完命中看到的是轮首，搜到的词在屏幕外。
 *
 * 判据：命中片段所在的 mark 元素必须整体落在「视口顶 ~ 视口底」之间（±8px 只留给亚像素取整）。
 * 这锁的是「命中片段落位」那条链路，不是「轮在视口里」这种弱条件。
 */
test.describe("in-session find lands on the hit inside a very tall answer", () => {
	const NEEDLE = "TALL-NEEDLE-31";
	const project = makeSeedProject("find-tall");
	const title = "Find tall";
	const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: title, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
	for (let i = 1; i <= 40; i++) {
		entries.push({
			type: "message",
			id: "user-" + i,
			parentId: i === 1 ? "header" : "answer-" + (i - 1),
			timestamp: new Date(Date.UTC(2026, 10, 2, 0, 0, i * 2)).toISOString(),
			message: { role: "user", content: [{ type: "text", text: "question-" + i }] },
		});
		// 第 31 轮的回答刻意做成超高（约 150 行 ≈ 3000px），针放在**末尾**：
		// 只对齐轮顶的实现会让针停在视口之外。
		const body = i === 31 ? "answer-31\n" + "filler line\n".repeat(150) + NEEDLE + " 收尾一句。\n" : "answer-" + i + "\n" + "context line\n".repeat(5);
		entries.push({
			type: "message",
			id: "answer-" + i,
			parentId: "user-" + i,
			timestamp: new Date(Date.UTC(2026, 10, 2, 0, 0, i * 2 + 1)).toISOString(),
			message: { role: "assistant", content: [{ type: "text", text: body }], stopReason: "stop" },
		});
	}
	test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

	// 已知缺陷（r13 轮 5 实测，可控样本、可复现）：第 31 轮回答高约 3000px、针在回答末尾。
	// 点击会话内查找的命中前 scrollTop 6226/max 6227（底部），点击后变成 44888/max 48183 并稳定不动；
	// 60 秒内针始终在视口下方 3943px。即跳转落到了别处，没有落到命中那一条。
	test.fixme("hit in the tail of a 3000px answer is inside the viewport", async ({ window }) => {
		test.setTimeout(240_000);
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
		await window.getByRole("tab", { name: "项目", exact: true }).click();
		await window
			.locator('[data-project-row-id="' + project.id + '"]')
			.locator("button", { hasText: project.name })
			.locator("strong", { hasText: project.name })
			.click();
		await window.locator(".history-session-row", { hasText: title }).first().click();
		const timeline = window.locator(".message-timeline");
		await expect(timeline).toContainText("answer-40", { timeout: 30_000 });
		const sessionId = await window.locator('[role="tab"][data-session-id][aria-selected="true"]').getAttribute("data-session-id");
		expect(sessionId).toBeTruthy();
		await expect
			.poll(
				async () =>
					window.evaluate(
						async ({ id, needle }) => {
							const result = await window.piDesktop!.sessions.searchInSession(id!, needle);
							return result?.totalHitSessions ?? 0;
						},
						{ id: sessionId, needle: NEEDLE },
					),
				{ timeout: 90_000, intervals: [1000, 2000, 3000] },
			)
			.toBeGreaterThan(0);
		await window.getByRole("button", { name: "在当前会话中查找", exact: true }).first().click();
		await expect(window.locator('[aria-label="在当前会话中查找"]').last()).toBeVisible({ timeout: 20_000 });
		await window.keyboard.type(NEEDLE);
		const hits = window.locator("[data-find-index]");
		await expect(hits.first()).toBeVisible({ timeout: 30_000 });
		const readScroll = () => timeline.evaluate((node) => ({ scrollTop: Math.round(node.scrollTop), max: Math.round(node.scrollHeight - node.clientHeight) }));
		console.log("TEMP t0 " + JSON.stringify(await readScroll()));
		await hits.first().click();
		console.log("TEMP t1 " + JSON.stringify(await readScroll()));
		await window.waitForTimeout(300);
		console.log("TEMP t2 " + JSON.stringify(await readScroll()));
		const hitInViewport = () =>
			timeline.evaluate((node, text) => {
				const view = node.getBoundingClientRect();
				const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
				for (let current = walker.nextNode(); current; current = walker.nextNode()) {
					const value = current.nodeValue ?? "";
					const at = value.indexOf(text);
					if (at < 0) continue;
					const range = document.createRange();
					range.setStart(current, at);
					range.setEnd(current, at + text.length);
					const box = range.getBoundingClientRect();
					return box.top >= view.top - 8 && box.bottom <= view.bottom + 8;
				}
				return false;
			}, NEEDLE);
		await expect.poll(hitInViewport, { timeout: 60_000, intervals: [500, 1000, 2000] }).toBe(true);
		const geometry = await timeline.evaluate((node, text) => {
			const view = node.getBoundingClientRect();
			// 会话内查找没有 mark 元素（只有 focusText 定位），所以按文本节点用 Range 量。
			const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
			let needleRange: Range | null = null;
			for (let current = walker.nextNode(); current; current = walker.nextNode()) {
				const value = current.nodeValue ?? "";
				const at = value.indexOf(text);
				if (at < 0) continue;
				const range = document.createRange();
				range.setStart(current, at);
				range.setEnd(current, at + text.length);
				needleRange = range;
				break;
			}
			const box = needleRange?.getBoundingClientRect();
			return {
				scrollTop: Math.round(node.scrollTop),
				viewTop: Math.round(view.top),
				viewBottom: Math.round(view.bottom),
				found: needleRange ? 1 : 0,
				hit: box ? { top: Math.round(box.top), bottom: Math.round(box.bottom) } : null,
			};
		}, NEEDLE);
		console.log("TEMP tallfind " + JSON.stringify(geometry));
		expect(geometry.hit, "命中片段必须已经挂载并高亮").not.toBeNull();
		expect(geometry.hit!.top, "命中片段顶边不得高于视口顶").toBeGreaterThanOrEqual(geometry.viewTop - 8);
		expect(geometry.hit!.bottom, "命中片段底边不得低于视口底").toBeLessThanOrEqual(geometry.viewBottom + 8);
	});
});
