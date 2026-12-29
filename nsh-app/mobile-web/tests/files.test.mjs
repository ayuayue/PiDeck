import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";

const limit = 8 * 1024 * 1024;
const projectId = "demo";
const path = "src/feed.ts";
const longPath = `src/${"pagination-".repeat(6)}state.ts`;
const write = { tree: "snapshot-a", staged: [longPath, "README.md"] };
const status = {
	isRepo: true, branch: "main", write,
	files: [
		{ path, status: "U", index: "?", worktree: "?" },
		{ path: longPath, status: "M", index: "M", worktree: "M" },
		{ path: "README.md", status: "D", index: "D", worktree: " " },
	],
};

// Mount the production panel only. No app startup, network, repository or native file picker.
async function fixture(t, permissions = { upload: true, gitWrite: true }, initial = "tree") {
	const browser = await chromium.launch({ headless: true });
	const errors = [], requests = [];
	t.after(async () => { await browser.close(); assert.deepEqual(errors, []); });
	const page = await browser.newPage({ viewport: { width: 320, height: 640 }, offline: true, serviceWorkers: "block", locale: "zh-CN" });
	page.setDefaultTimeout(3000);
	page.on("pageerror", error => errors.push(error.message));
	page.on("console", msg => { if (/content security policy/i.test(msg.text())) errors.push(msg.text()); });
	const api = {
		tree: ({ path: dir }) => ({ entries: dir ? [{ name: "feed.ts", path }, { name: "art.png", path: "src/art.png" }] : [{ name: "src", path: "src", isDir: true }] }),
		read: () => ({ content: "<img src=x>\n/home/private/secret", truncated: true }),
		git: () => status,
		diff: () => ({ diff: "@@ -1 +1 @@\n-old\n+new" }),
	};
	await page.route("**/*", async route => {
		const request = route.request();
		const { origin, pathname } = new URL(request.url());
		if (origin === "https://files.invalid") {
			if (pathname === "/") return route.fulfill({ contentType: "text/html", headers: {
				"Content-Security-Policy": "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; img-src 'self' data: blob:",
			}, body: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/ink.css"><link rel="stylesheet" href="/files.css"><dialog aria-labelledby="panel-title"></dialog>' });
			if (["/ink.css", "/files.css", "/ui.js", "/files.js", "/editor.js", "/git-sync.js"].includes(pathname)) return route.fulfill({ path: fileURLToPath(new URL(`..${pathname}`, import.meta.url)) });
			const op = pathname.slice(5);
			if (pathname.startsWith("/api/") && request.method() === "POST" && Object.hasOwn(api, op)) {
				const body = request.postDataJSON();
				requests.push({ op, body });
				const json = await api[op](body);
				return route.fulfill({ status: json.error ? 409 : 200, json });
			}
		}
		errors.push(request.url());
		return route.abort();
	});
	await page.goto("https://files.invalid/");
	await page.evaluate(async ({ project, initial }) => (await import("/files.js")).files(project, initial), { project: { id: projectId, name: "Field Notes", ...permissions }, initial });
	const button = name => page.getByRole("button", { name, exact: true });
	const shot = async (name, width, height, theme = "light") => {
		await page.setViewportSize({ width, height });
		await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
		await page.screenshot({ path: fileURLToPath(new URL(`../test-results/files-${name}.png`, import.meta.url)), animations: "disabled" });
		assert.deepEqual(await page.locator("html,dialog,.browser,.rows,.file-review, .file-review li").evaluateAll(nodes => nodes.filter(n => n.scrollWidth > n.clientWidth).map(n => n.className)), []);
	};
	return { page, api, button, click: name => button(name).click(), calls: op => requests.filter(r => r.op === op).map(r => r.body), shot };
}

test("只读仍能预览、下载和查看差异，权限和完整的暂存快照缺一不可", async t => {
	const { page, api, click, button } = await fixture(t, {});
	await click("src");
	await expect(button("feed.ts")).toBeVisible();
	await expect(page.locator("input[type=file]")).toHaveCount(0);
	await click("feed.ts");
	await expect(page.locator(".source")).toContainText("<img src=x>");
	await expect(page.locator("dialog")).not.toContainText("private");
	await expect(button("下载")).toBeVisible();
	await click("Git");
	await expect(button(path)).toBeVisible();
	await expect(page.getByRole("button", { name: /暂存|提交/ })).toHaveCount(0);
	await click(path);
	await expect(page.locator(".diff .insert")).toHaveText("+new");
	api.git = () => ({ ...status, write: undefined, writeError: "暂存区不可用" });
	await page.evaluate(async () => (await import("/files.js")).files({ id: "demo", name: "Field Notes", gitWrite: true }, "git"));
	await expect(page.getByText("暂存区不可用")).toBeVisible();
	for (const invalid of [undefined, { ...write, staged: [path, "../other"] }, { ...write, tree: "" }]) {
		api.git = () => ({ ...status, write: invalid });
		await click("刷新");
		await expect(button(path)).toBeVisible();
		await expect(page.getByRole("button", { name: /暂存|提交/ })).toHaveCount(0);
	}
});

test("搜索限制在当前子目录，显示行号、截断提示，返回保留搜索", async t => {
	const { page, api, click, calls, shot } = await fixture(t);
	api.search = () => ({ matches: [{ path, line: 42, text: "const next = cursor < total;" }, { path: longPath, line: 121, text: "cursor = null;" }, { path: "../bad", line: 7, text: "unsafe" }], truncated: true });
	await click("src");
	await expect(page.getByRole("searchbox")).toBeVisible();
	await shot("tree", 320, 640);
	await page.getByRole("searchbox").fill("cursor");
	await page.getByRole("searchbox").press("Enter");
	await expect(page.getByText("const next = cursor < total;")).toBeVisible();
	assert.deepEqual(calls("search"), [{ projectId, path: "src", query: "cursor" }]);
	await expect(page.locator("dialog")).not.toContainText("unsafe");
	await expect(page.locator("dialog")).toContainText("仅显示");
	await shot("search", 320, 640);
	await click(`${path}:42`);
	await expect(page.locator(".source")).toBeVisible();
	assert.deepEqual(calls("read"), [{ projectId, path }]);
	await click("返回上级");
	await expect(page.getByRole("searchbox")).toHaveValue("cursor");
	await click("返回上级");
	await expect(page.getByRole("button", { name: "feed.ts", exact: true })).toBeVisible();
});

test("图片使用受限 MIME 预览，下载保留原始字节，WebView 和超限文件给出提示", async t => {
	const { page, api, click, calls, shot } = await fixture(t);
	const data = await page.evaluate(() => {
		const canvas = document.createElement("canvas"), ctx = canvas.getContext("2d");
		ctx.fillStyle = "#334155"; ctx.fillRect(0, 0, 300, 150);
		ctx.fillStyle = "#f8fafc"; ctx.font = "24px monospace"; ctx.fillText("Field Notes", 70, 82);
		return canvas.toDataURL().split(",")[1];
	});
	api.read = () => ({ binary: true });
	api.download = () => ({ mime: "image/png", data, name: "art.png" });
	await click("src");
	await click("art.png");
	await expect.poll(() => page.locator("dialog img").evaluateAll(images => images[0]?.naturalWidth)).toBe(300);
	await shot("image", 390, 844, "dark");
	const pending = page.waitForEvent("download");
	await click("下载");
	const download = await pending;
	assert.equal(download.suggestedFilename(), "art.png");
	assert.equal((await readFile(await download.path())).toString("base64"), data);
	assert.deepEqual(calls("download"), [{ projectId, path: "src/art.png" }]);
	await page.evaluate(() => { URL.createObjectURL = undefined; });
	await click("下载");
	await expect(page.locator("dialog")).toContainText("系统浏览器");
	api.download = () => ({ mime: "text/html", data, name: "art.png" });
	await click("刷新");
	await expect(page.getByText(/无法预览/)).toBeVisible();
	await expect(page.locator("dialog img")).toHaveCount(0);
	api.download = () => ({ mime: "image/png", data: Buffer.alloc(limit + 1).toString("base64"), name: "art.png" });
	await click("刷新");
	await expect(page.locator("dialog")).toContainText("8 MiB");
});

test("上传校验大小和同名，取消不写入，冲突后只允许刷新目录", async t => {
	const { page, api, click, calls, shot } = await fixture(t);
	api.upload = () => ({ error: "文件已存在" });
	await click("src");
	const choose = (name, buffer = Buffer.from([0, 255, 8])) => page.locator("input[type=file]").setInputFiles({ name, buffer, mimeType: "application/octet-stream" });
	await choose("large.bin", Buffer.alloc(limit + 1));
	await expect(page.locator(".danger")).toContainText("8 MiB");
	await choose("feed.ts");
	await expect(page.locator(".danger")).toContainText("已存在");
	await choose("data.bin");
	await expect(page.locator(".file-review")).toContainText("src/data.bin");
	await shot("upload", 760, 640);
	await click("取消");
	await choose("data.bin");
	assert.deepEqual(calls("upload"), []);
	await click("确认上传");
	await expect(page.locator(".danger")).toContainText("文件已存在");
	await click("刷新");
	await expect(page.getByRole("button", { name: "feed.ts", exact: true })).toBeVisible();
	assert.deepEqual(calls("upload"), [{ projectId, path: "src/data.bin", data: "AP8I" }]);
	api.upload = () => ({ ok: true });
	await choose("empty.txt", Buffer.alloc(0));
	await click("确认上传");
	await expect(page.getByRole("button", { name: "feed.ts", exact: true })).toBeVisible();
	assert.deepEqual(calls("upload")[1], { projectId, path: "src/empty.txt", data: "" });
	assert.equal(calls("tree").at(-1).path, "src");
});

test("根目录允许恰好 8 MiB，重复确认仅写一次，未确认成功时刷新不重放", async t => {
	const { page, api, click, calls, button } = await fixture(t);
	api.upload = () => ({ ok: false });
	await page.locator("input[type=file]").setInputFiles({ name: "limit.bin", buffer: Buffer.alloc(limit, 127), mimeType: "application/octet-stream" });
	await button("确认上传").evaluate(node => { node.click(); node.click(); });
	await expect(page.locator(".danger")).toContainText("未确认写入结果");
	await click("刷新");
	await expect(button("src")).toBeVisible();
	const [request] = calls("upload");
	assert.equal(calls("upload").length, 1);
	assert.equal(request.path, "limit.bin");
	assert.equal(Buffer.from(request.data, "base64").length, limit);
});

test("单文件暂存和取消暂存都需确认，部分暂存的文件有两个动作", async t => {
	const { page, api, click, calls, shot, button } = await fixture(t, { gitWrite: true }, "git");
	api.stage = api.unstage = () => ({ ok: true });
	await expect(button(`取消暂存 ${longPath}`)).toBeVisible();
	await expect(button(`暂存 ${longPath}`)).toBeVisible();
	await expect(button("暂存 README.md")).toHaveCount(0);
	await shot("git", 320, 640, "dark");
	assert.deepEqual(await page.locator(".browser button").evaluateAll(nodes => nodes.filter(n => n.offsetHeight < 44 || n.offsetWidth < 44).map(n => n.title)), []);
	await shot("git-wide", 761, 640);
	for (const [op, label, file] of [["stage", "暂存", path], ["unstage", "取消暂存", longPath]]) {
		await click(`${label} ${file}`);
		await expect(page.locator(".file-review")).toContainText(file);
		assert.deepEqual(calls(op), []);
		await click(`确认${label}`);
		await expect(button(path)).toBeVisible();
		assert.deepEqual(calls(op), [{ projectId, path: file }]);
	}
	assert.equal(calls("git").length, 3);
});

test("提交确认列全暂存路径和消息，快照过期不重放，刷新后使用新快照", async t => {
	const { page, api, click, calls, shot, button } = await fixture(t, { gitWrite: true }, "git");
	api.commit = () => ({ error: "暂存内容已变化" });
	const message = "更新分页状态";
	await expect(button("提交")).toBeDisabled();
	await page.getByLabel("提交信息").fill(message);
	await click("提交");
	await expect(page.locator(".file-review li")).toHaveText(write.staged);
	await expect(page.locator(".file-review")).toContainText(message);
	await shot("commit", 390, 355);
	await expect(button("确认提交")).toBeInViewport({ ratio: 1 });
	await click("取消");
	await expect(page.getByLabel("提交信息")).toHaveValue(message);
	await click("提交");
	assert.deepEqual(calls("commit"), []);
	await click("确认提交");
	await expect(page.locator(".danger")).toContainText("暂存内容已变化");
	await expect(button("重试")).toHaveCount(0);
	api.git = () => ({ ...status, write: { tree: "snapshot-b", staged: [path] } });
	api.commit = () => ({ ok: true });
	await click("刷新");
	await page.getByLabel("提交信息").fill(message);
	await click("提交");
	await expect(page.locator(".file-review li")).toHaveText([path]);
	assert.deepEqual(calls("commit"), [{ projectId, message, tree: write.tree }]);
	await click("确认提交");
	await expect(button(path)).toBeVisible();
	assert.deepEqual(calls("commit")[1], { projectId, message, tree: "snapshot-b" });
});
