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
		if (origin === "https://timeline.invalid" && pathname === "/") return route.fulfill({ contentType: "text/html", body: '<!doctype html><meta charset="utf-8"><dialog></dialog><div id="app" class="stage"><div class="scroll thread grow"><main class="column"></main></div></div>' });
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

test("查找仅统计脱敏消息正文，翻页和增量保持已选消息，关闭与重置清空查询", async t => {
	const page = await fixture(t, false);
	await page.evaluate(() => {
		const root = document.querySelector(".stage");
		root.prepend(log.finder.toggle, log.finder.bar);
		log.reset([{ kind: "assistant", blocks: [{ type: "thinking", text: "私有信息" }, { type: "tool", result: "私有信息" }], errorMessage: "私有信息" },
			{ kind: "notice", text: "私有信息" }, { kind: "user", text: "检查 /home/demo/私有信息" },
			{ kind: "assistant", text: "首项。\n".repeat(120) + "末行 Needle" }, { kind: "user", text: "第二项 needle needle" }]);
	});
	await button(page, "查找消息").click();
	const field = page.getByRole("searchbox");
	const count = page.getByRole("status");
	await field.fill("私有信息");
	await expect(count).toHaveText("无匹配");
	await expect(page.locator("details[open]")).toHaveCount(0);
	await field.fill("NEEDLE");
	await expect(count).toHaveText("2/2");
	await field.press("Shift+Enter");
	await expect(count).toHaveText("1/2");
	const expanded = await page.locator(".find-current .markdown").elementHandle();
	await field.fill("末行 Needle");
	assert.ok(await expanded.evaluate(node => node.isConnected));
	await field.fill("NEEDLE");
	await field.press("Shift+Enter");
	assert.ok(await page.evaluate(() => {
		const rect = [...CSS.highlights.get("message-hit")][0].getBoundingClientRect();
		const thread = document.querySelector(".thread").getBoundingClientRect();
		return rect.top >= thread.top && rect.bottom <= thread.bottom;
	}));
	await page.evaluate(() => {
		log.prepend([{ kind: "user", text: "更早的 needle" }]);
		log.apply([{ kind: "text_delta", delta: "新的 needle" }]);
	});
	await expect(count).toHaveText("2/4");
	await field.press("Enter");
	await expect(count).toHaveText("3/4");
	await expect(page.locator(".message-preview")).toHaveCount(1);
	await field.press("Enter");
	await page.evaluate(() => log.apply([{ kind: "text_delta", delta: " 增量" }]));
	assert.equal(await page.evaluate(() => [...CSS.highlights.get("message-hit")][0].toString()), "needle");
	await field.press("Escape");
	await expect(field).toBeHidden();
	await button(page, "查找消息").click();
	await expect(field).toHaveValue("");
	await field.fill("needle");
	await page.evaluate(() => log.reset([]));
	await expect(page.locator("[role=search] input")).toHaveValue("");
	assert.equal(await page.evaluate(() => CSS.highlights.has("message-hit")), false);
});

test("320px 长会话分页保持锚点，120 条折叠回复只渲染展开的一条", async t => {
	const page = await fixture(t);
	const text = i => `第 ${i} 条分页记录\n` + "- **保留顺序**，复查页面滚动与复制。\n".repeat(80) + "```js\nconst page = 1;\n```";
	const items = Array.from({ length: 120 }, (_, i) => ({ kind: "assistant", text: text(i + 1) }));
	const initial = await page.evaluate(async items => {
		const thread = document.querySelector(".thread");
		log.reset(items.slice(60));
		const anchor = log.feed.firstChild;
		const top = anchor.getBoundingClientRect().top;
		const height = thread.scrollHeight;
		log.prepend(items.slice(0, 60));
		thread.scrollTop += thread.scrollHeight - height;
		await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
		return { drift: Math.abs(anchor.getBoundingClientRect().top - top), elements: log.feed.querySelectorAll("*").length,
			order: [...log.feed.querySelectorAll(".message-preview")].map(node => node.textContent.split("\n")[0]) };
	}, items);
	assert.ok(initial.drift <= 1, `分页偏移 ${initial.drift}px`);
	assert.deepEqual(initial.order, items.map(item => item.text.split("\n")[0]));
	assert.ok(initial.elements <= 120 * 6, `折叠时生成了 ${initial.elements} 个元素`);
	const rows = page.locator(".assistant");
	for (const index of [119, 0, 60]) {
		const row = rows.nth(index);
		await row.scrollIntoViewIfNeeded();
		await expect(row).toBeInViewport({ ratio: 1 });
		await button(row, "复制消息").click();
		await button(row, "展开全文").click();
		await expect(page.locator(".markdown li")).toHaveCount(80);
		await expect(row.locator("code")).toHaveText("const page = 1;");
		await button(row, "复制消息").click();
		await button(row, "收起").click();
		await expect(page.locator(".markdown")).toHaveCount(0);
	}
	assert.deepEqual(await page.evaluate(() => copied), [120, 1, 61].flatMap(i => [text(i), text(i)]));
	assert.ok(await page.locator(".thread").evaluate(node => node.scrollWidth <= node.clientWidth));
});

