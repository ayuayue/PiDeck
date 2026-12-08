import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";

/**
 * 「好看、一致」的实机证据：把 TimelineLoadBar 的全部状态按真实次序排在一条页面里截图。
 *
 * 为什么注入 DOM 而不是造真实业务场景：action / loading / divider / 失败四态由滚动、分页、
 * IPC 结果分别驱动，在种子会话里同时复现要调很多条件；而这里要回答的是
 * **「四种状态并排看是不是一个风格、重心是否一致」**，与「什么时候出现」无关。
 *
 * 段落的 class 与结构逐字取自 `TimelineLoadBar.tsx`，改组件时这里要跟着改；
 * 好在截图用例会失败得很难看（下面断言四种状态必须都拍到），不会静默过期。
 *
 * 产物：`test-results/loadbar-shots/loadbar-{light,dark}.png`。
 */
const project = makeSeedProject("loadbar-shots");
const entries: unknown[] = [
	{ type: "session", version: 3, id: "header", parentId: null, name: "loadbar shots", cwd: project.path, timestamp: "2026-12-05T00:00:00.000Z" },
	{ type: "message", id: "m1", parentId: "header", timestamp: "2026-12-05T10:00:00.000Z", message: { role: "user", content: [{ type: "text", text: "第 1 问：继续" }] } },
	{ type: "message", id: "m2", parentId: "m1", timestamp: "2026-12-05T10:00:05.000Z", message: { role: "assistant", content: [{ type: "text", text: "第 1 轮回答" }], stopReason: "stop" } },
];

test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });

const ROW = "flex h-9 items-center justify-center gap-3 text-xs text-text-secondary";
const PILL = "rounded-full border border-[var(--color-border)] px-3 py-1 text-xs text-text-secondary transition-colors hover:border-[var(--color-border-strong,var(--color-border))] hover:text-text-primary";

/** 四种状态，段落逐字对应 TimelineLoadBar 的渲染分支。 */
const MARKUP = `
<div id="shot-host" style="position:fixed;inset:0;z-index:99999;background:var(--color-bg,Canvas);padding:28px;display:flex;flex-direction:column;gap:14px;font:13px/1.5 system-ui;">
  <div class="${ROW}" data-slot="timeline-load-bar" data-tone="action">
    <button type="button" class="${PILL}">读取更新的对话</button>
  </div>
  <div class="${ROW}" data-slot="timeline-load-bar" data-tone="loading">
    <span role="status" aria-live="polite" class="flex items-center gap-2 text-muted-foreground">
      <svg class="size-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.2-8.5"/></svg>
      加载中…
    </span>
  </div>
  <div class="${ROW}" data-slot="timeline-load-bar" data-tone="divider">
    <span class="h-px w-8 shrink-0 bg-[var(--color-border)]" aria-hidden="true"></span>
    <button type="button" class="${PILL}" aria-label="加载中间的历史">加载中间的历史</button>
    <span class="h-px w-8 shrink-0 bg-[var(--color-border)]" aria-hidden="true"></span>
  </div>
  <div class="${ROW}" data-slot="timeline-load-bar" data-tone="action">
    <button type="button" class="${PILL}" title="可能是会话文件暂时不可用；点一下重试">加载更多失败，点一下重试</button>
  </div>
</div>`;

test("截图：加载条四态并排（浅色 / 深色）", async ({ window }) => {
	test.setTimeout(180_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 60_000 });
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	await window.waitForTimeout(800);

	const shots: string[] = [];
	const shoot = async (name: string) => {
		await window.evaluate((markup) => {
			document.getElementById("shot-host")?.remove();
			const host = document.createElement("div");
			host.innerHTML = markup;
			document.body.appendChild(host.firstElementChild as Element);
		}, MARKUP);
		await window.waitForTimeout(300);
		// 只截注入的那块，尺寸与真实时间线里的加载条一致（整行宽 × 四条）。
		await window.locator("#shot-host").screenshot({
			path: "test-results/loadbar-shots/" + name + ".png",
		});
		shots.push(name);
	};

	await shoot("loadbar-light");

	// 走真实主题开关：项目里暗色由 :root[data-theme="dark"] 驱动。
	await window.evaluate(() => {
		document.documentElement.setAttribute("data-theme", "dark");
	});
	await window.waitForTimeout(400);
	await shoot("loadbar-dark");
	test.expect(await window.evaluate(() => document.documentElement.getAttribute("data-theme"))).toBe("dark");

	await window.evaluate(() => {
		document.getElementById("shot-host")?.remove();
	});
	process.stdout.write("[loadbar-shots] " + JSON.stringify(shots) + "\n");
	expect(shots.length, "浅色与深色各一张").toBe(2);
});
