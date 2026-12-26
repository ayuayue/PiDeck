import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("Split process");
const title = "Overlapping slices of the same process";
const entries: unknown[] = [{ type: "session", version: 3, id: "header", name: title, cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
let parentId = "header";
function addMessage(id: string, message: object) {
	entries.push({ type: "message", id, parentId, timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, entries.length)).toISOString(), message });
	parentId = id;
}
for (let i = 0; i < 12; i++) {
	addMessage(`u-${i}`, { role: "user", content: [{ type: "text", text: `intro ${i}` }] });
	addMessage(`a-${i}`, { role: "assistant", content: [{ type: "text", text: `answer ${i}` }], stopReason: "stop" });
}
// 单轮超过 512 条消息，下一问打断工具调用，没有最后的正文。
addMessage("question", { role: "user", content: [{ type: "text", text: "dense question" }] });
for (let step = 1; step <= 535; step++) {
	const call = { type: "toolCall", id: "call-" + step, name: "read", arguments: { path: "sample-" + step + ".txt" } };
	addMessage("assistant-" + step, { role: "assistant", content: [{ type: "text", text: "section-" + step }, call], stopReason: "toolUse" });
	addMessage("result-" + step, { role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text: "sample output" }], isError: false });
}
addMessage("latest", { role: "user", content: [{ type: "text", text: "latest question" }] });
addMessage("tail", { role: "assistant", content: [{ type: "text", text: "end-of-dense-turn-2" }], stopReason: "stop" });

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { standbyRuntimeEnabled: false, expandLatestProcessGroup: false } });

test("scrolling across a partial run keeps its disclosure without opening another run", async ({ window }) => {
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
	const timeline = window.locator(".message-timeline");
	const newer = window.locator("[data-timeline-pages]").getByRole("button", { name: "读取更新的对话" });
	const tail = "end-of-dense-turn-2";
	await expect(timeline).toContainText(tail, { timeout: 30_000 });
	await expect(newer).toHaveCount(0);
	await timeline
		.getByRole("button", { name: /执行过程/ })
		.last()
		.click();
	await expect(timeline.locator("[data-stored-execution]").last()).toHaveAttribute("aria-expanded", "true");
	await expect(timeline.locator("[data-stored-execution]").last()).toContainText("535 次工具调用");
	const bounds = await timeline.boundingBox();
	if (!bounds) throw new Error("Timeline viewport is missing");
	await window.mouse.move(bounds.x + 8, bounds.y + bounds.height / 2);

	const open = timeline.locator('[data-stored-execution][aria-expanded="true"]');
	await window.mouse.wheel(0, -100_000);
	await expect(newer).toBeAttached({ timeout: 20000 });
	await expect(timeline).not.toContainText(tail);
	await expect(open).toHaveCount(1);
	await expect(open).toContainText("535 次工具调用");
	await expect(timeline).toContainText("section-");
	await window.mouse.wheel(0, 100_000);
	await expect(timeline).toContainText(tail, { timeout: 20_000 });
	// The header is virtualized at the other end of the process. Verify the
	// last expanded step here, then return to the very same disclosure.
	await expect(timeline.getByText("section-535", { exact: true })).toBeInViewport();
	await expect(newer).toHaveCount(0);
	await window.mouse.wheel(0, 260 - (await timeline.evaluate((node) => node.scrollTop)));
	await expect(open).toHaveCount(1);
	await expect(open).toContainText("535 次工具调用");
	await timeline
		.getByRole("button", { name: /执行过程/ })
		.last()
		.click();
	await expect(open).toHaveCount(0);
	await window.mouse.move(bounds.x + 8, bounds.y + bounds.height / 2);
	await window.mouse.wheel(0, -100000);
	await expect(newer).toBeAttached({ timeout: 20000 });
	await expect(open).toHaveCount(0);
	await window.mouse.wheel(0, 100000);
	await expect(timeline).toContainText(tail, { timeout: 20000 });
	await expect(open).toHaveCount(0);
});
