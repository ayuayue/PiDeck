import { closeSync, openSync, readdirSync, statSync, writeSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("Flat runtime history");
const title = "Flat scale history";
const turns = Number(process.env.PIDECK_SCALE_TURNS ?? 300);
const calls = Number(process.env.PIDECK_SCALE_CALLS ?? 1000);
const gigabytes = Number(process.env.PIDECK_SCALE_GB ?? 0);
const entries: object[] = [{ type: "session", version: 3, id: "head", name: title, cwd: project.path, timestamp: "2026-01-01T00:00:00.000Z" }];
let parentId = "head";
function add(id: string, message: object) {
	entries.push({ id, type: "message", parentId, timestamp: new Date(1767225600000 + entries.length * 100).toISOString(), message });
	parentId = id;
}
const dense = turns - 3;
const writeSeed = (path: string) => {
	const fd = openSync(path, "w");
	try {
		const payload = "x".repeat(Math.floor((gigabytes * 1e9) / (turns - 271)));
		let parent = "head";
		writeSync(fd, JSON.stringify(entries[0]) + "\n");
		const write = (id: string, message: object) => {
			writeSync(fd, JSON.stringify({ type: "message", id, parentId: parent, timestamp: "2026-01-01T01:00:00.000Z", message }) + "\n");
			parent = id;
		};
		for (let i = 0; i < turns; i++) {
			write("q" + i, { role: "user", content: [{ type: "text", text: "Scale question " + i }] });
			if (i === dense) {
				for (let j = 0; j < calls; j++) {
					const id = "c" + j;
					write("a" + j, { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id, name: "read", arguments: { path: "sample-" + j } }] });
					write("r" + j, { role: "toolResult", toolCallId: id, toolName: "read", isError: false, content: [{ type: "text", text: "Result " + j }] });
				}
			}
			write("f" + i, { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Scale answer " + i + (i < turns - 180 && Math.abs(i - Math.floor(turns / 2)) > 45 ? payload : "") }] });
		}
	} finally {
		closeSync(fd);
	}
};
for (let i = 0; !gigabytes && i < turns; i++) {
	add("q" + i, { role: "user", content: [{ type: "text", text: "Scale question " + i }] });
	if (i === dense) {
		for (let j = 0; j < calls; j++) {
			const id = "c" + j;
			add("a" + j, { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id, name: "read", arguments: { path: "sample-" + j } }] });
			add("r" + j, { role: "toolResult", toolCallId: id, toolName: "read", isError: false, content: [{ type: "text", text: "Result " + j }] });
		}
	}
	add("f" + i, { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "Scale answer " + i }] });
}
// The fixture writes real bytes before the test body starts. Include setup in the large-file budget.
if (gigabytes) test.describe.configure({ timeout: 540_000 });
test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries, writeSeed: gigabytes ? writeSeed : undefined }], seedSettings: { standbyRuntimeEnabled: false }, trace: "off", video: "off" });

