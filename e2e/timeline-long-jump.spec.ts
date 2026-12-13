import type { Page } from "@playwright/test";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/** 用精确消息身份和视口几何验证跳转，避免仅因行已挂载而假绿。 */
async function geometry(window: Page, turn: number) {
	return window.locator(".message-timeline").evaluate((timeline, index) => {
		const view = timeline.getBoundingClientRect();
		const row = Array.from(timeline.querySelectorAll<HTMLElement>("article.user-turn")).find((node) => node.textContent?.includes("checkpoint-" + index + ":"));
		const rect = row?.getBoundingClientRect();
		const mounted = Array.from(timeline.querySelectorAll<HTMLElement>("[data-virtual-run-id], [data-solid-run-id]"));
		return {
			offset: rect ? rect.top - view.top : null,
			height: rect?.height ?? 0,
			viewport: timeline.clientHeight,
			scrollTop: timeline.scrollTop,
			scrollHeight: timeline.scrollHeight,
			rows: mounted.length,
			coveredPixels: mounted.reduce((sum, node) => {
				const r = node.getBoundingClientRect();
				return sum + Math.max(0, Math.min(r.bottom, view.bottom) - Math.max(r.top, view.top));
			}, 0),
			visible: mounted
				.filter((node) => {
					const r = node.getBoundingClientRect();
					return r.height > 0 && r.bottom > view.top && r.top < view.bottom;
				})
				.map((node) => node.textContent?.slice(0, 90)),
		};
	}, turn);
}

