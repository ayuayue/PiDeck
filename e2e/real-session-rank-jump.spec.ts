import fs from "node:fs";
import path from "node:path";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("real-session-rank");
const sourceFile = process.env.PIDECK_REAL_SESSION_FILE;
const fixture = path.join(__dirname, "fixtures", "real-session.jsonl");
const entries: unknown[] = sourceFile
	? []
	: [
			{ type: "session", version: 3, id: "header", parentId: null, name: "real session rank", cwd: project.path, timestamp: "2026-11-27T02:00:00.000Z" },
			...fs
				.readFileSync(fixture, "utf8")
				.split(/\r?\n/)
				.filter(Boolean)
				.map((line) => JSON.parse(line) as unknown),
		];

test.use({ e2eWindowMode: "hidden", seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries, sourceFile }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

test("真实会话目录：首尾及每十轮精确跳转", async ({ window, app }) => {
	test.setTimeout(480_000);
	const main = await app.browserWindow(window);
	expect(await main.evaluate((win) => win.isVisible())).toBe(false);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 120_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 30_000 });
	const sessionButton = sourceFile
		? window
				.getByRole("button")
				.filter({ has: window.locator("strong"), hasNotText: project.name })
				.last()
		: window.getByRole("button", { name: /^real session/ }).first();
	if (!(await sessionButton.isVisible().catch(() => false))) await projectRow.click();
	await sessionButton.evaluate((el: HTMLElement) => el.click());
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 120_000 });
	await expect(timeline.locator("article.user-turn").last()).toBeAttached({ timeout: 60000 });
	const last = Number(await timeline.locator("article.user-turn").last().getAttribute("data-turn-index"));
	expect(last).toBeGreaterThanOrEqual(90);
	const ranks = new Set([90, 1, last, ...Array.from({ length: Math.floor(last / 10) }, (_, i) => (i + 1) * 10)]);
	for (const rank of ranks) {
		const opener = window.locator(".outline-hover [data-slot='preview-rail-item'][aria-label*='打开目录查看']").first();
		await opener.evaluate((el: HTMLElement) => el.click(), undefined, { timeout: 10000 });
		const input = window.locator(".session-outline-panel input").first();
		await expect(input).toBeVisible();
		await input.fill(String(rank));
		await input.press("Enter");
		const target = timeline.locator('article.user-turn[data-turn-index="' + rank + '"]').first();
		await expect(target, "rank " + rank).toBeInViewport({ timeout: 10000 });
		await window.waitForTimeout(400);
		await expect(target, "settled rank " + rank).toBeInViewport({ timeout: 2000 });
		console.log("[real-rank] target=" + rank + " last=" + last);
	}
});

