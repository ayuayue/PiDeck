/**
 * 退出清理与窗口生命周期源码契约（src/main/index.ts）：
 * - before-quit 必须 preventDefault + 等待 quitCleanup.runAll()（带总预算）后再
 *   app.quit()——旧实现 void 火后即忘，whisper/DSH dispose 等异步清理会被进程
 *   终止截断；
 * - feishuBridge 必须登记进 quitCleanup（此前唯一没登记的常驻资源）；
 * - child-process-gone 监听必须在模块级（createWindow 内注册会随窗口重建叠加）；
 * - activate 必须带 isDestroyed() 守卫（销毁实例上 show() 抛异常）。
 * 正则按仓库契约空白容忍（\s* / ^[\t ]* 锚点）。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { mainIpcSource } from "./helpers/mainIpcSources.mjs";

const src = mainIpcSource;
test("before-quit：preventDefault + 有界等待清理后再 quit，清理完成前重入继续挡住", () => {
	const block = src.match(/^app\.on\("before-quit"[\s\S]*?^\}\);/m)?.[0] ?? "";
	assert.ok(block, "before-quit 监听存在");
	assert.match(block, /if \(quitCleanupFinished\) return;/, "只有清理完成后的 quit 才放行");
	assert.match(block, /event\.preventDefault\(\)/, "必须挡住默认退出等异步清理完成");
	assert.match(block, /if \(quitCleanupStarted\) return;/, "清理进行中的重入必须先挡住再返回");
	assert.match(block, /Promise\.race\(\[\s*quitCleanup\.runAll\(\)/, "清理必须被执行且有总预算兜底");
	assert.match(block, /quitCleanupFinished = true;[\s\S]*?app\.quit\(\)/, "清理结束后先标记完成再重新触发退出");
	assert.match(block, /setTimeout\(\s*resolve\s*,\s*5000\s*\)\.unref\(\)/, "预算定时器不得阻塞进程退出");
	const closed = src.match(/^app\.on\("window-all-closed"[\s\S]*?^\}\);/m)?.[0] ?? "";
	assert.match(closed, /quitCleanupStarted && !quitCleanupFinished/, "关窗不得在清理完成前再次 quit");
});

test("feishuBridge 已登记 quitCleanup（闭包读当前实例）", () => {
	assert.match(src, /quitCleanup\.register\(\s*"feishu-bridge"/);
});

test("child-process-gone：模块级注册，不在 createWindow 函数体内", () => {
	assert.match(src, /^app\.on\("child-process-gone"/m, "存在模块级注册");
	const start = src.search(/^(?:async )?function createWindow/m);
	assert.ok(start >= 0, "createWindow 定义存在");
	const end = src.indexOf("\n}", start);
	const body = src.slice(start, end);
	assert.doesNotMatch(body, /app\.on\("child-process-gone"/, "createWindow 内不得注册 app 级监听");
	assert.equal((src.match(/app\.on\("child-process-gone"/g) ?? []).length, 1, "全文件只注册一次");
});

test("activate：销毁守卫 + 正常 show/focus + 降级重建", () => {
	const block = src.match(/app\.on\("activate",\s*\(\)\s*=>\s*\{[\s\S]*?\n\t\t\}\);/)?.[0] ?? "";
	assert.ok(block, "activate 监听存在");
	assert.match(block, /mainWindow && !mainWindow\.isDestroyed\(\)/, "必须先判销毁再 show");
	// 正常路径已收口到 revealMainWindow（show/focus + 还原最小化/最大化/全屏）：只断言激活分支调到它。
	assert.match(block, /revealMainWindow\(mainWindow\)/, "正常路径必须走 revealMainWindow");
	assert.match(block, /void createWindow\(\)/, "销毁/无窗口时降级重建");
});

test("session-catalog-flush：runAll 按登记顺序串行 await，catalog 落盘不被前序异步清理抢跑", async () => {
	// 装配处仍把 flush 登记在所有会写 catalog 的清理之后（拆文件也不放过顺序）。
	const flushAt = src.search(/quitCleanup\.register\(\s*"session-catalog-flush"/);
	assert.ok(flushAt > 0, "退出前必须等在途 catalog 写事务落盘");
	const automationWiring = readFileSync("src/main/startup/automationWiring.ts", "utf8");
	assert.match(automationWiring, /quitCleanup\.register\(\s*"automation"/);
	const automationAt = src.search(/\bsetupAutomationRuntime\(/);
	assert.ok(automationAt > 0 && automationAt < flushAt, "automation 的清理必须先于 catalog flush 执行");
	const constructed = src.search(/sessionCatalog = new SessionCatalog/);
	assert.ok(constructed > 0 && constructed < flushAt, "登记点必须在 catalog 构造之后（启动闭包内）");

	// 运行时契约：runAll 必须逐项 await——前一个异步清理没完成时，后面的 catalog flush 不能提前跑。
	const { QuitCleanupRegistry } = loadTsCommonJs("src/main/lifecycle/QuitCleanupRegistry.ts", { stubs: { "../logging/sharedLogger": { getAppLogger: () => undefined } } });
	const registry = new QuitCleanupRegistry();
	const order = [];
	let releaseAgents;
	const agentsDone = new Promise((resolve) => {
		releaseAgents = resolve;
	});
	registry.register("pi-agents", async () => {
		order.push("pi-agents:start");
		await agentsDone;
		order.push("pi-agents:end");
	});
	registry.register("automation", () => {
		order.push("automation");
	});
	registry.register("session-catalog-flush", () => {
		order.push("session-catalog-flush");
	});
	const running = registry.runAll();
	await Promise.resolve();
	assert.deepEqual(order, ["pi-agents:start"], "前序异步清理未结束时，后续清理和 catalog flush 不得抢跑");
	releaseAgents();
	await running;
	assert.deepEqual(order, ["pi-agents:start", "pi-agents:end", "automation", "session-catalog-flush"], "flush 必须在所有会写 catalog 的清理都 await 完成后最后执行");
});
