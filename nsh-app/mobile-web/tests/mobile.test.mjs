import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { chromium, expect } from "@playwright/test";

const files = {
	"/": "text/html", "/ink.css": "text/css", "/timeline.css": "text/css", "/files.css": "text/css", "/editor.css": "text/css", "/git-sync.css": "text/css", "/composer.css": "text/css", "/manifest.webmanifest": "application/manifest+json", "/icon.svg": "image/svg+xml",
	...Object.fromEntries(["app", "ui", "chat", "timeline", "images", "files", "composer", "editor", "git-sync", "console"].map(key => [`/${key}.js`, "text/javascript"])),
};
const defaultOrigin = "https://workbench.invalid";
const model = { provider: "Demo", name: "Atlas", id: "atlas", reasoning: true };
const other = { ...model, name: "Lumen", id: "lumen" };
const state = { status: "ready", streaming: false, model, thinkingLevel: "medium" };
const project = { id: "demo", ref: "F".repeat(43), name: "Field Notes" };
const items = [
	{ kind: "user", id: "question", text: "检查一下列表页的加载逻辑。" },
	{ kind: "assistant", id: "answer", blocks: [
		{ type: "thinking", text: "先检查请求参数和分页游标。" },
		{ type: "tool", id: "read", name: "read", summary: "src/feed.ts", done: true, result: "C:\\Users\\private\\demo\\feed.ts" },
		{ type: "text", text: "**分页逻辑正常**，但筛选条件改变时要重置游标。\n\n```ts\nconst next = result.cursor;\nif (queryChanged) resetPage();\n```\n\n- 保留上一次结果\n- 取消过期请求" },
	] },
];
const sessions = Array.from({ length: 53 }, (_, i) => ({
	ref: String(i).padStart(43, "0"), id: `s${i}`, projectId: project.id, title: ["列表页的加载逻辑", "复查界面布局和间距", "更新移动端登录状态", "兼容性检查", "非常长的会话名称".repeat(10)][i] || `记录 ${i}`,
	updatedAt: 1765180000000 - 12000000 * i, backend: i % 2 ? "acp" : "pi", readOnly: i === 3,
}));

