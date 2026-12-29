import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { chromium, expect } from "@playwright/test";

const files = {
	"/": "text/html", "/ink.css": "text/css", "/manifest.webmanifest": "application/manifest+json", "/icon.svg": "image/svg+xml",
	...Object.fromEntries(["app", "ui", "chat", "timeline", "files"].map(key => [`/${key}.js`, "text/javascript"])),
};
const base = "https://workbench.invalid";
const model = { provider: "Demo", name: "Atlas", id: "atlas", reasoning: true };
const other = { ...model, name: "Lumen", id: "lumen" };
const state = { status: "ready", streaming: false, model, thinkingLevel: "medium" };
const project = { id: "demo", name: "Field Notes" };
const items = [
	{ kind: "user", id: "question", text: "检查一下列表页的加载逻辑。" },
	{ kind: "assistant", id: "answer", blocks: [
		{ type: "thinking", text: "先检查请求参数和分页游标。" },
		{ type: "tool", id: "read", name: "read", summary: "src/feed.ts", done: true, result: "C:\\Users\\private\\demo\\feed.ts" },
		{ type: "text", text: "**分页逻辑正常**，但筛选条件改变时要重置游标。\n\n```ts\nconst next = result.cursor;\nif (queryChanged) resetPage();\n```\n\n- 保留上一次结果\n- 取消过期请求" },
	] },
];
const sessions = Array.from({ length: 53 }, (_, i) => ({
	id: `s${i}`, projectId: project.id, title: ["列表页的加载逻辑", "复查界面布局和间距", "更新移动端登录状态", "兼容性检查", "非常长的会话名称".repeat(10)][i] || `记录 ${i}`,
	updatedAt: 1765180000000 - 12000000 * i, backend: i % 2 ? "acp" : "pi", readOnly: i === 3,
}));

