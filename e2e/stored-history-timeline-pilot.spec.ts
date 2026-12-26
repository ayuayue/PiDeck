import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject, openSettings } from "./open-session";

const project = makeSeedProject("Stored timeline pilot");
const title = "Stored tools across child pages";
const entries: unknown[] = [{ type: "session", version: 3, id: "header", name: title, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
let parentId: string | null = null;
function addMessage(id: string, message: object) {
	entries.push({ type: "message", id, parentId, timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, entries.length)).toISOString(), message });
	parentId = id;
}
addMessage("question", { role: "user", content: [{ type: "text", text: "Inspect the examples" }] });
const calls = Array.from({ length: 60 }, (_, i) => ({ type: "toolCall", id: "call-" + i, name: "read", arguments: { path: "sample-" + i } }));
addMessage("assistant", { role: "assistant", content: calls.slice(0, 8), stopReason: "toolUse" });
for (const [i, call] of calls.entries()) {
	if (i === 8) addMessage("assistant-continuation", { role: "assistant", content: [{ type: "thinking", thinking: "Check the remaining examples independently." }, ...calls.slice(i)], stopReason: "toolUse" });
	addMessage("result-" + i, { role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text: "stored-result-" + i }], isError: false });
}
addMessage("answer", { role: "assistant", content: [{ type: "text", text: "Finished inspecting the examples" }], stopReason: "stop" });

const jumpTitle = "Stored history with a cold search hit";
const jumpEntries = [
	{ type: "session", version: 3, id: "jump-header", name: jumpTitle, cwd: project.path, timestamp: "2026-11-02T00:00:00.000Z" },
	...Array.from({ length: 180 }, (_, i) => ({
		type: "message",
		id: "jump-" + i,
		parentId: i === 0 ? null : "jump-" + (i - 1),
		timestamp: new Date(Date.UTC(2026, 10, 2, 0, i)).toISOString(),
		message: { role: i % 2 === 0 ? "user" : "assistant", content: [{ type: "text", text: "Search fixture entry " + i }], ...(i % 2 ? { stopReason: "stop" } : {}) },
	})),
];

test.use({
	seedProjects: [project],
	seedSessionFiles: async ({}, use) => {
		await use([
			{ projectPath: project.path, entries },
			{ projectPath: project.path, fileName: "search-history.jsonl", entries: jumpEntries },
		]);
	},
	seedSettings: { standbyRuntimeEnabled: false },
});

test("a disk tool group loads through the single review viewport", async ({ app, window }) => {
	const pilotUrl = new URL(window.url());
	pilotUrl.searchParams.set("storedHistoryPilot", "1");
	const handle = await app.browserWindow(window);
	await handle.evaluate((win, url) => win.loadURL(url), pilotUrl.href);
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	await window
		.getByRole("button", { name: new RegExp(project.name) })
		.first()
		.press("Enter");
	await window.locator(".conversation", { hasText: title }).first().click();
	const pilot = window.locator("[data-stored-history-pilot]");
	await expect(window).toHaveURL(/[?&]storedHistoryPilot=1(?:&|$)/);
	await expect(pilot).toBeVisible();
	const execution = pilot.locator("[data-stored-execution]");
	await expect(execution).toHaveAttribute("aria-expanded", "false");
	await expect(pilot.locator("[data-flat-timeline-viewport]")).toHaveCount(1);
	await expect(pilot.locator("[data-stored-timeline-row]")).toHaveCount(0);
	await execution.click();
	const group = pilot.locator('[data-stored-timeline-row="group"]').getByRole("button");
	await expect(group).toHaveCount(1);
	await expect(pilot.locator('[data-stored-timeline-row="header"]')).toHaveCount(0);
	await group.click();
	const headers = pilot.locator('[data-stored-timeline-row="header"]').getByRole("button");
	await expect(headers.first()).toHaveText("read");
	const thought = pilot.locator("[data-stored-thinking]");
	await expect(thought).toHaveCount(1);
	await expect(thought).toHaveAttribute("aria-expanded", "false");
	const thoughtBody = pilot.getByText("Check the remaining examples independently.", { exact: true });
	await expect(thoughtBody).toHaveCount(0);
	await thought.click();
	await expect(thoughtBody).toBeVisible();
	await thought.click();
	await expect(thoughtBody).toHaveCount(0);
	expect(await headers.count()).toBeLessThan(48);
	await expect(pilot.locator('[data-stored-timeline-row="body"]')).toHaveCount(0);
	await headers.first().click();
	await expect(pilot.getByText("stored-result-0", { exact: true })).toBeVisible();
	await expect(pilot.locator('[data-stored-timeline-row="body"]')).toHaveCount(1);
	const viewport = pilot.locator("[data-flat-timeline-viewport]");
	const last = pilot.locator('[data-timeline-row-id="tool:result-59"]').getByRole("button");
	await expect
		.poll(async () => {
			await viewport.evaluate((panel) => {
				panel.scrollTop = panel.scrollHeight;
			});
			return last.count();
		})
		.toBe(1);
	await expect(last).toHaveText("read");
	await last.click();
	await expect(pilot.getByText("stored-result-59", { exact: true })).toBeVisible();
	await window.evaluate(() => globalThis.dispatchEvent(new CustomEvent("pideck:reveal-timeline-entry", { detail: { entryId: "question" } })));
	await expect(pilot.getByText("Inspect the examples", { exact: true })).toBeInViewport();
	await execution.click();
	await expect(pilot.locator("[data-stored-timeline-row]")).toHaveCount(0);
});