if (sourceFile && process.env.PIDECK_VERIFY_ENTRY === "1") {
	test("连续提问的第二条在目录和全文搜索中落到相同正文", async ({ window, app }) => {
		test.setTimeout(240_000);
		const raw = fs.readFileSync(sourceFile, "utf8");
		const records = raw
			.trim()
			.split(/\r?\n/)
			.map((line) => JSON.parse(line))
			.filter((entry) => entry.type === "message");
		const users = records.filter((entry) => entry.message.role === "user");
		const bodies = users.map((entry) => String(entry.message.content[0]?.text ?? ""));
		let ordinal = 0;
		const candidates = records.flatMap((entry, index) => {
			if (entry.message.role !== "user") return [];
			const body = bodies[ordinal++];
			if (records[index - 1]?.message.role !== "user") return [];
			const phrase = body
				.split(/\r?\n/)
				.filter((line) => !line.startsWith("/"))
				.flatMap((line) => line.match(/[\p{L}\p{N}，。、 ]{8,28}/gu) ?? [])
				.map((part) => part.trim())
				.find((part) => part.length >= 8 && bodies.filter((value) => value.includes(part)).length === 1);
			return phrase ? [{ id: String(entry.id), rank: ordinal, phrase }] : [];
		});
		expect(candidates.length).toBeGreaterThan(0);
		const { id, rank, phrase } = candidates[0];
		const main = await app.browserWindow(window);
		expect(await main.evaluate((win) => win.isVisible())).toBe(false);
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 120000 });
		await window.getByRole("tab", { name: "项目", exact: true }).click();
		const projectRow = window.locator(".conversation", { hasText: project.name }).first();
		const session = window.locator(".history-session-row");
		if (!(await session.first().isVisible())) await projectRow.click();
		await expect(session).toHaveCount(1, { timeout: 30000 });
		await session.first().click();
		const timeline = window.locator(".message-timeline").first();
		const jump = async (n: number) => {
			console.log("[audit] jump", n);
			await window
				.locator(".outline-hover [data-slot='preview-rail-item'][aria-label*='打开目录查看']")
				.first()
				.evaluate((el: HTMLElement) => el.click());
			const input = window.locator(".session-outline-panel input").first();
			await input.fill(String(n));
			await input.press("Enter");
			await expect(timeline.locator('article.user-turn[data-turn-index="' + n + '"]'))
				.toBeInViewport({ timeout: 20000 })
				.catch(async (error) => {
					console.log(
						"[audit]",
						JSON.stringify(
							await timeline.evaluate((t) => {
								const rows = Array.from(t.querySelectorAll<HTMLElement>("article.user-turn"));
								return { first: rows[0]?.dataset.turnIndex, last: rows.at(-1)?.dataset.turnIndex, top: t.scrollTop, height: t.scrollHeight, panel: Boolean(document.querySelector(".session-outline-panel")) };
							}),
						),
					);
					throw error;
				});
		};
		const row = timeline.locator('article.user-turn[data-turn-index="' + rank + '"]');
		const offset = () =>
			row.evaluate((element, text) => {
				const view = element.closest(".message-timeline")!.getBoundingClientRect();
				const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
				const range = document.createRange();
				const start = element.textContent?.indexOf(text) ?? -1;
				if (start < 0) return null;
				let position = 0;
				while (walker.nextNode()) {
					const node = walker.currentNode;
					const next = position + (node.textContent?.length ?? 0);
					if (position <= start && start < next) range.setStart(node, start - position);
					if (next >= start + text.length) {
						range.setEnd(node, start + text.length - position);
						const rect = range.getBoundingClientRect();
						if (!rect.height || rect.top < view.top || rect.bottom > view.bottom) return null;
						for (const part of Array.from(range.getClientRects())) {
							if (part.width && !element.contains(document.elementFromPoint(part.left + part.width / 2, part.top + part.height / 2))) return null;
						}
						return rect.top - view.top;
					}
					position = next;
				}
				return null;
			}, phrase);
		const verify = async (via: string) => {
			if (via === "search") await expect.poll(offset, { timeout: 30000 }).not.toBeNull();
			else await expect(row).toBeInViewport({ timeout: 30000 });
			await window.waitForTimeout(750);
			expect((await row.getAttribute("data-message-id"))?.endsWith("-history-" + id)).toBe(true);
			expect((await row.innerText()).includes(phrase)).toBe(true);
			if (via === "search") expect(await offset()).not.toBeNull();
			const top = await row.evaluate((el) => el.getBoundingClientRect().top - el.closest(".message-timeline")!.getBoundingClientRect().top);
			console.log("[audit]", { via, rank, top, entryMatched: true });
		};
		await expect(timeline.locator("article.user-turn").last()).toHaveAttribute("data-turn-index", String(users.length), { timeout: 90000 });
		await expect
			.poll(
				() =>
					window.evaluate(
						async ({ phrase, id }) => {
							const hits = await window.piDesktop!.sessions.searchContent(phrase);
							return { sessions: hits?.sessions.length, positions: hits?.sessions.map((session) => session.matches.findIndex((match) => match.messageId === id)) };
						},
						{ phrase, id },
					),
				{ timeout: 60000 },
			)
			.toEqual({ sessions: 1, positions: [0] });
		await window.getByRole("button", { name: "搜索会话", exact: true }).first().click();
		const dialog = window.getByRole("dialog", { name: "搜索会话" });
		await dialog.getByRole("combobox").fill(phrase);
		const option = dialog.getByRole("option");
		await expect(option).toHaveCount(1, { timeout: 30000 });
		await option.click();
		await verify("search");
		const initial = await offset();
		await timeline.hover();
		await expect.poll(offset, { timeout: 10000 }).toBeCloseTo(12, -1);
		const before = await offset();
		await timeline.evaluate((t) =>
			t.addEventListener(
				"wheel",
				(event) => {
					const start = performance.now();
					t.dataset.wheelDelta = String((event as WheelEvent).deltaY);
					t.addEventListener(
						"scroll",
						() => {
							t.dataset.firstScrollMs = String(Math.round(performance.now() - start));
						},
						{ once: true },
					);
				},
				{ once: true, capture: true, passive: true },
			),
		);
		await window.mouse.wheel(0, -40);
		await expect(timeline).toHaveAttribute("data-wheel-delta", "-40");
		await expect(timeline).toHaveAttribute("data-first-scroll-ms", /\d+/, { timeout: 2500 });
		const firstScrollMs = Number(await timeline.getAttribute("data-first-scroll-ms"));
		await window.waitForTimeout(300);
		const after = await offset();
		await window.waitForTimeout(30000);
		const settled = await offset();
		console.log("[audit]", JSON.stringify({ deltaY: -40, initial, before, after, settled, firstScrollMs }));
		expect([before, after, settled]).not.toContain(null);
		expect(Math.abs(settled! - before! - 40)).toBeLessThanOrEqual(3);
		expect(Math.abs(settled! - after!)).toBeLessThanOrEqual(2);
		await jump(1);
		expect(await main.evaluate((win) => win.isVisible())).toBe(false);
		await jump(rank);
		await verify("outline");
		await jump(users.length);
	});
}
