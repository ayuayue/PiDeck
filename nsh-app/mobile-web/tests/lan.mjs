// Started only by store::remote::tests::lan_browser. Control messages use anonymous pipes.
import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { chromium, expect } from "@playwright/test";

const lines = createInterface({ input: process.stdin });
const input = lines[Symbol.asyncIterator]();
const { origin, code } = JSON.parse((await input.next()).value);
const browser = await chromium.launch({ args: ["--no-proxy-server"] });
const deadline = setTimeout(() => void browser.close(), 30000);
try {
	const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: "zh-CN" });
	page.setDefaultTimeout(5500);
	const errors = [];
	page.on("pageerror", error => errors.push(error.message));
	page.on("console", event => { if (/content security policy/i.test(event.text())) errors.push(event.text()); });
	const button = name => page.getByRole("button", { name, exact: true });
	await page.goto(`${origin}/#pair=${code}`);
	await expect(page.locator(".digits")).toHaveText(/^\d{6}$/);
	assert.ok(page.url() === origin + "/");
	console.log(await page.locator(".digits").textContent());
	await expect(button("Sample session")).toBeVisible();
	await expect(button("新建会话")).toHaveCount(0);
	await page.reload();
	await button("Sample session").tap();
	await expect(page.getByText("Message from the fixture")).toBeVisible();
	await button("项目文件").tap();
	await button("note.txt").tap();
	await expect(page.getByText("LAN fixture content")).toBeVisible();
	await button("Git").tap();
	await button("note.txt").tap();
	await expect(page.getByText("+LAN fixture content", { exact: true })).toBeVisible();
	await page.screenshot({ path: "../../mobile-web/test-results/lan.png" });
	console.log("revoke");
	const next = (await input.next()).value;
	await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
	await expect(button("请求配对")).toBeVisible();
	await page.getByLabel("配对码", { exact: true }).fill(next);
	await button("请求配对").tap();
	await expect(page.locator(".digits")).toHaveText(/^\d{6}$/);
	console.log(await page.locator(".digits").textContent());
	await button("Sample session").tap();
	await page.getByRole("textbox", { name: "消息", exact: true }).fill("Pi lab");
	await button("发送").tap();
	await expect(page.getByText("Pi lab reply", { exact: true })).toBeVisible();
	await button("返回会话").tap();
	await button("新建会话").tap();
	await button("Lab only").tap();
	async function prompt(text) {
		await page.getByRole("textbox", { name: "消息", exact: true }).fill(text);
		await button("发送").tap();
		await expect(button("Approve lab")).toBeVisible();
	}
	await prompt("Lab question");
	await page.reload();
	await button("Lab question").tap();
	await expect(button("Approve lab")).toBeVisible();
	await page.screenshot({ path: "../../mobile-web/test-results/lan-approval.png" });
	await button("Approve lab").tap();
	await expect(page.getByText("Lab answer 1", { exact: true })).toBeVisible();
	await prompt("Follow up");
	const sent = [];
	page.on("request", request => {
		const path = new URL(request.url()).pathname;
		if (["/api/send", "/api/permission"].includes(path)) sent.push(path);
	});
	await page.context().setOffline(true);
	await expect(page.locator(".dock .status")).toContainText("连接中断");
	await expect(button("Approve lab")).toBeDisabled();
	await page.screenshot({ path: "../../mobile-web/test-results/lan-offline.png" });
	await page.context().setOffline(false);
	await expect(button("Approve lab")).toBeEnabled();
	assert.deepEqual(sent, []);
	await button("Approve lab").tap();
	await expect(page.getByText("Lab answer 2", { exact: true })).toBeVisible();
	assert.deepEqual(sent, ["/api/permission"]);
	await page.reload();
	await button("Lab question").tap();
	await expect(page.getByText("Lab answer 2", { exact: true })).toBeVisible();
	await prompt("Stop this");
	await button("停止生成").tap();
	await expect(button("发送")).toBeVisible();
	assert.deepEqual(errors, []);
} finally {
	clearTimeout(deadline);
	lines.close();
	await browser.close();
}
