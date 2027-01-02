import assert from "node:assert/strict";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { chromium, expect } from "@playwright/test";

// Exercise the real chat lifecycle without a server, browser speech service or microphone.
async function fixture(t, mode = "local", items) {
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
		history: { items: items || [{ kind: "user", text: "检查一下分页逻辑。" }, { kind: "assistant", text: "切换筛选条件后需要重置游标。" }] },
		open: { handle: "demo", models: [model], state }, poll: { state }, ping: {},
	};
	const assets = ["editor.js", "git-sync.js", "console.js", "editor.css", "git-sync.css", "ui.js", "chat.js", "composer.js", "files.js", "images.js", "timeline.js", "app.js", "ink.css", "composer.css", "files.css", "timeline.css", "icon.svg", "manifest.webmanifest"];
	await page.route("**/*", async route => {
		const { origin, pathname } = new URL(route.request().url());
		if (origin === "https://composer.invalid") {
			if (pathname === "/") return route.fulfill({ path: fileURLToPath(new URL("../index.html", import.meta.url)) });
			if (assets.includes(pathname.slice(1))) return route.fulfill({ path: fileURLToPath(new URL(`..${pathname}`, import.meta.url)) });
			if (pathname === "/api/stream") return route.fulfill({ status: 404, json: {} });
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
	const directory = process.env.PIDECK_MOBILE_SHOTS || fileURLToPath(new URL("../test-results/", import.meta.url));
	const shot = name => page.screenshot({ path: join(directory, `composer-${name}.png`), animations: "disabled" });
	return { page, field, click, button, shot, replies };
}

const shortcuts = "快捷指令与常用提示词";
const offer = { kind: "assistant", text: "已检查分页逻辑。是否需要我运行测试？" };

test("快捷回复优先结尾提问，忽略路径、否定、代码、引用和思考内容", async t => {
	const { page } = await fixture(t, "local", [{ kind: "assistant", text: "已保存 /home/example/是否提交？" }]);
	await expect(page.locator(".quick-replies button")).toHaveCount(0);
	const choices = await page.evaluate(async () => {
		const { composerTools } = await import("/composer.js");
		const tools = composerTools(document.createElement("textarea"));
		return ["**是否提交？**", "已提交，要推送吗？", "是否提交？是否运行测试？", "要我继续吗？", "需要我举个例子吗？",
			"暂时不要提交。", "要不要提交表单？", "`是否提交？`", "> 是否提交？", "```md\n是否提交？\n```", "<think>要我继续吗？</think>", "下面是示例。\n~~~\n是否提交？"].map(text => {
			tools.suggest(text);
			return [...tools.replies.children].map(button => button.textContent);
		});
	});
	assert.deepEqual(choices, [["提交", "提交并推送"], ["推送"], ["运行测试", "补充用例"], ["继续"], ["举个例子", "展开讲讲"], [], [], [], [], [], [], []]);
});

test("快捷回复追加到草稿末尾，允许编辑，不自动发送，切换只读后旧按钮失效", async t => {
	const { page, field, click, button, replies } = await fixture(t, "local", [offer]);
	const run = button("快捷回复：运行测试");
	await expect(run).toBeVisible();
	await field.fill("先保留原文");
	await field.selectText();
	await run.click();
	await expect(field).toBeFocused();
	await expect(field).toHaveValue("先保留原文\n请运行与本次改动直接相关的测试，说明结果和未覆盖的部分。");
	await page.keyboard.insertText("仅检查分页。");
	assert.ok((await field.inputValue()).endsWith("部分。仅检查分页。"));
	await expect(button("发送")).toBeEnabled();
	await field.fill("");
	const stale = await run.elementHandle();
	replies.ping.rights = { readOnly: true };
	await page.evaluate(() => window.dispatchEvent(new Event("permissionchange")));
	await expect(page.locator(".composer")).toHaveCount(0);
	await expect(run).toHaveCount(0);
	await stale.evaluate(node => node.click());
	replies.ping.rights = { readOnly: false };
	await page.evaluate(() => window.dispatchEvent(new Event("permissionchange")));
	await expect(run).toBeVisible();
	await expect(field).toHaveValue("");
	await click("返回会话");
	await click("只读会话");
	await expect(page.locator(".assistant")).toBeVisible();
	await expect(run).toHaveCount(0);
});

test("快捷回复只看当前轮最后正文，生成、审批和中断时不显示", async t => {
	const { page, button, replies } = await fixture(t, "local", [offer]);
	const quick = page.getByRole("button", { name: /^快捷回复/ });
	const poll = async (events, extra = {}) => {
		replies.poll = { state: { ...replies.open.state, ...extra }, events };
		const response = page.waitForResponse("**/api/poll");
		await page.evaluate(() => window.dispatchEvent(new Event("online")));
		await (await response).finished();
	};
	await expect(quick).toHaveCount(2);
	await poll([{ kind: "permission_request", id: "p", options: [] }]);
	await expect(page.getByText("工具请求授权")).toBeVisible();
	await expect(quick).toHaveCount(0);
	await poll([{ kind: "permission_resolved", id: "p" }, { kind: "user_message", text: "重新检查" }]);
	await expect(page.getByText("重新检查")).toBeVisible();
	await expect(quick).toHaveCount(0);
	await poll([{ kind: "text_delta", delta: "要继续吗？" }], { streaming: true });
	await expect(button("停止生成")).toBeVisible();
	await expect(quick).toHaveCount(0);
	await poll([], { streaming: true, dialog: { kind: "plan", id: "d", title: "检查计划", steps: [] } });
	await expect(button("批准计划")).toBeVisible();
	await expect(quick).toHaveCount(0);
	await poll([{ kind: "assistant_end", blocks: [{ type: "text", text: "是否继续？" }, { type: "tool", id: "t", result: offer.text }] }, { kind: "settled" }]);
	await expect(page.locator(".tool")).toBeVisible();
	await expect(quick).toHaveCount(0);
	await poll([{ kind: "assistant_end", blocks: [{ type: "text", text: "是否提交？" }, { type: "text", text: "测试失败。" }] }]);
	await expect(button("快捷回复：排查原因")).toBeVisible();
	await expect(quick).toHaveCount(1);
	await poll([{ kind: "settled", aborted: true }]);
	await expect(page.getByText("已停止生成")).toBeVisible();
	await expect(quick).toHaveCount(0);
});

test("加载更早消息后首次命中时，分页的滚动补偿不覆盖查找定位", async t => {
	const { page, click, replies } = await fixture(t);
	replies.history = { hasMore: true, start: 12, items: Array.from({ length: 15 }, () => ({ kind: "assistant", text: "普通消息" })) };
	await click("返回会话");
	await click("第二个会话");
	await click("查找消息");
	await page.getByRole("searchbox").fill("目标");
	await expect(page.getByText("无匹配")).toBeVisible();
	replies.history = { items: [{ kind: "user", text: "目标" }, ...replies.history.items] };
	await click("更早消息");
	await expect(page.getByText("目标", { exact: true })).toBeInViewport({ ratio: 1 });
});

test("已加载消息查找、返回最新和快捷回复在窄屏与键盘高度下可用", async t => {
	const items = Array.from({ length: 80 }, (_, i) => ({ kind: "assistant", text: `第 ${i + 1} 轮检查完成。` }));
	items[2].text = "分页检查记录。\n".repeat(100) + "首个锚点。";
	items[20] = { kind: "user", text: "请检查第二个锚点。" };
	items.push(offer);
	const { page, button, click, shot, replies } = await fixture(t, "local", items);
	const thread = page.locator(".thread");
	const field = page.getByRole("searchbox", { name: "查找已加载消息" });
	await expect(button("回到最新")).toBeHidden();
	await shot("replies-320");
	await expect(button("快捷回复：运行测试")).toBeInViewport();
	await click("查找消息");
	await expect(field).toBeFocused();
	await field.fill("锚点");
	await expect(page.getByText("请检查第二个锚点。")).toBeInViewport();
	await click("上一条匹配");
	const hit = page.getByText(/首个锚点/);
	await expect(hit).toBeInViewport();
	for (const [width, height, theme] of [[320, 640, "light"], [390, 844, "dark"], [760, 720, "light"], [761, 720, "dark"], [390, 355, "dark"]]) {
		await page.setViewportSize({ width, height });
		await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
		await click("下一条匹配");
		await expect(page.getByText("请检查第二个锚点。")).toBeInViewport({ ratio: 1 });
		await expect(button("回到最新")).toBeInViewport({ ratio: 1 });
		await expect(button("发送")).toBeInViewport({ ratio: 1 });
		await shot(`find-${width}-${height}`);
		assert.deepEqual(await page.locator(".stage").evaluate(node => {
			const small = [...node.querySelectorAll("header .square, [role=search] button, .quick-replies button")].filter(b => b.offsetWidth && (b.offsetWidth < 44 || b.offsetHeight < 44));
			return [node.scrollWidth - node.clientWidth, ...small.map(b => [b.title, b.offsetWidth, b.offsetHeight])];
		}), [0]);
		await click("上一条匹配");
	}
	await click("关闭查找");
	const top = await thread.evaluate(node => node.scrollTop);
	replies.poll = { state: { streaming: true }, events: [{ kind: "text_delta", delta: "新的回复。" }] };
	await page.evaluate(() => window.dispatchEvent(new Event("online")));
	await expect(button("停止生成")).toBeVisible();
	assert.equal(await thread.evaluate(node => node.scrollTop), top);
	await click("回到最新");
	await expect(page.getByText("新的回复。")).toBeInViewport();
	await expect(button("回到最新")).toBeHidden();
});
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

test("短键盘视口下模型选择面板利用可用高度且列表可滚动", async t => {
	const { page, click, button, shot, replies } = await fixture(t);
	replies.open.models = Array.from({ length: 12 }, (_, i) => ({
		name: i === 0 ? "Atlas" : `Long reasoning model ${String(i + 1).padStart(2, "0")}`,
		provider: `Provider ${i % 3 + 1}`,
		id: `provider-${i % 3 + 1}/long-reasoning-model-${i + 1}`,
	}));
	await click("返回会话");
	await click("第二个会话");
	await page.setViewportSize({ width: 390, height: 844 });
	await click("选择模型");
	const panel = page.locator("dialog .panel");
	const search = page.getByRole("searchbox", { name: "搜索模型" });
	const rows = page.locator("dialog .model-options > button");
	await expect(search).toBeVisible();
	await expect(rows).toHaveCount(12);
	await search.focus();
	// Some mobile keyboards shrink only the visual viewport, leaving innerHeight unchanged.
	await page.evaluate(() => {
		Object.defineProperty(visualViewport, "height", { configurable: true, value: 355 });
		visualViewport.dispatchEvent(new Event("resize"));
	});
	const layout = await panel.evaluate(node => {
		const { top, bottom } = node.getBoundingClientRect();
		const list = node.querySelector(".model-options");
		return { top, bottom, listHeight: list.clientHeight, listScroll: list.scrollHeight };
	});
	assert.ok(layout.top >= 0 && layout.top <= 12 && layout.bottom === 355, JSON.stringify(layout));
	assert.ok(layout.listHeight > 0 && layout.listScroll > layout.listHeight);
	await page.evaluate(() => {
		delete visualViewport.height;
		visualViewport.dispatchEvent(new Event("resize"));
	});
	await expect(panel).toBeInViewport({ ratio: 1 });
	assert.equal((await panel.boundingBox()).height > 355, true);
	await page.setViewportSize({ width: 390, height: 355 });
	await shot("model-390-355");
	await rows.last().scrollIntoViewIfNeeded();
	await expect(rows.last()).toBeInViewport({ ratio: 1 });
	await page.keyboard.press("Escape");
	await expect(button("选择模型")).toBeVisible();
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