for (const turns of [150, 700])
	test.describe(turns + " turns", () => {
		const project = makeSeedProject("long-jump-" + turns);
		const title = "Long jump " + turns;
		const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: title, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
		for (let i = 1; i <= turns; i++)
			entries.push(
				{ type: "message", id: "user-" + i, parentId: i === 1 ? "header" : "answer-" + (i - 1), timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2)).toISOString(), message: { role: "user", content: [{ type: "text", text: "checkpoint-" + i + ": unique question" }] } },
				{ type: "message", id: "answer-" + i, parentId: "user-" + i, timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2 + 1)).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "answer-" + i + "\n" + "persisted variable height context\n".repeat(3 + (i % 7) * 8) }], stopReason: "stop" } },
			);
		test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", expandLatestProcessGroup: true, standbyRuntimeEnabled: false } });

		if (turns === 150) {
			test("goal outline has one row for a prompt recorded while streaming", async ({ window }) => {
				await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
				await window.getByRole("tab", { name: "项目", exact: true }).click();
				await window
					.getByRole("button", { name: new RegExp(project.name) })
					.first()
					.press("Enter");
				await window
					.getByRole("button", { name: new RegExp(title) })
					.first()
					.click();
				const timeline = window.locator(".message-timeline");
				await expect(timeline).toContainText("answer-150");
				await window.getByTestId("composer-add-menu").click();
				await window.getByRole("menuitem", { name: "目标", exact: true }).click();
				const prompt = "SLOWDRIP LONG goal-outline-live";
				await window.locator(".composer .rich-input").fill(prompt + "\n\nIndexed and live previews may differ.");
				await window.getByRole("button", { name: "发送", exact: true }).click();
				await expect(timeline).toContainText("第 1 行");
				const sessionId = await window.locator('[role="tab"][data-session-id][aria-selected="true"]').getAttribute("data-session-id");
				expect(sessionId).toBeTruthy();
				await expect
					.poll(async () =>
						window.evaluate(async (id) => {
							const snapshot = await window.piDesktop!.sessions.readOutline(id!);
							return snapshot.entries.at(-1)?.preview;
						}, sessionId),
					)
					.toContain(prompt);
				await window.locator('.outline-hover [data-slot="preview-rail-item"]').first().click();
				const panel = window.locator(".session-outline-panel");
				await expect(panel).toContainText("共 151 条");
				await panel.locator("input").fill("goal-outline-live");
				await expect(panel.getByRole("button").filter({ hasText: prompt })).toHaveCount(1);
				await panel.locator("input").fill("150");
				await panel.getByRole("button").filter({ hasText: "checkpoint-150:" }).click();
				await expect(panel).toHaveCount(0);
				await expect(timeline.locator("article.user-turn", { hasText: "checkpoint-150:" })).toBeInViewport();
				await expect(timeline).not.toContainText("第 120 行");
			});
		}

		test("the rail highlight stays on the jumped turn while streaming continues", async ({ window }) => {
			test.setTimeout(150_000);
			await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
			await window.getByRole("tab", { name: "项目", exact: true }).click();
			await window
				.getByRole("button", { name: new RegExp(project.name) })
				.first()
				.press("Enter");
			await window
				.getByRole("button", { name: new RegExp(title) })
				.first()
				.click();
			const timeline = window.locator(".message-timeline");
			await expect(timeline).toContainText("answer-" + turns, { timeout: 20_000 });
			await window.locator(".composer .rich-input").fill("SLOWDRIP 运行时刻度高亮稳定");
			await window.getByRole("button", { name: "发送", exact: true }).click();
			await expect(timeline).toContainText("SLOWDRIP 运行时刻度高亮稳定", { timeout: 20_000 });
			await window.locator('.outline-hover [data-slot="preview-rail-item"]').first().click();
			const panel = window.locator(".session-outline-panel");
			await expect(panel).toBeVisible();
			const input = panel.locator("input");
			await input.fill("100");
			await input.press("Enter");
			await expect(panel).toHaveCount(0);
			await window.waitForTimeout(1200);
			const dump = await window.locator('[data-slot="preview-rail-item"]').evaluateAll((els) => els.map((el) => ({ label: el.getAttribute("aria-label"), current: el.getAttribute("aria-current") })));
			// 刻度条只画最近 30 条（150 轮的会话覆盖 121..150），第 100 轮物理上不在刻度上：
			// 此时允许高亮落在顶端占位项（它就是「当前位置在更早处」），但绝不能亮到别的具体轮次。
			const allowed = (label) => label.includes("还有") || label.includes("checkpoint-100:");
			const currentLabels = () => dump.filter((row) => row.current).map((row) => row.label ?? "");
			for (const label of currentLabels()) expect(allowed(label), label).toBe(true);
			// 流式继续推进两秒：高亮不得漂到别的轮次。
			await window.waitForTimeout(2000);
			const dumpAfter = await window.locator('[data-slot="preview-rail-item"]').evaluateAll((els) => els.map((el) => ({ label: el.getAttribute("aria-label"), current: el.getAttribute("aria-current") })));
			for (const row of dumpAfter.filter((entry) => entry.current)) expect(allowed(row.label ?? ""), row.label ?? "").toBe(true);
		});
		test("the newest streaming prompt is reachable from the last rail tick", async ({ window }) => {
			test.setTimeout(150_000);
			await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
			await window.getByRole("tab", { name: "项目", exact: true }).click();
			await window
				.getByRole("button", { name: new RegExp(project.name) })
				.first()
				.press("Enter");
			await window
				.getByRole("button", { name: new RegExp(title) })
				.first()
				.click();
			const timeline = window.locator(".message-timeline");
			await expect(timeline).toContainText("answer-" + turns, { timeout: 20_000 });
			const prompt = "SLOWDRIP 运行时最后一刻度";
			await window.locator(".composer .rich-input").fill(prompt);
			await window.getByRole("button", { name: "发送", exact: true }).click();
			await expect(timeline).toContainText(prompt, { timeout: 20_000 });
			// 先翻到远处再回最后一根刻度：新提问必须自己是一个刻度，且点得到。
			await window.locator('.outline-hover [data-slot="preview-rail-item"]').first().click();
			const panel = window.locator(".session-outline-panel");
			await expect(panel).toBeVisible();
			const input = panel.locator("input");
			await input.fill("100");
			await input.press("Enter");
			await expect(panel).toHaveCount(0);
			await window.waitForTimeout(1000);
			const ticks = window.locator('[data-slot="preview-rail-item"][aria-label]');
			const lastIndex = (await ticks.count()) - 1;
			const lastLabel = await ticks.nth(lastIndex).getAttribute("aria-label");
			console.log("last tick", lastLabel);
			expect(lastLabel ?? "").toContain("SLOWDRIP 运行时最后一刻度");
			await ticks.nth(lastIndex).click();
			await window.waitForTimeout(1200);
			const visibleText = await timeline.evaluate((el) => el.textContent ?? "");
			expect(visibleText).toContain(prompt);
		});
		test("streaming jump keeps the neighbourhood continuous when scrolling up", async ({ window }) => {
			test.setTimeout(150_000);
			await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
			await window.getByRole("tab", { name: "项目", exact: true }).click();
			await window
				.getByRole("button", { name: new RegExp(project.name) })
				.first()
				.press("Enter");
			await window
				.getByRole("button", { name: new RegExp(title) })
				.first()
				.click();
			const timeline = window.locator(".message-timeline");
			await expect(timeline).toContainText("answer-" + turns, { timeout: 20_000 });
			await window.locator(".composer .rich-input").fill("SLOWDRIP 运行时跳转后向上连续");
			await window.getByRole("button", { name: "发送", exact: true }).click();
			await expect(timeline).toContainText("SLOWDRIP 运行时跳转后向上连续", { timeout: 20_000 });
			await window.locator('.outline-hover [data-slot="preview-rail-item"]').first().click();
			const panel = window.locator(".session-outline-panel");
			await expect(panel).toBeVisible();
			const input = panel.locator("input");
			await input.fill("100");
			await input.press("Enter");
			await expect(panel).toHaveCount(0);
			await window.waitForTimeout(1200);
			// 落位之后往上翻：邻轮必须连续（99、98 应在视口里），出现跳号就是断层。
			for (let step = 0; step < 3; step += 1) {
				await timeline.evaluate((el) => {
					el.scrollTop = Math.max(0, el.scrollTop - el.clientHeight * 0.9);
				});
				await window.waitForTimeout(400);
			}
			const visibleText = await timeline.evaluate((el) => el.textContent ?? "");
			console.log("upward neighbourhood", visibleText.slice(0, 200));
			// 连续区间的任意一轮即可：向上翻三屏后落点取决于每轮高度，不能钉死具体编号。
			// 真正的判据是「没有跳号」——出现 9x 说明邻轮还在，没有被裁掉整段。
			expect(visibleText).toMatch(/checkpoint-9\d:/);
		});
		test("outline jump while streaming stays on the requested row", async ({ window }) => {
			test.setTimeout(150_000);
			await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
			await window.getByRole("tab", { name: "项目", exact: true }).click();
			await window
				.getByRole("button", { name: new RegExp(project.name) })
				.first()
				.press("Enter");
			await window
				.getByRole("button", { name: new RegExp(title) })
				.first()
				.click();
			const timeline = window.locator(".message-timeline");
			await expect(timeline).toContainText("answer-" + turns, { timeout: 20_000 });
			await window.locator(".composer .rich-input").fill("SLOWDRIP 运行时跳转复现");
			await window.getByRole("button", { name: "发送", exact: true }).click();
			await expect(timeline).toContainText("SLOWDRIP 运行时跳转复现", { timeout: 20_000 });
			// 流式仍在推进时点首个刻度打开大纲，跳到第 100 轮。
			await window.locator('.outline-hover [data-slot="preview-rail-item"]').first().click();
			const panel = window.locator(".session-outline-panel");
			await expect(panel).toBeVisible();
			const input = panel.locator("input");
			await input.fill("100");
			await input.press("Enter");
			await expect(panel).toHaveCount(0);
			await window.waitForTimeout(1500);
			const stats = await geometry(window, 100);
			console.log("streaming jump geometry", stats);
			expect(stats.offset, JSON.stringify(stats)).not.toBeNull();
			expect(stats.offset ?? Infinity, JSON.stringify(stats)).toBeLessThanOrEqual(28);
			expect(stats.offset ?? -Infinity, JSON.stringify(stats)).toBeGreaterThanOrEqual(-1);
			// 流式继续推进：视图不得被尾部增长拉走。
			await window.waitForTimeout(2000);
			const settled = await geometry(window, 100);
			console.log("streaming jump settled", settled);
			expect(Math.abs((settled.offset ?? Infinity) - (stats.offset ?? 0)), JSON.stringify(settled)).toBeLessThanOrEqual(2);
		});
		test("rail tick click while streaming jumps to the same turn it highlights", async ({ window }) => {
			test.setTimeout(150_000);
			await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
			await window.getByRole("tab", { name: "项目", exact: true }).click();
			await window
				.getByRole("button", { name: new RegExp(project.name) })
				.first()
				.press("Enter");
			await window
				.getByRole("button", { name: new RegExp(title) })
				.first()
				.click();
			const timeline = window.locator(".message-timeline");
			await expect(timeline).toContainText("answer-" + turns, { timeout: 20_000 });
			await window.locator(".composer .rich-input").fill("SLOWDRIP 运行时点刻度复现");
			await window.getByRole("button", { name: "发送", exact: true }).click();
			await expect(timeline).toContainText("SLOWDRIP 运行时点刻度复现", { timeout: 20_000 });
			const tick = window.locator('[data-slot="preview-rail-item"][aria-label^="checkpoint-"]').first();
			await expect(tick).toBeVisible();
			const label = await tick.getAttribute("aria-label");
			const turn = Number((label ?? "").match(/checkpoint-(\d+)/)?.[1] ?? "0");
			expect(turn, label ?? "").toBeGreaterThan(0);
			await tick.click();
			await window.waitForTimeout(1500);
			const stats = await geometry(window, turn);
			console.log("rail tick jump", turn, stats);
			expect(stats.offset, JSON.stringify(stats)).not.toBeNull();
			expect(stats.offset ?? Infinity, JSON.stringify(stats)).toBeLessThanOrEqual(28);
			// 高亮必须指向刚点的那一根，否则就是「跳到这、亮到那」。
			const active = window.locator('[data-slot="preview-rail-item"][aria-current]');
			await expect(active).toHaveAttribute("aria-label", label ?? "");
		});
		test("outline jump to the first turn while streaming lands on turn 1", async ({ window }) => {
			test.setTimeout(150_000);
			await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
			await window.getByRole("tab", { name: "项目", exact: true }).click();
			await window
				.getByRole("button", { name: new RegExp(project.name) })
				.first()
				.press("Enter");
			await window
				.getByRole("button", { name: new RegExp(title) })
				.first()
				.click();
			const timeline = window.locator(".message-timeline");
			await expect(timeline).toContainText("answer-" + turns, { timeout: 20_000 });
			await window.locator(".composer .rich-input").fill("SLOWDRIP 运行时跳首轮复现");
			await window.getByRole("button", { name: "发送", exact: true }).click();
			await expect(timeline).toContainText("SLOWDRIP 运行时跳首轮复现", { timeout: 20_000 });
			await window.locator('.outline-hover [data-slot="preview-rail-item"]').first().click();
			const panel = window.locator(".session-outline-panel");
			await expect(panel).toBeVisible();
			const input = panel.locator("input");
			await input.fill("1");
			await input.press("Enter");
			await expect(panel).toHaveCount(0);
			await window.waitForTimeout(1500);
			const stats = await geometry(window, 1);
			console.log("streaming jump first", stats);
			expect(stats.offset, JSON.stringify(stats)).not.toBeNull();
			expect(stats.offset ?? Infinity, JSON.stringify(stats)).toBeLessThanOrEqual(28);
			// 落点是第 1 轮：视口里不该混进第 100 轮的提问。
			expect(stats.visible.join("\n"), JSON.stringify(stats)).not.toContain("checkpoint-100:");
		});
		test("outline 100 -> 20 -> tail -> 100 stays on the requested user row", async ({ app, window }) => {
			test.setTimeout(120_000);
			await app.evaluate(({ BrowserWindow }) => {
				const win = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes("selection-tool"));
				if (win?.isMaximized()) win.unmaximize();
				win?.setBounds({ width: 1440, height: 900 });
			});
			await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
			await window.getByRole("tab", { name: "项目", exact: true }).click();
			await window
				.getByRole("button", { name: new RegExp(project.name) })
				.first()
				.press("Enter");
			await window
				.getByRole("button", { name: new RegExp(title) })
				.first()
				.click();
			await expect(window.locator(".message-timeline")).toContainText("answer-" + turns, { timeout: 20_000 });
			for (const turn of [100, 20, turns, 100]) {
				// 点击首个刻度打开完整大纲，数字查询定位精确序号。
				await window.locator('.outline-hover [data-slot="preview-rail-item"]').first().click();
				const panel = window.locator(".session-outline-panel");
				await expect(panel).toBeVisible();
				const input = panel.locator("input");
				await input.fill(String(turn));
				await input.press("Enter");
				await expect(panel).toHaveCount(0);
				await window.waitForTimeout(1500);
				const stats = await geometry(window, turn);
				console.log("jump geometry", turns, turn, stats);
				expect(stats.offset, JSON.stringify(stats)).not.toBeNull();
				// 末尾回答较短时，若不添加空白，其用户行无法顶到 y=0。
				const clampedAtEnd = turn === turns && stats.scrollHeight - stats.scrollTop - stats.viewport <= 2;
				expect(stats.offset ?? -Infinity, JSON.stringify(stats)).toBeGreaterThanOrEqual(-1);
				expect(stats.offset ?? Infinity, JSON.stringify(stats)).toBeLessThanOrEqual(clampedAtEnd ? stats.viewport - stats.height : 28);
				expect(stats.visible.length, JSON.stringify(stats)).toBeGreaterThan(0);
				await window.waitForTimeout(800);
				const settled = await geometry(window, turn);
				expect(Math.abs((settled.offset ?? Infinity) - (stats.offset ?? 0)), JSON.stringify(settled)).toBeLessThanOrEqual(2);
			}
			// 离开再返回后，保存的锚点仍须指向请求的目标身份。
			const beforeSwitch = await geometry(window, 100);
			await window.getByRole("button", { name: "新建会话", exact: true }).first().click();
			await window.locator('.session-tab[aria-selected="false"]').first().click();
			await expect.poll(async () => Math.abs((await geometry(window, 100)).offset ?? Infinity), { timeout: 15_000 }).toBeLessThanOrEqual(28);
			await window.locator('.outline-hover [data-slot="preview-rail-item"]').first().click();
			const activePanel = window.locator(".session-outline-panel");
			await expect(activePanel.locator("button.bg-accent-soft").filter({ hasText: "checkpoint-100:" })).toHaveCount(1);
			await activePanel.press("Escape");
			const afterSwitch = await geometry(window, 100);
			expect(Math.abs((afterSwitch.offset ?? Infinity) - (beforeSwitch.offset ?? 0))).toBeLessThanOrEqual(28);

			// 拖动浏览器原生滚动条，验证实际输入路径。
			let previousVisibleTurn = 100;
			for (const ratio of [0.5, 0, 1]) {
				const track = await window.locator(".message-timeline").evaluate((timeline) => {
					const rect = timeline.getBoundingClientRect();
					const scale = rect.height / timeline.clientHeight;
					// Windows 经典细滚动条两端各预留一个 gutter 宽度的箭头区域。
					const gutter = timeline.offsetWidth - timeline.clientWidth;
					const trackHeight = timeline.clientHeight - 2 * gutter;
					const thumb = Math.max(gutter, (trackHeight * timeline.clientHeight) / timeline.scrollHeight);
					const travel = trackHeight - thumb;
					return { x: rect.right - 4, top: rect.top + gutter * scale, gutter, thumb: thumb * scale, travel: travel * scale, start: (travel * scale * timeline.scrollTop) / (timeline.scrollHeight - timeline.clientHeight), scrollTop: timeline.scrollTop };
				});
				expect(track.x, "native scrollbar must be inside the browser viewport").toBeLessThan(await window.evaluate(() => innerWidth));
				console.log("scrollbar track", turns, ratio, track);
				await window.mouse.move(track.x, track.top + track.start + track.thumb / 2);
				await window.mouse.down();
				const from = track.top + track.start + track.thumb / 2;
				const to = track.top + track.travel * ratio + track.thumb / 2;
				for (let step = 1; step <= 16; step++) {
					await window.mouse.move(track.x, from + ((to - from) * step) / 16);
					await window.waitForTimeout(30);
				}
				await window.waitForTimeout(200);
				await window.mouse.up();
				await window.waitForTimeout(900);
				const moved = await geometry(window, 100);
				console.log("scrollbar geometry", turns, ratio, moved);
				expect(Math.abs(moved.scrollTop - track.scrollTop), "native drag must actually move the viewport").toBeGreaterThan(30);
				if (ratio === 0) expect(moved.scrollTop, "dragging to the head must not scroll toward the tail").toBeLessThan(track.scrollTop);
				expect(moved.visible.length, JSON.stringify(moved)).toBeGreaterThan(0);
				const visibleTurn = Number(moved.visible[0]?.match(/(?:checkpoint-|answer-)(\d+)/)?.[1]);
				expect(Number.isFinite(visibleTurn), "drag must expose a known turn identity").toBe(true);
				if (ratio === 1) expect(visibleTurn).toBeGreaterThan(previousVisibleTurn);
				else expect(visibleTurn).toBeLessThan(previousVisibleTurn);
				previousVisibleTurn = visibleTurn;
				expect(moved.coveredPixels, JSON.stringify(moved)).toBeGreaterThan(moved.viewport * 0.5);
			}
		});
	});

