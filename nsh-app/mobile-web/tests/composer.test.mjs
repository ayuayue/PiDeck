import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { chromium, expect } from "@playwright/test";

// Exercise the real chat lifecycle without a server, browser speech service or microphone.
async function fixture(t, mode = "local") {
	const browser = await chromium.launch({ headless: true });
	const errors = [];
	t.after(async () => { await browser.close(); assert.deepEqual(errors, []); });
	const page = await browser.newPage({ viewport: { width: 320, height: 640 }, hasTouch: true, offline: true, serviceWorkers: "block" });
	page.setDefaultTimeout(2500);
	page.on("pageerror", error => errors.push(error.message));
	const sessions = ["分页检查", "第二个会话", "只读会话"].map((title, i) => ({ title, id: String(i), updatedAt: 1765180000000, backend: i ? "acp" : "pi", readOnly: i === 2 }));
	const model = { name: "Atlas".repeat(20), provider: "Demo", id: "atlas" };
	const state = { status: "ready", model, thinkingLevel: "xhigh" };
	const replies = {
		projects: { projects: [{ id: "p", name: "Field Notes" }] }, sessions: { sessions, total: sessions.length },
		history: { items: [{ kind: "user", text: "检查一下分页逻辑。" }, { kind: "assistant", text: "切换筛选条件后需要重置游标。" }] },
		open: { handle: "demo", models: [model], state }, poll: { state }, ping: {},
	};
	const assets = ["editor.js", "git-sync.js", "console.js", "editor.css", "git-sync.css", "ui.js", "chat.js", "composer.js", "files.js", "images.js", "timeline.js", "app.js", "ink.css", "composer.css", "files.css", "timeline.css", "icon.svg", "manifest.webmanifest"];
	await page.route("**/*", async route => {
		const { origin, pathname } = new URL(route.request().url());
		if (origin === "https://composer.invalid") {
			if (pathname === "/") return route.fulfill({ path: fileURLToPath(new URL("../index.html", import.meta.url)) });
			if (assets.includes(pathname.slice(1))) return route.fulfill({ path: fileURLToPath(new URL(`..${pathname}`, import.meta.url)) });
			if (pathname.startsWith("/api/") && Object.hasOwn(replies, pathname.slice(5))) return route.fulfill({ json: replies[pathname.slice(5)] });
		}
		errors.push(pathname);
		return route.abort();
	});
	await page.addInitScript(mode => {
		window.runs = [];
		class Speech {
			constructor() { if (mode === "local") this.processLocally = false; }
			start() {
				const result = this.onresult, fail = this.onerror, end = this.onend;
				runs.push({ local: this.processLocally, lang: this.lang,
					result: (transcript, isFinal = true) => result({ results: [{ 0: { transcript }, isFinal }] }),
					fail: error => fail({ error }), end });
			}
			stop() { runs.at(-1).stopped = true; }
			abort() { runs.at(-1).aborted = true; }
		}
		window.SpeechRecognition = mode === "local" ? Speech : undefined;
		window.webkitSpeechRecognition = mode === "remote" ? Speech : undefined;
	}, mode);
	await page.goto("https://composer.invalid/");
	const button = name => page.getByRole("button", { name, exact: true });
	const click = name => button(name).click();
	await click("分页检查");
	await expect(button("选择模型")).toBeEnabled();
	const field = page.getByRole("textbox", { name: "消息", exact: true });
	const shot = name => page.screenshot({ path: fileURLToPath(new URL(`../test-results/composer-${name}.png`, import.meta.url)), animations: "disabled" });
	return { page, field, click, button, shot, replies };
}

const shortcuts = "快捷指令与常用提示词";
const consent = "同意并开始本次听写";

test("快捷指令替换选区，模板接在光标处，保留后文和草稿，不发送", async t => {
	const { page, field, click, button, shot } = await fixture(t);
	await field.fill("前文旧内容后文");
	await field.evaluate(node => node.setSelectionRange(2, 5));
	await click(shortcuts);
	await shot("shortcuts-320");
	await click("总结进度");
	await expect(field).toBeFocused();
	await expect(field).toHaveValue("前文请总结当前进度，列出已完成和待办事项。后文");
	await click(shortcuts);
	await click("排查问题");
	assert.match(await field.inputValue(), /^前文请总结当前进度，列出已完成和待办事项。.*原因.*\n后文$/s);
	assert.ok(await field.evaluate(node => node.selectionStart === node.value.length - 2 && node.rows > 1));
	await expect(button("发送")).toBeEnabled();
	await click("返回会话");
	await click("第二个会话");
	await expect(field).toHaveValue("");
	await click(shortcuts);
	await click("继续上一步");
	assert.match(await field.inputValue(), /^请继续/);
	await click("返回会话");
	await click("只读会话");
	await expect(button(shortcuts)).toHaveCount(0);
	await expect(button("语音输入")).toHaveCount(0);
});

