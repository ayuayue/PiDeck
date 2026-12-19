import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "./mock-pi-fixture";

/**
 * 带空格本地路径的内联链接渲染验证（真实 DOM，非单测）。
 *
 * 为什么必须有这一层：单测只能证明 remark 插件产出的 mdast 正确，
 * 证明不了「界面上真的渲染成可点击链接」。这里用真实会话文件 + 真实渲染管线，
 * 断言时间线里出现 <a> 且不再残留原始 `[label](path)` 语法。
 *
 * 覆盖两种失败原因（互相独立）：
 *  A. 括号成对 + 空格（`Program Files (x86)`）—— CommonMark 因空格放弃；
 *  B. 括号不成对（`My App (x86`）—— CommonMark 因括号不配对放弃。
 */
const spaceDir = mkdtempSync(join(tmpdir(), "pideck-spacepath-"));
const nested = join(spaceDir, "Program Files (x86)", "My App");
mkdirSync(nested, { recursive: true });
const readmePath = join(nested, "README.md");
writeFileSync(readmePath, "# README\n\nspace-path marker-ok\n");
const forward = readmePath.replace(/\\/g, "/");

// 不成对括号形态：把 `(x86)` 的右括号删掉
const unpaired = forward.replace("(x86)", "(x86");

const assistantText = ["产物清单（括号成对 + 空格）：", `[README.md](${forward}) — 结构化属性`, "不成对括号形态：", `[README.md](${unpaired}) — 说明文字`].join("\n\n");

// 不带空格的盘符路径：CommonMark 能正常解析、不走恢复路径，但裸 `C:/` 会被
// rehype-sanitize 当成未知协议 `c:` 剥掉 href（同症状、不同入口）。
const noSpaceDir = mkdtempSync(join(tmpdir(), "pideck-nospacepath-"));
const noSpaceFile = join(noSpaceDir, "README.md");
writeFileSync(noSpaceFile, "# README\n\nno-space-path marker-ok\n");
const noSpaceForward = noSpaceFile.replace(/\\/g, "/");
const assistantTextWithNoSpace = `${assistantText}\n\n盘符路径（不带空格）：\n\n[README.md](${noSpaceForward})\n\n[Example](https://example.org/)`;

test.use({
	seedProjects: [{ id: "p-space", name: "spacepath", path: spaceDir }],
	seedSessionFiles: [
		{
			projectPath: spaceDir,
			entries: [
				{
					type: "session",
					version: 3,
					id: "s1",
					parentId: null,
					name: "空格路径渲染验证",
					cwd: spaceDir,
					timestamp: new Date(Date.now() - 60_000).toISOString(),
				},
				{
					type: "message",
					id: "m1",
					parentId: "s1",
					timestamp: new Date(Date.now() - 59_000).toISOString(),
					message: { role: "user", content: [{ type: "text", text: `空格路径验证 @"${forward}"` }] },
				},
				{
					type: "message",
					id: "m2",
					parentId: "m1",
					timestamp: new Date(Date.now() - 58_000).toISOString(),
					message: { role: "assistant", content: [{ type: "text", text: assistantTextWithNoSpace }] },
				},
			],
		},
	],
});