// All HTTP(S), including assets, is fulfilled in-process. No server, browser profile or real account.
async function fixture(t, options = {}) {
	const base = options.origin || defaultOrigin;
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
		projects: () => authorized ? { scope: "one", name: "Studio", projects: [project, ...Array.from({ length: 60 }, (_, i) => ({ id: `p${i}`, ref: String(i).padStart(43, "p"), name: `Workshop ${i}` }))], acp: true, acpTools: [{ id: "demo-tool", name: "Demo Tool" }], readOnly: options.readOnly, ...(options.combinedOpen ? { caps: { combinedOpen: true } } : {}) } : 401,
		pair: () => ({ ticket: "fixture", number: "012345" }),
		confirm: () => { authorized = true; return { ok: true }; },
		ping: () => authorized ? { ok: true, scope: "one" } : 401,
		logout: () => { authorized = false; return { ok: true }; },
		tasks: () => ({ tasks: options.jobs || [] }),
		sessions: ({ offset = 0, query = "", selected }) => {
			const source = selected ? selected.map(ref => sessions.find(s => s.ref === ref)).filter(Boolean) : sessions;
			const list = source.filter(s => s.title.includes(query));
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
		if (origin === base && pathname === "/api/stream" && request.method() === "GET") {
			return api.stream ? api.stream(route, request) : route.fulfill({ status: 404, json: { error: "SSE unavailable in fixture" } });
		}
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
	if (options.notifications) await page.addInitScript(() => {
		window.alertLog = [];
		Object.defineProperty(window, "Notification", { value: {
			permission: "default", async requestPermission() { alertLog.push("permission"); return this.permission = "granted"; },
		} });
		Object.defineProperty(navigator, "serviceWorker", { value: Object.assign(new EventTarget(), {
			async register(path) { alertLog.push(path); },
			ready: Promise.resolve({ active: { postMessage(value) { alertLog.push(value); } } }),
		}) });
	});
	await page.addInitScript(() => { window.EventSource = undefined; });
	await page.goto(base + (options.hash || "/"));
	return { page, button, click, shot, api, events, calls: op => calls.filter(c => c.op === op).map(c => c.body) };
}

test("扫码清除片段、核对、退出、手动配对，收藏只存 origin", async t => {
	const { page, click, shot, calls, api } = await fixture(t, { pair: true, hash: "/#pair=00112233" });
	await expect(page.getByText("012345")).toBeVisible();
	assert.equal(page.url(), defaultOrigin + "/");
	assert.equal(calls("pair")[0].code, "00112233");
	await expect(page.getByText("列表页的加载逻辑")).toBeVisible();
	await click("设置");
	await page.getByLabel("电脑地址").fill("https://studio.invalid/path?key=test#secret");
	await click("收藏");
	assert.equal(await page.getByText("https://studio.invalid", { exact: true }).count(), 1);
	assert.deepEqual(await page.evaluate(() => Object.values(localStorage).flatMap(JSON.parse)), ["https://studio.invalid"]);
	await click("退出登录");
	await shot("pair", 320, 640);
	await click("连接与安装指南");
	await expect(page.getByText(/同一个 Tailscale 网络/).first()).toBeVisible();
	await shot("guide", 320, 640);
	await click("关闭");
	api.confirm = () => ({ pending: true });
	await page.getByLabel("配对码").fill("00003333");
	await click("请求配对");
	await expect(page.getByText("012345")).toBeVisible();
	assert.equal(calls("pair")[1].code, "00003333");
});

test("首页按结果和任务分组，跨页去重，打开成功后才已读，重载与搜索保留状态", async t => {
	const jobs = [
		{ ...sessions[0], status: "done" }, { ...sessions[2], status: "running" },
		{ ...sessions[1], status: "waiting" }, { ...sessions[52], status: "failed" },
		{ ...sessions[4], projectId: "p7", title: "别的项目", status: "running" },
	];
	const { page, api, button, click, shot } = await fixture(t, { jobs });
	const group = name => page.getByRole("region", { name, exact: true });
	const titles = name => group(name).locator(".session .clip");
	await expect(titles("未读")).toHaveText([sessions[0].title, sessions[52].title]);
	await expect(titles("进行中")).toHaveText([sessions[1].title, sessions[2].title]);
	await expect(group("进行中")).toContainText("等待确认");
	await expect(group("未读")).toContainText("回复中断");
	await expect(button("别的项目")).toHaveCount(0);
	for (const width of [320, 390, 760, 761]) {
		await page.emulateMedia({ colorScheme: [390, 761].includes(width) ? "dark" : "light" });
		await shot("inbox-" + width, width, width === 390 ? 844 : 640);
		assert.ok(await page.locator(".rail").evaluate(el => el.scrollWidth === el.clientWidth));
		assert.ok((await button("进行中").boundingBox()).height >= 44);
	}
	await page.setViewportSize({ width: 390, height: 844 });
	await click("已读");
	await expect(button("已读")).toHaveAttribute("aria-expanded", "false");
	await click("已读");
	await click("更多会话");
	await expect(page.locator(".session")).toHaveCount(53);
	const history = api.history;
	api.history = () => 500;
	await click(sessions[0].title);
	await expect(button("重试")).toBeVisible();
	await click("返回会话");
	await expect(titles("未读")).toContainText([sessions[0].title]);
	api.history = history;
	await click(sessions[0].title);
	await click("重试");
	await expect(button("选择模型")).toBeEnabled();
	await click("返回会话");
	await expect(titles("未读")).toHaveText([sessions[52].title]);
	await page.reload();
	await expect(titles("未读")).toHaveText([sessions[52].title]);
	await expect(titles("已读").first()).toHaveText(sessions[0].title);
	jobs[1] = { ...jobs[1], status: "done", updatedAt: Date.now() };
	await click("刷新会话");
	await expect(titles("未读")).toContainText([sessions[2].title]);
	await page.getByLabel("搜索会话").fill("登录");
	await expect(page.locator(".session")).toHaveCount(1);
	await expect(titles("未读")).toHaveText([sessions[2].title]);
	await shot("inbox-search", 390, 355);
	assert.doesNotMatch(await page.evaluate(() => localStorage["pideck.sessions"]), /列表页|更新移动端|记录 52|demo|Field Notes/);
});

test("收藏和最近访问可跨页筛选，只保存配对内引用并在退出时清除", async t => {
	const { page, click, button, calls, shot } = await fixture(t, { readOnly: true });
	await click("更多会话");
	await click("收藏 · 记录 52");
	await click("记录 52");
	await click("返回会话");
	await click("复查界面布局和间距");
	await click("返回会话");
	await page.reload();
	await click("最近会话");
	await expect(page.locator(".session")).toHaveCount(2);
	assert.deepEqual(calls("sessions").at(-1).selected, [sessions[1].ref, sessions[52].ref]);
	await click("收藏会话");
	await expect(page.locator(".session")).toHaveCount(1);
	await expect(button("记录 52")).toBeVisible();
	await shot("bookmarks", 320, 640);
	const saved = await page.evaluate(() => JSON.parse(localStorage["pideck.sessions"]));
	assert.deepEqual(saved, { scope: "one", pins: [], stars: [sessions[52].ref], recent: [sessions[1].ref, sessions[52].ref] });
	await click("取消收藏 · 记录 52");
	await expect(page.getByText(/星标即可收藏/)).toBeVisible();
	await click("设置");
	await click("退出登录");
	await expect(button("请求配对")).toBeVisible();
	assert.equal(await page.evaluate(() => localStorage.length), 0);
});

test("从历史缓存恢复先核验权限，保留同一配对的草稿，撤销后不显示旧内容", async t => {
	const { page, click, button, calls, api } = await fixture(t);
	await click("列表页的加载逻辑");
	await expect(button("选择模型")).toBeEnabled();
	const field = page.getByRole("textbox", { name: "消息", exact: true });
	await field.fill("缓存返回的草稿");
	const cycle = () => page.evaluate(() => {
		for (const name of ["pagehide", "pageshow"]) window.dispatchEvent(new PageTransitionEvent(name, { persisted: true }));
	});
	const ping = api.ping;
	api.ping = () => 503;
	await cycle();
	await expect(page.locator(".restore")).toContainText("无法连接");
	await expect(field).toBeHidden();
	api.ping = ping;
	await click("重试");
	await expect(field).toBeVisible();
	await expect(field).toHaveValue("缓存返回的草稿");
	assert.equal(calls("open").length, 1);
	assert.equal(calls("send").length, 0);
	api.ping = () => 401;
	await cycle();
	await expect(button("请求配对")).toBeVisible();
	await expect(page.locator(".stage")).toHaveCount(0);
});

test("手机置顶跨页项目，重载优先打开且与新配对隔离", async t => {
	const { page, api, click, button, calls, shot } = await fixture(t, { readOnly: true });
	await click("切换项目");
	await click("更多项目");
	await click("置顶 · Workshop 57");
	await expect(page.locator(".project-option").first()).toContainText("Workshop 57");
	await expect(button("取消置顶 · Workshop 57")).toHaveAttribute("aria-pressed", "true");
	await shot("pinned-projects", 320, 640);
	const saved = await page.evaluate(() => JSON.parse(localStorage["pideck.sessions"]));
	assert.deepEqual(saved.pins, ["57".padStart(43, "p")]);
	await page.reload();
	await expect(button("切换项目").locator(".clip")).toHaveText("Workshop 57");
	await expect(button("更多会话")).toBeAttached();
	assert.equal(calls("sessions").at(-1).projectId, "p57");
	await click("切换项目");
	await click("取消置顶 · Workshop 57");
	await expect(page.locator(".project-option").first()).toContainText("Field Notes");
	await click("置顶 · Workshop 7");
	const projects = api.projects;
	api.projects = () => ({ ...projects(), scope: "another" });
	await page.reload();
	await expect(button("切换项目").locator(".clip")).toHaveText("Field Notes");
	assert.equal(await page.evaluate(() => localStorage.getItem("pideck.sessions")), null);
});

test("宽屏并排切换项目、搜索会话与键盘导航，折回手机保留草稿和置顶", async t => {
	const { page, click, button, calls, shot } = await fixture(t);
	const projects = page.getByRole("navigation", { name: "项目", exact: true });
	const search = page.getByLabel("搜索会话");
	const field = page.getByRole("textbox", { name: "消息", exact: true });
	await page.setViewportSize({ width: 1119, height: 720 });
	await expect(projects).toHaveCount(0);
	await click("切换项目");
	await page.getByLabel("搜索项目").fill("没有这个项目");
	await expect(page.getByText("没有匹配项目")).toBeVisible();
	await page.setViewportSize({ width: 1120, height: 720 });
	await expect(page.getByRole("dialog")).toBeHidden();
	await expect(projects).toBeVisible();
	await expect(button("切换项目")).toBeHidden();
	await expect(button("Field Notes")).toHaveAttribute("aria-current", "true");
	await shot("web-columns", 1120, 720);
	const find = page.getByLabel("搜索项目");
	await find.fill("Workshop 59");
	await find.press("ArrowDown");
	await expect(button("Workshop 59")).toBeFocused();
	await page.keyboard.press("Enter");
	await expect(button("Workshop 59")).toBeInViewport();
	await expect(projects.locator(".project-option")).toHaveCount(50);
	await expect(search).toBeFocused();
	await click("置顶 · Workshop 59");
	await expect(projects.locator(".project-option").first()).toContainText("Workshop 59");
	await page.keyboard.press("Control+k");
	await expect(search).toBeFocused();
	await search.fill("记录 5");
	await expect(button("记录 5")).toBeVisible();
	await search.press("ArrowDown");
	await expect(button("记录 5")).toBeFocused();
	await page.keyboard.press("ArrowDown");
	await expect(button("记录 50")).toBeFocused();
	await page.keyboard.press("ArrowUp");
	await page.keyboard.press("Escape");
	await expect(search).toBeFocused();
	await search.press("Enter");
	await expect(button("选择模型")).toBeEnabled();
	assert.deepEqual(calls("open"), [{ projectId: "p59", sessionId: "s5" }]);
	await field.fill("保留草稿");
	await field.press("Control+k");
	await expect(field).toBeFocused();
	await shot("web-draft", 1440, 900);
	await click("Field Notes");
	await expect(search).toHaveValue("");
	await click("返回当前对话");
	await expect(field).toHaveValue("保留草稿");
	await expect(button("Workshop 59")).toHaveAttribute("aria-current", "true");
	await page.setViewportSize({ width: 390, height: 844 });
	await expect(projects).toHaveCount(0);
	await expect(button("发送")).toBeInViewport({ ratio: 1 });
	await click("返回会话");
	await click("切换项目");
	await expect(button("取消置顶 · Workshop 59")).toBeVisible();
	assert.equal(calls("open").length, 1);
	assert.equal(calls("send").length, 0);
});

test("双栏快捷键不干扰弹窗、输入法和折叠会话，单项目不占第三栏", async t => {
	const { page, api, button, click, calls } = await fixture(t, { readOnly: true });
	api.projects = () => ({ scope: "one", name: "Studio", projects: [project], readOnly: true });
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.reload();
	await expect(button("切换项目")).toBeVisible();
	await expect(page.locator(".directory")).toHaveCount(0);
	await click("切换项目");
	const projectSearch = page.getByLabel("搜索项目");
	await projectSearch.press("Control+k");
	await expect(projectSearch).toBeFocused();
	await click("关闭");
	await page.setViewportSize({ width: 761, height: 720 });
	await click("已读");
	await page.keyboard.press("Meta+k");
	const search = page.getByLabel("搜索会话");
	await expect(search).toBeFocused();
	await search.press("ArrowDown");
	await expect(search).toBeFocused();
	await click("已读");
	await search.dispatchEvent("keydown", { key: "Enter", isComposing: true });
	assert.equal(calls("history").length, 0);
	await search.press("Enter");
	await expect(page.locator("pre code")).toContainText("resetPage");
	await expect(button("发送")).toBeHidden();
	assert.equal(calls("open").length, 0);
});

test("标题切换同名对话保持项目、草稿和最近访问，不重复创建任务", async t => {
	const { page, click, button, calls, shot } = await fixture(t);
	const field = page.getByRole("textbox", { name: "消息", exact: true });
	await click(sessions[0].title);
	await expect(button("选择模型")).toBeEnabled();
	await field.fill("尚未发送");
	await click("返回会话");
	await click("切换项目");
	await click("Workshop 7");
	await click(sessions[0].title);
	await expect(button("选择模型")).toBeEnabled();
	await click("切换对话");
	const sheet = page.getByRole("dialog");
	await sheet.getByText("Field Notes · 草稿").click();
	await expect(field).toHaveValue("尚未发送");
	await click("切换对话");
	await expect(sheet.locator(".task-link")).toHaveCount(1);
	await sheet.getByText("Workshop 7 · pi").click();
	await expect(button("选择模型")).toBeEnabled();
	await expect(field).toHaveValue("");
	await click("返回会话");
	await click(sessions[1].title);
	await expect(button("选择模型")).toBeEnabled();
	await click("切换对话");
	await expect(sheet.locator(".task-link")).toHaveCount(2);
	await shot("switch-chat", 320, 640);
	await sheet.getByText("Field Notes · 草稿").click();
	await expect(field).toHaveValue("尚未发送");
	assert.deepEqual(calls("open").map(c => c.projectId), ["demo", "p7", "p7", "p7"]);
	assert.equal(calls("send").length, 0);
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
	for (const width of [320, 360, 760, 761, 1440, 390]) {
		await shot(`responsive-${width}`, width, width === 390 ? 355 : 720);
		await expect(button("发送")).toBeInViewport({ ratio: 1 });
		const feed = await page.locator(".messages").boundingBox();
		const composer = await page.locator(".composer").boundingBox();
		assert.ok(feed.width <= 720 && Math.abs(feed.width - composer.width) <= 1 && Math.abs(feed.x - composer.x) <= 1, `${width}：消息与输入框应同列`);
		assert.ok(await page.locator(".chat-head").evaluate(el => el.scrollWidth <= el.clientWidth), `${width}：会话标题栏溢出`);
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
	await expect(button("添加图片")).toBeEnabled();
	await page.locator('input[type=file]').setInputFiles({ name: "pic.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") });
	await click("预览图片");
	await expect(page.locator(".image-preview img")).toBeVisible();
	await shot("image-preview");
	await click("关闭");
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

test("切换项目后在目标项目新建，只有 pi 时直达输入框", async t => {
	const { page, api, button, click, shot, calls } = await fixture(t);
	await expect(button("切换项目")).toContainText("切换项目");
	for (const width of [320, 390, 760, 761]) {
		await page.emulateMedia({ colorScheme: width === 390 ? "dark" : "light" });
		await shot("projects-" + width, width, width === 390 ? 844 : 640);
		await expect(button("切换项目")).toBeInViewport({ ratio: 1 });
		await expect(button("新建会话")).toBeInViewport({ ratio: 1 });
		await click("切换项目");
		await expect(button("Field Notes")).toHaveAttribute("aria-current", "true");
		await shot("switch-" + width, width, width === 390 ? 355 : 640);
		await click("Workshop 2");
		await click("新建会话");
		await expect(page.getByRole("dialog")).toContainText("Workshop 2");
		await shot("create-" + width, width, width === 390 ? 844 : 640);
		await expect(button("pi")).toBeInViewport({ ratio: 1 });
		await click("关闭");
		await click("切换项目");
		await click("Field Notes");
	}
	assert.equal(calls("open").length, 0);
	const projects = api.projects;
	api.projects = () => ({ ...projects(), acp: false });
	await page.reload();
	await click("切换项目");
	await click("Workshop 2");
	await click("新建会话");
	await expect(page.getByRole("textbox", { name: "消息", exact: true })).toBeEnabled();
	assert.equal(calls("open")[0].projectId, "p2");
	assert.equal(calls("open")[0].backend, "pi");
});

test("合并首屏能力协商后一次 open 完成渲染，不再单独请求 history", async t => {
	const { page, api, click, calls, button } = await fixture(t, { combinedOpen: true });
	api.open = ({ sessionId, withHistory }) => ({
		handle: "merged-handle", cursor: 12, models: [model], state: { ...state, sessionId: sessionId || "s0" }, staleHistory: false,
		...(withHistory ? { history: { items: [{ kind: "assistant", id: "merged-1", text: "单次往返首屏内容" }], start: 0, hasMore: false } } : {}),
	});
	await click(sessions[0].title);
	await expect(button("选择模型")).toBeEnabled();
	await expect(page.locator(".thread")).toContainText("单次往返首屏内容");
	assert.equal(calls("open").length, 1);
	assert.equal(calls("open")[0].withHistory, true);
	assert.equal(calls("history").length, 0);
});

test("单次 poll 网络中断只在本地退避重试，不触发全工作台断连或重开会话", async t => {
	const { page, api, click, button, calls } = await fixture(t);
	await click(sessions[0].title);
	await expect(button("选择模型")).toBeEnabled();
	const opensBefore = calls("open").length;
	let failed = 0, delivered = false;
	api.poll = () => {
		if (failed < 2) { failed++; return 0; }
		if (!delivered) {
			delivered = true;
			return { cursor: 5, state: { ...state, streaming: false }, events: [{ kind: "assistant_start", id: "rec-a" }, { kind: "text_delta", delta: "局部重试后恢复的内容" }, { kind: "settled" }] };
		}
		return { cursor: 5, state: { ...state, streaming: false }, events: [] };
	};
	// Trigger a poll immediately; it will hit route.abort() on the next scheduled polls.
	await page.evaluate(() => window.dispatchEvent(new Event("online")));
	await expect(page.locator(".thread")).toContainText("局部重试后恢复的内容", { timeout: 9000 });
	await expect.poll(() => failed).toBe(2);
	assert.equal(calls("open").length, opensBefore);
	await expect(page.getByText("未连通，请检查电脑和网络")).toHaveCount(0);
	await expect(page.locator(".rail footer")).toContainText("已连接");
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

test("断线期间保留草稿，恢复时只追赶游标，迟到的发送回显和审批回执不重放", async t => {
	const { api, page, calls, click, button, shot } = await fixture(t);
	await click("列表页的加载逻辑");
	await expect(button("选择模型")).toBeEnabled();
	const field = page.getByRole("textbox", { name: "消息", exact: true });
	await field.fill("保留草稿");
	const wake = () => page.evaluate(() => window.dispatchEvent(new Event("online")));
	const running = { ...state, streaming: true, status: "streaming" };
	let connected = false;
	api.poll = () => connected ? { cursor: 2, state: running, events: [
		{ kind: "user_message", id: "echo", text: "保留草稿" },
		{ kind: "permission_request", id: "once", title: "仅一次", options: [{ optionId: "approve", name: "同意" }] },
	] } : 0;
	api.send = () => 0;
	await click("发送");
	await expect(page.locator(".dock .status")).toContainText("连接中断");
	await expect(button("发送")).toBeDisabled();
	await expect(field).toHaveValue("保留草稿");
	await shot("reconnect", 320, 640);
	connected = true;
	await wake();
	await expect(button("同意")).toBeEnabled();
	await expect(field).toHaveValue("");
	assert.equal(calls("send").length, 1);
	assert.equal(calls("poll").at(-1).since, 0);
	api.permission = () => 0;
	api.poll = () => ({ cursor: 4, state, events: [{ kind: "permission_resolved", id: "once" }, { kind: "settled" }] });
	await click("同意");
	await expect(page.locator(".dock .status")).toContainText("连接中断");
	await expect(button("同意")).toBeDisabled();
	await wake();
	await expect(button("同意")).toHaveCount(0);
	await expect(page.getByText(/未收到电脑确认/)).toHaveCount(0);
	assert.equal(calls("poll").at(-1).since, 2);
	assert.equal(calls("permission").length, 1);
	assert.equal(calls("open").length, 1);
});

test("离线列表和首次打开失败均可恢复，切回前台重新核验只读授权", async t => {
	const { api, page, click, shot, calls } = await fixture(t, { readOnly: true });
	const sessions = api.sessions, history = api.history;
	api.sessions = () => 0;
	await click("刷新会话");
	await expect(page.locator(".rail footer")).toContainText("连接中断");
	await expect(page.locator(".dot")).toBeHidden();
	await shot("offline-list");
	api.sessions = sessions;
	const resume = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
	await resume();
	await expect(page.locator(".rail footer")).toContainText("只读 · 已连接");
	api.history = () => 0;
	await click("列表页的加载逻辑");
	await expect(page.locator(".dock .status")).toContainText("连接中断");
	api.history = history;
	await resume();
	await expect(page.locator("pre code")).toContainText("resetPage");
	assert.equal(calls("open").length, 0);
	api.ping = () => 401;
	await resume();
	await expect(page.getByLabel("配对码")).toBeVisible();
	await expect(page.locator(".rail")).toHaveCount(0);
});

test("断线重连只补失败的分页，手动检测复用心跳并响应撤销", async t => {
	const { api, page, click, button, shot, calls } = await fixture(t, { readOnly: true });
	await expect(button("更多会话")).toBeAttached();
	const list = api.sessions, ping = api.ping;
	api.sessions = () => 0;
	await click("更多会话");
	await expect(button("重试")).toBeVisible();
	await expect(page.locator(".session")).toHaveCount(50);
	await click("设置");
	const dialog = page.getByRole("dialog");
	api.ping = () => 503;
	await click("检测连接");
	await expect(dialog).toContainText("未连通");
	await expect(button("检测连接")).toBeEnabled();
	api.sessions = list;
	api.ping = ping;
	await click("检测连接");
	await expect(dialog).toContainText(/往返 [0-9]+ ms/);
	await expect(dialog).toContainText("只读 · 已连接");
	await shot("diagnostics", 320, 640);
	await click("关闭");
	await expect(page.locator(".session")).toHaveCount(53);
	await expect(button("重试")).toHaveCount(0);
	assert.deepEqual(calls("sessions").map(c => c.offset), [0, 50, 50]);
	api.ping = () => 401;
	await click("设置");
	await click("检测连接");
	await expect(button("请求配对")).toBeVisible();
	await expect(dialog).toHaveCount(0);
});

test("连续搜索取消旧请求，迟到的失败不会触发断线", async t => {
	const { page, api, calls, button } = await fixture(t);
	await expect(button("更多会话")).toBeAttached();
	const list = api.sessions, stale = Promise.withResolvers();
	api.sessions = data => data.query === "旧" ? stale.promise : list(data);
	const field = page.getByLabel("搜索会话");
	await page.evaluate(() => {
		const fetch = window.fetch;
		window.fetch = (url, options) => {
			if (url === "/api/sessions") options.signal.addEventListener("abort", () => window.cancelled = true);
			return fetch(url, options);
		};
	});
	await field.fill("旧");
	await expect.poll(() => calls("sessions").at(-1)?.query).toBe("旧");
	await field.fill("登录");
	await expect.poll(() => page.evaluate(() => window.cancelled)).toBe(true);
	stale.resolve(0);
	await expect(button(sessions[2].title)).toBeVisible();
	await expect(page.locator(".session")).toHaveCount(1);
	await expect(page.locator(".rail footer")).toContainText("已连接");
});

test("并发轮询留出心跳通道，取消排队和在途轮询均释放名额", async t => {
	const { page, api, calls, click } = await fixture(t);
	const pending = Promise.withResolvers();
	api.poll = () => pending.promise;
	await page.evaluate(async () => {
		const { api } = await import("./ui.js");
		const controllers = Array.from({ length: 6 }, () => new AbortController());
		window.abortPoll = i => controllers[i].abort();
		window.done = Promise.allSettled(controllers.map((c, i) => api("poll", { handle: i }, c.signal)));
	});
	await expect.poll(() => calls("poll").length).toBe(3);
	await click("设置");
	await click("检测连接");
	await expect(page.getByRole("dialog")).toContainText("往返");
	assert.equal(calls("poll").length, 3);
	await page.evaluate(() => { abortPoll(3); abortPoll(0); });
	await expect.poll(() => calls("poll").length).toBe(4);
	assert.equal(calls("poll").at(-1).handle, 4);
	pending.resolve({ state, cursor: 0 });
	assert.deepEqual(await page.evaluate(async () => (await window.done).map(r => r.status)),
		["rejected", "fulfilled", "fulfilled", "rejected", "fulfilled", "fulfilled"]);
	assert.equal(calls("poll").at(-1).handle, 5);
});

test("分组模型按真实身份回填旧状态、悬停展示全名、禁用不可选、收藏不串组", async t => {
	const { page, api, click, button, calls, shot } = await fixture(t);
	const name = "Atlas Reasoning Extended · 多语言代码分析与长上下文预览版";
	const id = "team/atlas-reasoning-extended-2026-12-01-preview";
	const a = { name, id, provider: "demo-a", providerName: "Demo Cloud", groupName: "研发组" };
	const b = { ...a, provider: "demo-b", groupName: "备用组", favorite: true };
	const disabled = { ...a, provider: "demo-c", groupName: "归档组", groupDisabled: true };
	let current = { ...state, model: { provider: a.provider, id, name: id } };
	api.poll = () => ({ cursor: 0, events: [], state: current });
	api.open = () => ({ ...api.poll(), handle: "groups", models: [a, disabled, b] });
	api.model = ({ provider, modelId }) => ({ state: current = { ...state, model: { provider, id: modelId } } });
	await click(sessions[0].title);
	const picker = button("选择模型");
	await expect(picker).toContainText(a.groupName);
	await shot("group-current", 320, 640);
	await page.setViewportSize({ width: 1280, height: 800 });
	await picker.hover();
	const tip = page.locator(".model-tip");
	await expect(tip).toBeInViewport({ ratio: 1 });
	await expect(tip).toHaveText(`${name}\nDemo Cloud · 研发组\n${id}`);
	await shot("group-hover", 1280, 800);
	await page.mouse.move(0, 0);
	await expect(tip).toBeHidden();
	await picker.click();
	const rows = page.locator("dialog .model-options button");
	await expect(rows.first()).toHaveAccessibleName(/已收藏.*Demo Cloud · 备用组/);
	await expect(rows.nth(1)).toHaveAttribute("aria-pressed", "true");
	await expect(rows.nth(1)).not.toHaveAccessibleName(/收藏/);
	await expect(rows.last()).toBeDisabled();
	await expect(rows.last()).toContainText("已禁用");
	await expect(rows.first()).toContainText(name);
	await expect(rows.first()).toContainText(id);
	for (const [width, height] of [[320, 640], [390, 844], [760, 640], [761, 640]]) {
		await page.emulateMedia({ colorScheme: [390, 761].includes(width) ? "dark" : "light" });
		await shot(`group-list-${width}`, width, height);
		assert.ok(await rows.evaluateAll(nodes => nodes.every(n => [n, ...n.querySelectorAll("span")].every(s => s.scrollWidth <= s.clientWidth + 1))));
	}
	await page.getByRole("searchbox", { name: "搜索模型" }).fill("备用组");
	await expect(rows).toHaveCount(1);
	await page.keyboard.press("Tab");
	await expect(rows.first()).toBeFocused();
	await shot("group-search", 390, 355);
	await rows.first().click();
	await expect(picker).toContainText(b.groupName);
	assert.deepEqual(calls("model"), [{ handle: "groups", provider: b.provider, modelId: id }]);
	await picker.click();
	await expect(rows.first()).toHaveAttribute("aria-pressed", "true");
	await expect(rows.nth(1)).toHaveAttribute("aria-pressed", "false");
});

test("分组模型切换不从空确认、同名异组或错误 ID 推断成功", async t => {
	const { api, page, click, button } = await fixture(t);
	const a = { ...model, providerName: "Demo", groupName: "研发组" };
	const b = { ...a, provider: "demo-b", groupName: "备用组" };
	api.poll = () => ({ cursor: 0, events: [], state: { ...state, model: a } });
	api.open = () => ({ ...api.poll(), handle: "groups", models: [a, b] });
	await click(sessions[0].title);
	for (const result of [{}, { state: {} }, { state: { model: a } }, { state: { model: { ...b, id: "wrong" } } }]) {
		api.model = () => result;
		await click("选择模型");
		await page.locator("dialog .model-options button").last().click();
		await expect(page.getByText(/电脑未确认目标模型/)).toBeVisible();
		await expect(button("选择模型")).toContainText(a.groupName);
	}
});

test("模型选择完整区分同名长供应商与模型 ID，收藏置顶且按完整标识切换", async t => {
	const { page, api, click, button, calls, shot } = await fixture(t);
	const name = "Atlas-".repeat(9) + "Long";
	const provider = "shared-provider-".repeat(3);
	const id = "team/atlas-reasoning-model-2026-12-01";
	const a = { name, provider: provider + "CN", id };
	const b = { name, provider: provider + "EU", id, favorite: true };
	api.open = () => ({ handle: "models", cursor: 0, state: { ...state, model: a }, models: [a, b, { ...b, favorite: false, id: id + "-fast" }] });
	await click(sessions[0].title);
	await expect(button("选择模型")).toBeEnabled();
	await click("选择模型");
	const rows = page.locator("dialog .rows button");
	await expect(rows.first()).toContainText(b.provider);
	await expect(rows.first()).toHaveAccessibleName(/收藏.*EU/);
	await expect(rows.nth(1)).toHaveAttribute("aria-pressed", "true");
	for (const width of [320, 390, 760, 761]) {
		await page.emulateMedia({ colorScheme: width === 390 ? "dark" : "light" });
		await shot("models-" + width, width, 640);
		assert.ok(await rows.evaluateAll(nodes => nodes.every(n => [n, ...n.querySelectorAll("span")].every(s => s.scrollWidth <= s.clientWidth + 1))));
	}
	await page.getByRole("searchbox", { name: "搜索模型" }).fill("-fast");
	await expect(rows).toHaveCount(1);
	await rows.first().click();
	await expect.poll(() => calls("model")).toEqual([{ handle: "models", provider: b.provider, modelId: id + "-fast" }]);
});

test("首页操作固定在左下，点击原生任务通知按任务定位且不覆盖另一会话草稿", async t => {
	const { page, api, click, button, calls, shot } = await fixture(t);
	await page.addInitScript(() => Object.defineProperty(navigator, "userAgent", { value: "Android PiDeckSettings/1 PiDeckRemote/2 PiDeckTask/1" }));
	await page.reload();
	for (const width of [320, 390, 760, 761]) {
		await expect(button("新建会话")).toBeVisible();
		await shot("home-" + width, width, 640);
		const [settings, tasks, create] = await Promise.all(["设置", "跨项目任务", "新建会话"].map(label => button(label).boundingBox()));
		assert.ok(settings.x < 28 && settings.y > 500 && settings.height >= 44);
		assert.ok(settings.x + settings.width <= tasks.x && tasks.x + tasks.width <= create.x && create.y === settings.y);
	}
	await page.setViewportSize({ width: 390, height: 844 });
	const running = { ...state, status: "streaming", streaming: true };
	api.open = ({ sessionId }) => ({ handle: sessionId, cursor: 0, models: [model], state: sessionId === "s1" ? running : state });
	const done = Promise.withResolvers();
	api.poll = ({ handle }) => handle === "s1" ? done.promise : { state, cursor: 0 };
	await click(sessions[1].title);
	await expect(button("停止生成")).toBeEnabled();
	await click("返回会话");
	await click(sessions[2].title);
	const field = page.getByRole("textbox", { name: "消息", exact: true });
	await field.fill("草稿不进入通知");
	done.resolve({ state, cursor: 1, events: [{ kind: "settled" }] });
	await expect(page).toHaveTitle(/^回复已完成 · PiDeck #[a-f0-9]{32}$/);
	const key = (await page.title()).split("#")[1];
	await expect(page.locator(".rail")).toHaveAttribute("data-task-title", sessions[1].title);
	const tap = detail => page.evaluate(detail => window.dispatchEvent(new CustomEvent("pideck-task", { detail })), detail);
	await tap("0".repeat(32));
	await expect(field).toHaveValue("草稿不进入通知");
	await tap(key);
	await expect(button("切换对话")).toContainText(sessions[1].title);
	await expect(page).toHaveTitle("PiDeck");
	await click("返回会话");
	await click(sessions[2].title);
	await expect(field).toHaveValue("草稿不进入通知");
	assert.equal(calls("open").length, 2);
});

test("Android 返回逐层收起设置和聊天，不丢草稿；主题独立于系统并可恢复", async t => {
	const { page, click, button, shot } = await fixture(t);
	const back = () => page.evaluate(() => window.dispatchEvent(new Event("pideck-back", { cancelable: true })));
	await click("设置");
	await expect(button("跟随系统")).toHaveAttribute("aria-pressed", "true");
	assert.ok((await button("跟随系统").boundingBox()).height >= 44);
	await click("暗色");
	assert.equal(await back(), false);
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await page.reload();
	await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
	await click("列表页的加载逻辑");
	const field = page.getByRole("textbox", { name: "消息", exact: true });
	await field.fill("保留草稿");
	await click("查找消息");
	assert.equal(await back(), false);
	await expect(button("关闭查找")).toBeHidden();
	await click("切换对话");
	await expect(button("设置")).toHaveCount(0);
	assert.equal(await back(), false);
	assert.equal(await back(), false);
	await click("设置");
	await click("亮色");
	await page.emulateMedia({ colorScheme: "dark" });
	await expect(page.locator("html")).toHaveCSS("color-scheme", "light");
	await click("跟随系统");
	await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
	for (const [width, height] of [[320, 640], [1280, 800], [390, 355]]) {
		await shot(width === 390 ? "settings-keyboard" : "settings-" + width, width, height);
		const settings = page.locator("dialog .settings");
		assert.ok(await settings.evaluate(node => node.scrollWidth <= node.clientWidth), `${width}：设置横向溢出`);
		await button("退出登录").scrollIntoViewIfNeeded();
		await expect(button("退出登录")).toBeInViewport({ ratio: 1 });
		await expect(button("关闭")).toBeInViewport({ ratio: 1 });
		await settings.evaluate(node => { node.scrollTop = 0; });
	}
	assert.equal(await back(), false);
	await expect(button("新建会话")).toBeVisible();
	assert.equal(await back(), true);
	await click("返回当前对话");
	await expect(field).toHaveValue("保留草稿");
});

test("ACP 发送中返回，列表繁忙不打断任务或清空可用会话", async t => {
	const { api, page, click, button, calls } = await fixture(t);
	const ack = Promise.withResolvers();
	api.send = () => ack.promise;
	api.poll = () => ({ state, cursor: 1, events: [{ kind: "settled" }] });
	await click(sessions[1].title);
	await expect(button("选择模型")).toBeEnabled();
	await page.getByRole("textbox", { name: "消息", exact: true }).fill("检查打包");
	await click("发送");
	const list = api.sessions;
	api.sessions = () => 503;
	await click("返回会话");
	await expect(button("重试")).toBeVisible();
	await expect(page.locator(".rail footer")).toContainText("已连接");
	await expect(button(sessions[2].title)).toBeVisible();
	api.sessions = () => 0;
	await click("重试");
	await expect(page.getByText("无法连接电脑，请检查网络")).toBeVisible();
	await expect(page.locator(".rail footer")).toContainText("已连接");
	api.sessions = list;
	ack.resolve({ ok: true });
	await expect(button("返回当前对话")).toContainText("回复已完成");
	await expect(page.getByRole("region", { name: "未读" })).toContainText(sessions[1].title);
	await click("返回当前对话");
	await click("返回会话");
	await expect(page.getByRole("region", { name: "已读" })).toContainText(sessions[1].title);
	assert.equal(calls("send").length, 1);
	assert.equal(calls("ping").length, 0);
});

test("新建 ACP 归档早于发送回执，立即重入只保留一个任务", async t => {
	const { api, page, click, button, calls } = await fixture(t);
	const ack = Promise.withResolvers();
	api.open = () => ({ handle: "new", cursor: 0, models: [model], state: { ...state, sessionId: "s1" } });
	api.send = () => ack.promise;
	await click("新建会话");
	await click("Demo Tool");
	await expect(button("选择模型")).toBeEnabled();
	const field = page.getByRole("textbox", { name: "消息", exact: true });
	await field.fill("只发送一次");
	await click("发送");
	await click("返回会话");
	await click(sessions[1].title);
	await expect(field).toHaveValue("只发送一次");
	ack.resolve({ ok: true });
	await expect(field).toHaveValue("");
	assert.equal(calls("open").length, 1);
	assert.equal(calls("send").length, 1);
});

test("ACP 回执丢失后在另一对话按原请求核对，无用户回显也能恢复且不重发", async t => {
	const { api, page, click, button, calls } = await fixture(t);
	const ack = Promise.withResolvers();
	api.send = () => ack.promise;
	api.open = ({ sessionId }) => ({ handle: sessionId, state, models: [model], cursor: 0 });
	let confirming = true;
	api.poll = ({ handle, requestId }) => handle !== "s1" ? { state, cursor: 0 } : confirming ? {
		state, cursor: 2, pendingRequestId: requestId, events: [{ kind: "agent_start" }],
	} : {
		state, cursor: 4, acceptedRequestId: requestId, events: [{ kind: "agent_start" }, { kind: "assistant_start", id: "a" },
			{ kind: "text_delta", delta: "任务完成" }, { kind: "settled" }],
	};
	const field = page.getByRole("textbox", { name: "消息", exact: true });
	await click(sessions[1].title);
	await expect(button("选择模型")).toBeEnabled();
	await field.fill("这条回执会丢失");
	await click("发送");
	await click("返回会话");
	await click(sessions[2].title);
	await expect(button("选择模型")).toBeEnabled();
	await field.fill("保留另一个会话的输入");
	ack.resolve(0);
	await expect(page.locator(".dock .status")).toContainText("连接中断");
	await page.evaluate(() => window.dispatchEvent(new Event("online")));
	await expect.poll(() => calls("poll").some(p => p.handle === "s1" && p.requestId)).toBe(true);
	confirming = false;
	await expect(button("查看其他任务")).toContainText("回复已完成");
	await expect(field).toHaveValue("保留另一个会话的输入");
	await click("查看其他任务");
	await click(sessions[1].title);
	await expect(field).toHaveValue("");
	await expect(page.getByText("这条回执会丢失", { exact: true })).toHaveCount(1);
	await expect(page.getByText(/未收到电脑确认/)).toHaveCount(0);
	assert.deepEqual(calls("poll").filter(p => p.handle === "s1" && p.requestId).map(p => [p.requestId, p.since]),
		Array(2).fill([calls("send")[0].requestId, 0]));
	assert.equal(calls("send").length, 1);
});

test("ACP 发出立即切换会话，迟到的发送确认归原会话且只提交一次", async t => {
	const { api, page, click, button, calls } = await fixture(t);
	const ack = Promise.withResolvers();
	api.send = () => ack.promise;
	api.open = ({ sessionId }) => ({ handle: sessionId, state, models: [model], cursor: 0 });
	api.poll = ({ handle }) => handle === "s1" ? { state, cursor: 3, events: [
		{ kind: "assistant_start", id: "reply" }, { kind: "text_delta", delta: "原会话已完成" }, { kind: "settled" },
	] } : { state, cursor: 0 };
	const field = page.getByRole("textbox", { name: "消息", exact: true });
	await click(sessions[1].title);
	await expect(button("选择模型")).toBeEnabled();
	await field.fill("发给 ACP 的任务");
	await click("发送");
	await click("返回会话");
	await click(sessions[2].title);
	await expect(button("选择模型")).toBeEnabled();
	await field.fill("第二个对话的草稿");
	ack.resolve({ ok: true });
	await expect(button("查看其他任务")).toContainText("回复已完成");
	await expect(field).toHaveValue("第二个对话的草稿");
	await click("查看其他任务");
	await click(sessions[1].title);
	await expect(page.getByText("原会话已完成", { exact: true })).toBeVisible();
	await expect(field).toHaveValue("");
	assert.deepEqual(calls("send").map(s => s.handle), ["s1"]);
	assert.equal(calls("open").length, 2);
});

test("Android ACP 点发送即 Home，冻结后在后台补回执，列表显示完成且不重发", async t => {
	const { api, page, calls, click, button } = await fixture(t);
	await page.addInitScript(() => {
		Object.defineProperty(navigator, "userAgent", { value: "Android PiDeckSettings/1 PiDeckRemote/2" });
		const send = window.fetch;
		window.fetch = (url, options) => {
			if (url === "/api/send") window.survivesHide = !!options.keepalive;
			return send(url, options);
		};
	});
	await page.reload();
	const ack = Promise.withResolvers();
	api.send = () => ack.promise;
	api.poll = () => ({ cursor: 3, state, events: [{ kind: "agent_start" }, { kind: "assistant_start", id: "a" }, { kind: "settled" }] });
	await click(sessions[1].title);
	await expect(button("选择模型")).toBeEnabled();
	await page.getByRole("textbox", { name: "消息", exact: true }).fill("测试后台发送");
	await expect(page.locator(".rail")).toHaveAttribute("data-sync", "false");
	await click("发送");
	await expect(page.locator(".rail")).toHaveAttribute("data-sync", "true");
	await click("返回会话");
	await page.evaluate(() => {
		Object.defineProperty(document, "hidden", { value: true, configurable: true });
		document.dispatchEvent(new Event("visibilitychange"));
		document.dispatchEvent(new Event("freeze"));
	});
	ack.resolve({ ok: true });
	await expect(button("返回当前对话")).toContainText("正在回复");
	await page.evaluate(() => document.dispatchEvent(new Event("resume")));
	await expect(page).toHaveTitle("回复已完成 · PiDeck");
	await expect(button("返回当前对话")).toContainText("回复已完成");
	await expect(page.locator(".rail")).toHaveAttribute("data-sync", "false");
	assert.equal(await page.evaluate(() => window.survivesHide), true);
	assert.equal(calls("send").length, 1);
	assert.equal(calls("poll")[0].since, 0);
});

test("后台保活按 UTF-8 合计限额，超额消息正常发送且回执后释放配额", async t => {
	const { page, api } = await fixture(t);
	const first = Promise.withResolvers();
	api.send = body => body.requestId === "first" ? first.promise : { ok: true };
	await page.evaluate(async () => {
		const { api } = await import("/ui.js");
		const fetch = window.fetch;
		window.flags = [];
		window.fetch = (url, options) => {
			if (url === "/api/send") flags.push(options.keepalive);
			return fetch(url, options);
		};
		window.send = (requestId, size) => api("send", { requestId, message: "文".repeat(size) });
		window.pending = send("first", 15000);
		await send("concurrent", 10000);
	});
	first.resolve({ ok: true });
	await page.evaluate(async () => {
		await window.pending;
		await send("large", 23000);
		await send("next", 10000);
	});
	assert.deepEqual(await page.evaluate(() => flags), [true, false, false, true]);
});

test("Android 使用原生提醒，后台 Ask 和完成只显示固定状态", async t => {
	const { api, page, button, click, shot } = await fixture(t);
	await page.addInitScript(() => Object.defineProperty(navigator, "userAgent", { value: "Android PiDeckSettings/1 PiDeckRemote/2" }));
	await page.reload();
	await click("设置");
	await expect(page.getByRole("link", { name: "原生通知与设备设置" })).toHaveAttribute("href", "pideck-settings://open");
	await expect(button("开启系统提醒")).toHaveCount(0);
	await shot("remote-settings", 320, 640);
	await shot("settings-760", 760, 640);
	await click("暗色");
	await shot("settings-761", 761, 640);
	await shot("settings-dark");
	await click("关闭");
	const running = { ...state, streaming: true, status: "streaming" };
	const dialog = { kind: "ask", id: "ask", questions: [{ question: "私密问题", options: ["是", "否"] }] };
	let answered = false;
	api.open = () => ({ state: running, handle: "ask", cursor: 0 });
	api.poll = () => answered ? { state, cursor: 2, events: [{ kind: "settled" }] } : { state: { ...running, dialog }, cursor: 1 };
	api.answer = () => { answered = true; return { ok: true }; };
	await click("列表页的加载逻辑");
	await expect(button("停止生成")).toBeVisible();
	await page.evaluate(() => Object.defineProperty(document, "hidden", { value: true, configurable: true }));
	await expect(page).toHaveTitle("等待回答 · PiDeck");
	await page.evaluate(() => delete document.hidden);
	await page.getByText("是", { exact: true }).click();
	await click("提交回答");
	await expect(button("提交回答")).toHaveCount(0);
	await page.evaluate(() => Object.defineProperty(document, "hidden", { value: true, configurable: true }));
	await expect(page).toHaveTitle("回复已完成 · PiDeck");
});

test("后台确认只提醒一次，完成后可从会话列表返回，不泄露会话正文", async t => {
	const { api, page, button, click, shot, calls } = await fixture(t, { notifications: true });
	await click("设置");
	assert.deepEqual(await page.evaluate(() => alertLog), []);
	await click("开启系统提醒");
	await expect(button("关闭系统提醒")).toBeVisible();
	await shot("alerts", 320, 640);
	await click("关闭");
	await click("列表页的加载逻辑");
	await expect(button("选择模型")).toBeEnabled();
	await page.getByRole("textbox", { name: "消息", exact: true }).fill("私人任务");
	await click("发送");
	await expect(button("停止生成")).toBeEnabled();
	await click("返回会话");
	await page.evaluate(() => Object.defineProperty(document, "hidden", { value: true, configurable: true }));
	await expect(button("返回当前对话")).toContainText("等待确认");
	await page.evaluate(() => delete document.hidden);
	await page.emulateMedia({ colorScheme: "dark" });
	await shot("task-alert");
	await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
	await expect.poll(() => calls("poll").length).toBeGreaterThanOrEqual(2);
	assert.deepEqual(await page.evaluate(() => alertLog.filter(v => v !== "clear")), ["permission", "/notify.js", "等待确认"]);
	await click("返回当前对话");
	await click("仅本次允许");
	await click("返回会话");
	api.poll = () => ({ state, cursor: 20, events: [{ kind: "settled" }] });
	await expect(button("返回当前对话")).toContainText("回复已完成");
	await expect(page).toHaveTitle("回复已完成 · PiDeck");
	await click("返回当前对话");
	await expect(page).toHaveTitle("PiDeck");
	assert.equal(calls("open").length, 1);
	await click("返回会话");
	await click("设置");
	await click("关闭系统提醒");
	assert.equal(await page.evaluate(() => localStorage.getItem("pideck.alerts")), null);
});

test("后台断线后恢复轮询，另一任务完成不会覆盖待审批通知或改变点击目标", async t => {
	const { api, page, click, button, calls } = await fixture(t, { notifications: true });
	await click("设置");
	await click("开启系统提醒");
	await expect(button("关闭系统提醒")).toBeVisible();
	await click("关闭");
	const running = { ...state, streaming: true, status: "streaming" };
	api.open = ({ sessionId }) => ({ handle: sessionId, cursor: 0, state: running });
	let ready = false;
	const second = Promise.withResolvers();
	api.poll = ({ handle, since }) => {
		if (!ready) return { cursor: 0, state: running };
		if (handle === "s2") return second.promise;
		const approval = { kind: "permission_request", id: "a", title: "私密审批", options: [{ optionId: "yes", name: "确认第一项" }] };
		return { cursor: 1, state: running, events: since ? [] : [approval] };
	};
	for (const i of [0, 2]) {
		await click(sessions[i].title);
		await expect(button("停止生成")).toBeEnabled();
		await click("返回会话");
	}
	await page.evaluate(() => {
		Object.defineProperty(document, "hidden", { value: true, configurable: true });
		window.dispatchEvent(new Event("offline"));
	});
	ready = true;
	await expect(page).toHaveTitle("等待确认 · PiDeck", { timeout: 8000 });
	second.resolve({ cursor: 1, state, events: [{ kind: "settled" }] });
	await expect.poll(() => calls("sessions").length).toBeGreaterThanOrEqual(4);
	assert.deepEqual(await page.evaluate(() => alertLog.slice(2)), ["等待确认"]);
	await page.evaluate(() => {
		delete document.hidden;
		navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: "show-task" }));
	});
	await expect(button("确认第一项")).toBeEnabled();
	assert.equal(calls("permission").length, 0);
	assert.equal(calls("open").length, 2);
});

test("首次连接中断后联网自动恢复，拒绝系统提醒不注册 worker", async t => {
	const { api, page, click, button, calls } = await fixture(t, { notifications: true });
	const projects = api.projects;
	api.projects = () => 0;
	await page.reload();
	await expect(button("重试")).toBeVisible();
	api.projects = projects;
	await page.evaluate(() => window.dispatchEvent(new Event("online")));
	await click("设置");
	await page.evaluate(() => { Notification.requestPermission = async () => "denied"; });
	await click("开启系统提醒");
	await expect(page.getByText(/未获通知权限/)).toBeVisible();
	assert.deepEqual(await page.evaluate(() => alertLog), []);
	assert.equal(calls("pair").length, 0);
});

test("跨项目保留独立文字和图片，重新编辑不覆盖草稿，退出后清空", async t => {
	const { page, click, button, calls, shot } = await fixture(t);
	const field = page.getByRole("textbox", { name: "消息", exact: true });
	await click("列表页的加载逻辑");
	await expect(button("选择模型")).toBeEnabled();
	await field.fill("第一份草稿");
	await click("重新编辑");
	await expect(field).toHaveValue("第一份草稿\n检查一下列表页的加载逻辑。");
	await page.locator('input[type=file]').setInputFiles({ name: "one.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") });
	await expect(button("预览图片")).toBeVisible();
	await click("返回会话");
	await click("切换项目");
	await click("Workshop 1");
	await click("列表页的加载逻辑");
	await expect(button("选择模型")).toBeEnabled();
	await expect(field).toHaveValue("");
	await expect(button("预览图片")).toHaveCount(0);
	await field.fill("第二份草稿");
	await click("返回会话");
	await click("任务与草稿");
	await shot("drafts", 320, 640);
	await page.getByText("Field Notes · 草稿").click();
	await expect(field).toHaveValue("第一份草稿\n检查一下列表页的加载逻辑。");
	await expect(button("预览图片")).toBeVisible();
	await click("移除图片");
	assert.equal(calls("open").length, 2);
	assert.equal(calls("send").length, 0);
	await click("返回会话");
	await click("设置");
	await click("退出登录");
	await page.getByLabel("配对码", { exact: true }).fill("12345678");
	await click("请求配对");
	await click("列表页的加载逻辑");
	await expect(button("选择模型")).toBeEnabled();
	await expect(field).toHaveValue("");
	assert.equal(calls("open").length, 3);
	assert.deepEqual(await page.evaluate(() => [Object.keys(localStorage), sessionStorage.length]), [["pideck.sessions"], 0]);
	assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage["pideck.sessions"]).recent), [sessions[0].ref]);
});

