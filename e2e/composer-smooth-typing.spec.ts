import { test, expect } from "@playwright/test";
import { build } from "esbuild";
import { COMPOSER_SMOOTH_TYPING_ENABLED } from "../src/renderer/src/components/session/composer/tiptap/smoothTyping";

/**
 * 输入框打字机手感（平滑光标 + 新字展开）回归。
 *
 * 该动画当前在代码里关闭（COMPOSER_SMOOTH_TYPING_ENABLED = false，不开放设置开关），
 * 扩展不再挂载 → 这些用例整体跳过；把开关改回 true 后本文件原样恢复生效。
 */
test.skip(!COMPOSER_SMOOTH_TYPING_ENABLED, "composer smooth typing is disabled in code");

test.beforeEach(async ({ page }) => {
	const bundle = await build({
		stdin: {
			resolveDir: process.cwd(),
			contents: `
				import { Editor } from "@tiptap/core";
				import { createComposerExtensions } from "./src/renderer/src/components/session/composer/tiptap/createComposerExtensions";
				new Editor({ element: document.querySelector(".tiptap-composer-surface"), extensions: createComposerExtensions(), editorProps: { attributes: { class: "rich-input" } }, content: "<p>前后</p>" });
			`,
		},
		bundle: true,
		write: false,
	});
	await page.setContent('<div class="composer"><div class="tiptap-composer-host"><div class="tiptap-composer-surface"></div></div></div>');
	await page.addStyleTag({ path: "src/renderer/src/styles/timeline.css" });
	await page.addStyleTag({ content: ":root { --font-size-input: 20px; --line-height-input: 1.5; --color-text-primary: #222; }" });
	await page.addScriptTag({ content: bundle.outputFiles[0].text });
	await page.locator(".rich-input").focus();
	await page.keyboard.press("Home");
	await page.keyboard.press("ArrowRight");
	await expect(page.locator(".composer-smooth-caret")).toBeVisible();
});

test("中文合成期间保留原生光标，确认后逐字推开后文，光标跟随且不闪回", async ({ page }) => {
	const editor = page.locator(".rich-input");
	await expect(editor).toHaveCSS("caret-color", "rgba(0, 0, 0, 0)", { timeout: 1500 });
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("Input.imeSetComposition", { text: "shuru", selectionStart: 5, selectionEnd: 5 });
	await expect(editor).toHaveText("前shuru后");
	await expect(editor).toHaveCSS("caret-color", "rgb(34, 34, 34)");
	await expect(editor.locator(".composer-ink-fresh")).toHaveCount(0);
	const trace = await editor.evaluateHandle((dom) => {
		const caret = document.querySelector(".composer-smooth-caret")!;
		const frames: { tail: number; caret: number; widths: number[]; sharp: boolean }[] = [];
		const next = () => requestAnimationFrame(() => setTimeout(sample, 0));
		const deadline = performance.now() + 2000;
		const sample = () => {
			if (performance.now() > deadline) return;
			if (dom.textContent !== "前输入法后") return next();
			const tail = dom.querySelector("p")!.lastChild!;
			const range = document.createRange();
			range.setStart(tail, tail.textContent!.length - 1);
			range.setEnd(tail, tail.textContent!.length);
			const glyphs = Array.from(dom.querySelectorAll(".composer-ink-fresh"));
			frames.push({
				tail: range.getBoundingClientRect().left,
				caret: caret.getBoundingClientRect().left,
				widths: glyphs.map((glyph) => glyph.getBoundingClientRect().width),
				sharp: glyphs.every((glyph) => getComputedStyle(glyph).opacity === "1" && getComputedStyle(glyph).filter === "none"),
			});
			if (glyphs.length || frames.length === 1) next();
		};
		next();
		return frames;
	});
	await cdp.send("Input.insertText", { text: "输入法" });
	await expect(editor).toHaveText("前输入法后");
	await expect.poll(() => trace.evaluate((frames) => frames.length > 1 && frames.at(-1)?.widths.length === 0), { timeout: 2500 }).toBe(true);
	const frames = await trace.jsonValue();
	expect(frames.every((frame) => frame.sharp)).toBe(true);
	expect(frames.some(({ widths }) => widths.length === 3 && widths[0] > widths[1] && widths[1] > widths[2])).toBe(true);
	expect(new Set(frames.map(({ tail }) => Math.round(tail))).size).toBeGreaterThan(3);
	for (const [index, frame] of frames.entries()) {
		if (index) expect(frame.tail).toBeGreaterThanOrEqual(frames[index - 1].tail - 0.5);
		if (index > 1) expect(Math.abs(frame.caret - frame.tail)).toBeLessThan(2);
	}
});