// All HTTP(S), including assets, is fulfilled in-process. No server, browser profile or real account.
async function fixture(t, options = {}) {
	const assets = new Map(await Promise.all(Object.keys(files).map(async path => [path, await readFile(new URL(`..${path === "/" ? "/index.html" : path}`, import.meta.url))])));
	const browser = await chromium.launch({ headless: true });
	const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: "zh-CN", serviceWorkers: "block" });
	const errors = [];
	t.after(async () => { await browser.close(); assert.deepEqual(errors, []); });
	page.on("pageerror", e => errors.push(e.message));
	page.on("console", m => { if (/content security policy/i.test(m.text())) errors.push(m.text()); });
	const calls = [];
	const events = [];
	let authorized = !options.pair;
	let cursor = 0;
	let current = { ...state };
	let handle = 0;
	const api = {
		projects: () => authorized ? { name: "Studio", projects: [project, ...Array.from({ length: 60 }, (_, i) => ({ id: `p${i}`, name: `Workshop ${i}` }))], acp: true, acpTools: [{ id: "demo-tool", name: "Demo Tool" }], readOnly: options.readOnly } : 401,
		pair: () => ({ ticket: "fixture", number: "012345" }),
		confirm: () => { authorized = true; return { ok: true }; },
		ping: () => authorized ? { ok: true } : 401,
		logout: () => { authorized = false; return { ok: true }; },
		sessions: ({ offset = 0, query = "" }) => {
			const list = sessions.filter(s => s.title.includes(query));
			return { sessions: list.slice(offset, offset + 50), total: list.length };
		},
		history: ({ beforeIndex }) => ({ items: beforeIndex ? [{ kind: "user", id: "early", text: "早期记录" }] : items, start: beforeIndex ? 0 : 1, hasMore: !beforeIndex, total: 3, cwd: "/home/private/project" }),
		open: () => ({ handle: `h${++handle}`, cursor, events: [], models: [model, other], state: current }),
		poll: () => {
			const batch = events.splice(0);
			cursor += batch.length;
			return { cursor, events: batch, state: current };
		},
		model: () => ({ state: current = { ...current, model: other } }),
		thinking: ({ level }) => ({ state: current = { ...current, thinkingLevel: level } }),
		send: () => {
			current = { ...current, streaming: true, status: "streaming", todos: [{ id: "a", text: "检查分页", status: "running" }] };
			events.push({ kind: "assistant_start", id: "live" }, { kind: "text_delta", delta: "正在核对" },
				{ kind: "toolcall", id: "check", name: "test" }, { kind: "tool_update", toolCallId: "check", preview: "found" },
				{ kind: "permission_request", id: "req", title: "运行测试", options: [{ optionId: "once", name: "仅本次允许" }, { optionId: "deny", name: "拒绝" }] });
			return { ok: true };
		},
		permission: () => { events.push({ kind: "permission_resolved", id: "req" }, { kind: "tool_end", toolCallId: "check", preview: "完成测试" }); return { ok: true }; },
		abort: () => { current = state; events.push({ kind: "settled", aborted: true }); return { ok: true }; },
		tree: ({ path }) => ({ entries: path ? [{ isDir: false, name: "feed.ts", path: "src/feed.ts" }] : [{ isDir: true, name: "src", path: "src" }] }),
		read: () => ({ content: "<img src=x onerror=alert(1)>\n/home/private/project", truncated: true }),
		git: () => ({ isRepo: true, branch: "main", files: [{ path: "src/feed.ts", status: "M" }] }),
		diff: () => ({ diff: "@@ -1 +1 @@\n-const stale = true;\n+const stale = false;" }),
	};
	await page.route("**/*", async route => {
		const request = route.request();
		const { origin, pathname } = new URL(request.url());
		if (origin === base && assets.has(pathname)) return route.fulfill({ contentType: files[pathname] + "; charset=utf-8", body: assets.get(pathname), headers: { "Content-Security-Policy": "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; img-src 'self' data: blob:", "Referrer-Policy": "no-referrer" } });
		const op = pathname.slice(5);
		if (origin !== base || !pathname.startsWith("/api/") || !Object.hasOwn(api, op) || request.method() !== "POST") {
			errors.push(request.url()); return route.abort();
		}
		if (await request.headerValue("origin") !== base) errors.push(`Origin missing: ${op}`);
		const body = request.postDataJSON();
		calls.push({ op, body });
		const result = await api[op](body);
		if (result === 0) return route.abort();
		if (typeof result === "number") return route.fulfill({ status: result, json: { error: "请求未完成" } });
		return route.fulfill({ json: result });
	});
	const button = name => page.getByRole("button", { name, exact: true });
	const click = name => button(name).click({ timeout: 3500 });
	const shot = async (name, width = 390, height = 844) => {
		await page.setViewportSize({ width, height });
		await page.screenshot({ path: fileURLToPath(new URL(`../test-results/${name}.png`, import.meta.url)), animations: "disabled" });
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	};
	await page.goto(base + (options.hash || "/"));
	return { page, button, click, shot, api, events, calls: op => calls.filter(c => c.op === op).map(c => c.body) };
}

test("扫码清除片段、核对、退出、手动配对，收藏只存 origin", async t => {
	const { page, click, shot, calls, api } = await fixture(t, { pair: true, hash: "/#pair=00112233" });
	await expect(page.getByText("012345")).toBeVisible();
	assert.equal(page.url(), base + "/");
	assert.equal(calls("pair")[0].code, "00112233");
	await expect(page.getByText("列表页的加载逻辑")).toBeVisible();
	await click("管理电脑");
	await page.getByLabel("电脑地址").fill("https://studio.invalid/path?key=test#secret");
	await click("收藏");
	assert.equal(await page.getByText("https://studio.invalid", { exact: true }).count(), 1);
	assert.deepEqual(await page.evaluate(() => Object.values(localStorage).flatMap(JSON.parse)), ["https://studio.invalid"]);
	await click("退出登录");
	await shot("pair", 320, 640);
	api.confirm = () => ({ pending: true });
	await page.getByLabel("配对码").fill("00003333");
	await click("请求配对");
	await expect(page.getByText("012345")).toBeVisible();
	assert.equal(calls("pair")[1].code, "00003333");
});