// 压缩卡与跳转落位：activity 分支里插一条 compaction（parentId 指向前一轮），
// 之后的消息挂在 compaction 上。压缩不裁剪时间线（压缩前历史仍逐条可见），
// 所以跳到压缩前的轮次必须落在同一条 user 行上，不能因为卡片在数组里占位而错一条。
test.describe("compaction in the middle of the history", () => {
	const turns = 60;
	const compactionAt = 40;
	const project = makeSeedProject("long-jump-compaction");
	const title = "Compaction jump";
	const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: title, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
	for (let i = 1; i <= turns; i++) {
		const userParent = i === 1 ? "header" : i === compactionAt + 1 ? "compact-1" : "answer-" + (i - 1);
		entries.push(
			{ type: "message", id: "user-" + i, parentId: userParent, timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2)).toISOString(), message: { role: "user", content: [{ type: "text", text: "checkpoint-" + i + ": unique question" }] } },
			{ type: "message", id: "answer-" + i, parentId: "user-" + i, timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2 + 1)).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "answer-" + i + "\n" + "persisted variable height context\n".repeat(3 + (i % 7) * 8) }], stopReason: "stop" } },
		);
		if (i === compactionAt) entries.push({ type: "compaction", id: "compact-1", parentId: "answer-" + i, timestamp: new Date(Date.UTC(2026, 10, 1, 0, 1, 0)).toISOString(), summary: "前 40 轮摘要", firstKeptEntryId: "user-30" });
	}
	test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", expandLatestProcessGroup: true, standbyRuntimeEnabled: false } });

	test("outline jump near the compaction card does not shift by a whole turn", async ({ window }) => {
		test.setTimeout(150_000);
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
		await window.getByRole("tab", { name: "项目", exact: true }).click();
		await window
			.getByRole("button", { name: new RegExp(project.name) })
			.first()
			.press("Enter");
		await window
			.getByRole("button", { name: new RegExp(title) })
			.first()
			.click();
		const timeline = window.locator(".message-timeline");
		await expect(timeline).toContainText("answer-" + turns, { timeout: 20_000 });
		// 压缩前后的两轮都要准确落位。判据用「clamp 公式」而不是固定 offset：
		// 目标下方内容不足以填满视口时（例如很矮的 answer-35），视图只能贴底，
		// 目标行落在视口中部是正常结果；真正要抓的是「整体错一条」——那会让
		// scrollTop 与期望值差一整行高度，远超 2px。
		for (const turn of [20, 35, 41]) {
			await window.locator('.outline-hover [data-slot="preview-rail-item"]').first().click();
			const panel = window.locator(".session-outline-panel");
			await panel.locator("input").fill("checkpoint-" + turn + ":");
			await panel
				.getByRole("button")
				.filter({ hasText: "checkpoint-" + turn + ":" })
				.click();
			await expect(panel).toHaveCount(0);
			// 落位是动画/pin 稳定过程：先给足时间，再取几何，否则量到的是中途值。
			await window.waitForTimeout(1200);
			await expect(timeline.locator("article.user-turn", { hasText: "checkpoint-" + turn + ":" })).toBeInViewport();
			const measured = await timeline.evaluate((node, index) => {
				const view = node.getBoundingClientRect();
				const row = Array.from(node.querySelectorAll<HTMLElement>("article.user-turn")).find((item) => item.textContent?.includes("checkpoint-" + index + ":"));
				if (!row) return null;
				const rect = row.getBoundingClientRect();
				return { offsetTop: rect.top - view.top + node.scrollTop, scrollTop: node.scrollTop, scrollHeight: node.scrollHeight, clientHeight: node.clientHeight };
			}, turn);
			expect(measured).not.toBeNull();
			const expected = Math.min(measured!.offsetTop, measured!.scrollHeight - measured!.clientHeight);
			expect(Math.abs(measured!.scrollTop - expected), "turn " + turn + " shifted by a whole row: " + JSON.stringify({ measured, expected })).toBeLessThanOrEqual(2);
		}
	});
});