test.describe("live history after compaction", () => {
	test.use({
		seedSessionFiles: async ({}, use) => {
			const timestamp = "2026-10-31T23:59:59.000Z";
			const earlier = { type: "message", id: "earlier", parentId: null, timestamp, message: { role: "user", content: "Earlier question" } };
			const summary = { type: "compaction", id: "compact", parentId: earlier.id, timestamp, summary: "Earlier work", firstKeptEntryId: earlier.id, tokensBefore: 500 };
			const question = { ...(entries[1] as object), parentId: summary.id };
			await use([{ projectPath: project.path, entries: [entries[0], earlier, summary, question, ...entries.slice(2)] }]);
		},
	});

	test("a settled tool body remains readable while the same file grows", async ({ window }) => {
		await window.getByRole("tab", { name: "项目", exact: true }).click();
		await window
			.getByRole("button", { name: new RegExp(project.name) })
			.first()
			.press("Enter");
		await window.locator(".conversation", { hasText: title }).first().click();
		const viewport = window.locator("[data-flat-timeline-viewport]");
		await expect(viewport).toHaveCount(1);
		const folder = join(project.path, ".pi", "sessions");
		const [file] = readdirSync(folder).filter((name) => name.endsWith(".jsonl"));
		const size = () => statSync(join(folder, file)).size;
		const initial = size();
		await window.locator('.composer .rich-input[contenteditable="true"]').first().click();
		await window.keyboard.type("TOOLMANY 240 WRITE_EACH_TOOL");
		await window.keyboard.press("Enter");
		const busy = window.getByRole("button", { name: "停止回答", exact: true });
		await expect(busy).toBeVisible();
		await expect.poll(size).toBeGreaterThan(initial);
		await window.evaluate(() => globalThis.dispatchEvent(new CustomEvent("pideck:reveal-timeline-entry", { detail: { entryId: "result-0" } })));
		const execution = viewport.locator("[data-stored-execution]").filter({ hasText: "60 次工具调用" });
		await expect(execution).toBeInViewport();
		await execution.click();
		await viewport.locator('[data-stored-timeline-row="group"] button').first().click();
		const tool = viewport.locator('[data-timeline-row-id="tool:result-0"] button');
		await expect(tool).toBeVisible();
		const before = size();
		await expect.poll(size).toBeGreaterThan(before);
		await tool.click();
		await expect(viewport.locator("pre").filter({ hasText: /\bstored-result-0\b/ })).toBeVisible();
		await expect(busy).toBeVisible();
		await expect(execution).toHaveCount(1);
	});
});

