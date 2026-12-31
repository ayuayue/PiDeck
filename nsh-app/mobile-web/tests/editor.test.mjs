import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";

const projectId = "demo";
const path = `src/${"pagination-".repeat(4)}state.ts`;
const content = `// 下一页\nexport function next(page) {\n\tconst size = 20;\n\treturn page + size;\n}\n\nconst label = "继续";\n`;
const source = { content, version: "revision-a", bom: true, eol: "CRLF" };

// Mount the real editor and shared modal. Only local assets and stubbed API replies are reachable.
async function fixture(t, { edit = true, read = source, save = { ok: true }, status = 200 } = {}) {
	const browser = await chromium.launch({ headless: true });
	const errors = [], calls = [];
	t.after(async () => { await browser.close(); assert.deepEqual(errors, []); });
	const page = await browser.newPage({ offline: true, locale: "zh-CN", serviceWorkers: "block", viewport: { width: 320, height: 640 } });
	page.setDefaultTimeout(3500);
	page.on("pageerror", error => errors.push(error.message));
	page.on("console", msg => { if (/content security policy/i.test(msg.text())) errors.push(msg.text()); });
	await page.route("**/*", async route => {
		const req = route.request();
		const url = new URL(req.url());
		if (url.origin === "https://editor.invalid") {
			if (url.pathname === "/") return route.fulfill({ contentType: "text/html", headers: { "Content-Security-Policy": "default-src 'self'; object-src 'none'; base-uri 'none'" },
				body: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/ink.css"><link rel="stylesheet" href="/files.css"><link rel="stylesheet" href="/editor.css"><dialog aria-labelledby="panel-title"></dialog>' });
			if (["/ink.css", "/files.css", "/editor.css", "/editor.js", "/ui.js"].includes(url.pathname)) return route.fulfill({ path: fileURLToPath(new URL(`..${url.pathname}`, import.meta.url)) });
			if (req.method() === "POST" && ["/api/editRead", "/api/editSave"].includes(url.pathname)) {
				const op = url.pathname.slice(5);
				calls.push({ op, ...req.postDataJSON() });
				const json = await (op === "editRead" ? read : save);
				if (!json) return route.abort();
				return route.fulfill({ status: op === "editSave" ? status : 200, json });
			}
		}
		errors.push(url.href);
		return route.abort();
	});
	await page.goto("https://editor.invalid/");
	await page.evaluate(async ({ project, path }) => {
		const { editor } = await import("/editor.js");
		const { panel } = await import("/ui.js");
		window.project = project;
		window.returns = 0;
		void editor(project, path, () => { window.returns++; panel("文件预览"); });
	}, { project: { id: projectId, edit }, path });
	const button = name => page.getByRole("button", { name, exact: true });
	const click = name => button(name).click();
	const field = page.getByRole("textbox", { name: "文件内容" });
	const shot = async (name, width, height, theme = "light") => {
		await page.setViewportSize({ width, height });
		await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
		await page.screenshot({ path: fileURLToPath(new URL(`../test-results/editor-${name}.png`, import.meta.url)), animations: "disabled" });
		assert.deepEqual(await page.locator("html,dialog,.editor,.edit-path,.edit-actions,.edit-diff").evaluateAll(nodes => nodes.filter(n => n.scrollWidth > n.clientWidth || n.scrollHeight > n.clientHeight && n.matches(".editor,dialog")).map(n => n.className)), []);
		assert.deepEqual(await page.locator("button:visible").evaluateAll(nodes => nodes.filter(n => n.offsetHeight < 44 || n.offsetWidth < 44 || n.getBoundingClientRect().bottom > innerHeight).map(n => n.title)), []);
	};
	return { page, field, button, click, calls, shot };
}

test("高亮与差异保留源码和长路径，确认前可回退，重复点击只保存一次", async t => {
	const { page, field, click, button, calls, shot } = await fixture(t);
	await expect(field).toHaveValue(content);
	await expect(button("查看差异")).toBeDisabled();
	await expect(page.locator(".edit-path")).toHaveText(path);
	await expect(page.locator(".edit-keyword").first()).toHaveText("export");
	await expect(page.locator(".edit-string")).toHaveText('"继续"');
	await shot("320", 320, 640);
	const draft = content.replace("20", "40").replace('"继续";\n', '"下一页";');
	await field.fill(draft);
	await shot("390-short", 390, 355, "dark");
	await click("查看差异");
	await expect(page.locator(".edit-diff .hunk")).toHaveCount(2);
	await expect(page.locator(".remove").first()).toContainText("20");
	await expect(page.locator(".insert").first()).toContainText("40");
	await expect(page.locator(".edit-diff")).toContainText("文件末尾无换行");
	await shot("diff-390", 390, 844, "dark");
	await shot("diff-760", 760, 640);
	await click("继续编辑");
	await expect(field).toHaveValue(draft);
	await shot("761", 761, 640);
	await shot("1280", 1280, 800, "dark");
	await page.setViewportSize({ width: 320, height: 640 });
	const literal = `${draft}\nconst example = "<img src=x> /sample/code/file";\n`;
	await field.fill(literal);
	assert.equal(await page.locator(".edit-source pre").textContent(), literal + "\n");
	await click("查看差异");
	await expect(page.locator(".edit-diff")).toContainText("<img src=x> /sample/code/file");
	await expect(page.locator("dialog img")).toHaveCount(0);
	assert.deepEqual(calls, [{ op: "editRead", projectId, path }]);
	await button("确认保存").evaluate(node => { node.click(); node.click(); });
	await expect(page.getByText("文件预览")).toBeVisible();
	assert.deepEqual(calls[1], { op: "editSave", projectId, path, version: source.version, content: literal });
	assert.equal(calls.length, 2);
	assert.equal(await page.evaluate(() => window.returns), 1);
});

test("关闭按钮、遮罩、Esc、返回都先确认丢弃草稿，退出后释放监听器", async t => {
	const { page, field, click, button, calls, shot } = await fixture(t);
	await field.fill("草稿");
	await click("关闭");
	await expect(button("放弃草稿")).toBeVisible();
	await click("取消");
	assert.equal(await page.evaluate(() => window.dispatchEvent(new Event("pideck-back", { cancelable: true }))), false);
	await expect(button("放弃草稿")).toBeVisible();
	await shot("discard", 320, 640, "dark");
	await click("取消");
	await page.mouse.click(10, 10);
	await click("取消");
	await page.keyboard.press("Escape");
	await click("取消");
	await expect(field).toHaveValue("草稿");
	await click("查看差异");
	await click("关闭");
	await expect(button("确认保存")).toHaveCount(0);
	await page.keyboard.press("Escape");
	await expect(button("确认保存")).toBeEnabled();
	await click("继续编辑");
	await expect(field).toHaveValue("草稿");
	await click("返回文件");
	await click("放弃草稿");
	await expect(page.getByText("文件预览")).toBeVisible();
	await page.keyboard.press("Escape");
	await expect(page.locator("dialog")).not.toBeVisible();
	assert.equal(calls.length, 1);
});

for (const [description, save, status] of [["冲突", { error: "文件已变化" }, 409], ["断网", null, 200], ["未确认", { ok: false }, 200]]) {
	test(`${description}后仅保留可复制的草稿，恢复连接不会重放`, async t => {
		const { page, field, click, button, calls, shot } = await fixture(t, { save, status });
		await field.fill("草稿");
		await click("查看差异");
		await click("确认保存");
		await expect(page.getByRole("status")).toContainText("不会自动重试");
		await expect(field).toHaveValue("草稿");
		await expect(field).not.toBeEditable();
		await expect(button("确认保存")).toHaveCount(0);
		await page.evaluate(() => window.dispatchEvent(new Event("online")));
		await click("选中草稿");
		assert.equal(await field.evaluate(n => n.selectionEnd - n.selectionStart), 2);
		if (status === 409) await shot("conflict", 320, 640);
		assert.equal(calls.length, 2);
	});
}

test("禁用权限不请求内容，确认时重新检查项目权限", async t => {
	const denied = await fixture(t, { edit: false });
	await expect(denied.page.getByRole("status")).toContainText("权限");
	assert.deepEqual(denied.calls, []);
	const { page, field, click, calls } = await fixture(t);
	await field.fill("draft");
	await click("查看差异");
	await page.evaluate(() => window.project.edit = false);
	await click("确认保存");
	await expect(page.getByRole("status")).toContainText("权限");
	await expect(page.locator("dialog")).not.toContainText("draft");
	assert.equal(calls.length, 1);
});

test("服务端撤权清空草稿，失效后的迟到响应不会返回文件", async t => {
	const { page, field, click, calls } = await fixture(t, { save: { error: "禁止编辑" }, status: 403 });
	await field.fill("draft");
	await click("查看差异");
	await click("确认保存");
	await expect(page.getByRole("status")).toContainText("权限");
	await expect(page.locator("textarea")).toHaveCount(0);
	assert.equal(calls.length, 2);
	const pending = Promise.withResolvers();
	const late = await fixture(t, { save: pending.promise });
	await late.field.fill("draft");
	await late.click("查看差异");
	await late.click("确认保存");
	await expect.poll(() => late.calls.length).toBe(2);
	await late.click("关闭");
	await expect(late.page.getByRole("status")).toContainText("正在保存");
	await late.page.evaluate(async () => (await import("/ui.js")).panel("新页面"));
	const response = late.page.waitForResponse("**/api/editSave");
	pending.resolve({ ok: true });
	await (await response).finished();
	await expect(late.page.getByText("新页面")).toBeVisible();
	assert.equal(await late.page.evaluate(() => window.returns), 0);
});

test("读取中、无效版本和断网均不可保存", async t => {
	const pending = Promise.withResolvers();
	const { page, button, shot } = await fixture(t, { read: pending.promise });
	await expect(page.getByRole("status")).toContainText("正在读取");
	await shot("loading", 320, 640);
	pending.resolve({ ...source, version: "" });
	await expect(page.getByRole("status")).toContainText("版本无效");
	await expect(button("查看差异")).toHaveCount(0);
	const lost = await fixture(t, { read: null });
	await expect(lost.page.getByRole("status")).toContainText("无法连接");
	await expect(lost.field).toHaveCount(0);
	assert.equal(lost.calls.length, 1);
});

test("大段改写完整展示首尾、未闭合字符串和行尾空白", async t => {
	const { page, field, click } = await fixture(t, { read: { ...source, content: "old\n".repeat(1100) } });
	const draft = "new\n".repeat(1100) + '"' + '\\"'.repeat(10000) + " ".repeat(20000) + "end \t\n";
	await field.evaluate((node, text) => { node.value = text; node.dispatchEvent(new Event("input")); }, draft);
	assert.equal(await page.locator(".edit-source pre").textContent(), draft + "\n");
	await click("查看差异");
	assert.equal(await page.locator(".remove").textContent(), "- old\n".repeat(1100));
	assert.equal(await page.locator(".insert").textContent(), "+ " + draft.trimEnd().replaceAll("\n", "\n+ ") + "·→\n");
});

test("空文件、编码后超限、混合换行与长文滚动", async t => {
	const { page, field, button, click } = await fixture(t, { read: { ...source, content: "" } });
	await field.evaluate(node => { node.value = "x".repeat(256 * 1024 - 4) + "\n"; node.dispatchEvent(new Event("input")); });
	await expect(page.getByRole("status")).toContainText("256 KiB");
	await expect(button("查看差异")).toBeDisabled();
	await field.fill(("const long = " + "a".repeat(80) + ";\n").repeat(200));
	await field.evaluate(node => { node.scrollTop = node.scrollHeight; node.scrollLeft = node.scrollWidth; });
	await expect.poll(() => page.evaluate(() => {
		const [pre, area] = document.querySelectorAll(".edit-source > *");
		return pre.scrollTop === area.scrollTop && pre.scrollLeft === area.scrollLeft && pre.scrollTop > 0 && pre.scrollLeft > 0;
	})).toBe(true);
	await click("查看差异");
	await expect(page.locator(".insert")).toContainText("const long");
	await expect(page.locator(".remove")).toHaveCount(0);
	const mixed = await fixture(t, { read: { ...source, eol: "mixed" } });
	await mixed.field.fill("x");
	await expect(mixed.button("查看差异")).toBeDisabled();
	await expect(mixed.page.getByRole("status")).toContainText("混合换行");
});
