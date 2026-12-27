import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { test, expect } from "./fixtures";
import { makeSeedProject, openSettings } from "./open-session";
import type { Page } from "@playwright/test";

const seedProject = makeSeedProject("FileIconThemeE2E");
mkdirSync(join(seedProject.path, "src"), { recursive: true });
writeFileSync(join(seedProject.path, "package.json"), '{"name":"icon-theme-e2e"}\n');
writeFileSync(join(seedProject.path, "index.ts"), "export const a = 1;\n");
writeFileSync(join(seedProject.path, "README.md"), "# icons\n");
writeFileSync(join(seedProject.path, "src", "main.ts"), "export const b = 2;\n");

test.use({ seedProjects: [seedProject] });

/** 最小 ZIP 构造（用于合成第三方 .vsix 图标主题包，不依赖生产 ZIP 读取器）。 */
function buildZipArchive(files: Array<{ name: string; content: string | Buffer }>): Buffer {
	const chunks: Buffer[] = [];
	const centrals: Buffer[] = [];
	let offset = 0;
	for (const f of files) {
		const nameBuf = Buffer.from(f.name, "utf8");
		const raw = Buffer.isBuffer(f.content) ? f.content : Buffer.from(f.content, "utf8");
		const comp = deflateRawSync(raw);
		const lh = Buffer.alloc(30);
		lh.writeUInt32LE(0x04034b50, 0);
		lh.writeUInt16LE(20, 4);
		lh.writeUInt16LE(0x800, 6);
		lh.writeUInt16LE(8, 8);
		lh.writeUInt32LE(comp.length, 18);
		lh.writeUInt32LE(raw.length, 22);
		lh.writeUInt16LE(nameBuf.length, 26);
		chunks.push(lh, nameBuf, comp);

		const ch = Buffer.alloc(46);
		ch.writeUInt32LE(0x02014b50, 0);
		ch.writeUInt16LE(20, 4);
		ch.writeUInt16LE(20, 6);
		ch.writeUInt16LE(0x800, 8);
		ch.writeUInt16LE(8, 10);
		ch.writeUInt32LE(comp.length, 20);
		ch.writeUInt32LE(raw.length, 24);
		ch.writeUInt16LE(nameBuf.length, 28);
		ch.writeUInt32LE(offset, 42);
		centrals.push(Buffer.concat([ch, nameBuf]));
		offset += 30 + nameBuf.length + comp.length;
	}
	const cd = Buffer.concat(centrals);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(files.length, 8);
	eocd.writeUInt16LE(files.length, 10);
	eocd.writeUInt32LE(cd.length, 12);
	eocd.writeUInt32LE(offset, 16);
	return Buffer.concat([...chunks, cd, eocd]);
}

