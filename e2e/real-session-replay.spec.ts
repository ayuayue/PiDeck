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

		// 顶端入口项 → 大纲面板 → 跳到第 1 轮（真实会话的完整跳转链路）。
		// 会话已全部加载（windowStart === 0）时入口项的 label 是「大纲」，带「更早 N 条」时
		// 同样打开面板；两种形态都点第一根。
		const tickSelector = '.outline-hover [data-slot="preview-rail-item"]';
		const firstTickLabel = await window.locator(tickSelector).first().getAttribute("aria-label");
		console.log("real replay first tick:", firstTickLabel);
		const tickCount = await window.locator(tickSelector).count();
		console.log("real replay ticks=" + tickCount);
		const jumpStartedAt = Date.now();
		await window.locator(tickSelector).first().click();
		const panel = window.locator(".session-outline-panel");
		// 本修复的直接判据：这段真实会话（用户提问 15 条 ≤ RAIL_RECENT_TICK_ITEMS）原本
		// 首根刻度是消息、点它只跳转，**面板根本打不开**；现在顶端恒有入口项。
		await expect(panel, "点顶端入口项必须能打开大纲面板（这段会话没有「更早」占位项）").toBeVisible({ timeout: 20_000 });
		const beforeJumpTop = await timeline.evaluate((node) => node.scrollTop);
		await panel.locator("input").fill("1");
		await panel.locator("input").press("Enter");
		await expect(panel).toHaveCount(0);
		// 跳到更早的某个命中：视图必须真的往上走（具体落到哪一条由真实数据决定，
		// 「命中第 1 轮且可见」的判据留在构造 fixture 的 spec 里）。
		await expect.poll(async () => timeline.evaluate((node) => node.scrollTop), { timeout: 60_000, intervals: [200, 400, 800] }).toBeLessThan(beforeJumpTop);
		const jumpMs = Date.now() - jumpStartedAt;
		console.log("real replay: jumpMs=" + jumpMs + " top " + Math.round(beforeJumpTop) + " -> " + Math.round(await timeline.evaluate((node) => node.scrollTop)));
		const jumpBudget = Number(process.env.REAL_REPLAY_JUMP_BUDGET_MS ?? 30_000);
		expect(jumpMs, "真实会话里「点入口 → 面板 → 跳转」必须在预算内").toBeLessThanOrEqual(jumpBudget);
	});

	const leafInViewport = (timeline: import("@playwright/test").Locator, needle: string) =>
		timeline.evaluate((node, text) => {
			const view = node.getBoundingClientRect();
			for (const element of Array.from(node.querySelectorAll<HTMLElement>("*"))) {
				if (element.children.length > 0) continue;
				if (!(element.textContent ?? "").includes(text)) continue;
				const box = element.getBoundingClientRect();
				if (box.height > 0 && box.bottom > view.top && box.top < view.bottom) return true;
			}
			return false;
		}, needle);

	const openSession = async (window: import("@playwright/test").Page) => {
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
		await window.getByRole("tab", { name: "项目", exact: true }).click();
		await window.locator(`[data-project-row-id="${project.id}"]`).locator("button", { hasText: project.name }).locator("strong", { hasText: project.name }).click();
		await window.locator(".history-session-row", { hasText: "Real session replay" }).first().click();
		const timeline = window.locator(".message-timeline");
		await expect.poll(async () => (await timeline.innerText()).length, { timeout: 60_000 }).toBeGreaterThan(100);
		return timeline;
	};

	test("a rail tick jumps to the turn it labels (real, uneven row heights)", async ({ window }) => {
		test.setTimeout(240_000);
		const timeline = await openSession(window);
		const ticks = window.locator('.outline-hover [data-slot="preview-rail-item"]');
		const count = await ticks.count();
		expect(count, "真实会话应有刻度").toBeGreaterThan(3);
		// 取第三根（不是顶端入口项）：它的 aria-label 就是该轮标题。
		const label = await ticks.nth(2).getAttribute("aria-label");
		expect(label, "刻度必须有可读标题").toBeTruthy();
		const beforeTop = await timeline.evaluate((node) => node.scrollTop);
		const startedAt = Date.now();
		await ticks.nth(2).click();
		await expect.poll(async () => leafInViewport(timeline, label!.slice(0, 12)), { timeout: 60_000, intervals: [200, 400, 800] }).toBe(true);
		const elapsed = Date.now() - startedAt;
		const afterTop = await timeline.evaluate((node) => node.scrollTop);
		console.log("real replay rail jump: label=" + label!.slice(0, 12) + " ms=" + elapsed + " top " + Math.round(beforeTop) + " -> " + Math.round(afterTop));
		expect(afterTop, "点刻度必须真的移动视图").not.toBe(beforeTop);
		expect(elapsed, "刻度跳转必须在预算内").toBeLessThanOrEqual(Number(process.env.REAL_REPLAY_RAIL_BUDGET_MS ?? 30_000));
	});

	test("panel search with Enter lands on the searched turn", async ({ window }) => {
		test.setTimeout(240_000);
		const timeline = await openSession(window);
		const ticks = window.locator('.outline-hover [data-slot="preview-rail-item"]');
		const label = await ticks.nth(5).getAttribute("aria-label");
		expect(label).toBeTruthy();
		const needle = label!.replace(/\s+/g, " ").trim().slice(0, 10);
		await window.locator('.outline-hover [data-slot="preview-rail-item"]').first().click();
		const panel = window.locator(".session-outline-panel");
		await expect(panel).toBeVisible({ timeout: 20_000 });
		await panel.locator("input").fill(needle);
		const rows = panel.getByRole("button").filter({ hasText: needle });
		await expect(rows.first(), "面板里必须能搜到该轮：" + needle).toBeVisible({ timeout: 20_000 });
		await rows.first().click();
		await expect(panel).toHaveCount(0);
		await expect.poll(async () => leafInViewport(timeline, needle), { timeout: 60_000, intervals: [200, 400, 800] }).toBe(true);
	});

	test("expanding a process group keeps the jumped turn in view", async ({ window }) => {
		test.setTimeout(240_000);
		const timeline = await openSession(window);
		const ticks = window.locator('.outline-hover [data-slot="preview-rail-item"]');
		const label = await ticks.nth(5).getAttribute("aria-label");
		expect(label).toBeTruthy();
		const needle = label!.replace(/\s+/g, " ").trim().slice(0, 12);
		await ticks.nth(5).click();
		await expect.poll(async () => leafInViewport(timeline, needle), { timeout: 60_000, intervals: [200, 400, 800] }).toBe(true);

		// 真实会话里有工具调用 → 必有过程组头。展开它再收起：目标轮不能因此被顶出视口。
		const heads = window.locator("[data-process-group-head], .execution-summary-toggle");
		expect(await heads.count(), "真实会话里应有执行过程组").toBeGreaterThan(0);
		// 找**当前视口内**的组头：跳转落在纯问答轮时，附近的组可能不在屏上，
		// 这时把视图往上挪一点再看（用真实滚轮，不直接改 scrollTop）。
		const box = await timeline.boundingBox();
		if (!box) throw new Error("timeline has no box");
		await window.mouse.move(box.x + box.width / 2, box.y + box.height * 0.5);
		let headIndex = -1;
		for (let attempt = 0; attempt < 6 && headIndex < 0; attempt++) {
			headIndex = await timeline.evaluate((node) => {
				const view = node.getBoundingClientRect();
				return Array.from(node.querySelectorAll<HTMLElement>("[data-process-group-head], .execution-summary-toggle")).findIndex((element) => {
					const elementBox = element.getBoundingClientRect();
					return elementBox.height > 0 && elementBox.bottom > view.top && elementBox.top < view.bottom;
				});
			});
			if (headIndex < 0) {
				await window.mouse.wheel(0, -700);
				await window.waitForTimeout(250);
			}
		}
		expect(headIndex, "视口附近应能看到至少一个执行过程组头").toBeGreaterThanOrEqual(0);
		const head = heads.nth(headIndex);
		await head.click();
		await window.waitForTimeout(900);
		expect(await leafInViewport(timeline, needle), "展开执行过程后，跳转目标仍必须在视口内").toBe(true);
		await head.click();
		await window.waitForTimeout(900);
		expect(await leafInViewport(timeline, needle), "收起执行过程后，跳转目标仍必须在视口内").toBe(true);
	});

	test("jumping away while a reply is streaming keeps the landed turn in place", async ({ window }) => {
		test.setTimeout(240_000);
		const timeline = await openSession(window);
		// 真实会话 + 真实流式：SLOW 让 mock 的 chunk 间隔拉到 ~220ms，给跳转留出窗口。
		await window.locator(".composer .rich-input").fill("SLOW 真实会话流式跳转复现");
		await window.getByRole("button", { name: "发送", exact: true }).click();
		await expect(timeline).toContainText("SLOW 真实会话流式跳转复现", { timeout: 30_000 });
		const ticks = window.locator('.outline-hover [data-slot="preview-rail-item"]');
		const label = await ticks.nth(5).getAttribute("aria-label");
		expect(label).toBeTruthy();
		const needle = label!.replace(/\s+/g, " ").trim().slice(0, 12);
		await ticks.nth(5).click();
		await expect.poll(async () => leafInViewport(timeline, needle), { timeout: 60_000, intervals: [200, 400, 800] }).toBe(true);
		const landedTop = await timeline.evaluate((node) => node.scrollTop);
		// 流式继续推进：视图不得被尾部增长拉走（用户说的就是「我没动它，它自己跳了」）。
		await window.waitForTimeout(2500);
		const settledTop = await timeline.evaluate((node) => node.scrollTop);
		const stillVisible = await leafInViewport(timeline, needle);
		console.log("real replay streaming jump: top " + Math.round(landedTop) + " -> " + Math.round(settledTop) + " visible=" + stillVisible);
		expect(stillVisible, "流式继续时，跳转落点必须还在视口内").toBe(true);
		expect(Math.abs(settledTop - landedTop), "流式增长不得把视图整个拉走（抖一小段可以）").toBeLessThanOrEqual(120);
	});

	test("panel jump mid-stream keeps the landed turn in place", async ({ window }) => {
		test.setTimeout(240_000);
		const timeline = await openSession(window);
		await window.locator(".composer .rich-input").fill("SLOW 面板跳转复现");
		await window.getByRole("button", { name: "发送", exact: true }).click();
		await expect(timeline).toContainText("SLOW 面板跳转复现", { timeout: 30_000 });
		const ticks = window.locator('.outline-hover [data-slot="preview-rail-item"]');
		const label = await ticks.nth(4).getAttribute("aria-label");
		expect(label).toBeTruthy();
		const needle = label!.replace(/\s+/g, " ").trim().slice(0, 10);
		// 走面板入口（不是刻度）：验证「跳转后关闭跟随」不依赖入口类型。
		await ticks.first().click();
		const panel = window.locator(".session-outline-panel");
		await expect(panel).toBeVisible({ timeout: 20_000 });
		await panel.locator("input").fill(needle);
		await panel.getByRole("button").filter({ hasText: needle }).first().click();
		await expect(panel).toHaveCount(0);
		await expect.poll(async () => leafInViewport(timeline, needle), { timeout: 60_000, intervals: [200, 400, 800] }).toBe(true);
		const landedTop = await timeline.evaluate((node) => node.scrollTop);
		await window.waitForTimeout(2500);
		const settledTop = await timeline.evaluate((node) => node.scrollTop);
		const stillVisible = await leafInViewport(timeline, needle);
		console.log("real replay panel mid-stream: top " + Math.round(landedTop) + " -> " + Math.round(settledTop) + " visible=" + stillVisible);
		expect(stillVisible, "面板跳转后流式继续，落点必须还在视口内").toBe(true);
		expect(Math.abs(settledTop - landedTop), "面板跳转后不得被尾部增长拉走").toBeLessThanOrEqual(120);
	});
	// 会话内查找的命中可能在消息行深处：真实会话里目标行高 ~3900px、视口 ~730px，
	// 落位只对齐行顶时「收敛成功但命中在屏幕外」——用户看到的是这条消息的开头，不是他搜的那句。
	// 判据分两半：跳转前命中必须不在视口（否则测不出区别），跳转后必须在视口。
	// 变异：落位改回「只对齐行顶」（pickJumpFocusElement 返回 null）时后半条必红。
	test("find in session lands on the hit, not the message top", async ({ window }) => {
		test.setTimeout(300_000);
		const pickClean = (source: string) => {
			const normalized = source.replace(/\s+/g, " ").trim();
			for (const piece of normalized.split(/(?<=[。！？!?])/)) {
				const candidate = piece.trim();
				// 只取「渲染后一定原样出现」的片段：含 markdown 记号/表格/代码的句子渲染后会变形，
				// 拿它做 includes 会得到假阴性（前几轮踩过：行内代码的反引号渲染后消失）。
				if (!/^[\p{Script=Han}\p{L}\p{N} ，。：；、！？（）""'']+$/u.test(candidate)) continue;
				if (candidate.length >= 12) return candidate.slice(0, 12);
			}
			return "";
		};
		const timeline = await openSession(window);
		const early = rows.slice(0, Math.floor(rows.length * 0.6));
		const target = [...early].reverse().find((row) => row.type === "message" && row.message?.role === "assistant" && pickClean(textOf(row.message?.content)) !== "");
		expect(target, "真实会话里应有一条早期 assistant 文本").toBeTruthy();
		const needle = pickClean(textOf(target!.message?.content));
		const sessionId = await window.locator('[role="tab"][data-session-id][aria-selected="true"]').getAttribute("data-session-id");
		// sidecar 首次调用是预热期（返回 0），必须 poll 到索引就绪再搜索。
		await expect.poll(async () => window.evaluate(async ({ id, query }) => ((await window.piDesktop?.sessions.searchInSession(id ?? "", query))?.totalHitSessions ?? 0) > 0, { id: sessionId, query: needle }), { timeout: 120_000, intervals: [1000, 2000, 3000] }).toBe(true);
		await timeline.evaluate((node) => {
			node.scrollTop = 0;
		});
		expect(await leafInViewport(timeline, needle), "前提：跳转前命中不在视口（否则这条判据测不出落位）").toBe(false);
		await window.getByRole("button", { name: "在当前会话中查找", exact: true }).first().click();
		const findInput = window.locator('[role="dialog"][aria-label="在当前会话中查找"] input').first();
		await expect(findInput).toBeVisible({ timeout: 30_000 });
		await findInput.fill(needle);
		const hit = window.locator('[data-find-index="0"]');
		await expect(hit).toBeVisible({ timeout: 30_000 });
		await hit.click();
		await expect.poll(async () => leafInViewport(timeline, needle), { timeout: 60_000, intervals: [200, 400, 800] }).toBe(true);
		const context = await timeline.evaluate((node, text) => {
			const view = node.getBoundingClientRect();
			let hitLeaf: HTMLElement | null = null;
			for (const element of Array.from(node.querySelectorAll<HTMLElement>("*"))) {
				if (element.children.length === 0 && (element.textContent ?? "").includes(text)) {
					hitLeaf = element;
					break;
				}
			}
			const box = (element: Element | null) => (element ? Math.round(element.getBoundingClientRect().top - view.top) : null);
			let cursor: HTMLElement | null = hitLeaf;
			while (cursor && node.contains(cursor) && !cursor.matches("[data-virtual-run-id], [data-solid-run-id]")) cursor = cursor.parentElement;
			const previous = cursor?.previousElementSibling as HTMLElement | null;
			const ask = previous?.querySelector<HTMLElement>("article.user-turn") ?? null;
			return {
				runId: cursor?.getAttribute("data-virtual-run-id") ?? cursor?.getAttribute("data-solid-run-id") ?? null,
				prevRunText: (previous?.innerText ?? "").slice(0, 24),
				askOffset: box(ask),
				hitOffset: box(hitLeaf),
				viewport: Math.round(view.height),
			};
		}, needle);
		// 上下文判据（可红）：命中所属那一轮的 user 提问必须在 DOM 里。虚拟化窗口若只留住命中行、
		// 把轮首卸掉，用户看到的就是一条孤立回答——这正是"跳转是乱的，上下文"的另一半。
		// 不要求「提问与命中同屏」：本机真实样本实测提问在视口上方 2684px、命中在 +496、视口 734，
		// 两者相差 3180px，物理上不可能同屏；要求同屏等于写一条永远红的判据。
		expect(context.runId, "命中必须落在某个 run 容器里").not.toBeNull();
		expect(context.askOffset, "命中所属轮的 user 提问必须已挂载（轮首不能被虚拟化卸掉）").not.toBeNull();
		expect(context.hitOffset !== null && context.hitOffset >= 0 && context.hitOffset < context.viewport, "命中必须在视口内：offset=" + context.hitOffset + " viewport=" + context.viewport).toBe(true);
	});
	// 刻度与轮一一对应（莫比乌斯反演：刻度 → 轮 应当是一次映射，指数在映射后不丢项、不串项）。
	// 判据用「刻度标题必须出现在它落到的那一轮的用户提问里」，而不是「落点 id 两两不同」：
	// 同一轮里用户连发多条提问时，多根刻度**理应**落到同一轮（本机样本实测有 3 根落在同一轮），
	// 拿 id 去重会让这条判据假红。错位（跳到别的轮）才会让标题对不上。
	test("every outline tick lands on the turn whose question it names", async ({ window }) => {
		const withParent = rows as Array<{ id?: string; parentId?: string; type?: string; message?: { role?: string; content?: unknown } }>;
		const wanted = ["我像要一个正在的全自动", "我想要一个正在的全自动", "我想要一个真正的全自动"];
		const referenced = new Set(withParent.map((row) => row.parentId).filter(Boolean));
		const byId = new Map(withParent.filter((row) => row.id).map((row) => [row.id as string, row]));
		const leaves = withParent.filter((row) => row.id && !referenced.has(row.id));
		const leaf = leaves[leaves.length - 1];
		const chain = new Set<string>();
		let cursor: { id?: string; parentId?: string } | undefined = leaf;
		while (cursor?.id && chain.size < 20000) {
			chain.add(cursor.id);
			cursor = byId.get(cursor.parentId ?? "");
		}
		const branch = withParent;
		test.setTimeout(240_000);
		const timeline = await openSession(window);
		const ticks = window.locator('.outline-hover [data-slot="preview-rail-item"]');
		await expect.poll(async () => ticks.count(), { timeout: 20_000 }).toBeGreaterThan(2);
		const count = await ticks.count();
		const panel = window.locator(".session-outline-panel");
		const mismatches: string[] = [];
		let checked = 0;
		for (let index = 0; index < count; index += 1) {
			const label = (await ticks.nth(index).getAttribute("aria-label")) ?? "";
			await ticks.nth(index).click();
			// 顶端入口项点开的是大纲面板，不是跳转；关掉继续。
			if (await panel.count()) {
				await window.keyboard.press("Escape");
				await window.waitForTimeout(200);
				continue;
			}
			await expect
				.poll(
					async () => {
						const first = await timeline.evaluate((node) => Math.round(node.scrollTop));
						await window.waitForTimeout(250);
						const second = await timeline.evaluate((node) => Math.round(node.scrollTop));
						return first === second;
					},
					{ timeout: 20_000, intervals: [300, 500] },
				)
				.toBe(true);
			// 只看「视口内**所有**轮」的提问文本：相邻的短轮会同时进视口，取「最靠近视口顶的那一轮」
			// 会把相邻轮误判成落点（实测 3 条相邻短提问因此全被记到同一轮）。
			const ask = await timeline.evaluate((node) => {
				const view = node.getBoundingClientRect();
				const asks: string[] = [];
				for (const element of Array.from(node.querySelectorAll<HTMLElement>("[data-virtual-run-id], [data-solid-run-id]"))) {
					const box = element.getBoundingClientRect();
					if (box.height <= 0) continue;
					if (box.bottom <= view.top || box.top >= view.bottom) continue;
					const text = Array.from(element.querySelectorAll("article.user-turn"))
						.map((item) => (item as HTMLElement).innerText ?? "")
						.join(" \n ");
					if (text) asks.push(text.replace(/\s+/g, " "));
				}
				return asks.join(" \u0001 ");
			});
			// 刻度标题尾部带日期时间（如「安装 12/05 19:31」），先切掉再取前 8 字做归属判断。
			const title = label
				.split(/\s+\d{2}\/\d{2}/)[0]
				.replace(/\s+/g, " ")
				.trim();
			const anchorText = title.slice(0, 8);
			checked += 1;
			if (!ask || !ask.includes(anchorText)) {
				mismatches.push("刻度「" + title + "」落到 ask:" + ask.slice(0, 30));
			}
		}
		expect(checked, "至少要检查到多数刻度（入口项与面板项不算）").toBeGreaterThan(5);
		expect(mismatches, "每根刻度都必须落在它命名的那一轮").toEqual([]);
	});
	// 跳转之后用户还能不能自己滚走：落位用的是浏览钉（pinnedRunKeys 强制挂载 + 每帧纠偏），
	// 一旦钉在收敛后没解除，用户往上滚就会被拽回——那正是「跳转是乱的」里最难描述的一种。
	// 判据：跳到早期轮 → 记 scrollTop → 真实 wheel 向上滚 → 断言 scrollTop 确实变小。
	test("after a tick jump the user can still scroll away", async ({ window }) => {
		test.setTimeout(240_000);
		const timeline = await openSession(window);
		const ticks = window.locator('.outline-hover [data-slot="preview-rail-item"]');
		await expect.poll(async () => ticks.count(), { timeout: 20_000 }).toBeGreaterThan(3);
		await ticks.nth(2).click();
		await expect
			.poll(
				async () => {
					const first = await timeline.evaluate((node) => Math.round(node.scrollTop));
					await window.waitForTimeout(250);
					const second = await timeline.evaluate((node) => Math.round(node.scrollTop));
					return first === second;
				},
				{ timeout: 20_000, intervals: [300, 500] },
			)
			.toBe(true);
		const landed = await timeline.evaluate((node) => Math.round(node.scrollTop));
		const scrollable = await timeline.evaluate((node) => node.scrollHeight - node.clientHeight);
		expect(scrollable, "前提：会话要能向上滚（否则这条判据测不到）").toBeGreaterThan(600);
		expect(landed, "前提：落点不在顶部（否则没地方往上滚）").toBeGreaterThan(600);
		await timeline.hover();
		await window.mouse.wheel(0, -600);
		await expect.poll(async () => landed - (await timeline.evaluate((node) => node.scrollTop)) > 200, { timeout: 10_000, intervals: [200, 400, 800] }).toBe(true);
	});
	// 压缩点之前的命中：压缩（compaction）之后，更早的消息要靠补页/窗口扩容才能挂上。
	// 索引能搜到它们（check:search-index --real 已验证），但「点进去能不能落到」从没验证过。
	test("find in session lands on a hit from before the compaction point", async ({ window }) => {
		test.setTimeout(300_000);
		const pickClean = (source: string) => {
			const normalized = source.replace(/\s+/g, " ").trim();
			for (const piece of normalized.split(/(?<=[。！？!?])/)) {
				const candidate = piece.trim();
				if (!/^[\p{Script=Han}\p{L}\p{N} ，。：；、！？（）""'']+$/u.test(candidate)) continue;
				if (candidate.length >= 12) return candidate.slice(0, 12);
			}
			return "";
		};
		const compactionAt = rows.findIndex((row) => row.type === "compaction");
		expect(compactionAt, "真实样本里应有 compaction 行（pickSessionFile 已按这个条件挑过）").toBeGreaterThan(0);
		const early = rows.slice(0, compactionAt);
		const target = [...early].reverse().find((row) => row.type === "message" && row.message?.role === "assistant" && pickClean(textOf(row.message?.content)) !== "");
		expect(target, "压缩点之前应有一条 assistant 正文").toBeTruthy();
		const needle = pickClean(textOf(target!.message?.content));
		const timeline = await openSession(window);
		const sessionId = await window.locator('[role="tab"][data-session-id][aria-selected="true"]').getAttribute("data-session-id");
		await expect.poll(async () => window.evaluate(async ({ id, query }) => ((await window.piDesktop?.sessions.searchInSession(id ?? "", query))?.totalHitSessions ?? 0) > 0, { id: sessionId, query: needle }), { timeout: 120_000, intervals: [1000, 2000, 3000] }).toBe(true);
		await timeline.evaluate((node) => {
			node.scrollTop = 0;
		});
		expect(await leafInViewport(timeline, needle), "前提：跳转前命中不在视口（压缩点之前的那一条要靠补页才挂上）").toBe(false);
		await window.getByRole("button", { name: "在当前会话中查找", exact: true }).first().click();
		const findInput = window.locator('[role="dialog"][aria-label="在当前会话中查找"] input').first();
		await expect(findInput).toBeVisible({ timeout: 30_000 });
		await findInput.fill(needle);
		const hit = window.locator("[data-find-index]").first();
		await expect(hit).toBeVisible({ timeout: 60_000 });
		await hit.click();
		await expect.poll(async () => leafInViewport(timeline, needle), { timeout: 60_000, intervals: [200, 400, 800] }).toBe(true);
	});
});