test("在另一会话写草稿时收到后台审批，选择任务后只操作原会话", async t => {
	const { api, page, click, button, calls, shot } = await fixture(t);
	let ready = false, approved = false;
	const running = { ...state, streaming: true, status: "streaming" };
	api.open = ({ sessionId }) => ({ handle: sessionId, cursor: 0, state: sessionId === "s0" ? running : state, models: [model] });
	api.poll = ({ handle, since }) => {
		if (handle !== "s0") return { cursor: 0, state };
		if (approved) return { cursor: 2, state, events: since === 1 ? [{ kind: "settled" }] : [] };
		const request = { kind: "permission_request", id: "permission-one", title: "第一项", options: [{ optionId: "once", name: "允许第一项" }] };
		return { cursor: ready ? 1 : 0, state: running, events: ready && !since ? [request] : [] };
	};
	api.permission = () => { approved = true; return { ok: true }; };
	await click("列表页的加载逻辑");
	await expect(button("停止生成")).toBeVisible();
	await click("返回会话");
	await click("更新移动端登录状态");
	await page.getByRole("textbox", { name: "消息", exact: true }).fill("不要发送");
	ready = true;
	await expect(page).toHaveTitle("等待确认 · PiDeck");
	await expect(button("允许第一项")).toHaveCount(0);
	await expect(button("查看其他任务")).toContainText("等待确认");
	await shot("chat-task");
	await click("返回会话");
	await click("任务与草稿");
	await expect(page.locator(".task-link").first()).toContainText("等待确认");
	await shot("tasks");
	await page.locator(".task-link").first().click();
	await click("允许第一项");
	await expect(button("发送")).toBeVisible();
	assert.deepEqual(calls("permission"), [{ handle: "s0", id: "permission-one", optionId: "once" }]);
	assert.equal(calls("send").length, 0);
	assert.equal(calls("open").length, 2);
});

