import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

const project = makeSeedProject("section-recycle");
const title = "长回答正文回收";
const text = Array.from({ length: 36 }, (_, i) => "## Section " + i + "\n\n" + "连续阅读正文，保持段落位置。".repeat(30) + " $a+b=c$\n\n").join("");
const timestamp = new Date().toISOString();
test.use({
	seedProjects: [project],
	seedSessionFiles: [
		{
			projectPath: project.path,
			entries: [
				{ type: "session", version: 3, id: "sections", name: title, parentId: null, cwd: project.path, timestamp },
				{ type: "message", id: "question", parentId: "sections", timestamp, message: { role: "user", content: [{ type: "text", text: title }] } },
				{ type: "message", id: "answer", parentId: "question", timestamp, message: { role: "assistant", content: [{ type: "text", text }] } },
			],
		},
	],
});

test("长回答按距离卸载公式，反向滚动恢复同一段落", async ({ window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const expand = window.getByRole("button", { name: "展开全部项目", exact: true });
	if (await expand.isVisible()) await expand.click();
	await window
		.getByRole("button", { name: new RegExp(title) })
		.first()
		.click();
	const timeline = window.locator(".message-timeline");
	const sections = timeline.locator(".answer-section");
	await expect(sections).toHaveCount(36, { timeout: 20_000 });
	const last = sections.last();
	await expect(last.locator(".katex")).toBeVisible();
	const height = await last.evaluate((el) => el.getBoundingClientRect().height);
	await timeline.hover();
	await window.mouse.wheel(0, -16000);
	await expect(sections.first().locator(".katex")).toBeVisible();
	await expect(last.locator(".katex")).toHaveCount(0);
	expect(await last.evaluate((el) => el.getBoundingClientRect().height)).toBeCloseTo(height, 0);
	await window.mouse.wheel(0, 16000);
	await expect(last.locator(".katex")).toBeVisible();
	await expect(last.locator("h2")).toHaveText("Section 35");
	await expect(sections.first().locator(".katex")).toHaveCount(0);
});

// A section must have its final layout even if its proximity observers have not fired.
test("历史正文首次提交即为 Markdown，不等滚动才替换占位正文", async ({ window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const expand = window.getByRole("button", { name: "展开全部项目", exact: true });
	if (await expand.isVisible()) await expand.click();
	await window.evaluate(() => {
		const NativeObserver = window.IntersectionObserver;
		window.IntersectionObserver = class extends NativeObserver {
			private readonly isAnswerObserver: boolean;
			constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
				super(callback, options);
				this.isAnswerObserver = options?.root instanceof Element && options.root.matches(".message-timeline") && /^(600|1600|3200)px 0px$/.test(options.rootMargin ?? "");
			}
			override observe(target: Element) {
				if (!this.isAnswerObserver) super.observe(target);
			}
		};
	});
	await window
		.getByRole("button", { name: new RegExp(title) })
		.first()
		.click();
	const section = window.locator(".message-timeline .answer-section").last();
	await expect(section.locator("h2")).toHaveText("Section 35");
	await expect(section).not.toHaveAttribute("data-answer-pending", "");
});