test("折叠后 40 批增量不改写相同预览，重新展开保留折行、复制反馈和工具顺序", async t => {
	const page = await fixture(t);
	const source = "```js\nconst n = 1;\n```\n" + "内容".repeat(400);
	await page.evaluate(source => log.apply([{ kind: "assistant_start", id: "a" }, { kind: "text_delta", delta: source },
		{ kind: "tool_start", toolCallId: "t" }, { kind: "text_delta", delta: "尾段" }]), source);
	await button(page, "自动折行").click();
	await button(page, "复制代码").click();
	await page.locator("summary").click();
	await button(page, "收起").click();
	const changes = await page.evaluate(() => {
		const observer = new MutationObserver(() => {});
		observer.observe(log.feed, { childList: true, attributes: true, characterData: true, subtree: true });
		for (let i = 0; i < 40; i++) log.apply([{ kind: "text_delta", delta: "续" }]);
		const count = observer.takeRecords().length;
		observer.disconnect();
		return count;
	});
	assert.equal(changes, 0);
	await button(page, "复制消息").click();
	await button(page, "展开全文").click();
	await expect(button(page, "自动折行")).toHaveAttribute("aria-pressed", "true");
	await expect(button(page, "复制代码")).toHaveText("已复制");
	await expect(page.locator(".markdown + .tool[open] + .markdown")).toHaveText("尾段" + "续".repeat(40));
	assert.deepEqual(await page.evaluate(() => copied), ["const n = 1;", source + "\n\n尾段" + "续".repeat(40)]);
});

test("连续过程跨助手消息默认合并，正文和错误保持可见，展开后可查看单步", async t => {
	const page = await fixture(t);
	await page.evaluate(() => log.reset([
		{ kind: "user", text: "检查一下构建结果" },
		{ kind: "assistant", blocks: [{ type: "thinking", text: "检查配置" }, { type: "tool", name: "read", done: true }] },
		{ kind: "assistant", blocks: [{ type: "text", text: "\n" }, { type: "thinking", text: "检查输出" },
			{ type: "tool", name: "bash", done: true, isError: true, result: "缺少依赖" }, { type: "text", text: "正在重试。" },
			{ type: "tool", name: "read", done: true }, { type: "tool", name: "bash", done: true }], errorMessage: "重试中断" },
		{ kind: "assistant", blocks: [{ type: "thinking", text: "复查" }, { type: "text", text: "请先安装依赖。" }] },
	]));
	const headers = page.locator(".process > summary");
	await expect(headers).toHaveCount(2);
	await expect(headers.first()).toContainText("2 次思考");
	await expect(headers.first()).toContainText("2 次工具调用");
	await expect(headers.first()).toContainText("1 次失败");
	await expect(page.locator("summary:visible")).toHaveCount(3);
	for (const text of ["正在重试。", "重试中断", "请先安装依赖。"]) await expect(page.getByText(text)).toBeVisible();
	await headers.first().click();
	await expect(page.locator(".process[open] strong")).toHaveText(["思考过程", "read", "思考过程", "bash"]);
	await page.locator(".tool summary:visible").last().click();
	await expect(page.getByText("缺少依赖")).toBeVisible();
	await headers.first().click();
	await expect(page.getByText("缺少依赖")).toBeHidden();
	await headers.first().click();
	await expect(page.getByText("缺少依赖")).toBeVisible();
});

test("工具摘要窄屏独占第二行，展开后长命令可读且参数与结果分开", async t => {
	const page = await fixture(t);
	await page.evaluate(() => log.reset([{ kind: "assistant", blocks: [
		{ type: "thinking", text: "检查依赖" },
		{ type: "tool", name: "inspect_workspace_dependencies", summary: "src/".repeat(40), args: { path: "src" }, result: "缺少依赖", isError: true, done: true },
		{ type: "tool", name: "read", done: false },
	] }]));
	await page.locator(".process > summary").click();
	const tool = page.locator(".tool").first();
	const summary = tool.locator("summary");
	for (const width of [320, 480, 481, 900]) {
		await page.setViewportSize({ width, height: 640 });
		const title = await summary.locator("strong").boundingBox();
		const description = await summary.locator(".clip").boundingBox();
		assert.equal(description.y >= title.y + title.height, width <= 480);
		assert.ok((await summary.boundingBox()).height >= 44);
		await expect(summary.locator(".danger")).toHaveText("失败");
		await summary.press("Enter");
		await expect(tool.locator(".detail-label")).toHaveText(["参数", "结果"]);
		assert.ok(await summary.locator(".clip").evaluate(node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight));
		assert.ok(await page.locator(".thread").evaluate(node => node.scrollWidth <= node.clientWidth));
		await summary.press("Enter");
	}
});