test("任务上限不会挤掉草稿，移除需确认并释放名额", async t => {
	const { page, click, calls, button } = await fixture(t);
	for (let i = 0; i < 8; i++) {
		await click("新建会话");
		await click("pi");
		await expect(button("选择模型")).toBeEnabled();
		await page.getByRole("textbox", { name: "消息", exact: true }).fill("草稿" + i);
		await click("返回会话");
	}
	await click("列表页的加载逻辑");
	await expect(page.getByText(/已保留 8 个/)).toBeVisible();
	assert.equal(calls("open").length, 8);
	await button("移除任务").first().click();
	await click("取消");
	await expect(page.locator(".task-link")).toHaveCount(8);
	await button("移除任务").first().click();
	await click("丢弃草稿");
	await expect(page.locator(".task-link")).toHaveCount(7);
	await expect(button("草稿0")).toHaveCount(0);
	await click("关闭");
	await click("列表页的加载逻辑");
	await expect(button("选择模型")).toBeEnabled();
	assert.equal(calls("open").length, 9);
	assert.equal(calls("send").length, 0);
});

test("手机冻结或离线时取消旧心跳，唤醒即复核，迟到的旧响应不清空草稿", async t => {
	const { page, api, click, button, calls } = await fixture(t);
	await click(sessions[0].title);
	await expect(button("选择模型")).toBeEnabled();
	const field = page.getByRole("textbox", { name: "消息", exact: true });
	await field.fill("唤醒草稿");
	const ping = api.ping;
	for (const kind of ["freeze", "offline"]) {
		const before = calls("ping").length;
		const old = Promise.withResolvers(), fresh = Promise.withResolvers();
		api.ping = () => old.promise;
		await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
		await expect.poll(() => calls("ping").length).toBe(before + 1);
		api.ping = () => fresh.promise;
		await page.evaluate(kind => {
			if (kind === "freeze") {
				document.dispatchEvent(new Event("freeze"));
				document.dispatchEvent(new Event("resume"));
			} else {
				window.dispatchEvent(new Event("offline"));
				window.dispatchEvent(new Event("online"));
			}
			document.dispatchEvent(new Event("visibilitychange"));
		}, kind);
		await expect.poll(() => calls("ping").length, { timeout: 1800 }).toBe(before + 2);
		await expect(button("发送")).toBeDisabled();
		old.resolve(401);
		fresh.resolve(ping());
		await expect(button("发送")).toBeEnabled();
		await expect(field).toHaveValue("唤醒草稿");
		assert.equal(calls("ping").length, before + 2);
	}
	assert.equal(calls("open").length, 1);
	assert.equal(calls("send").length, 0);
});

