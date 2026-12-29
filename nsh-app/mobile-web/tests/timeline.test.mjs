import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chromium, expect } from "@playwright/test";

// Mount only the timeline, without the app, a server or access to the system clipboard.
async function fixture(t, editable = true) {
	const browser = await chromium.launch({ headless: true });
	const errors = [];
	t.after(async () => { await browser.close(); assert.deepEqual(errors, []); });
	const page = await browser.newPage({ viewport: { width: 320, height: 640 }, offline: true, serviceWorkers: "block" });
	page.setDefaultTimeout(2500);
	page.on("pageerror", error => errors.push(error.message));
	await page.route("**/*", async route => {
		const { origin, pathname } = new URL(route.request().url());
		if (origin === "https://timeline.invalid" && pathname === "/") return route.fulfill({ contentType: "text/html", body: '<!doctype html><meta charset="utf-8"><dialog></dialog><main class="column"></main>' });
		if (origin !== "https://timeline.invalid" || !["/ui.js", "/timeline.js", "/ink.css", "/timeline.css"].includes(pathname)) {
			errors.push(pathname);
			return route.abort();
		}
		return route.fulfill({ contentType: pathname.endsWith("css") ? "text/css" : "text/javascript", body: await readFile(new URL(`..${pathname}`, import.meta.url)) });
	});
	await page.goto("https://timeline.invalid/");
	await page.addStyleTag({ url: "/ink.css" });
	await page.addStyleTag({ url: "/timeline.css" });
	await page.evaluate(async editable => {
		const { timeline } = await import("/timeline.js");
		window.copied = [];
		window.reused = [];
		Object.defineProperty(navigator, "clipboard", { value: { writeText: async text => copied.push(text) } });
		window.log = timeline(editable ? text => reused.push(text) : undefined);
		document.querySelector("main").append(log.feed);
	}, editable);
	return page;
}

const button = (root, name) => root.getByRole("button", { name, exact: true });
const long = "这是历史内容。\n".repeat(30) + "末尾";