test("带空格本地路径渲染成可点击链接，且不残留原始语法", async ({ window }) => {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 30_000 });
	await window.getByRole("tab", { name: "项目" }).click();
	const projectRow = window.getByRole("button", { name: "spacepath" }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	await window.getByRole("button", { name: "展开", exact: true }).first().click();
	await window.waitForTimeout(1200);

	const historyRow = window.locator(".conversation", { hasText: "空格路径渲染验证" }).first();
	await expect(historyRow).toBeVisible({ timeout: 20_000 });
	await historyRow.click();

	const timeline = window.locator(".message-timeline");
	await expect(timeline).toContainText("产物清单", { timeout: 20_000 });

	// A. 括号成对 + 空格 → 必须渲染成链接
	const paired = timeline.getByRole("link", { name: "README.md" }).first();
	await expect(paired).toBeVisible({ timeout: 15_000 });
	const href = await paired.getAttribute("href");
	expect(href ?? "").toContain("Program");

	// 不再残留原始 markdown 语法
	await expect(timeline).not.toContainText("[README.md](");

	// 必须被识别成「文件链接」：cursor-pointer + 等宽高亮（= MarkdownLink 生效，而不是无 href 的空 <a>）
	const cls = (await paired.getAttribute("class")) ?? "";
	expect(cls).toContain("cursor-pointer");
	expect(cls).toContain("font-mono");

	// 模拟虚拟行建立的 fixed 包含块。测原生事件坐标，而不是点击前可能已滚动的链接框。
	await timeline.evaluate((el) => {
		el.style.transform = "translateZ(0)";
	});
	const checkMenu = async (link: import("@playwright/test").Locator, item: string, flipped = false) => {
		await link.evaluate((el) =>
			el.addEventListener(
				"contextmenu",
				(ev) => {
					const { clientX, clientY } = ev as MouseEvent;
					el.setAttribute("data-click", JSON.stringify([clientX, clientY]));
				},
				{ once: true },
			),
		);
		if (flipped) {
			// 会话列并不延伸至窗口底边。单独向真实链接派发边缘坐标事件，验证 Radix 的碰撞避让。
			await link.evaluate((el) => el.dispatchEvent(new MouseEvent("contextmenu", { button: 2, bubbles: true, cancelable: true, clientX: innerWidth - 16, clientY: innerHeight - 16 })));
		} else await link.click({ button: "right" });
		const [x, y] = JSON.parse((await link.getAttribute("data-click"))!) as [number, number];
		const menu = window.getByRole("menu");
		await expect(menu).toHaveCount(1);
		await expect(menu).toContainText(item);
		if (flipped) {
			expect(x).toBeGreaterThan(await window.evaluate(() => innerWidth - 120));
			expect(y).toBeGreaterThan(await window.evaluate(() => innerHeight - 80));
			await expect(menu).toHaveAttribute("data-side", "top");
		}
		await expect
			.poll(
				() =>
					menu.evaluate(
						(el, [clientX, clientY]) => {
							const { left, right, top, bottom } = el.getBoundingClientRect();
							const dy = el.getAttribute("data-side") === "top" ? clientY - bottom : top - clientY;
							const dx = clientX + right - left < innerWidth - 16 ? Math.abs(left - clientX) : Math.max(left - clientX, clientX - right);
							return Math.max(Math.abs(dy - 4), dx, -left, -top, right - innerWidth, bottom - innerHeight);
						},
						[x, y],
					),
				{ timeout: 3000 },
			)
			.toBeLessThanOrEqual(3);
		await window.keyboard.press("Escape");
		await expect(menu).toHaveCount(0);
	};
	await checkMenu(timeline.locator(".input-chip--file").first(), "复制路径");
	await checkMenu(timeline.getByRole("link", { name: "Example" }), "浏览器");
	await checkMenu(timeline.getByRole("link", { name: "README.md" }).last(), "复制绝对路径");
	await checkMenu(paired, "在资源管理器打开");
	await checkMenu(timeline.getByRole("link", { name: "Example" }), "浏览器", true);
	await timeline.evaluate((el) => el.style.removeProperty("transform"));
	// 点击应打开文件并显示真实内容
	await paired.click();
	const stage = window.locator(".workbench-stage-split").first();
	await expect(stage).toBeVisible({ timeout: 15_000 });
	await expect(stage).toContainText("space-path marker-ok", { timeout: 10_000 });

	// 不带空格的盘符路径（解析能成功、不走恢复路径）同样必须是文件链接：
	// 裸 `C:/` 会被 rehype-sanitize 当成未知协议 `c:` 剥掉 href，渲染出没有 href 的死 <a>。
	const noSpaceLink = timeline.getByRole("link", { name: "README.md" }).last();
	const noSpaceHref = (await noSpaceLink.getAttribute("href")) ?? "";
	expect(noSpaceHref.startsWith("file://")).toBe(true);
	expect(((await noSpaceLink.getAttribute("class")) ?? "").includes("cursor-pointer")).toBe(true);
	await noSpaceLink.click();
	await expect(stage).toContainText("no-space-path marker-ok", { timeout: 10_000 });
});