test("本机听写只插入最终文本，结束后忽略重复结果，失败不自动转在线", async t => {
	const { page, click, field, button, shot } = await fixture(t);
	await field.fill("前后");
	await field.evaluate(node => node.setSelectionRange(1, 1));
	await click("语音输入");
	await click("开始本机听写");
	await shot("listening-320");
	assert.deepEqual(await page.evaluate(() => runs.map(r => [r.local, r.lang])), [[true, "zh-CN"]]);
	await page.evaluate(() => runs[0].result("临时", false));
	await expect(field).toHaveValue("前后");
	await click("结束听写");
	assert.ok(await page.evaluate(() => runs[0].stopped));
	await page.evaluate(() => { runs[0].result("中"); runs[0].result("重复"); runs[0].end(); });
	await expect(field).toHaveValue("前中后");
	await expect(button("发送")).toBeEnabled();
	await click("语音输入");
	await click("开始本机听写");
	await page.evaluate(() => runs[1].fail("language-not-supported"));
	await expect(button(consent)).toBeVisible();
	assert.equal(await page.evaluate(() => runs.length), 2);
	await click("使用系统键盘");
	await expect(field).toBeFocused();
});

test("浏览器可能外传音频时逐次征求同意，拒绝权限后提供系统听写指引", async t => {
	const { page, click, button, field, shot } = await fixture(t, "remote");
	await page.evaluate(() => document.documentElement.dataset.theme = "dark");
	await click("语音输入");
	await expect(page.getByText(/音频.*发送.*服务/)).toBeVisible();
	await shot("consent-dark-320");
	await click("关闭");
	assert.equal(await page.evaluate(() => runs.length), 0);
	await click("语音输入");
	await click(consent);
	await page.evaluate(() => runs[0].fail("not-allowed"));
	await expect(page.getByText(/系统键盘.*麦克风/)).toBeVisible();
	await click("使用系统键盘");
	await expect(field).toBeFocused();
	await click("语音输入");
	await expect(button(consent)).toBeVisible();
	assert.equal(await page.evaluate(() => runs.length), 1);
	await click(consent);
	await page.evaluate(() => { runs[0].result("过期"); runs[1].result("第二次听写"); });
	await expect(field).toHaveValue("第二次听写");
});

test("没有识别能力时给出系统键盘听写指引，原输入仍可编辑", async t => {
	const { page, click, field, button } = await fixture(t, "none");
	await click("语音输入");
	await expect(page.getByText(/系统键盘.*麦克风/)).toBeVisible();
	await expect(button(consent)).toHaveCount(0);
	await click("使用系统键盘");
	await page.keyboard.insertText("键盘输入");
	await expect(field).toHaveValue("键盘输入");
});

test("取消、锁屏、页面离开、切换和移除后终止听写，迟到回调不影响新对话", async t => {
	const { page, field, click } = await fixture(t);
	await field.fill("保留草稿");
	const listen = async () => { await click("语音输入"); await click("开始本机听写"); };
	for (const reason of ["close", "visibilitychange", "pagehide", "back"]) {
		await listen();
		if (reason === "close") await page.keyboard.press("Escape");
		else await page.evaluate(reason => {
			if (reason === "back") document.querySelector(".chat-head button").click();
			else if (reason === "pagehide") window.dispatchEvent(new PageTransitionEvent("pagehide"));
			else {
				Object.defineProperty(document, "hidden", { value: true, configurable: true });
				document.dispatchEvent(new Event("visibilitychange"));
				delete document.hidden;
			}
		}, reason);
		await expect(page.locator("dialog")).toBeHidden();
		assert.ok(await page.evaluate(() => runs.at(-1).aborted), reason);
		await page.evaluate(() => runs.at(-1).result("已取消"));
		if (reason === "back") await click("返回当前对话");
		await expect(field).toHaveValue("保留草稿");
	}
	await listen();
	await page.evaluate(() => document.querySelectorAll(".session")[1].click());
	await expect(field).toHaveValue("");
	assert.ok(await page.evaluate(() => runs.at(-1).aborted));
	await listen();
	await page.evaluate(() => { runs.at(-2).result("上个会话"); runs.at(-2).end(); });
	await expect(page.locator("dialog")).toBeVisible();
	await page.evaluate(() => document.querySelector(".session").click());
	await expect(field).toHaveValue("保留草稿");
	assert.ok(await page.evaluate(() => runs.at(-1).aborted));
	await page.evaluate(() => runs.at(-1).result("已移除"));
	await expect(field).toHaveValue("保留草稿");
});

