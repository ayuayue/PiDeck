import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";
import type { PiDesktopApi } from "../src/preload";

const project = makeSeedProject("Dense History");
const title = "Two turns across the history budget";
const entries: unknown[] = [{ type: "session", version: 3, id: "header", name: title, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
let parentId = "header";
function addMessage(id: string, message: object) {
	entries.push({ type: "message", id, parentId, timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, entries.length)).toISOString(), message });
	parentId = id;
}

// The disk tail is limited by turns, not by deferred tool-output bytes. Keep
// the two dense turns at the tail, but give backward and forward paging room.
for (let turn = 1; turn <= 34; turn += 1) {
	addMessage(`earlier-question-${turn}`, { role: "user", content: [{ type: "text", text: `Earlier question ${turn}` }] });
	addMessage(`earlier-answer-${turn}`, { role: "assistant", content: [{ type: "text", text: `Earlier answer ${turn}` }], stopReason: "stop" });
}
const toolOutput = "sample output ".repeat(11_250);
const denseAssistantText = "Context line.\n\n".repeat(2_500);
for (const turn of [1, 2]) {
	addMessage(`question-${turn}`, { role: "user", content: [{ type: "text", text: `dense question ${turn}` }] });
	for (let step = 1; step <= 108; step += 1) {
		const id = `${turn}-${step}`;
		const calls = (step <= 12 ? [1, 2] : [1]).map((part) => ({ type: "toolCall", id: `call-${id}-${part}`, name: "read", arguments: { path: `sample-${id}-${part}.txt` } }));
		addMessage(`assistant-${id}`, { role: "assistant", content: [{ type: "text", text: `section-${id}\n\n${denseAssistantText}` }, ...calls], stopReason: "toolUse" });
		for (const call of calls) addMessage(`result-${call.id}`, { role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text: toolOutput }], isError: false });
	}
	addMessage(`tail-${turn}`, { role: "assistant", content: [{ type: "text", text: `end-of-dense-turn-${turn}` }], stopReason: "stop" });
}

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { standbyRuntimeEnabled: false, expandLatestProcessGroup: false } });

test("a stored session with two dense tail turns pages forward without jumping to the latest turn", async ({ window }) => {
	test.setTimeout(120_000);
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
	const timeline = window.locator("[data-flat-timeline-viewport]");
	const newer = timeline.getByTestId("timeline-load-newer");
	const tail = "end-of-dense-turn-2";
	await expect(timeline).toContainText(tail, { timeout: 30_000 });
	await expect(newer).toHaveCount(0);
	// Use the source reply identity. The summary leaves the mounted range
	// when following a dense reply to its last step.
	const row = (kind: string) => timeline.locator(`[data-timeline-row-id='${JSON.stringify([kind, "assistant-2-1"])}']`);
	const execution = row("execution").getByRole("button", { name: /执行过程/ });
	const collapse = row("outcome").getByRole("button", { name: "收起", exact: true });
	await expect(execution).toHaveAttribute("aria-expanded", "false");
	const owner = await execution.getAttribute("data-timeline-turn-id");
	if (!owner) throw new Error("Missing dense reply identity");
	const expand = async () => {
		await execution.click();
		await expect(collapse).toBeVisible();
		await expect(row("outcome").locator("[data-timeline-selection-run]")).toHaveAttribute("data-timeline-selection-run", owner);
		await expect(timeline).toContainText("section-2-108");
		await expect(timeline).toContainText(tail);
	};
	await expand();
	await collapse.click();
	await expect(execution).toHaveAttribute("data-timeline-turn-id", owner);
	await expect(execution).toHaveAttribute("aria-expanded", "false");
	await expect(collapse).toHaveCount(0);
	await expand();
	const bounds = await timeline.boundingBox();
	if (!bounds) throw new Error("Timeline viewport is missing");
	await window.mouse.move(bounds.x + bounds.width * 0.28, bounds.y + bounds.height * 0.48);
	const disk = await timeline.evaluate(async (node) => {
		const sessionId = node.closest<HTMLElement>("[data-session-timeline]")?.dataset.sessionId;
		if (!sessionId) throw new Error("Expected the timeline’s session ID");
		const { piDesktop } = globalThis as typeof globalThis & { piDesktop: PiDesktopApi };
		const page = await piDesktop.sessions.readRecordMessagePage(sessionId, undefined, undefined, { deferPlainToolBodies: true });
		return { total: page.total, count: page.messages.length, nextBefore: page.nextBefore, hasAfter: Boolean(page.nextAfterEntryId) };
	});
	await test.info().attach("disk-tail-window", { body: JSON.stringify(disk), contentType: "application/json" });
	expect(disk.nextBefore, "the fixture must leave a real older disk page").toBeGreaterThan(0);
	expect(disk.hasAfter).toBe(false);
	const readTrace = await window.evaluateHandle(() => {
		const phases: string[] = [];
		(globalThis as typeof globalThis & { __pideckHistoryPageTrace?: (point: { direction: string; phase: string }) => void }).__pideckHistoryPageTrace = (point) => {
			phases.push(point.direction + ":" + point.phase);
		};
		return phases;
	});
	const olderApplied = () => readTrace.evaluate((phases) => phases.filter((phase) => phase === "older:applied").length);
	try {
		// Wait for committed pages, not an arbitrary timeout or the presence of virtual rows.
		// With three older pages a single forward page cannot already reach EOF.
		// A single wheel can commit multiple pages when most rows are folded.
		for (let before = await olderApplied(); before < 3; before = await olderApplied()) {
			// Expanded prose can be taller than one wheel event. Advance only
			// while the viewport has not yet reached the older boundary.
			await window.mouse.wheel(0, -100_000);
			await expect
				.poll(
					async () => {
						const applied = await olderApplied();
						if (applied === before && (await timeline.evaluate((node) => node.scrollTop > 1))) await window.mouse.wheel(0, -100_000);
						return applied;
					},
					{ timeout: 15_000 },
				)
				.toBeGreaterThan(before);
		}
		await expect(newer).toBeAttached();
		await expect(timeline).not.toContainText(tail);
		await expect(timeline.locator("[data-flat-timeline-rows]")).toHaveCount(1);
		const cursorFollowsMessages = await newer.evaluate((cursor) => {
			const rows = cursor.closest("[data-flat-timeline-viewport]")?.querySelector("[data-flat-timeline-rows]");
			return rows !== null && rows !== undefined && Boolean(rows.compareDocumentPosition(cursor) & Node.DOCUMENT_POSITION_FOLLOWING);
		});
		expect(cursorFollowsMessages).toBe(true);
		await newer.click();
		await expect.poll(() => readTrace.jsonValue(), { timeout: 20_000 }).toContain("newer:applied");
		await expect(newer).toBeEnabled();
		// A committed forward page must not jump to EOF.
		await expect(timeline).not.toContainText(tail);
	} finally {
		await test.info().attach("boundary-paging-phases", { body: JSON.stringify(await readTrace.jsonValue()), contentType: "application/json" });
		await readTrace.dispose();
	}
});
