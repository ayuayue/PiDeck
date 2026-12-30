import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { chromium, expect } from "@playwright/test";

let browser, page;

// Load only the real panel, styles and image module. No server or account is involved.
before(async () => {
	const assets = new Map();
	for (const name of ["ui.js", "images.js", "ink.css"]) assets.set(`/${name}`, await readFile(new URL(`../${name}`, import.meta.url)));
	browser = await chromium.launch();
	page = await browser.newPage({ offline: true });
	await page.route("**/*", route => {
		const { pathname } = new URL(route.request().url());
		if (pathname === "/") return route.fulfill({ contentType: "text/html", body: '<link rel="stylesheet" href="/ink.css"><dialog aria-labelledby="panel-title"></dialog>' });
		if (!assets.has(pathname)) return route.abort();
		return route.fulfill({ body: assets.get(pathname), contentType: pathname.endsWith(".js") ? "text/javascript" : "text/css" });
	});
	await page.goto("https://images.invalid/");
	await page.evaluate(async () => {
		Object.assign(window, await import("/images.js"));
		window.MiB = 1024 * 1024;
		// Pad real encodings to hit byte boundaries without allocating huge pixel buffers.
		window.photo = async (name, size, type = "image/png") => {
			const canvas = document.createElement("canvas");
			canvas.width = 320;
			canvas.height = 640;
			const ctx = canvas.getContext("2d");
			ctx.fillStyle = "teal";
			ctx.fillRect(0, 0, 320, 640);
			const blob = await new Promise(resolve => canvas.toBlob(resolve, type));
			return new File([blob, new Uint8Array(size - blob.size)], name, { type });
		};
	});
});
after(async () => browser?.close());

test("允许恰好 4 张、单张 4 MiB、合计 8 MiB，保留原文件和顺序", async () => {
	assert.equal(await page.evaluate(async () => {
		const existing = Object.freeze([await photo("1.png", 4 * MiB)]);
		const files = Object.freeze([await photo("2.webp", MiB, "image/webp"), await photo("3.jpg", 2 * MiB, "image/jpeg"), await photo("4.png", MiB)]);
		const result = await prepareImages(files, existing);
		return result.length === 4 && result.every((file, index) => file === [...existing, ...files][index]);
	}), true);
});

test("单张超限时输出能解码、比例正确的 File，压缩临时地址及时释放", async () => {
	const result = await page.evaluate(async () => {
		const source = await photo("camera.jpg", 4 * MiB + 1, "image/jpeg");
		const create = URL.createObjectURL, revoke = URL.revokeObjectURL;
		const active = new Set();
		URL.createObjectURL = file => { const url = create(file); active.add(url); return url; };
		URL.revokeObjectURL = url => { active.delete(url); revoke(url); };
		try {
			const [file] = await prepareImages([source], []);
			const image = await createImageBitmap(file);
			const ratio = image.width / image.height;
			image.close();
			const broken = new File([source.slice(0, 3), new Uint8Array(4 * MiB)], "bad.jpg", { type: source.type });
			const failed = await prepareImages([broken], []).then(() => false, err => err.message.includes("图片"));
			return [file instanceof File, file.size <= 4 * MiB, file.type, ratio, failed, active.size];
		} finally {
			URL.createObjectURL = create;
			URL.revokeObjectURL = revoke;
		}
	});
	assert.deepEqual(result, [true, true, "image/jpeg", 0.5, true, 0]);
});

test("仅合计超限时保留已有文件和小图，按选择顺序返回", async () => {
	const result = await page.evaluate(async () => {
		const old = await photo("old.png", 4 * MiB);
		const large = await photo("large.png", 4 * MiB);
		const small = await photo("small.png", MiB);
		const files = await prepareImages([large, small], [old]);
		return [files[0] === old, files[1] !== large, files[2] === small, files.reduce((n, file) => n + file.size, 0) <= 8 * MiB];
	});
	assert.deepEqual(result, [true, true, true, true]);
});

test("多张照片共享剩余额度，压缩后仍放不下时整批失败，已有附件保持不变", async () => {
	const result = await page.evaluate(async () => {
		const old = await photo("old.png", 4 * MiB);
		const camera = await photo("camera.jpg", 5 * MiB, "image/jpeg");
		const existing = Object.freeze([old, await photo("another.png", 4 * MiB - 8192)]);
		const files = await prepareImages([camera, camera], existing);
		const remaining = [old, await photo("last.png", 4 * MiB - 1)];
		const error = await prepareImages([camera], remaining).then(() => "", err => err.message);
		return [files.length, files[0] === old, files[1] === existing[1], files[2].size + files[3].size <= 8192, remaining[0] === old, error];
	});
	assert.deepEqual(result.slice(0, 5), [4, true, true, true, true]);
	assert.match(result[5], /8 MiB/);
});

test("超过张数、已有图片占满额度、格式不符和解码失败均返回中文错误", async () => {
	const errors = await page.evaluate(async () => {
		const full = await photo("old.png", 4 * MiB);
		const broken = new File([full.slice(0, 12), new Uint8Array(4 * MiB)], "bad.png", { type: "image/png" });
		const wrong = new File([full], "wrong.jpg", { type: "image/jpeg" });
		const gif = new File([full], "bad.gif", { type: "image/gif" });
		const errors = [];
		for (const [files, existing] of [[[full, full, full], [full, full]], [[full], [full, full]], [[wrong], []], [[gif], []], [[broken], []]]) {
			try { await prepareImages(files, existing); }
			catch (error) { errors.push(error instanceof Error && error.message); }
		}
		return errors;
	});
	assert.equal(errors.length, 5);
	for (const [i, pattern] of [/最多 4 张/, /8 MiB/, /格式/, /PNG、JPEG/, /图片/].entries()) assert.match(errors[i], pattern);
});

test("预览复用缩略图地址，关闭后可再次打开，长图在弹层内滚动", async () => {
	const src = await page.evaluate(async () => URL.createObjectURL(await photo("portrait.png", MiB)));
	try {
		for (const [width, height, theme] of [[320, 640, "light"], [390, 844, "dark"], [760, 400, "light"], [761, 640, "dark"]]) {
			await page.setViewportSize({ width, height });
			await page.evaluate(([src, theme]) => { document.documentElement.dataset.theme = theme; previewImage(src); }, [src, theme]);
			const dialog = page.getByRole("dialog", { name: "图片预览" });
			await expect(dialog).toBeVisible();
			await dialog.locator("img").evaluate(img => img.decode());
			assert.ok(await dialog.evaluate(el => {
				const img = el.querySelector("img");
				const scroller = img.parentElement;
				scroller.scrollTop = scroller.scrollHeight;
				return el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight && el.getBoundingClientRect().bottom <= innerHeight &&
					img.clientHeight === 2 * img.clientWidth && img.getBoundingClientRect().bottom <= innerHeight && scroller.scrollTop > 0;
			}));
			await expect(dialog.getByRole("button", { name: "关闭" })).toBeInViewport();
			await dialog.getByRole("button", { name: "关闭" }).click();
			await expect(page.locator("dialog img")).toHaveCount(0);
		}
	} finally { await page.evaluate(src => URL.revokeObjectURL(src), src); }
});
