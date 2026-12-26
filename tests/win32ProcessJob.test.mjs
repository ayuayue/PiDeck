/** Windows Job Object 绑定：整树终止 + 根退出时 kill-on-close 清掉遗留子孙（真实进程）。 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const skip = process.platform !== "win32";
const { attachProcessToKillOnCloseJob, releaseProcessJob, terminateProcessJob } = loadTsCommonJs("src/main/process/win32ProcessJob.ts");

function isAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function waitUntil(predicate, timeoutMs = 3000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return true;
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
	return predicate();
}

/** 启动一个 node 根进程：派生长寿孙进程并输出孙进程 PID。 */
function spawnTree({ rootLifetimeMs }) {
	const script = `
		const { spawn } = require("node:child_process");
		const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
		process.stdout.write(String(child.pid));
		setTimeout(() => process.exit(0), ${rootLifetimeMs});
	`;
	const proc = spawn(process.execPath, ["-e", script], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
	const pidText = new Promise((resolve, reject) => {
		let buffer = "";
		proc.stdout.on("data", (chunk) => {
			buffer += chunk.toString("utf8");
			if (buffer.trim()) resolve(Number(buffer.trim()));
		});
		proc.once("error", reject);
	});
	const exit = new Promise((resolve) => proc.once("exit", (code, signal) => resolve({ code, signal })));
	return { proc, pidText, exit };
}

test("terminateProcessJob kills the root and its grandchildren", { skip }, async () => {
	const tree = spawnTree({ rootLifetimeMs: 60_000 });
	const grandchildPid = await tree.pidText;
	assert.equal(attachProcessToKillOnCloseJob(tree.proc), true, "应能绑定到 kill-on-close Job");
	assert.equal(isAlive(grandchildPid), true, "孙进程初始应存活");
	assert.equal(terminateProcessJob(tree.proc), true);
	assert.equal(await waitUntil(() => !isAlive(grandchildPid)), true, "TerminateJobObject 后孙进程必须被清掉");
	await tree.exit;
	tree.proc.stdin?.destroy();
});

test("natural root exit releases the job and kills leftover grandchildren", { skip }, async () => {
	const tree = spawnTree({ rootLifetimeMs: 250 });
	const grandchildPid = await tree.pidText;
	assert.equal(attachProcessToKillOnCloseJob(tree.proc), true);
	assert.equal(isAlive(grandchildPid), true);
	await tree.exit;
	assert.equal(await waitUntil(() => !isAlive(grandchildPid)), true, "根进程退出后 Job 句柄关闭，遗留孙进程必须被内核清理");
	assert.equal(releaseProcessJob(tree.proc), false, "exit 监听已释放过句柄，再次释放应幂等返回 false");
});
