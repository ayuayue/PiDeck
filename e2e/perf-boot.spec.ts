import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 打开会话与切换页面的耗时测量（autoresearch 的 benchmark）。
 *
 * 只测「用户能感知的两件事」：第一次打开一个大会话要多久、切到设置再切回来要多久。
 * 会话体量刻意做大（200 轮、每轮 40 行回答），否则测不出真实卡顿。
 * 三次取中位数；第一次单独输出（冷启动含建索引与首屏渲染，通常明显更慢）。
 */
const project = makeSeedProject("perf-boot");
const ROUNDS = 200;

const entries: unknown[] = [{ type: "session", version: 3, id: "header", parentId: null, name: "perf boot", cwd: project.path, timestamp: "2026-11-01T00:00:00.000Z" }];
for (let i = 1; i <= ROUNDS; i++) {
	entries.push({
		type: "message",
		id: "user-" + i,
		parentId: i === 1 ? "header" : "answer-" + (i - 1),
		timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2)).toISOString(),
		message: { role: "user", content: [{ type: "text", text: "第 " + i + " 个问题：说明一下当前进展" }] },
	});
	entries.push({
		type: "message",
		id: "answer-" + i,
		parentId: "user-" + i,
		timestamp: new Date(Date.UTC(2026, 10, 1, 0, 0, i * 2 + 1)).toISOString(),
		message: {
			role: "assistant",
			content: [{ type: "text", text: "answer-" + i + "\n" + "context line\n".repeat(40) }],
			stopReason: "stop",
		},
	});
}

test.use({
	seedProjects: [project],
	seedSessionFiles: [{ projectPath: project.path, entries }],
	seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false },
});

const median = (values: number[]) => {
	const sorted = [...values].sort((left, right) => left - right);
	return sorted[Math.floor(sorted.length / 2)];
};

test("measure boot and tab switch", async ({ window }) => {
	test.setTimeout(300_000);
	// 应用启动（boot overlay 消失）单独量：这是「第一次加载页面卡」最直接的数字。
	const bootStarted = Date.now();
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 60_000 });
	process.stdout.write("\nMETRIC app_boot_ms=" + (Date.now() - bootStarted));

	const openTimes: number[] = [];
	const switchTimes: number[] = [];
	const shellTimes: number[] = [];
	const firstRowTimes: number[] = [];
	const settingsOpen: number[] = [];
	const switchBackTimes: number[] = [];
	const timeline = window.locator(".message-timeline").first();
	const projectTab = window.getByRole("tab", { name: "项目", exact: true });

	const openSession = async () => {
		const openedAt = Date.now();
		await projectTab.click();
		const row = window.locator(".conversation", { hasText: project.name }).first();
		await expect(row).toBeVisible({ timeout: 20_000 });
		// 打开种子会话本身（不是「普通会话」新建入口）：标题来自 seed entries 的 name。
		const sessions = window.getByRole("button", { name: /^perf boot/ });
		if (
			!(await sessions
				.first()
				.isVisible()
				.catch(() => false))
		)
			await row.click();
		await sessions.first().click();
		// 两段分开量：会话壳出现（含 IPC 读文件 + 首次挂载）vs 时间线画出第一行（渲染成本）。
		const shellAt = Date.now();
		await expect(timeline).toBeVisible({ timeout: 60_000 });
		const firstRowAt = Date.now();
		await expect(window.locator(".message-timeline article.turn-row").first()).toBeVisible({ timeout: 60_000 });
		shellTimes.push(shellAt - openedAt);
		firstRowTimes.push(Date.now() - firstRowAt);
	};

	for (let round = 0; round < 3; round += 1) {
		const started = Date.now();
		await openSession();
		openTimes.push(Date.now() - started);
		if (round < 2) {
			const startedSwitch = Date.now();
			await window.getByRole("button", { name: /^设置/ }).first().click();
			await expect(window.locator(".settings-modal")).toBeVisible({ timeout: 20_000 });
			const settingsOpened = Date.now() - startedSwitch;
			const perfMarks = await window.evaluate(() => ({
				chunk: (window as unknown as Record<string, unknown>).__settingsChunkMs ?? -1,
				mount: (window as unknown as Record<string, unknown>).__settingsMountMs ?? -1,
			}));
			process.stdout.write("\nMETRIC settings_chunk_ms=" + perfMarks.chunk);
			process.stdout.write("\nMETRIC settings_mount_ms=" + perfMarks.mount);
			// 让设置页把首帧的同步工作跑完，再计时「切回会话」——否则两笔成本混在一个数字里。
			await window.waitForTimeout(400);
			const startedBack = Date.now();
			await projectTab.click();
			await expect(timeline).toBeVisible({ timeout: 60_000 });
			const switchBack = Date.now() - startedBack;
			settingsOpen.push(settingsOpened);
			switchTimes.push(Date.now() - startedSwitch);
			switchBackTimes.push(switchBack);
		}
	}

	process.stdout.write("\nMETRIC session_open_cold_ms=" + openTimes[0]);
	process.stdout.write("\nMETRIC session_open_warm_ms=" + median(openTimes.slice(1)));
	process.stdout.write("\nMETRIC session_shell_ms=" + median(shellTimes));
	process.stdout.write("\nMETRIC session_first_row_ms=" + median(firstRowTimes));
	process.stdout.write("\nMETRIC tab_switch_ms=" + median(switchTimes));
	process.stdout.write("\nTIMING open_all " + JSON.stringify(openTimes));
	process.stdout.write("\nMETRIC settings_open_ms=" + median(settingsOpen));
	process.stdout.write("\nMETRIC switch_back_ms=" + median(switchBackTimes));
	process.stdout.write("\nTIMING switch_all " + JSON.stringify(switchTimes));
	process.stdout.write("\nTIMING settings_open_all =" + JSON.stringify(settingsOpen));
	process.stdout.write("\nTIMING switch_back_all =" + JSON.stringify(switchBackTimes));
});
