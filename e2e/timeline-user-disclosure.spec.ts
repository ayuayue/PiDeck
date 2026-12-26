import { expect, test } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("User Disclosure");
const title = "Long user message reading";
const entries: object[] = [{ type: "session", id: "head", version: 3, cwd: project.path, name: title }];
let parentId = "head";
function message(id: string, role: "user" | "assistant", text: string) {
	entries.push({ type: "message", id, parentId, timestamp: new Date(1760000000000 + entries.length * 1000).toISOString(), message: { role, content: [{ type: "text", text }], ...(role === "assistant" ? { stopReason: "stop" } : {}) } });
	parentId = id;
}
const literalPaths = "runs\\<运行号> 和 runs\\&lt;运行号&gt;。读取 custom-asset.md";
for (let i = 0; i < 18; i++) {
	message("u" + i, "user", "Question " + i + "\n" + literalPaths + "\n" + "Text that must stay folded while reading.\n".repeat(16) + "End of question " + i);
	message("a" + i, "assistant", "Answer " + i + "\n\n" + "A short paragraph for wheel testing.\n\n".repeat(8));
}
test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { standbyRuntimeEnabled: false } });

test("wheel browsing preserves a long user message's disclosure and explicit toggle", async ({ window }) => {
	test.setTimeout(120_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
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
	const newer = timeline.getByTestId("timeline-load-newer");
	const row = (i: number) => timeline.locator("article.user-turn").filter({ hasText: new RegExp("^Question " + i + "(?:\\s|$)") });
	const toggle = row(17).locator(".user-turn-bubble button[aria-expanded]");
	await expect(toggle).toHaveAttribute("aria-expanded", "false", { timeout: 30_000 });
	await expect.poll(() => timeline.evaluate((e) => e.scrollHeight - e.clientHeight - e.scrollTop)).toBeLessThan(3);
	const box = (await timeline.boundingBox())!;
	const pointAtTimeline = () => window.mouse.move(box.x + box.width * 0.27, box.y + box.height * 0.48);
	await pointAtTimeline();
	for (let i = 0; i < 4; i++) await window.mouse.wheel(0, -32);
	await expect(toggle).toHaveAttribute("aria-expanded", "false");
	await expect(newer).toHaveCount(0);
	const body = row(17).locator(".user-turn-text");
	await expect(body).toContainText(literalPaths);
	await expect(body.locator(".input-chip--session")).toHaveCount(0);
	const height = () => body.evaluate((e) => e.getBoundingClientRect().height);
	const folded = await height();
	await toggle.click();
	await expect(toggle).toHaveAttribute("aria-expanded", "true");
	await expect.poll(height).toBeGreaterThan(folded * 1.5);
	await expect(body).toContainText(literalPaths);
	await expect(body.locator(".input-chip--session")).toHaveCount(0);
	await toggle.click();
	await expect(toggle).toHaveAttribute("aria-expanded", "false");
	await expect.poll(height).toBe(folded);
	await pointAtTimeline();
	const atEdge = (top: boolean) => timeline.evaluate((e, top) => (top ? e.scrollTop <= 2 : e.scrollHeight - e.clientHeight - e.scrollTop <= 2), top);
	for (const dir of [-1, 1]) {
		const target = row(dir < 0 ? 0 : 17);
		let reached = false;
		for (let i = 0; i < 160; i++) {
			await window.mouse.wheel(0, dir * 420);
			await window.waitForTimeout(100);
			if ((await target.count()) && (await atEdge(dir < 0)) && (dir < 0 || (await newer.count()) === 0)) {
				reached = true;
				break;
			}
		}
		expect(reached).toBe(true);
		await expect(target.locator(".user-turn-bubble button[aria-expanded]")).toHaveAttribute("aria-expanded", "false");
	}

	// At the live tail, a short wheel input must not snap across the remaining distance.
	const tailGap = () => timeline.evaluate((node) => Math.round(node.scrollHeight - node.clientHeight - node.scrollTop));
	await pointAtTimeline();
	await timeline.evaluate((node) => {
		node.addEventListener("scrollend", () => {
			const count = Number(node.getAttribute("data-test-native-scroll-ends") ?? "0");
			node.setAttribute("data-test-native-scroll-ends", String(count + 1));
		});
	});
	const scrollAndSettle = async (delta: number) => {
		const previous = Number((await timeline.getAttribute("data-test-native-scroll-ends")) ?? "0");
		await window.mouse.wheel(0, delta);
		await expect.poll(async () => Number((await timeline.getAttribute("data-test-native-scroll-ends")) ?? "0")).toBeGreaterThan(previous);
	};
	await scrollAndSettle(-35);
	const gapBefore = await tailGap();
	expect(gapBefore).toBeGreaterThanOrEqual(33);
	expect(gapBefore).toBeLessThanOrEqual(37);
	await scrollAndSettle(24);
	const gapAfter = await tailGap();
	expect(gapAfter).toBeGreaterThanOrEqual(gapBefore - 26);
	expect(gapAfter).toBeLessThanOrEqual(gapBefore - 22);
	await scrollAndSettle(24);
	await expect.poll(tailGap).toBeLessThanOrEqual(2);
});