test("连续过程流式追加、迟到的结果及向前翻页不重置手动开合", async t => {
	const page = await fixture(t);
	await page.evaluate(() => log.apply([{ kind: "thinking_delta", delta: "分析" }, { kind: "tool_start", toolCallId: "t" }]));
	const header = page.locator(".process > summary");
	await expect(header).toContainText("执行中");
	await header.click();
	await page.locator(".tool summary").click();
	await page.evaluate(() => {
		log.apply([{ kind: "assistant_end" }, { kind: "assistant_start", id: "next" }, { kind: "thinking_delta", delta: "继续" }]);
		log.apply([{ kind: "tool_end", toolCallId: "t", preview: "输出" }]);
		log.prepend([{ kind: "assistant", blocks: [{ type: "text", text: "先检查配置。" }, { type: "tool", name: "read", done: true }] }]);
	});
	await expect(header).toContainText("2 次工具调用");
	await expect(header).not.toContainText("执行中");
	await expect(page.getByText("输出")).toBeVisible();
	await header.click();
	await page.evaluate(() => log.apply([{ kind: "text_delta", delta: "结论" }, { kind: "settled" }]));
	await expect(page.getByText("输出")).toBeHidden();
	await expect(page.getByText("结论")).toBeVisible();
});

test("收起的长思考按需渲染，展开后继续接收增量并保留代码折行", async t => {
	const page = await fixture(t);
	await page.evaluate(() => {
		log.apply([{ kind: "assistant_start", id: "a" }, { kind: "thinking_delta", delta: "```js\nconst n = 1;\n```\n" }]);
		for (let i = 0; i < 20; i++) log.apply([{ kind: "thinking_delta", delta: "- **思考**\n".repeat(10) }]);
	});
	await expect(page.locator(".thought .markdown")).toHaveCount(0);
	const summary = page.locator(".thought summary");
	await summary.click();
	await expect(page.locator(".thought li")).toHaveCount(200);
	await button(page, "自动折行").click();
	await summary.click();
	await page.evaluate(() => log.apply([{ kind: "thinking_delta", delta: "继续思考" }]));
	await summary.click();
	await expect(page.getByText("继续思考")).toBeVisible();
	await page.evaluate(() => log.apply([{ kind: "thinking_delta", delta: "，结束" }]));
	await expect(page.getByText("继续思考，结束")).toBeVisible();
	await expect(button(page, "自动折行")).toHaveAttribute("aria-pressed", "true");
	await expect(button(page, "复制消息")).toHaveCount(0);
});

test("滚出视口的图片释放源，返回时恢复且滚动高度不变", async t => {
	const page = await fixture(t);
	await page.evaluate(async () => {
		const canvas = document.createElement("canvas");
		canvas.width = 480;
		canvas.height = 270;
		const landscape = { mimeType: "image/png", data: canvas.toDataURL().split(",")[1] };
		canvas.height = 960;
		const portrait = { mimeType: "image/png", data: canvas.toDataURL().split(",")[1] };
		log.reset(Array.from({ length: 40 }, (_, i) => ({ kind: "user", text: `附图 ${i}`, images: [i % 2 ? portrait : landscape] })));
		await Promise.all([...log.feed.querySelectorAll("img")].slice(0, 2).map(img => img.decode()));
	});
	const images = page.locator(".bubble img");
	await expect(images).toHaveCount(40);
	await expect.poll(() => images.first().evaluate(img => img.naturalWidth)).toBe(480);
	await expect.poll(() => page.locator(".bubble img[src]").count()).toBeLessThan(16);
	assert.deepEqual(await images.nth(1).evaluate(img => [img.offsetWidth, img.offsetHeight]), [100, 200]);
	const geometry = () => page.evaluate(() => [document.querySelector(".thread").scrollHeight,
		...[...log.feed.children].slice(0, 2).map(row => row.offsetHeight)]);
	const initial = await geometry();
	await page.locator(".user").last().scrollIntoViewIfNeeded();
	await expect.poll(() => images.last().evaluate(img => img.naturalWidth)).toBe(480);
	await expect(images.first()).not.toHaveAttribute("src");
	assert.deepEqual(await geometry(), initial);
	await page.locator(".user").first().scrollIntoViewIfNeeded();
	await expect.poll(() => images.first().evaluate(img => img.naturalWidth)).toBe(480);
	await expect(images.last()).not.toHaveAttribute("src");
	await expect(images.first()).toBeInViewport();
	assert.deepEqual(await geometry(), initial);
});

test("缺少可见性观察器时仍能查看有效图片，忽略未支持格式", async t => {
	const page = await fixture(t);
	await page.evaluate(() => {
		window.IntersectionObserver = undefined;
		const data = document.createElement("canvas").toDataURL().split(",")[1];
		log.append({ kind: "user", images: [{ mimeType: "image/png", data }, { mimeType: "image/svg+xml", data }] });
	});
	await expect(page.locator("img")).toHaveCount(1);
	await expect.poll(() => page.locator("img").evaluate(img => img.naturalWidth)).toBe(300);
});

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