test("项目和会话搜索分页、历史、只读设备、文件与 Git", async t => {
	const { page, click, shot, calls, button } = await fixture(t, { readOnly: true });
	await click("切换项目");
	await click("更多项目");
	await page.getByLabel("搜索项目").fill("Workshop 59");
	await expect(page.getByText("Workshop 59")).toBeVisible();
	await click("关闭");
	await click("更多会话");
	await expect(page.getByText("记录 52")).toBeAttached();
	assert.equal(calls("sessions").at(-1).offset, 50);
	await page.getByLabel("搜索会话").fill("登录");
	await page.getByText("更新移动端登录状态").click();
	await click("更早消息");
	await expect(page.getByText("早期记录")).toBeVisible();
	assert.equal(calls("history").at(-1).beforeIndex, 1);
	assert.equal(calls("open").length, 0);
	await expect(button("发送")).toBeHidden();
	await click("项目文件");
	await page.getByText("src", { exact: true }).click();
	await page.getByText("feed.ts", { exact: true }).click();
	await expect(page.getByText(/<img src=x/)).toBeVisible();
	assert.equal(await page.locator("dialog img").count(), 0);
	assert.doesNotMatch(await page.locator("body").innerText(), /private/);
	await click("Git");
	await page.getByRole("dialog").getByRole("button", { name: "src/feed.ts", exact: true }).click();
	await expect(page.getByText("+const stale = false;")).toBeVisible();
	await shot("diff", 320, 640);
});

test("续聊、响应式、图片发送、模型和思考、流式审批及停止", async t => {
	const { page, button, click, calls, shot } = await fixture(t);
	await expect(page.getByText("列表页的加载逻辑")).toBeVisible();
	await shot("sessions");
	await page.getByText("列表页的加载逻辑").click();
	await expect(page.locator("pre code")).toContainText("resetPage");
	await expect(button("选择模型")).toBeEnabled();
	assert.deepEqual(calls("open")[0], { projectId: "demo", sessionId: "s0" });
	await shot("chat-320", 320, 640);
	await page.locator("summary").first().click();
	await page.locator("summary").nth(1).click();
	await expect(page.getByText("先检查请求参数和分页游标。")).toBeVisible();
	assert.doesNotMatch(await page.locator("body").innerText(), /private/);
	await shot("expanded");
	for (const width of [760, 761, 390]) {
		await shot(`responsive-${width}`, width, width === 390 ? 355 : 720);
		await expect(button("发送")).toBeInViewport({ ratio: 1 });
		await expect(page.getByLabel("搜索会话")).toHaveCount(1);
		assert.equal(await page.getByLabel("搜索会话").isVisible(), width > 760);
	}
	await page.emulateMedia({ colorScheme: "dark" });
	await shot("desktop", 1280, 800);
	await page.setViewportSize({ width: 390, height: 844 });
	await click("选择模型");
	await page.getByText("Lumen", { exact: true }).click();
	await click("思考强度");
	await page.getByText("高", { exact: true }).click();
	await page.locator('input[type=file]').setInputFiles({ name: "pic.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") });
	await page.getByRole("textbox", { name: "消息", exact: true }).fill("继续");
	await expect(button("发送")).toBeEnabled();
	await button("发送").evaluate(node => { node.click(); node.click(); });
	await expect(page.getByText("正在核对")).toBeVisible();
	assert.equal(calls("send").length, 1);
	assert.equal(calls("model")[0].modelId, "lumen");
	assert.equal(calls("thinking")[0].level, "high");
	assert.equal(calls("send")[0].images[0].mimeType, "image/png");
	await shot("approval");
	await click("仅本次允许");
	await expect(page.getByText("完成测试")).toBeAttached();
	assert.equal(calls("permission")[0].optionId, "once");
	await click("停止生成");
	await expect(page.getByText("已停止生成")).toBeVisible();
	assert.equal(calls("abort").length, 1);
});

test("新建 ACP、断线保持请求 ID、410 恢复、401 清空工作台", async t => {
	const { api, page, calls, click, button } = await fixture(t);
	await click("新建会话");
	await click("Demo Tool");
	await expect(button("选择模型")).toBeEnabled();
	assert.equal(calls("open")[0].acpToolId, "demo-tool");
	assert.equal(calls("open")[0].backend, "acp");
	assert.ok(calls("open")[0].draftId);
	api.send = () => 0;
	await page.getByRole("textbox", { name: "消息", exact: true }).fill("消息");
	await click("发送");
	await expect(button("发送")).toBeEnabled();
	await click("发送");
	await expect.poll(() => calls("send").length).toBe(2);
	assert.ok(calls("send")[0].requestId);
	assert.equal(calls("send")[0].requestId, calls("send")[1].requestId);
	api.poll = ({ handle }) => handle === "h1" ? 410 : 401;
	await expect(page.getByLabel("配对码")).toBeVisible({ timeout: 7500 });
	assert.deepEqual(calls("open")[0], calls("open")[1]);
	assert.equal(calls("send").length, 2);
	assert.equal(await page.getByText("列表页的加载逻辑").count(), 0);
});

