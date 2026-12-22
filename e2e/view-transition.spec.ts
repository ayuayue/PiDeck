import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { compile } from "@tailwindcss/node";

test("会话和设置切换时旧快照立即退场，新面板单独淡入", async ({ page }) => {
	// 必须编译后再测：@theme inline reference 不会把缓动变量输出到运行时。
	const file = resolve("src/renderer/src/styles/tailwind.css");
	const compiler = await compile(await readFile(file, "utf8"), { base: dirname(file), onDependency() {} });
	const sessionClass = "[view-transition-name:session-pane]";
	await page.setContent(`<div class="${sessionClass}">旧会话</div><div class="settings-panel" data-slot="tabs-content">旧设置</div>`);
	await page.addStyleTag({ content: compiler.build([sessionClass]) });
	const frames = await page.evaluate(async () => {
		const root = document.documentElement;
		root.dataset.vtLocal = "1";
		const transition = document.startViewTransition(() => {
			for (const panel of document.querySelectorAll("div")) panel.textContent = "新内容";
		});
		await transition.ready;
		// 固定动画时间，不依赖机器帧率或截图时机。
		const animations = document.getAnimations();
		const frames = [0, 32, 100].map((ms) => {
			for (const animation of animations) {
				animation.pause();
				animation.currentTime = ms;
			}
			return ["root", "session-pane", "settings-panel"].map((name) => ({
				name,
				old: Number(getComputedStyle(root, `::view-transition-old(${name})`).opacity),
				current: Number(getComputedStyle(root, `::view-transition-new(${name})`).opacity),
			}));
		});
		transition.skipTransition();
		return frames;
	});
	for (const frame of frames) {
		for (const layer of frame) expect(layer.old, layer.name).toBe(0);
		expect(frame[0].current).toBe(1);
	}
	for (const panel of frames[1].slice(1)) {
		expect(panel.current, panel.name).toBeGreaterThan(0);
		expect(panel.current, panel.name).toBeLessThan(1);
	}
});