test("Android 保持在线切换网络时替换卡住的检测，慢网提醒后自动恢复，不重发", async t => {
	const { page, api, click, calls, button, shot } = await fixture(t);
	await click(sessions[1].title);
	await expect(button("选择模型")).toBeEnabled();
	const field = page.getByRole("textbox", { name: "消息", exact: true });
	await field.fill("切换到流量");
	const old = Promise.withResolvers(), slow = Promise.withResolvers();
	const ping = api.ping;
	api.ping = () => old.promise;
	await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
	await expect.poll(() => calls("ping").length).toBe(1);
	api.ping = () => slow.promise;
	const handled = await page.evaluate(() => !window.dispatchEvent(new Event("pideck-network", { cancelable: true })));
	assert.equal(handled, true);
	await expect.poll(() => calls("ping").length).toBe(2);
	old.resolve(401);
	await expect(page.locator(".dock .status")).toContainText("网络不稳定");
	await expect(button("发送")).toBeDisabled();
	await shot("slow-network", 320, 640);
	api.ping = ping;
	slow.resolve(0);
	await expect(page.locator(".dock .status")).toContainText("自动重连");
	await expect(button("发送")).toBeEnabled({ timeout: 3200 });
	await expect(field).toHaveValue("切换到流量");
	await expect(page.locator(".dock .status")).toBeHidden();
	assert.equal(calls("ping").length, 3);
	assert.equal(calls("send").length, 0);
	assert.equal(calls("open").length, 1);
});