async function ensureFileDrawerOpen(window: Page): Promise<void> {
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
	const projectsTab = window.getByRole("tab", { name: "项目", exact: true });
	if (await projectsTab.isVisible().catch(() => false)) await projectsTab.click();
	const projectRow = window.locator(".conversation", { hasText: seedProject.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	await projectRow.click();

	const drawer = window.locator(".detail-drawer");
	if ((await drawer.count()) === 0 || (await drawer.getAttribute("data-open")) !== "true") {
		await window.locator(".header-drawer-toggle").first().click();
		await expect(drawer).toHaveAttribute("data-open", "true", { timeout: 10_000 });
	}
	const launcherFiles = window.getByTestId("drawer-launcher-files");
	if (await launcherFiles.isVisible().catch(() => false)) await launcherFiles.click();
	const railFiles = window.getByTestId("drawer-rail-files");
	if (await railFiles.isVisible().catch(() => false)) await railFiles.click();
	await expect(window.locator(".files-panel .file-node-row").first()).toBeVisible({ timeout: 20_000 });
	await expect(window.locator(".files-panel .file-type-icon img").first()).toBeVisible({ timeout: 10_000 });
}

async function allTreeIconsLoaded(window: Page): Promise<boolean> {
	return window.evaluate(() => {
		const imgs = Array.from(document.querySelectorAll<HTMLImageElement>(".files-panel .file-type-icon img"));
		return imgs.length > 0 && imgs.every((i) => i.complete && i.naturalWidth > 0);
	});
}

async function iconSources(window: Page): Promise<string[]> {
	return window.evaluate(() => Array.from(document.querySelectorAll<HTMLImageElement>(".files-panel .file-type-icon img")).map((i) => i.src));
}

type SettingsPage = Awaited<ReturnType<typeof openSettings>>;

async function openAppearanceFileIconsSection(settings: SettingsPage) {
	await settings.getByRole("tab", { name: "外观设置", exact: true }).click();
	await expect(settings.getByRole("tab", { name: "文件图标", exact: true })).toHaveCount(0);
	const themeBg = settings.locator("#settings-section-appearance-theme-background");
	await expect(themeBg.getByTestId("file-icon-theme-select")).toHaveCount(0);
	await expect(themeBg.getByTestId("file-icon-size-select")).toHaveCount(0);
	const section = settings.locator("#settings-section-file-icons");
	await expect(section).toBeVisible();
	await section.scrollIntoViewIfNeeded();
	await expect(section.getByTestId("file-icon-theme-select")).toBeVisible();
	await expect(section.getByTestId("file-icon-size-select")).toBeVisible();
}

async function saveSettings(settings: SettingsPage, userDataRoot: string, expected: Record<string, unknown>): Promise<void> {
	const header = settings.locator("header");
	await header.getByRole("button", { name: "保存", exact: true }).click();
	// 保存成功后 hasAnyDirtyChanges 变 false，「取消」（放弃更改）按钮隐藏
	await expect(header.getByRole("button", { name: "取消", exact: true })).toHaveCount(0, { timeout: 15_000 });
	await expect
		.poll(() => {
			try {
				return JSON.parse(readFileSync(join(userDataRoot, "profile", "settings.json"), "utf8")) as Record<string, unknown>;
			} catch {
				return {};
			}
		})
		.toMatchObject(expected);
}

async function closeSettings(settings: SettingsPage): Promise<void> {
	await settings.locator("header").getByRole("button", { name: "关闭", exact: true }).click();
	await expect(settings).toHaveCount(0, { timeout: 10_000 });
}

test.describe("内置 A / B / C 图标主题与尺寸控制", () => {
	test.use({ seedSettings: { theme: "light", themePalette: "warm-beige", fileIconTheme: "seti" } });

	test("退役的 Seti 自动回退默认 A Material；下拉无缩略图，草稿实时预览，尺寸可控，保存持久化", async ({ window, userDataRoot }, testInfo) => {
		await ensureFileDrawerOpen(window);
		// 种子 settings.json 故意写 seti：SettingsStore 加载归一为 material（默认 A）
		await expect(window.locator("html")).toHaveAttribute("data-file-icon-theme", "material");
		await expect.poll(() => allTreeIconsLoaded(window)).toBe(true);
		const materialSrcs = await iconSources(window);
		await window.screenshot({ path: testInfo.outputPath("drawer-material-warm-beige.png") });

		const settings = await openSettings(window);
		await openAppearanceFileIconsSection(settings);

		// 3) 按钮组在右侧列，末位按钮右缘与上方下拉框右缘对齐（误差 ≤2px）
		const selectBox = await settings.getByTestId("file-icon-theme-select").boundingBox();
		const licenseBtnBox = await settings.getByTestId("file-icon-licenses").boundingBox();
		const folderBtnBox = await settings.getByTestId("file-icon-import-folder").boundingBox();
		if (!selectBox || !licenseBtnBox || !folderBtnBox) throw new Error("missing bounding box for alignment assertion");
		const selectRight = selectBox.x + selectBox.width;
		const buttonsRight = licenseBtnBox.x + licenseBtnBox.width;
		expect(Math.abs(buttonsRight - selectRight)).toBeLessThanOrEqual(2);
		expect(Math.abs(licenseBtnBox.y - folderBtnBox.y)).toBeLessThanOrEqual(1, "三个按钮保持在同一水平行不折行");
		const descBox = await settings.getByTestId("file-icon-import-desc").boundingBox();
		if (!descBox) throw new Error("missing desc box");
		const btnCenterY = licenseBtnBox.y + licenseBtnBox.height / 2;
		expect(btnCenterY).toBeLessThan(descBox.y + descBox.height, "按钮必须上移到与说明同一行，而不是单独掉到说明下方");

		await settings.getByTestId("file-icon-theme-select").click();
		const options = window.getByRole("option");
		await expect(options.first()).toBeVisible();
		expect(await options.count()).toBeGreaterThanOrEqual(3);
		await expect(window.locator('[role="listbox"] img')).toHaveCount(0);
		await window.getByRole("option", { name: "Catppuccin Icons（柔彩圆润）" }).click();

		// 未保存草稿实时作用于真实文件树
		await expect(window.locator("html")).toHaveAttribute("data-file-icon-theme", "catppuccin");
		await expect.poll(() => allTreeIconsLoaded(window)).toBe(true);
		expect((await iconSources(window)).join("|")).not.toBe(materialSrcs.join("|"));

		await settings.getByTestId("file-icon-size-select").click();
		await expect(window.locator('[role="listbox"] img')).toHaveCount(0);
		await window.getByRole("option", { name: "24px", exact: true }).click();
		await expect
			.poll(async () => {
				const box = await window.locator(".files-panel .file-type-icon img").first().boundingBox();
				return box ? Math.round(box.width) : 0;
			})
			.toBe(24);

		await expect(window.locator('[role="listbox"]')).toHaveCount(0, { timeout: 5_000 });
		await window.screenshot({ path: testInfo.outputPath("settings-appearance-dropdowns.png") });
		await saveSettings(settings, userDataRoot, { fileIconTheme: "catppuccin", fileIconSize: 24 });
		await closeSettings(settings);

		await expect(window.locator("html")).toHaveAttribute("data-file-icon-theme", "catppuccin");
		await expect(window.locator("html")).toHaveAttribute("data-file-icon-size", "24");
		await expect.poll(() => allTreeIconsLoaded(window)).toBe(true);
		await window.screenshot({ path: testInfo.outputPath("drawer-catppuccin-latte-24px.png") });
	});
});

test.describe("B Catppuccin 暗色风味与 C Symbols 切换", () => {
	test.use({ seedSettings: { theme: "dark", themePalette: "warm-beige", fileIconTheme: "catppuccin", fileIconSize: 20 } });

	test("暗色 Catppuccin 采用 Mocha 风味，切到 C Symbols 保存后生效且图标完整", async ({ window, userDataRoot }, testInfo) => {
		await ensureFileDrawerOpen(window);
		await expect(window.locator("html")).toHaveAttribute("data-theme", "dark");
		await expect(window.locator("html")).toHaveAttribute("data-file-icon-theme", "catppuccin");
		await expect.poll(() => allTreeIconsLoaded(window)).toBe(true);
		const mochaSrcs = await iconSources(window);
		await window.screenshot({ path: testInfo.outputPath("drawer-catppuccin-mocha-dark.png") });

		const settings = await openSettings(window);
		await openAppearanceFileIconsSection(settings);
		await settings.getByTestId("file-icon-theme-select").click();
		await window.getByRole("option", { name: "Symbols（简洁现代）" }).click();
		await expect(window.locator("html")).toHaveAttribute("data-file-icon-theme", "symbols");

		await saveSettings(settings, userDataRoot, { fileIconTheme: "symbols" });
		await closeSettings(settings);
		await expect.poll(() => allTreeIconsLoaded(window)).toBe(true);
		expect((await iconSources(window)).join("|")).not.toBe(mochaSrcs.join("|"));
		await window.screenshot({ path: testInfo.outputPath("drawer-symbols-dark.png") });
	});
});

test("导入第三方 .vsix：进入无缩略图下拉框，经 pideck-icon-theme:// 协议在文件树渲染并持久化", async ({ app, window, userDataRoot }, testInfo) => {
	await ensureFileDrawerOpen(window);

	const vsixPath = testInfo.outputPath("demo-custom-icons.vsix");
	const customSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="#ff0077"/><circle cx="12" cy="12" r="4" fill="#ffffff"/></svg>`;
	const folderSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#00aa88" d="M2 5h8l2 2h10v12H2z"/></svg>`;
	writeFileSync(
		vsixPath,
		buildZipArchive([
			{ name: "extension/package.json", content: JSON.stringify({ name: "demo-custom-icons", displayName: "Demo Custom Icons", version: "1.0.0", contributes: { iconThemes: [{ id: "demo", label: "Demo Custom Icons", path: "./icon-theme.json" }] } }) },
			{ name: "extension/icon-theme.json", content: JSON.stringify({ iconDefinitions: { f: { iconPath: "./files.svg" }, fd: { iconPath: "./folder.svg" } }, file: "f", folder: "fd", fileExtensions: { ts: "f", json: "f" }, fileNames: { "package.json": "f" } }) },
			{ name: "extension/files.svg", content: customSvg },
			{ name: "extension/folder.svg", content: folderSvg },
		]),
	);

	// 仅在原生文件对话框 OS 边界打桩返回测试包路径，导入/解析/落盘/协议/渲染全走真实链路
	await app.evaluate(({ dialog }, p) => {
		dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p], bookmarks: [] });
	}, vsixPath);

	const settings = await openSettings(window);
	await openAppearanceFileIconsSection(settings);
	await settings.getByTestId("file-icon-import-archive").click();

	await expect(settings.getByTestId("file-icon-theme-select")).toContainText("Demo Custom Icons", { timeout: 15_000 });
	await expect.poll(() => window.locator("html").getAttribute("data-file-icon-theme")).toMatch(/^custom:/);

	// 下拉框里导入的条目也没有缩略图
	await settings.getByTestId("file-icon-theme-select").click();
	await expect(window.getByRole("option", { name: "Demo Custom Icons" })).toBeVisible();
	await expect(window.locator('[role="listbox"] img')).toHaveCount(0);
	await window.keyboard.press("Escape");

	await expect
		.poll(async () => {
			const srcs = await iconSources(window);
			return srcs.length > 0 && srcs.every((s) => s.startsWith("pideck-icon-theme://")) && (await allTreeIconsLoaded(window));
		})
		.toBe(true);

	await window.screenshot({ path: testInfo.outputPath("imported-custom-vsix-live.png") });

	await saveSettings(settings, userDataRoot, { fileIconTheme: (await window.locator("html").getAttribute("data-file-icon-theme")) ?? "" });
	await closeSettings(settings);

	const themeValue = await window.locator("html").getAttribute("data-file-icon-theme");
	expect(themeValue).toMatch(/^custom:/);
	const persisted = JSON.parse(readFileSync(join(userDataRoot, "profile", "settings.json"), "utf8")) as { fileIconTheme?: string };
	expect(persisted.fileIconTheme).toBe(themeValue);
	await expect.poll(() => allTreeIconsLoaded(window)).toBe(true);
	await window.screenshot({ path: testInfo.outputPath("imported-custom-after-reopen.png") });
});