test.describe("shared chat column", () => {
	test.use({ seedSettings: { standbyRuntimeEnabled: false, chatContentWidthPct: 75 } });
	test("existing sessions respect saved width and retain the reading row across reflow", async ({ window, app }) => {
		test.setTimeout(180_000);
		await window.getByRole("tab", { name: "项目", exact: true }).click();
		await window
			.getByRole("button", { name: new RegExp(project.name) })
			.first()
			.press("Enter");
		await window.locator(".conversation", { hasText: jumpTitle }).first().click();
		const viewport = window.locator("[data-flat-timeline-viewport]:visible");
		await expect(viewport).toBeVisible();
		const check = async (pct: number) => {
			await expect
				.poll(() =>
					viewport.evaluate((panel, pct) => {
						const target = Math.min((panel.clientWidth * pct) / 100, panel.clientWidth - 48);
						const left = panel.getBoundingClientRect().left + (panel.clientWidth - target) / 2;
						const rows = Array.from(panel.querySelectorAll("[data-timeline-row-id]"));
						const box = document.querySelector(".composer-box");
						if (!box || !rows.length) return Number.POSITIVE_INFINITY;
						return Math.max(
							...[box, ...rows, ...(panel.closest("[data-stored-history-pilot]")?.querySelectorAll("[data-timeline-pages]") ?? [])].map((el) => {
								const r = el.getBoundingClientRect();
								return Math.max(Math.abs(r.x - left), Math.abs(r.width - target));
							}),
						);
					}, pct),
				)
				.toBeLessThan(1);
			await expect(viewport.locator('[role="log"] > [data-flat-timeline-rows]')).toBeVisible();
		};
		await check(75);
		await viewport.evaluate((p) => {
			p.scrollTop = Math.floor((p.scrollHeight - p.clientHeight) / 2);
		});
		await expect(viewport).not.toHaveAttribute("data-timeline-following", "true");
		const reading = () =>
			viewport.evaluate((p) => {
				const y = p.getBoundingClientRect().top;
				const row = Array.from(p.querySelectorAll<HTMLElement>("[data-timeline-row-id]")).find((r) => r.getBoundingClientRect().bottom > y + 1);
				if (!row) throw new Error("missing reading row");
				return { id: row.dataset.timelineRowId, offset: row.getBoundingClientRect().top - y };
			});
		const start = await reading();
		const win = await app.browserWindow(window);
		const baseScale = await window.evaluate(() => window.devicePixelRatio);
		for (const pct of [91, 60, 100, 75]) {
			await openSettings(window);
			const modal = window.locator(".settings-modal");
			await modal.getByText("外观设置", { exact: true }).first().click();
			const slider = modal.getByRole("slider", { name: "聊天内容宽度" });
			await slider.fill(String(pct));
			const compact = pct === 60 || pct === 75;
			const perArea = modal.locator("#settings-section-appearance-font-size-per-area").getByRole("switch");
			if (!(await perArea.isChecked())) await perArea.click();
			for (const [title, option] of [
				["界面字体", compact ? "无衬线" : "衬线体"],
				["会话正文字号", compact ? "紧凑" : "大"],
				["会话正文行距", compact ? "标准" : "舒展"],
			]) {
				const row = modal.locator('div[class*="min-h-[54px]"]').filter({ hasText: title });
				await row.getByRole("combobox").click();
				await window.getByRole("option", { name: option, exact: true }).click();
			}
			for (const id of ["code-block-wrap", "reduce-motion"]) {
				const toggle = modal.locator("#settings-section-appearance-" + id).getByRole("switch");
				if ((await toggle.isChecked()) === compact) await toggle.click();
			}
			await modal.getByRole("button", { name: "保存", exact: true }).click();
			await modal.getByRole("button", { name: "关闭", exact: true }).first().click();
			await expect(modal).toHaveCount(0);
			await check(pct);
			await expect.poll(reading).toMatchObject({ id: start.id });
			const root = window.locator("html");
			await expect(root).toHaveAttribute("data-font-base", compact ? "sans" : "serif");
			await expect(root).toHaveAttribute("data-chat-font-size", compact ? "compact" : "large");
			await expect(root).toHaveAttribute("data-chat-line-height", compact ? "default" : "relaxed");
			await expect(root).toHaveAttribute("data-code-block-wrap", compact ? "off" : "on");
			await expect(root).toHaveAttribute("data-motion", compact ? "on" : "reduced");
			console.log("LAYOUT_REFLOW", JSON.stringify({ pct, start, now: await reading() }));
			expect(Math.abs((await reading()).offset - start.offset)).toBeLessThan(1);
			for (const [width, zoom] of [
				[940, 0.9],
				[1530, 1.25],
				[1200, 1],
			]) {
				await win.evaluate(
					(w, { width, zoom }) => {
						w.setContentSize(width, 820);
						w.webContents.setZoomFactor(zoom);
					},
					{ width, zoom },
				);
				await expect.poll(() => window.evaluate(() => window.devicePixelRatio)).toBeCloseTo(baseScale * zoom, 2);
				await check(pct);
				await expect.poll(reading).toMatchObject({ id: start.id });
				console.log("LAYOUT_METRIC", JSON.stringify({ pct, width, zoom, start, now: await reading() }));
				expect(Math.abs((await reading()).offset - start.offset)).toBeLessThan(1);
			}
		}
	});
});
test("an off-window search hit opens its disk page without switching out of the review viewport", async ({ app, window }) => {
	const pilotUrl = new URL(window.url());
	pilotUrl.searchParams.set("storedHistoryPilot", "1");
	const handle = await app.browserWindow(window);
	await handle.evaluate((win, url) => win.loadURL(url), pilotUrl.href);
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	await window
		.getByRole("button", { name: new RegExp(project.name) })
		.first()
		.press("Enter");
	await window.locator(".conversation", { hasText: jumpTitle }).first().click();
	const pilot = window.locator("[data-stored-history-pilot]");
	await expect(pilot).toBeVisible();
	const hit = pilot.getByText("Search fixture entry 44", { exact: true });
	await expect(hit).toHaveCount(0);
	await window.evaluate(() => globalThis.dispatchEvent(new CustomEvent("pideck:reveal-timeline-entry", { detail: { entryId: "jump-44" } })));
	await expect(hit).toBeInViewport();
	const viewport = pilot.locator("[data-flat-timeline-viewport]");
	await expect(viewport).toHaveCount(1);
	const hitOffset = () => hit.evaluate((node) => node.getBoundingClientRect().top - (node.closest("[data-flat-timeline-viewport]")?.getBoundingClientRect().top ?? 0));
	const readingOffset = await hitOffset();
	await window.locator(".conversation", { hasText: title }).first().click();
	await expect(pilot.getByText("Inspect the examples", { exact: true })).toBeInViewport();
	await window.locator(".conversation", { hasText: jumpTitle }).first().click();
	await expect(hit).toBeInViewport();
	await expect.poll(async () => Math.abs((await hitOffset()) - readingOffset)).toBeLessThan(1);
	await window.evaluate(() => {
		const trace = globalThis as typeof globalThis & { __pideckHistoryPageTrace?: (point: { direction: string; phase: string }) => void; __olderPageApplied?: boolean };
		trace.__pideckHistoryPageTrace = (point) => {
			if (point.direction === "older" && point.phase === "applied") trace.__olderPageApplied = true;
		};
	});
	// Test the actual viewport boundary, not a CSS height outside the app layout.
	await viewport.hover({ position: { x: 35, y: 45 } });
	await viewport.evaluate((panel) => {
		panel.scrollTop = 0;
	});
	await window.mouse.wheel(0, -150);
	await expect.poll(() => window.evaluate(() => Boolean((globalThis as typeof globalThis & { __olderPageApplied?: boolean }).__olderPageApplied))).toBe(true);

	await window.evaluate(() => globalThis.dispatchEvent(new CustomEvent("pideck:reveal-timeline-entry", { detail: { entryId: "jump-100" } })));
	await expect(pilot.getByText("Search fixture entry 100", { exact: true })).toBeInViewport();
	await window.evaluate(() => {
		const state = globalThis as typeof globalThis & { __pideckHistoryPageTrace?: (point: { direction: string; phase: string }) => void; __olderPagePhases?: string[] };
		state.__olderPagePhases = [];
		state.__pideckHistoryPageTrace = ({ direction, phase }) => {
			if (direction === "older") state.__olderPagePhases?.push(phase);
		};
	});
	const olderPhases = () => window.evaluate(() => (globalThis as typeof globalThis & { __olderPagePhases?: string[] }).__olderPagePhases ?? []);
	await app.evaluate(({ ipcMain }) => {
		const channel = "sessions:catalog-read-message-page";
		const handlers = Reflect.get(ipcMain, "_invokeHandlers") as Map<string, (...args: unknown[]) => unknown>;
		const read = handlers.get(channel);
		if (!read) throw new Error("Disk history handler missing");
		const gate = Promise.withResolvers<void>();
		Reflect.set(globalThis, "__releasePilotOlderPage", gate.resolve);
		ipcMain.removeHandler(channel);
		ipcMain.handle(channel, async (...args) => {
			const options = args[4] as { beforeEntryId?: string; afterEntryId?: string } | undefined;
			if (options?.beforeEntryId && !options.afterEntryId) {
				ipcMain.removeHandler(channel);
				ipcMain.handle(channel, read);
				await gate.promise;
			}
			return read(...args);
		});
	});
	try {
		await viewport.hover({ position: { x: 35, y: 45 } });
		await viewport.evaluate((panel) => {
			panel.scrollTop = 0;
		});
		await window.mouse.wheel(0, -150);
		await expect.poll(olderPhases).toContain("requested");
		await viewport.evaluate((panel) => {
			panel.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 150 }));
		});
	} finally {
		await app.evaluate(() => {
			const release = Reflect.get(globalThis, "__releasePilotOlderPage") as (() => void) | undefined;
			release?.();
		});
	}
	await expect.poll(olderPhases).toContain("returned");
	expect(await olderPhases()).not.toContain("applied");
});