test("pi 提问、计划、断网恢复、重复确认保护", async t => {
	const { api, page, calls, click, shot } = await fixture(t);
	const ask = { kind: "ask", id: "ask", questions: [
		{ question: "选择主题", options: ["浅色", "深色"], multiple: false },
		{ question: "校验哪些视口？", options: ["手机", "桌面"], multiple: true },
	] };
	const plan = { kind: "plan", id: "plan", title: "确认方案", steps: ["调整主题", "复查视口"] };
	let dialog = ask;
	const snapshot = () => ({ ...state, status: "streaming", streaming: true, dialog });
	api.open = () => ({ state: snapshot(), events: [], handle: "task", cursor: 12, liveMessages: [
		{ id: "q", kind: "user", text: "帮我适配深色主题" },
		{ id: "a", kind: "assistant", streaming: true, blocks: [{ type: "text", text: "正在" }] },
	] });
	api.poll = ({ since }) => {
		if (calls("poll").length === 1) return 0;
		return { cursor: 13, events: since === 12 ? [{ kind: "text_delta", delta: "处理" }] : [], state: snapshot() };
	};
	api.answer = () => { dialog = dialog === ask ? plan : null; return { ok: true }; };
	await click("新建会话");
	await click("pi");
	await page.getByText("深色", { exact: true }).click();
	await page.getByText("手机", { exact: true }).click();
	await page.getByText("桌面", { exact: true }).click();
	await expect(page.getByText("正在处理")).toBeVisible({ timeout: 7000 });
	assert.deepEqual(calls("poll").slice(0, 2).map(p => p.since), [12, 12]);
	await shot("ask");
	await expect(page.getByRole("button", { name: "提交回答" })).toBeInViewport({ ratio: 1 });
	await click("提交回答");
	await click("批准计划");
	await expect.poll(() => calls("answer").length).toBe(2);
	assert.deepEqual(calls("answer"), [
		{ id: "ask", handle: "task", answer: [["深色"], ["手机", "桌面"]] },
		{ id: "plan", handle: "task", answer: true },
	]);
});

test("仅会话只读、ACP 续聊、过期轮询不污染新会话、图片限额", async t => {
	const { api, page, calls, click, button } = await fixture(t);
	await click("兼容性检查");
	await expect(page.getByText(/仅可查看历史/)).toBeVisible();
	assert.equal(calls("open").length, 0);
	await click("返回会话");
	await click("复查界面布局和间距");
	await expect(button("选择模型")).toBeEnabled();
	assert.equal(calls("open")[0].sessionId, "s1");
	await expect(button("添加图片")).toBeDisabled();
	let release;
	const late = new Promise(resolve => { release = resolve; });
	api.poll = ({ handle }) => handle === "h1" ? late : { cursor: 1, state, events: [] };
	await expect.poll(() => calls("poll").length).toBe(1);
	await click("返回会话");
	await click("列表页的加载逻辑");
	await expect(button("选择模型")).toBeEnabled();
	await expect(button("添加图片")).toBeEnabled();
	const file = { name: "example.png", mimeType: "image/png", buffer: Buffer.alloc(4) };
	await page.locator('input[type="file"]').setInputFiles(Array(5).fill(file));
	await expect(page.getByText(/最多 4 张/)).toBeVisible();
	await expect(button("发送")).toBeDisabled();
	release({ cursor: 1, events: [{ kind: "text_delta", delta: "旧会话迟到消息" }], state });
	await expect.poll(() => calls("poll").at(-1)?.handle).toBe("h2");
	await expect(page.getByText("旧会话迟到消息")).toHaveCount(0);
});