test("等待回答时清理听写并隐藏工具，恢复编辑后保留原文", async t => {
	const { page, field, click, button, replies } = await fixture(t);
	await field.fill("原文");
	await click("语音输入");
	await click("开始本机听写");
	replies.poll = { state: { streaming: true, dialog: { id: "q", kind: "plan", title: "部署计划", steps: ["复查"] } } };
	await page.evaluate(() => window.dispatchEvent(new Event("online")));
	await expect(button("批准计划")).toBeVisible();
	await expect(button(shortcuts)).toBeHidden();
	await expect(button("语音输入")).toBeHidden();
	await expect(button("停止生成")).toBeVisible();
	assert.ok(await page.evaluate(() => runs.at(-1).aborted));
	replies.poll = replies.open;
	await page.evaluate(() => { runs[0].result("旧结果"); window.dispatchEvent(new Event("online")); });
	await expect(button(shortcuts)).toBeEnabled();
	await expect(field).toHaveValue("原文");
});

test("动态只读中止听写并卸下编辑操作，恢复权限只重新连接，迟到发送回执不清草稿", async t => {
	const { page, field, click, button, replies } = await fixture(t);
	let sends = 0, opens = 0;
	const pending = Promise.withResolvers();
	await page.route("**/api/send", async route => { sends++; await pending.promise; await route.fulfill({ json: { ok: true } }); });
	page.on("request", request => { if (request.url().endsWith("/api/open")) opens++; });
	const rights = async readOnly => {
		replies.ping.rights = { readOnly };
		await page.evaluate(() => window.dispatchEvent(new Event("permissionchange")));
		if (readOnly) {
			await expect(page.getByText("只读 · 仅可查看历史消息")).toBeVisible();
			await expect(page.locator(".composer")).toHaveCount(0);
			await expect(button("重新编辑")).toHaveCount(0);
		} else {
			await expect(button("选择模型")).toBeEnabled();
			await expect(button("重新编辑")).toHaveCount(replies.open.events ? 2 : 1);
			await expect(button("预览图片")).toBeVisible();
			await expect(field).toHaveValue("未确认");
		}
	};
	await field.fill("未确认");
	await page.locator('input[type="file"]').setInputFiles({ name: "demo.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") });
	await expect(button("预览图片")).toBeVisible();
	await click("语音输入");
	await click("开始本机听写");
	await rights(true);
	assert.ok(await page.evaluate(() => runs[0].aborted));
	assert.equal(opens, 0);
	await rights(false);
	await page.evaluate(() => runs[0].result("已失效"));
	await expect(field).toHaveValue("未确认");
	await click("发送");
	await expect.poll(() => sends).toBe(1);
	await rights(true);
	replies.open.events = [{ kind: "user_message", text: "未确认", imageCount: 1 }];
	await rights(false);
	const response = page.waitForResponse("**/api/send");
	pending.resolve();
	await (await response).finished();
	await expect(field).toHaveValue("未确认");
	await expect(button("发送")).toBeEnabled();
	assert.equal(opens, 2);
	assert.equal(sends, 1);
});

test("长模型名、双主题、键盘高度与 760/761 断点均保留操作和滚动范围", async t => {
	const { page, field, click, button, shot } = await fixture(t);
	await field.fill("请复查以下变更。\n".repeat(6));
	for (const [width, height] of [[320, 640], [390, 844], [760, 720], [761, 720], [1280, 800], [390, 355], [320, 640]]) {
		await page.setViewportSize({ width, height });
		for (const theme of ["light", "dark"]) {
			await page.emulateMedia({ colorScheme: theme });
			await expect(button("发送")).toBeInViewport({ ratio: 1 });
			assert.ok(await page.evaluate(() => {
				const dock = document.querySelector(".dock");
				const buttons = [...dock.querySelectorAll(".tools button:not([hidden])")];
				const text = dock.querySelector("textarea");
				const style = getComputedStyle(text);
				const rows = (text.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)) / parseFloat(style.lineHeight);
				return Number.isInteger(rows) && dock.scrollWidth <= dock.clientWidth && document.documentElement.scrollWidth <= innerWidth && buttons.length === 6 &&
					buttons.every(node => node.offsetHeight >= 44 && node.offsetWidth >= 44 && node.getBoundingClientRect().right <= innerWidth);
			}), `${width}×${height} ${theme}`);
			if (theme === (width === 390 || width === 761 ? "dark" : "light")) await shot(`${width}-${height}`);
		}
		if (height === 355) {
			await click(shortcuts);
			await button("补充测试").scrollIntoViewIfNeeded();
			await expect(button("补充测试")).toBeInViewport({ ratio: 1 });
			await shot("scroll-390-355");
			await click("关闭");
		}
	}
});