test("Tailscale 心跳变慢提示网络不稳，正常响应后清除且不换地址", async t => {
	const origin = "https://desk.lab.ts.net:18443";
	const { page, api, click, shot } = await fixture(t, { origin });
	const slow = Promise.withResolvers();
	api.ping = () => slow.promise;
	await click("设置");
	await click("检测连接");
	await expect(page.getByRole("dialog")).toContainText("网络不稳定");
	await expect(page.getByRole("dialog")).toContainText("Tailscale 会尝试直连");
	await shot("slow-tailnet", 320, 640);
	await page.emulateMedia({ colorScheme: "dark" });
	await shot("slow-settings");
	await click("关闭");
	await expect(page.locator(".rail footer")).toContainText("网络不稳定");
	slow.resolve({ scope: "one" });
	await expect(page.locator(".rail footer")).toContainText("已连接");
	assert.equal(page.url(), origin + "/");
});

test("ACP 游标缺口原地恢复，不重开会话或重放旧增量，并从新游标继续轮询", async t => {
	const { page, api, click, calls, button } = await fixture(t);
	await click(sessions[1].title);
	await expect(button("选择模型")).toBeEnabled();
	await expect.poll(() => calls("poll").length).toBeGreaterThan(0);
	const firstHandle = calls("poll")[0].handle;
	api.send = () => ({ ok: true });
	api.poll = ({ since }) => since < 3000
		? { skipped: true, cursor: 3000, state: { ...state, sessionId: sessions[1].id }, events: [{ kind: "text_delta", delta: "过期片段" }, { kind: "settled", aborted: true }] }
		: { cursor: 3000, state: { ...state, sessionId: sessions[1].id }, events: [] };
	await page.getByRole("textbox", { name: "消息", exact: true }).fill("重新运行");
	await click("发送");
	await click("返回会话");
	await expect(page).toHaveTitle("已停止生成 · PiDeck");
	await expect(button("返回当前对话")).toContainText("已停止生成");
	assert.equal(calls("send").length, 1);
	await expect.poll(() => calls("poll").filter(p => p.since === 3000).length).toBeGreaterThanOrEqual(1);
	assert.equal(calls("open").length, 1);
	assert.equal(calls("history").length, 2);
	assert.ok(calls("poll").every(p => p.handle === firstHandle || !p.handle));
	await expect(page.locator(".stage")).not.toContainText("过期片段");
});