test("句尾连打时前一个字不会收回或重新开始展开", async ({ page }) => {
	const editor = page.locator(".rich-input");
	await page.keyboard.press("End");
	const widths = await editor.evaluateHandle((dom) => {
		const samples: Record<string, number>[] = [];
		const sample = () => {
			const glyphs = [...dom.querySelectorAll(".composer-ink-fresh")];
			samples.push(Object.fromEntries(glyphs.map((glyph) => [glyph.textContent, glyph.getBoundingClientRect().width])));
			if (samples.length < 40) requestAnimationFrame(sample);
		};
		sample();
		return samples;
	});
	await page.keyboard.type("abcd", { delay: 45 });
	await expect(editor).toHaveText("前后abcd");
	await expect(editor.locator(".composer-ink-fresh")).toHaveCount(0);
	const samples = await widths.jsonValue();
	for (const letter of "abcd") {
		const positions = samples.filter((frame) => letter in frame).map((frame) => frame[letter]);
		expect(positions.length).toBeGreaterThan(2);
		for (let index = 1; index < positions.length; index++) expect(positions[index]).toBeGreaterThanOrEqual(positions[index - 1] - 0.5);
	}
});

test("连续选词时下一段拼音完整可见，换行后光标留在文末", async ({ page }) => {
	const editor = page.locator(".rich-input");
	await page.setViewportSize({ width: 190, height: 240 });
	await page.keyboard.press("End");
	const cdp = await page.context().newCDPSession(page);
	const compose = (text: string) => cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
	await compose("shuru");
	await cdp.send("Input.insertText", { text: "输入" });
	await compose("pin");
	const preedit = await editor.evaluate((dom) => {
		const text = window.getSelection()!.focusNode!;
		const range = document.createRange();
		range.selectNodeContents(text);
		const glyph = text.parentElement?.closest(".composer-ink-fresh");
		return { text: dom.textContent, clipped: Boolean(glyph && range.getBoundingClientRect().right > glyph.getBoundingClientRect().right + 1) };
	});
	expect(preedit).toEqual({ text: "前后输入pin", clipped: false });
	await cdp.send("Input.insertText", { text: "拼音换行" });
	await expect(editor).toHaveText("前后输入拼音换行");
	await expect(editor.locator(".composer-ink-fresh")).toHaveCount(0);
	const end = await editor.evaluate(() => window.getSelection()!.getRangeAt(0).getBoundingClientRect().toJSON());
	const caret = await page.locator(".composer-smooth-caret").boundingBox();
	expect(Math.abs(caret!.x - end.left)).toBeLessThan(2);
	expect(Math.abs(caret!.y - end.top)).toBeLessThan(2);
});

test("快速连打不漏字，动画收尾后可继续在原位编辑", async ({ page }) => {
	const editor = page.locator(".rich-input");
	await page.keyboard.type("abcd", { delay: 24 });
	await expect(editor).toHaveText("前abcd后");
	await expect(editor.locator(".composer-ink-fresh")).toHaveCount(0);
	await page.keyboard.press("Backspace");
	await expect(editor).toHaveText("前abc后");
});