test("isolated Pi thinking preference follows the current group without changing the session", async ({ app, window }) => {
	test.setTimeout(150_000);
	const isolated = await app.evaluate(() => {
		const home = process.env.PIDECK_E2E_HOME_DIR;
		const separator = process.platform === "win32" ? "\\" : "/";
		return !!home && home.includes("pideck-mockpi-") && process.env.PI_CODING_AGENT_DIR === [home, ".pi", "agent"].join(separator);
	});
	expect(isolated).toBe(true);
	await window.evaluate(() => {
		localStorage.setItem("pideck-config-last-tab", "config:settings");
		localStorage.setItem("pideck-config-backend-pane", "pi");
	});
	await window.reload();
	await expect(window.locator("#boot-overlay")).toHaveCount(0);
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	await window
		.getByRole("button", { name: new RegExp(project.name) })
		.first()
		.press("Enter");
	await window.locator(".conversation", { hasText: title }).first().click();
	const pilot = window.locator("[data-stored-history-pilot]:visible");
	await expect(pilot).toBeVisible();
	await pilot.locator("[data-stored-execution]").click();
	const group = pilot.locator('[data-stored-timeline-row="group"]').getByRole("button");
	await group.click();
	const thought = pilot.locator("[data-stored-thinking]");
	await expect(thought).toHaveCount(1);
	const id = await pilot.getAttribute("data-session-id");
	expect(id).toBeTruthy();
	for (const hide of [true, false]) {
		await openSettings(window);
		const modal = window.locator(".settings-modal");
		await modal.getByRole("tab", { name: "配置管理", exact: true }).click();
		const tab = modal.locator(".config-settings-tab");
		await expect(tab).toBeVisible();
		const toggle = tab.locator('div[class*="min-h-[54px]"]').filter({ hasText: "隐藏思考过程" }).getByRole("switch");
		await expect(toggle).toHaveCount(1);
		expect(await toggle.isChecked()).toBe(!hide);
		await toggle.click();
		await modal.getByRole("button", { name: "保存", exact: true }).click();
		await modal.getByRole("button", { name: "关闭", exact: true }).first().click();
		await expect(modal).toHaveCount(0);
		await expect(pilot).toHaveAttribute("data-session-id", id!);
		const saved = await window.evaluate(async () => (await window.piDesktop.settings.get()).showThinking);
		expect(saved).toBe(!hide);
		await expect(thought).toHaveCount(hide ? 0 : 1);
		await expect(pilot.locator('[data-stored-timeline-row="header"]').first()).toBeVisible();
	}
});