test("长轮询按游标增量续推纯增量批次，断网恢复不重新读取历史或重开会话", async t => {
	const { page, api, click, calls, button } = await fixture(t);
	let cursor = 40;
	const queued = [];
	const waiters = new Set();
	const notify = () => { for (const wake of waiters) wake(); waiters.clear(); };
	let currentState = { ...state };
	api.open = () => ({ handle: "stream-handle", cursor, events: [], models: [model], state: currentState });
	api.poll = async ({ waitMs }) => {
		if (waitMs && !queued.length) {
			await new Promise(resolve => {
				const timer = setTimeout(done, Math.min(waitMs, 250));
				function done() { clearTimeout(timer); waiters.delete(done); resolve(); }
				waiters.add(done);
			});
		}
		const batch = queued.splice(0);
		cursor += batch.length;
		const pureDelta = batch.length > 0 && batch.every(ev => ev.kind === "text_delta");
		return { longPoll: !!waitMs, cursor, skipped: false, events: batch, ...(pureDelta ? {} : { state: currentState }) };
	};
	await click(sessions[0].title);
	await expect(button("选择模型")).toBeEnabled();
	await expect.poll(() => calls("poll").some(p => p.waitMs > 0)).toBe(true);

	currentState = { ...currentState, streaming: true, status: "streaming" };
	queued.push({ kind: "assistant_start", id: "stream-a1" });
	notify();
	await expect(page.locator(".assistant").last()).toBeVisible();

	const expectedText = "增量片段。".repeat(60);
	for (let part = 0; part < 3; part++) {
		for (let i = 0; i < 20; i++) queued.push({ kind: "text_delta", delta: "增量片段。" });
		notify();
		await page.waitForTimeout(80);
	}
	await expect(page.locator(".assistant").last()).toContainText(expectedText);
	assert.equal(calls("history").length, 1);
	assert.equal(calls("open").length, 1);
	const beforeSince = calls("poll").at(-1).since;
	assert.ok(beforeSince > 40);

	// Returning to a backgrounded chat and reconnecting resume from the cursor without reopening.
	await click("返回会话");
	await click(sessions[0].title);
	await expect(page.locator(".thread .assistant").last()).toContainText(expectedText);
	const opensBeforeReconnect = calls("open").length, historyBeforeReconnect = calls("history").length, pollsBeforeReconnect = calls("poll").length;
	await page.evaluate(() => { window.dispatchEvent(new Event("offline")); });
	await page.evaluate(() => { window.dispatchEvent(new Event("online")); });
	await expect.poll(() => calls("poll").length).toBeGreaterThan(pollsBeforeReconnect);
	await page.waitForTimeout(150);
	assert.equal(calls("open").length, opensBeforeReconnect);
	assert.equal(calls("history").length, historyBeforeReconnect);
	await expect(page.locator(".assistant").last()).toContainText(expectedText);
});


test("SSE 增量推送零 HTTP 轮询，缺口原地恢复并按新游标重连，断流降级长轮询", async t => {
	const { page, api, click, calls, button } = await fixture(t);
	await page.evaluate(() => {
		window.__sources = [];
		window.EventSource = class {
			constructor(url) { this.url = url; this.closed = false; this.handlers = {}; window.__sources.push(this); }
			addEventListener(type, fn) { (this.handlers[type] ||= []).push(fn); }
			close() { this.closed = true; }
			emit(type, data) {
				if (this.closed) return;
				const event = { data: JSON.stringify(data) };
				if (type === "message") this.onmessage?.(event);
				for (const fn of this.handlers[type] || []) fn(event);
			}
			open() { this.onopen?.({}); }
			fail() { this.onerror?.({}); }
		};
	});
	await click(sessions[0].title);
	await expect(button("选择模型")).toBeEnabled();
	await expect.poll(() => page.evaluate(() => window.__sources.length)).toBe(1);
	const firstUrl = await page.evaluate(() => window.__sources[0].url);
	assert.match(firstUrl, /\/api\/stream\?handle=/);
	assert.match(firstUrl, /since=0/);
	await page.evaluate(runningState => {
		const es = window.__sources[0];
		es.open();
		es.emit("message", { cursor: 1, events: [{ kind: "assistant_start", id: "sse-a" }], state: runningState });
		es.emit("message", { cursor: 2, events: [{ kind: "text_delta", delta: "增量A" }] });
		es.emit("message", { cursor: 3, events: [{ kind: "text_delta", delta: "增量B" }] });
	}, { ...state, streaming: true, status: "streaming" });
	await expect(page.locator(".assistant").last()).toContainText("增量A增量B");
	await page.waitForTimeout(300);
	assert.equal(calls("poll").length, 0);
	assert.equal(calls("history").length, 1);
	assert.equal(calls("open").length, 1);

	// Cursor gap arrives over SSE: recover in place (no open), then reopen SSE from the new cursor.
	api.history = () => ({ items: [{ kind: "assistant", id: "persisted", text: "补齐的新消息" }], start: 0, hasMore: false, total: 1 });
	await page.evaluate(stopped => window.__sources[0].emit("message", { cursor: 500, skipped: true, state: stopped, liveMessages: [], events: [] }), { ...state, streaming: false });
	await expect(page.locator(".thread")).toContainText("补齐的新消息");
	await expect.poll(() => page.evaluate(() => window.__sources.length)).toBe(2);
	assert.equal(calls("open").length, 1);
	const secondUrl = await page.evaluate(() => window.__sources[1].url);
	assert.match(secondUrl, /since=500/);
	await page.evaluate(() => window.__sources[1].open());

	// Dropped SSE stream falls back to HTTP poll on the same handle/cursor without re-reading history.
	api.poll = () => ({ cursor: 500, state, events: [] });
	await page.evaluate(() => window.__sources[1].fail());
	await expect.poll(() => calls("poll").length, { timeout: 4500 }).toBeGreaterThanOrEqual(1);
	assert.equal(calls("open").length, 1);
	assert.equal(calls("history").length, 2);
});

test("切网时废弃旧轮询，先核验授权再恢复游标，保留草稿", async t => {
	const { page, api, click, button, calls } = await fixture(t);
	const pending = Promise.withResolvers(), old = Promise.withResolvers();
	api.poll = () => old.promise;
	await click(sessions[0].title);
	await expect(button("选择模型")).toBeEnabled();
	const field = page.getByRole("textbox", { name: "消息", exact: true });
	await field.fill("未发送的草稿");
	await expect.poll(() => calls("poll").length).toBe(1);
	api.ping = () => pending.promise;
	await page.evaluate(() => {
		window.dispatchEvent(new Event("offline"));
		window.dispatchEvent(new Event("online"));
		document.dispatchEvent(new Event("visibilitychange"));
	});
	await expect.poll(() => calls("ping").length).toBe(1);
	old.resolve({ cursor: 99, state, events: [{ kind: "user_message", text: "过期回显" }] });
	await expect(button("发送")).toBeDisabled();
	assert.equal(calls("poll").length, 1);
	api.poll = () => ({ cursor: 2, state, events: [] });
	pending.resolve({ ok: true, scope: "one" });
	await expect(button("发送")).toBeEnabled();
	assert.deepEqual(calls("poll")[1], { handle: "h1", since: 0, waitMs: 5000, throttleMs: 50 });
	await expect(page.getByText("过期回显")).toHaveCount(0);
	await expect(field).toHaveValue("未发送的草稿");
	assert.equal(calls("send").length, 0);
	api.ping = () => ({ ok: true, scope: "one", rights: { readOnly: true } });
	const count = calls("poll").length;
	await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
	await expect(button("发送")).toHaveCount(0);
	assert.equal(calls("poll").length, count);
});

test("跨项目任务按状态筛选、显示耗时，唤醒立即同步并提示新结束的任务", async t => {
	const { page, api, click, button, shot, calls } = await fixture(t);
	const jobs = [
		{ ...sessions[4], status: "running", elapsedMs: 3661000 },
		{ ...sessions[1], status: "waiting", elapsedMs: 62000 },
		{ ...sessions[0], status: "done", elapsedMs: 900 },
		{ ...sessions[2], status: "failed" },
		{ ...sessions[3], status: "stopped", elapsedMs: 7500 },
	];
	api.tasks = () => ({ tasks: jobs });
	await click("跨项目任务");
	const rows = page.locator("dialog .task-link");
	await expect(rows).toHaveCount(5);
	await expect(rows.first()).toContainText("01:02");
	await expect(rows.nth(1)).toContainText("1:01:01");
	await expect(page.locator("dialog")).not.toContainText("刚刚结束");
	for (const width of [320, 760]) {
		await shot("monitor-" + width, width, width === 320 ? 640 : 720);
		assert.ok(await page.locator(".task-filters").evaluate(el => el.scrollWidth <= el.clientWidth &&
			[...el.children].every(btn => btn.offsetHeight >= 44 && btn.offsetWidth >= 44)));
	}
	await page.emulateMedia({ colorScheme: "dark" });
	await shot("monitor-761", 761, 720);
	await shot("monitor-dark");
	await click("待确认任务");
	await expect(rows).toHaveCount(1);
	await click("运行中任务");
	await expect(rows).toHaveCount(1);
	const old = Promise.withResolvers();
	api.tasks = () => old.promise;
	await click("刷新任务");
	await expect(button("刷新任务")).toBeDisabled();
	await expect.poll(() => calls("tasks").length).toBeGreaterThanOrEqual(2);
	api.tasks = () => ({ tasks: jobs });
	jobs[0].status = "done";
	await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
	await expect(page.getByText(/1 个任务刚刚结束/)).toBeVisible({ timeout: 2500 });
	old.resolve({ tasks: [] });
	await expect(page.getByText("此状态下暂无任务")).toBeVisible();
	await click("已结束任务");
	await expect(rows).toHaveCount(4);
	await expect(button("已结束任务")).toHaveAttribute("aria-pressed", "true");
	await shot("monitor-finished", 390, 355);
	await click("刷新任务");
	await expect(page.locator("dialog")).not.toContainText("刚刚结束");
	await click("关闭");
	const count = calls("tasks").length;
	await page.evaluate(() => window.dispatchEvent(new Event("online")));
	await expect.poll(() => calls("ping").length).toBeGreaterThanOrEqual(2);
	assert.equal(calls("tasks").length, count);
});