test("图文消息仅复制和回填完整脱敏正文，纯图片没有文字操作", async t => {
	const page = await fixture(t);
	await page.evaluate(text => {
		log.reset([{ kind: "user", text: text + "\n保留 [图片]\n/home/demo/private", imageCount: 1 }]);
		log.apply([{ kind: "user_message", id: "echo", text: "说明\n[图片]\n[图片]", imageCount: 2 }, { kind: "user_message", id: "photo", text: "[图片]", imageCount: 1 }]);
		log.append({ kind: "user", text: "附图说明", images: [{ mimeType: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=" }] });
	}, long);
	await expect(page.locator(".user img")).toHaveCount(1);
	await expect(page.locator(".user").nth(2).locator("button")).toHaveCount(0);
	for (const index of [0, 1, 3]) {
		const row = page.locator(".user").nth(index);
		await button(row, "复制消息").click();
		await button(row, "重新编辑").click();
	}
	const expected = [long + "\n保留 [图片]\n[本地路径]", "说明", "附图说明"];
	assert.deepEqual(await page.evaluate(() => [copied, reused]), [expected, expected]);
	await expect(page.locator("article")).toHaveCount(4);
	await button(page, "展开全文").click();
	await expect(page.getByText(/末尾/).first()).toBeVisible();
	await button(page, "收起").click();
	await expect(button(page, "展开全文")).toHaveAttribute("aria-expanded", "false");
});

test("未提供回填回调时仍可复制，助手按顺序复制 Markdown 正文，跳过思考、工具和错误", async t => {
	const page = await fixture(t, false);
	await page.evaluate(() => {
		log.prepend([{ kind: "user", text: "[图片]" }]);
		log.append({ kind: "assistant", blocks: [{ type: "thinking", text: "思考" }, { type: "text", text: "**正文**" },
			{ type: "tool", id: "a", result: "结果" }, { type: "text", text: "```js\nconst a = 1;\n```" }], errorMessage: "失败" });
		log.append({ kind: "assistant", text: "普通正文" });
		log.apply([{ kind: "tool_end", toolCallId: "late", preview: "迟到的工具结果" }]);
		log.append({ kind: "assistant", blocks: [{ type: "tool", id: "b" }] });
		log.append({ kind: "notice", text: "通知" });
	});
	await expect(button(page, "重新编辑")).toHaveCount(0);
	await expect(button(page, "复制消息")).toHaveCount(3);
	for (const copy of await button(page, "复制消息").all()) await copy.click();
	assert.deepEqual(await page.evaluate(() => copied), ["[图片]", "**正文**\n\n```js\nconst a = 1;\n```", "普通正文"]);
});

test("流式更新、最终块替换和迟到的工具结果保留展开、折行和复制反馈", async t => {
	const page = await fixture(t);
	const code = "x".repeat(160);
	const source = `\`\`\`js\n${code}\n\`\`\`\n\n${long}`;
	await page.evaluate(source => log.apply([{ kind: "assistant_start", id: "a" }, { kind: "tool_start", toolCallId: "read" }, { kind: "text_delta", delta: source }]), source);
	await page.locator("summary").click();
	await button(page, "收起").click();
	await page.evaluate(() => log.apply([{ kind: "text_delta", delta: "增量" }]));
	await expect(page.locator("pre code")).toBeHidden();
	await button(page, "展开全文").click();
	const wrap = button(page, "自动折行");
	const copy = button(page, "复制代码");
	await expect(page.locator(".snippet pre")).toHaveCSS("white-space", "pre");
	await wrap.click();
	await copy.click();
	await expect(copy).toHaveText("已复制");
	await page.evaluate(source => {
		log.apply([{ kind: "text_delta", delta: "继续" }]);
		log.apply([{ kind: "assistant_end", id: "a", blocks: [{ type: "thinking", text: "分析" }, { type: "tool", id: "read" }, { type: "text", text: source + "最终" }] }]);
		log.apply([{ kind: "tool_end", toolCallId: "read", preview: "结果" }, { kind: "settled" }]);
	}, source);
	await expect(page.locator(".tool .detail")).toBeVisible();
	await expect(wrap).toHaveAttribute("aria-pressed", "true");
	await expect(copy).toHaveText("已复制");
	await expect(page.locator(".snippet pre")).toHaveCSS("white-space", "pre-wrap");
	await button(page, "复制消息").click();
	assert.deepEqual(await page.evaluate(() => copied), [code, source + "最终"]);
	await wrap.click();
	await expect(page.locator(".snippet pre")).toHaveCSS("white-space", "pre");
});

test("本地回显不重复创建消息，未闭合代码块继续输出时复制最新内容", async t => {
	const page = await fixture(t);
	await page.evaluate(text => {
		log.append({ kind: "user", id: "local", pending: true, text, imageCount: 1 });
	}, long);
	await button(page, "展开全文").click();
	await page.evaluate(text => log.apply([
		{ kind: "user_message", id: "remote", text: text + "\n[图片]", imageCount: 1 },
		{ kind: "assistant_start", id: "a" }, { kind: "text_delta", delta: "```js\nconst x = " },
	]), long);
	await expect(page.locator(".user")).toHaveCount(1);
	await expect(button(page, "收起")).toHaveAttribute("aria-expanded", "true");
	await button(page, "自动折行").click();
	await button(page, "复制代码").click();
	await page.evaluate(() => log.apply([{ kind: "text_delta", delta: "42;\n```" }]));
	await expect(button(page, "自动折行")).toHaveAttribute("aria-pressed", "true");
	await button(page, "复制代码").click();
	await button(page.locator(".assistant"), "复制消息").click();
	assert.deepEqual(await page.evaluate(() => copied), ["const x = ", "const x = 42;", "```js\nconst x = 42;\n```"]);
});

test("复制失败和重试有短暂反馈，代码块彼此独立且窄屏不溢出", async t => {
	const page = await fixture(t);
	await page.clock.install();
	await page.evaluate(() => {
		log.append({ kind: "assistant", text: "```" + "lang".repeat(60) + "\n" + "a".repeat(500) + "\n```\n~~~ts\nb\n~~~" });
		navigator.clipboard.writeText = async () => { throw new Error("denied"); };
	});
	await button(page, "展开全文").click();
	const copy = button(page, "复制代码").first();
	await copy.click();
	await expect(copy).toHaveText("请手动复制");
	await button(page, "自动折行").first().click();
	await expect(button(page, "自动折行").last()).toHaveAttribute("aria-pressed", "false");
	for (const [width, height] of [[320, 640], [390, 844], [760, 720], [761, 720], [390, 355]]) {
		await page.setViewportSize({ width, height });
		for (const theme of ["light", "dark"]) {
			assert.ok(await page.evaluate(theme => {
				document.documentElement.dataset.theme = theme;
				const pre = document.querySelector(".snippet pre");
				return pre.scrollWidth <= pre.clientWidth && document.documentElement.scrollWidth <= innerWidth &&
					[...document.querySelectorAll("button")].every(node => node.offsetWidth >= 44 && node.offsetHeight >= 44);
			}, theme));
		}
	}
	await page.evaluate(() => { navigator.clipboard.writeText = async text => copied.push(text); });
	await copy.click();
	await expect(copy).toHaveText("已复制");
	await page.clock.fastForward(3000);
	await expect(copy).toHaveText("复制");
	assert.deepEqual(await page.evaluate(() => copied), ["a".repeat(500)]);
});
