import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";

const projectId = "notes";
const branch = `feature/${"offline-".repeat(6)}review`;
const head = "a7e1b8c0".repeat(5);
const info = { branch, branches: [branch, "main", "release"], upstream: "origin/release", clean: true, ahead: 2, behind: 0, snapshot: "review-a", head };
const commits = ["修复离线编辑时重复保存的问题", "<img src=x> 改进文件预览", "更新测试夹具"].map((subject, i) => ({ id: `${i}${head.slice(1)}`, subject, date: "2026-12-15" }));
commits[0].id = head;

// Real panel and shared API with a fully intercepted offline origin.
async function fixture(t, gitSync = true) {
	const browser = await chromium.launch({ headless: true });
	const errors = [], requests = [];
	t.after(async () => { await browser.close(); assert.deepEqual(errors, []); });
	const page = await browser.newPage({ offline: true, serviceWorkers: "block", locale: "zh-CN", viewport: { width: 320, height: 640 } });
	page.setDefaultTimeout(3000);
	page.on("pageerror", error => errors.push(error.message));
	const handlers = { gitInfo: () => info, gitLog: () => ({ commits }) };
	await page.route("**/*", async route => {
		const req = route.request();
		const { origin, pathname } = new URL(req.url());
		if (origin === "https://sync.invalid") {
			if (pathname === "/") return route.fulfill({ contentType: "text/html", headers: { "Content-Security-Policy": "default-src 'self'" }, body: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/ink.css"><link rel="stylesheet" href="/files.css"><link rel="stylesheet" href="/git-sync.css"><dialog aria-labelledby="panel-title"></dialog>' });
			if (["/ink.css", "/files.css", "/git-sync.css", "/ui.js", "/git-sync.js"].includes(pathname)) return route.fulfill({ path: fileURLToPath(new URL(`..${pathname}`, import.meta.url)) });
			if (pathname === "/api/stream" && req.method() === "GET") return route.fulfill({ status: 404, json: {} });
			const op = pathname.slice(5);
			if (pathname.startsWith("/api/") && req.method() === "POST" && Object.hasOwn(handlers, op)) {
				requests.push({ op, body: req.postDataJSON() });
				const json = await handlers[op]();
				return json ? route.fulfill({ json, status: json.error ? 409 : 200 }) : route.abort();
			}
		}
		errors.push(pathname);
		return route.abort();
	});
	await page.goto("https://sync.invalid/");
	await page.evaluate(async project => {
		const { gitSync } = await import("/git-sync.js");
		gitSync(project, () => { document.querySelector("dialog").textContent = "已返回"; });
	}, { id: projectId, name: "Field Notes", gitWrite: true, gitSync });
	const button = name => page.getByRole("button", { name, exact: true });
	const shot = async (width, height, theme, state) => {
		await page.setViewportSize({ width, height });
		await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
		await page.screenshot({ path: fileURLToPath(new URL(`../test-results/git-sync-${state}-${width}-${theme}.png`, import.meta.url)), animations: "disabled" });
		assert.deepEqual(await page.locator("html, dialog, .panel, .scroll, .scroll *").evaluateAll(nodes => nodes.filter(n => n.clientWidth && n.scrollWidth > n.clientWidth + 1).map(n => n.className)), []);
		assert.equal(await page.locator("button:visible,summary:visible").evaluateAll(nodes => nodes.every(n => n.offsetHeight >= 44 && n.offsetWidth >= 44)), true);
	};
	return { page, handlers, button, click: name => button(name).click(), shot, calls: op => requests.filter(r => r.op === op).map(r => r.body) };
}

test("独立同步权限关闭时仍能查看本地分支和历史，返回 Git 面板", async t => {
	const { page, click, calls, shot } = await fixture(t, false);
	await expect(page.getByText(commits[1].subject)).toBeVisible();
	await expect(page.locator("img")).toHaveCount(0);
	await expect(page.getByRole("button", { name: /推送|拉取/ })).toHaveCount(0);
	await page.locator("summary").click();
	await expect(page.getByText("release", { exact: true })).toBeVisible();
	await shot(390, 844, "dark", "branches");
	for (const op of ["gitInfo", "gitLog"]) assert.deepEqual(calls(op), [{ projectId }]);
	await click("返回 Git 面板");
	await expect(page.getByText("已返回")).toBeVisible();
});

test("确认显示完整目标与快照，取消和连续点击不会重复推送", async t => {
	const { page, click, button, handlers, calls, shot } = await fixture(t);
	handlers.gitPush = () => ({ ok: true });
	await expect(page.getByText(commits[0].subject)).toBeVisible();
	await shot(320, 640, "light", "log");
	await shot(760, 720, "dark", "log");
	await shot(761, 720, "light", "log");
	await click("推送");
	await expect(page.locator("dialog")).toContainText(branch);
	await expect(page.locator("dialog")).toContainText(info.upstream);
	await expect(button("取消")).toBeFocused();
	await click("取消");
	assert.equal(calls("gitPush").length, 0);
	await click("推送");
	await shot(320, 640, "dark", "confirm");
	await button("确认推送").evaluate(node => { node.click(); node.click(); });
	await expect(page.getByText("推送完成")).toBeVisible();
	assert.deepEqual(calls("gitPush"), [{ projectId, confirm: true, snapshot: info.snapshot }]);
});

test("断线或结果未知只允许刷新核对，刷新不重放写入", async t => {
	const { page, click, handlers, calls, shot } = await fixture(t);
	handlers.gitPull = () => null;
	await click("拉取");
	await expect(page.locator("dialog")).toContainText("快进");
	await click("确认拉取");
	await expect(page.locator("dialog")).toContainText("不会自动重试");
	await expect(page.getByRole("button", { name: /确认|重试/ })).toHaveCount(0);
	await shot(320, 360, "light", "error");
	await click("刷新");
	await expect(page.getByText(commits[0].subject)).toBeVisible();
	assert.deepEqual(calls("gitPull"), [{ projectId, confirm: true, snapshot: info.snapshot }]);
});

test("工作区脏、无上游、快照无效或历史已变化均不能直接同步", async t => {
	const { page, click, handlers, button } = await fixture(t);
	await expect(button("推送")).toBeVisible();
	for (const change of [{ clean: false }, { upstream: null }, { snapshot: "" }, { branch: null }, { head: "b".repeat(40) }]) {
		handlers.gitInfo = () => ({ ...info, ...change });
		await click("刷新");
		await expect(page.getByText(commits[0].subject)).toBeVisible();
		await expect(page.getByRole("button", { name: /推送|拉取/ })).toHaveCount(0);
	}
	handlers.gitInfo = () => ({ ...info, head: null, snapshot: null, upstream: null });
	handlers.gitLog = () => ({ commits: [] });
	await click("刷新");
	await expect(page.getByText("暂无提交")).toBeVisible();
});