for (const active of [false, true]) {
	test((active ? "active writer" : "settled") + " keeps reading when scrolling over a large process", async ({ app, window }) => {
		test.setTimeout(gigabytes ? 540_000 : 240_000);
		await window.getByRole("tab", { name: "项目", exact: true }).click();
		await window
			.getByRole("button", { name: new RegExp(project.name) })
			.first()
			.press("Enter");
		await window
			.locator(".conversation", { hasText: title })
			.first()
			.click({ timeout: gigabytes ? 200_000 : 30_000 });
		const viewport = window.locator("[data-flat-timeline-viewport]");
		const owner = window.locator("[data-stored-history-pilot]");
		await expect(viewport).toHaveCount(1, { timeout: gigabytes ? 270_000 : 60_000 });
		const folder = join(project.path, ".pi", "sessions");
		const file = join(folder, readdirSync(folder).find((f) => f.endsWith(".jsonl"))!);
		const inputBytes = statSync(file).size;
		if (gigabytes) expect(inputBytes).toBeGreaterThanOrEqual(gigabytes * 1e9);
		const identity = await viewport.elementHandle();
		const jump = (entryId: string) => window.evaluate((id) => globalThis.dispatchEvent(new CustomEvent("pideck:reveal-timeline-entry", { detail: { entryId: id } })), entryId);
		const busy = window.getByRole("button", { name: "停止回答", exact: true });
		if (active) {
			await window.locator('.composer .rich-input[contenteditable="true"]').first().click();
			await window.keyboard.type("TOOLMANY 240 WRITE_EACH_TOOL");
			await window.keyboard.press("Enter");
			await expect(busy).toBeVisible({ timeout: 30_000 });
			await expect.poll(() => statSync(file).size).toBeGreaterThan(inputBytes);
		}
		await expect(viewport).toHaveCount(1);
		await jump("q" + dense);
		await expect(viewport.getByText("Scale question " + dense, { exact: true })).toBeInViewport({ timeout: 25_000 });
		const execution = viewport
			.locator("[data-stored-execution]")
			.filter({ hasText: calls + " 次工具调用" })
			.first();
		await expect(execution).toBeVisible();
		const begin = statSync(file).size;
		const expectedTitle = await execution.textContent();
		await execution.click();
		const group = viewport.locator('[data-stored-timeline-row="group"] button').first();
		await expect(group).toBeVisible();
		await group.click();
		const headers = viewport.locator('[data-stored-timeline-row="header"] button');
		// 已加载的条目显示语义动词，工具原名和参数放在提示里。磁盘索引只提供工具名。
		const firstHeader = headers.first();
		await expect(firstHeader).toHaveAccessibleName(/^(?:read|读取 sample-0)$/);
		if (await firstHeader.evaluate((button) => button.hasAttribute("data-runtime-tool"))) {
			await expect(firstHeader).toHaveAttribute("title", "read\nsample-0");
			await expect(firstHeader.locator("[data-row-text] > span").first()).toHaveText("读取");
		} else await expect(firstHeader).toHaveText("read");
		const firstId = await headers.first().evaluate((button) => button.closest<HTMLElement>("[data-timeline-row-id]")?.dataset.timelineRowId);
		expect(firstId).toBe("tool:r0");
		const originalTool = await viewport.locator('[data-timeline-row-id="tool:r0"]').elementHandle();
		await viewport.hover({ position: { x: 48, y: 160 } });
		await window.mouse.wheel(0, 670);
		const sample = () =>
			viewport.evaluate((node) => {
				const view = node.getBoundingClientRect();
				const rows = [...node.querySelectorAll<HTMLElement>("[data-timeline-row-id]")];
				const ids = rows.map((row) => row.dataset.timelineRowId);
				const indexes = rows.map((row) => Number(row.dataset.timelineRowIndex));
				const visible = rows.filter((row) => {
					const rect = row.getBoundingClientRect();
					return rect.bottom > view.top && rect.top < view.bottom;
				});
				const anchor = visible.find((row) => row.getBoundingClientRect().top >= view.top + 40) ?? visible[0];
				let gap = 0;
				let edge = view.top;
				for (const row of visible) {
					const rect = row.getBoundingClientRect();
					gap = Math.max(gap, rect.top - edge);
					edge = Math.max(edge, rect.bottom);
				}
				const toolNumbers = ids.filter((id) => /^tool:r[0-9]+$/.test(id ?? "")).map((id) => Number(id!.slice(6)));
				return { toolNumbers, id: anchor?.dataset.timelineRowId, offset: anchor?.getBoundingClientRect().top - view.top, top: node.scrollTop, mounted: rows.length, duplicate: new Set(ids).size !== ids.length, badOrder: indexes.some((v, i) => i > 0 && v !== indexes[i - 1] + 1), gap: Math.max(gap, view.bottom - edge) };
			});
		const frame = () => viewport.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
		await frame();
		let peakWorkingSetKB = 0;
		let maxMounted = 0;
		let maxResidual = 0;
		const latencies: number[] = [];
		for (let i = 0; i < 32; i++) {
			const before = await sample();
			const delta = [8, -8, 3, -3, 13, -13, 7, -7][i % 8];
			const start = performance.now();
			await window.mouse.wheel(0, delta);
			await frame();
			const after = await sample();
			latencies.push(performance.now() - start);
			expect(after.id).toBeTruthy();
			expect(after.duplicate || after.badOrder).toBe(false);
			expect(after.gap, JSON.stringify(after)).toBeLessThan(2);
			maxMounted = Math.max(maxMounted, after.mounted);
			const offset = await viewport.evaluate((node, id) => node.querySelector<HTMLElement>('[data-timeline-row-id="' + CSS.escape(id!) + '"]')?.getBoundingClientRect().top, before.id);
			expect(offset).toBeDefined();
			const top = await viewport.evaluate((node) => node.getBoundingClientRect().top);
			maxResidual = Math.max(maxResidual, Math.abs(offset! - top - before.offset + delta));
			if (i % 4 === 0) peakWorkingSetKB = Math.max(peakWorkingSetKB, await app.evaluate(({ app }) => app.getAppMetrics().reduce((sum, p) => sum + p.memory.workingSetSize, 0)));
		}
		// Cross a tools cursor by wheel and force the initial rows out of the DOM.
		const origin = (await sample()).id;
		let highestTool = -1;
		for (let i = 0; i < 12; i++) {
			await window.mouse.wheel(0, 380);
			await frame();
			const after = await sample();
			expect(after.duplicate || after.badOrder).toBe(false);
			expect(after.id).toBeTruthy();
			expect(after.gap, JSON.stringify(after)).toBeLessThan(2);
			const numbers = after.toolNumbers;
			for (let j = 1; j < numbers.length; j++) expect(numbers[j]).toBe(numbers[j - 1] + 1);
			highestTool = Math.max(highestTool, ...numbers);
			if (i % 4 === 0) peakWorkingSetKB = Math.max(peakWorkingSetKB, await app.evaluate(({ app }) => app.getAppMetrics().reduce((sum, p) => sum + p.memory.workingSetSize, 0)));
			maxMounted = Math.max(maxMounted, after.mounted);
		}
		await expect.poll(() => sample().then((x) => x.id)).not.toBe(origin);
		expect(highestTool).toBeGreaterThanOrEqual(48);
		expect(await originalTool?.evaluate((node) => node.isConnected)).toBe(false);
		const end = statSync(file).size;
		console.log("SCALE_METRICS", JSON.stringify({ turns, calls, active, inputBytes, appendedBytes: end - begin, maxMounted, highestTool, peakWorkingSetKB, maxResidual, p95WheelTwoFramesMs: latencies.sort((a, b) => a - b)[Math.ceil(latencies.length * 0.95) - 1] }));
		expect(maxResidual).toBeLessThan(1);
		expect(maxMounted).toBeLessThan(150);
		if (active) {
			expect(end).toBeGreaterThan(begin);
			await expect(busy).toBeVisible();
		}
		await jump("q" + dense);
		await expect(execution).toHaveAttribute("aria-expanded", "true");
		expect(await execution.textContent()).toBe(expectedTitle);
		await execution.click();
		await expect(headers).toHaveCount(0);
		await expect(execution).toHaveAttribute("aria-expanded", "false");
		await expect(execution).toBeInViewport();
		await expect(execution).toHaveText(expectedTitle!);
		await execution.click();
		await expect(group).toBeVisible();
		if ((await group.getAttribute("aria-expanded")) === "false") await group.click();
		await expect(viewport.locator('[data-timeline-row-id="tool:r0"]')).toHaveCount(1);
		await expect(execution).toHaveText(expectedTitle!);
		await execution.click();
		await expect(headers).toHaveCount(0);
		await jump("q" + Math.floor(turns / 2));
		await expect(viewport.getByText("Scale question " + Math.floor(turns / 2), { exact: true })).toBeInViewport({ timeout: 30_000 });
		expect(await identity?.evaluate((node) => node.isConnected)).toBe(true);
		await expect(owner).toHaveCount(1);
		if (active) {
			await expect(busy).toBeVisible();
			await expect.poll(() => statSync(file).size).toBeGreaterThan(end);
		}
	});
}