test("跨项目任务只读展示外部 Agent 委派，按状态筛选并独立更新计数", async t => {
	const { page, api, click, shot, calls } = await fixture(t);
	const projects = api.projects;
	const long = "移动端工作台兼容性验证".repeat(5);
	api.projects = () => ({ ...projects(), projects: [project, { id: "p7", ref: "p".repeat(43), name: long }] });
	await page.reload();
	const tasks = [{ ...sessions[0], status: "running", elapsedMs: 62000 }];
	const agent = (projectId, status, count) => ({ projectId, source: "agent", status, count });
	const delegations = [
		agent("p7", "pending", 8), agent("demo", "running", 2), agent("demo", "done", 12),
		agent("p7", "failed", 3), agent("demo", "rejected", 1), agent("demo", "cancelled", 4),
		{ ...agent("demo", "running", 9), source: "other" }, agent("demo", "unknown", 1),
	];
	const loading = Promise.withResolvers();
	api.tasks = () => loading.promise;
	await click("跨项目任务");
	const section = page.locator("dialog .delegations");
	const rows = section.locator("p");
	const info = page.locator(".monitor-note");
	await expect(info).toHaveText("正在读取…");
	await shot("delegations-loading", 320, 640);
	api.tasks = () => ({ tasks, delegations });
	loading.resolve(api.tasks());
	await expect(info).toHaveText("会话任务 1 / 1 · 外部 Agent 委派 30 / 30");
	await expect(section.getByRole("heading")).toContainText("外部 Agent 委派");
	await expect(section.getByText("只读")).toBeVisible();
	await expect(rows.locator(".meta")).toHaveText(["待审批", "运行中", "已完成", "失败", "已拒绝", "已取消"]);
	await expect(rows.locator(".amount")).toHaveText(["8 项", "2 项", "12 项", "3 项", "1 项", "4 项"]);
	await expect(rows.first().locator(".clip")).toHaveAttribute("title", long);
	await expect(rows.nth(1)).toContainText(project.name);
	await expect(section.locator("button, a, [role=button], [tabindex]")).toHaveCount(0);
	const session = page.locator("dialog .task-link");
	await expect(session).not.toContainText("Agent");
	await expect(session.locator("time")).toHaveText("01:02");
	await rows.first().click();
	await expect(section).toBeVisible();
	for (const op of ["open", "history", "permission", "abort"]) assert.equal(calls(op).length, 0);
	for (const [width, height, colorScheme] of [[320, 640, "light"], [390, 844, "dark"], [760, 720, "light"], [761, 720, "dark"], [1280, 800, "light"]]) {
		await page.emulateMedia({ colorScheme });
		await shot(`delegations-${width}`, width, height);
		assert.ok(await section.evaluate(node => node.scrollWidth <= node.clientWidth));
		await expect(rows.last()).toBeInViewport({ ratio: 1 });
	}
	await click("已结束任务");
	await expect(rows).toHaveCount(4);
	await expect(info).toContainText("委派 20 / 30");
	await click("待确认任务");
	await expect(rows).toHaveCount(1);
	await expect(rows.first()).toContainText("待审批");
	await expect(page.locator(".monitor .empty")).toBeHidden();
	await click("运行中任务");
	await expect(rows).toHaveCount(1);
	delegations[1].count = 4;
	await click("刷新任务");
	await expect(rows.first()).toContainText("4 项");
	await expect(info).toContainText("委派 4 / 32");
	await click("全部任务");
	api.tasks = () => ({ tasks: [], delegations });
	await click("刷新任务");
	await expect(info).toContainText("会话任务 0 / 0");
	await expect(page.locator(".monitor .empty")).toBeHidden();
	await page.setViewportSize({ width: 390, height: 355 });
	await rows.last().scrollIntoViewIfNeeded();
	await expect(rows.last()).toBeInViewport({ ratio: 1 });
	await shot("delegations-short", 390, 355);
	api.tasks = () => 500;
	await click("刷新任务");
	await expect(info).toContainText("正在重试");
	await expect(rows).toHaveCount(6);
	await shot("delegations-retry", 320, 640);
	api.tasks = () => ({ tasks: [] });
	await click("刷新任务");
	await expect(page.locator(".monitor .empty")).toHaveText("暂无任务");
	await expect(section).toBeHidden();
	await expect(info).toHaveText("电脑保留的任务 · 0 / 0");
	await shot("delegations-empty", 320, 640);
});

test("跨项目任务优先待确认，切换同名会话保留原项目草稿", async t => {
	const { page, api, click, button, calls } = await fixture(t);
	const field = page.getByRole("textbox", { name: "消息", exact: true });
	await click(sessions[0].title);
	await field.fill("项目独立草稿");
	await click("返回会话");
	api.tasks = () => ({ tasks: [
		{ ...sessions[0], status: "done" },
		{ ...sessions[0], projectId: "p7", title: "跨项目审批", status: "waiting" },
		{ ...sessions[1], projectId: "gone", title: "已移除的项目", status: "running" },
	] });
	await click("跨项目任务");
	await expect(page.locator("dialog .task-link").first()).toContainText("等待确认 · Workshop 7");
	await expect(button("已移除的项目")).toBeDisabled();
	await click("跨项目审批");
	await expect(button("选择模型")).toBeEnabled();
	await expect(field).toHaveValue("");
	assert.deepEqual(calls("open").at(-1), { projectId: "p7", sessionId: "s0" });
	await click("返回会话");
	await click("跨项目任务");
	await page.locator("dialog .task-link").last().click();
	await expect(field).toHaveValue("项目独立草稿");
	assert.equal(calls("open").length, 2);
});

test("终端回执丢失后只核对序号和输出，收回权限立即关面板", async t => {
	const { page, api, click, button, calls, shot } = await fixture(t);
	await expect(button("新建会话")).toBeVisible();
	await expect(button("项目终端")).toBeHidden();
	const rights = { terminal: true };
	api.ping = () => ({ ok: true, scope: "one", rights });
	const wake = () => page.evaluate(() => window.dispatchEvent(new Event("online")));
	const shell = { handle: "test", cursor: 0, shell: "Test", running: true, sequence: 0 };
	api.termOpen = () => shell;
	api.termInput = () => { shell.sequence++; return 0; };
	api.termPoll = ({ since }) => ({ ...shell, cursor: shell.sequence, data: shell.sequence > since ? "fixture result" : "" });
	await wake();
	await click("项目终端");
	const input = page.getByLabel("输入命令");
	await input.fill("echo fixture");
	await click("执行命令");
	await expect(page.getByLabel("终端输出")).toHaveText("fixture result");
	await expect(input).toHaveValue("");
	await shot("console-320", 320, 640);
	await expect(button("执行命令")).toBeInViewport({ ratio: 1 });
	assert.ok(await page.locator(".console").evaluate(node => node.scrollWidth <= node.clientWidth));
	await wake();
	await expect.poll(() => calls("termPoll").at(-1)?.since).toBe(1);
	assert.deepEqual(calls("termInput"), [{ projectId: "demo", handle: "test", line: "echo fixture", sequence: 0 }]);
	const before = calls("termPoll").length;
	const hold = Promise.withResolvers();
	api.ping = () => hold.promise;
	await wake();
	await expect(button("执行命令")).toBeDisabled();
	await expect(button("结束终端")).toBeDisabled();
	assert.equal(calls("termPoll").length, before);
	rights.terminal = false;
	hold.resolve({ ok: true, scope: "one", rights });
	await expect(page.getByRole("dialog")).toHaveCount(0);
	await expect(button("项目终端")).toBeHidden();
});

test("Android 仅原生客户端标记允许在 WebView 拍照", async t => {
	const { page, click, button } = await fixture(t);
	await click("列表页的加载逻辑");
	await expect(button("选择模型")).toBeEnabled();
	const ua = "Mozilla/5.0 (Linux; Android 15; wv)";
	const setUA = value => page.evaluate(value => Object.defineProperty(navigator, "userAgent", { configurable: true, value }), value);
	await setUA(ua);
	await click("添加图片");
	await expect(button("拍照")).toHaveCount(0);
	await click("关闭");
	await setUA(ua + " PiDeckRemote/1");
	await click("添加图片");
	await expect(button("拍照")).toBeVisible();
	await click("关闭");
	await setUA(ua + " PiDeckRemote/2");
	await click("添加图片");
	const [picker] = await Promise.all([page.waitForEvent("filechooser", { timeout: 3000 }), click("拍照")]);
	assert.equal(picker.isMultiple(), false);
	assert.equal(await picker.element().getAttribute("accept"), "image/*");
	assert.equal(await picker.element().getAttribute("capture"), "environment");
	await picker.setFiles([]);
});

test("拍照使用后置相机，重新选相册恢复多选并清除 capture", async t => {
	const { page, click, button, shot } = await fixture(t);
	await click("列表页的加载逻辑");
	await expect(button("选择模型")).toBeEnabled();
	const input = page.locator("input[type=file]");
	await input.evaluate(node => { if (!("capture" in node)) node.capture = ""; });
	for (const option of ["拍照", "从相册选择"]) {
		await click("添加图片");
		if (option === "拍照") await shot("photo", 320, 640);
		const [picker] = await Promise.all([page.waitForEvent("filechooser", { timeout: 3000 }), click(option)]);
		assert.equal(picker.isMultiple(), option !== "拍照");
		assert.equal(await input.getAttribute("capture"), option === "拍照" ? "environment" : null);
		await picker.setFiles([]);
	}
	await expect(button("发送")).toBeDisabled();
});

test("通知 worker 只接受同源隐藏窗口的固定状态，点击聚焦原窗口，不接管网络", async () => {
	const handlers = {}, shown = [], focus = [], cleared = [];
	const client = { type: "window", id: "demo", url: defaultOrigin + "/", visibilityState: "hidden", focus: () => focus.push("focus"), postMessage: v => focus.push(v) };
	const self = {
		location: { origin: defaultOrigin }, clients: { get: id => id === client.id ? client : null },
		registration: {
			showNotification: (title, { body, tag, data }) => shown.push([title, body, tag, data]),
			getNotifications: async ({ tag }) => [{ close: () => cleared.push(tag) }],
		},
		addEventListener(name, cb) { handlers[name] = cb; },
	};
	runInNewContext(await readFile(new URL("../notify.js", import.meta.url), "utf8"), { self, URL });
	assert.deepEqual(Object.keys(handlers), ["message", "notificationclick"]);
	let promise;
	const waitUntil = p => { promise = p; };
	const send = (data, source = client) => handlers.message({ data, source, waitUntil });
	send("私密内容");
	send("等待确认", { ...client, url: "https://elsewhere.invalid/" });
	send("等待确认", { ...client, visibilityState: "visible" });
	send("等待确认");
	send("等待回答");
	assert.deepEqual(shown, ["等待确认", "等待回答"].map(body => ["PiDeck", body, "pideck-demo", "demo"]));
	handlers.notificationclick({ notification: { data: client.id, close() {} }, waitUntil });
	await promise;
	assert.deepEqual(focus, ["focus", "show-task"]);
	send("clear");
	await promise;
	assert.deepEqual(cleared, ["pideck-demo"]);
});
