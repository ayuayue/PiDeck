import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ElectronApplication, Page } from "@playwright/test";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * Markdown 文件预览响应式内容列回归（对齐 Google Antigravity 的宽屏阅读宽度行为）：
 * - 面板不超过 1200px 可用宽度时内容铺满（窄面板不留阅读栏空边）；
 * - 面板超过 1200px 后内容列收在 1200px 并水平居中；
 * - 上限只挂在内容列上，外层滚动容器仍铺满面板（滚动条贴面板右缘，不在中间）。
 *
 * 文档故意写长以出现纵向滚动条：如果 max-width 错挂在滚动容器上，宽屏下
 * 滚动容器宽度会被压到 1200px，首屏两侧的空白区也会脱离滚动容器。
 */
const project = makeSeedProject("MarkdownWidth");
const longMarkdown = Array.from({ length: 80 }, (_, index) => `## 章节 ${index + 1}\n\n这是第 ${index + 1} 段正文，用来验证 Markdown 预览在窄面板铺满、超宽面板居中限宽。`).join("\n\n");
writeFileSync(join(project.path, "long.md"), `# 响应式宽度验证\n\n${longMarkdown}\n`);

test.use({ seedProjects: [project] });

async function setWindowContentSize(app: ElectronApplication, width: number, height: number) {
	await app.evaluate(
		({ BrowserWindow }, size) => {
			const win = BrowserWindow.getAllWindows().find((candidate) => !candidate.webContents.getURL().includes("selection-tool"));
			win?.setContentSize(size.width, size.height);
		},
		{ width, height },
	);
}

/** 打开种子项目的 long.md，进入中间栏文件阅读面并占满中间栏（左右栏保留，靠超宽窗口把中间栏拉到限宽阈值以上）。 */
async function openMaximizedMarkdown(window: Page) {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	await projectRow.click();
	// 需要先进入会话视图，抽屉才会以常驻面板栏（rail）形态展开
	await projectRow.hover();
	await projectRow.getByRole("button", { name: "普通会话" }).first().click();
	await expect(window.locator(".composer .rich-input")).toBeVisible({ timeout: 20_000 });

	await window.locator(".header-drawer-toggle").first().click();
	const drawer = window.locator(".detail-drawer");
	await expect(drawer).toHaveAttribute("data-open", "true");
	// 未钉住任何面板时抽屉先落在工作区面板（launcher）；点「文件」卡片进入文件树
	const launcherFiles = window.getByTestId("drawer-launcher-files");
	if (await launcherFiles.isVisible().catch(() => false)) await launcherFiles.click();
	const filesRail = window.getByTestId("drawer-rail-files");
	if (await filesRail.count()) await expect(filesRail).toHaveAttribute("aria-selected", "true", { timeout: 3_000 });

	const fileRow = drawer.locator(".file-node-row", { hasText: "long.md" }).first();
	await expect(fileRow).toBeVisible({ timeout: 15_000 });
	await fileRow.click();
	await expect(window.locator(".workbench-stage-split").first()).toBeVisible({ timeout: 15_000 });

	await window.getByRole("button", { name: "占满中间栏" }).click();
	await expect(window.getByRole("button", { name: "恢复分屏" })).toBeVisible();
	const preview = window.locator(".markdown-preview-chrome").first();
	await expect(preview).toBeVisible({ timeout: 15_000 });
	await expect(preview.locator(".markdown-preview-column")).toBeVisible();
	return preview;
}

async function measurePreview(preview: ReturnType<Page["locator"]>) {
	const previewBox = await preview.boundingBox();
	const column = preview.locator(".markdown-preview-column");
	const columnBox = await column.boundingBox();
	const metrics = await preview.evaluate((element) => {
		const node = element as HTMLElement;
		const rect = node.getBoundingClientRect();
		const parent = node.parentElement;
		return {
			clientWidth: node.clientWidth,
			paddingLeft: Number.parseFloat(getComputedStyle(node).paddingLeft),
			paddingRight: Number.parseFloat(getComputedStyle(node).paddingRight),
			parentWidth: parent?.getBoundingClientRect().width ?? 0,
			rectWidth: rect.width,
		};
	});
	if (!previewBox || !columnBox) throw new Error("markdown preview is not laid out");
	const leftGap = columnBox.x - previewBox.x;
	const rightGap = previewBox.x + metrics.clientWidth - (columnBox.x + columnBox.width);
	return { ...metrics, columnWidth: columnBox.width, leftGap, rightGap };
}

test("markdown 预览：窄面板铺满，超宽面板内容列限宽居中，滚动容器保持全宽", async ({ app, window }) => {
	test.setTimeout(90_000);
	const preview = await openMaximizedMarkdown(window);

	// ── 超宽窗口（2000px 窗口减去两侧栏后中间栏 >1200px）：内容列收在 1200px 并居中，滚动容器仍等于面板宽 ──
	await setWindowContentSize(app, 2000, 950);
	await expect.poll(async () => (await preview.boundingBox())?.width ?? 0, { timeout: 5_000 }).toBeGreaterThan(1300);
	const wide = await measurePreview(preview);
	expect(wide.rectWidth).toBeGreaterThan(1300);
	expect(wide.parentWidth).toBeGreaterThan(1300);
	expect(wide.columnWidth).toBeCloseTo(1200, 0);
	expect(wide.leftGap).toBeGreaterThan(24);
	expect(Math.abs(wide.leftGap - wide.rightGap)).toBeLessThanOrEqual(1.5);
	// 外层滚动容器满宽：滚动条贴着面板右缘，不跟着 1200px 内容列缩进
	expect(Math.abs(wide.rectWidth - wide.parentWidth)).toBeLessThanOrEqual(1);

	// ── 窄窗口（中间栏可用宽度不足 1200px）：内容列铺满滚动容器内容区（只留 px-6 呼吸边）──
	await setWindowContentSize(app, 1400, 850);
	await expect.poll(async () => (await preview.boundingBox())?.width ?? 0, { timeout: 5_000 }).toBeLessThan(1100);
	const narrow = await measurePreview(preview);
	expect(narrow.columnWidth).toBeCloseTo(narrow.clientWidth - narrow.paddingLeft - narrow.paddingRight, 0);
	expect(narrow.leftGap).toBeCloseTo(narrow.paddingLeft, 0);
	expect(narrow.rightGap).toBeCloseTo(narrow.paddingRight, 0);
});
