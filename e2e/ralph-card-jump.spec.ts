import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * 从本机含 Ralph 卡片的会话里截取**活动分支尾部**若干条，作为 e2e 样本（只读）。
 * 用途：量「超高卡片行」在跳转时的落位与底部遮挡——用真实内容，而不是自己拼的假 prompt。
 */
function pickRalphSample(): { file: string; rows: unknown[] } | null {
	const root = path.join(os.homedir(), ".pi", "agent", "sessions");
	const candidates: Array<{ file: string; mtime: number }> = [];
	const walk = (dir: string, depth: number) => {
		if (depth < 0 || candidates.length >= 200) return;
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				walk(full, depth - 1);
				continue;
			}
			if (!entry.name.endsWith(".jsonl")) continue;
			try {
				candidates.push({ file: full, mtime: fs.statSync(full).mtimeMs });
			} catch {
				/* 读不到就跳过 */
			}
		}
	};
	walk(root, 4);
	for (const { file } of candidates.sort((a, b) => b.mtime - a.mtime).slice(0, 8)) {
		let text = "";
		try {
			text = fs.readFileSync(file, "utf8");
		} catch {
			continue;
		}
		if (!text.includes("RALPH LOOP")) continue;
		const rows = text
			.split("\n")
			.filter((line) => line.trim())
			.map((line) => {
				try {
					return JSON.parse(line) as {
						type?: string;
						id?: string;
						parentId?: string;
					};
				} catch {
					return null;
				}
			})
			.filter(Boolean) as Array<{
			type?: string;
			id?: string;
			parentId?: string;
		}>;
		const header = rows.find((row) => row.type === "session");
		if (!header) continue;
		const byId = new Map(rows.filter((row) => row.id).map((row) => [row.id as string, row]));
		const referenced = new Set(rows.map((row) => row.parentId).filter(Boolean));
		const leaves = rows.filter((row) => row.id && !referenced.has(row.id));
		let cursor = leaves[leaves.length - 1];
		const chain: Array<{ type?: string; id?: string; parentId?: string }> = [];
		while (cursor && chain.length < 60) {
			chain.push(cursor);
			cursor = byId.get(cursor.parentId ?? "");
		}
		return { file, rows: [header, ...chain.reverse()] };
	}
	return null;
}

const sample = pickRalphSample();
const project = makeSeedProject("RalphCard");

test.use({
	seedProjects: [project],
	seedSessionFiles: sample ? [{ projectPath: project.path, entries: sample.rows }] : [],
});

// 真实 Ralph 卡片会话上的落位判据：点每根刻度后，**该刻度命名的那一轮**必须进入视口，
// 且整轮若装得下就必须完整落在「视口顶 ~ 输入框顶」之间（不被 composer 压住）。
// 本机样本实测：这些轮高 1225–1388px，视口 734px——轮本身装不下，所以只要求「轮顶对齐视口顶附近」。
// r13 轮 1 实测（修前）：真实会话里存在高 2366px 的轮（视口 734px），
// `.message-timeline` 底部只有 24px 留白，因此 maxScrollTop 不足以把轮顶滚到视口顶：
// 点刻度「12/06 11:26」后轮 top = 392（差 316px），点最后一根后 top = −2067（贴底，只看到轮尾）。
// 修法试过并回退（r13 轮 2）：把留白写成 .message-timeline 的 padding-bottom 会撑破 flex 布局——
// 实测时间线盒子从 810 涨到 1020（窗口高 962），落位反而落进空白（top -2091）。
// 正确做法是在虚拟列表内部加尾部 spacer（进 getTotalSize），不是改滚动容器的 padding。
//
// D4（2026-12-06 复核；2026-12-07 第 55 轮复测，仍是 fixme）：这条判据卡在**前置条件**
// 而不是落位。两档样本实测：链上限 60（现状）→ 刻度不足，toBeGreaterThan(1) 超时；
// 链上限放大到 300 并临时去掉 fixme → 日志「ticks=2 checked=0 unmounted=1」，
// 唯一那根刻度指向「The user explicitly resumed the paused …」，点下去该轮不挂载
// （mock 不启动真实 runtime，历史取页不生效）。要转正式，先让种子样本产生 3 根以上刻度，
// 或改用真实 runtime 的 e2e 夹具。
// 落位本身已由 e2e/session-find-jump.spec.ts 的「3000px 回答尾部命中」覆盖（2 passed）；
// 要在真实 Ralph 会话上复核，得先让种子样本保留完整活动分支，否则数字没有意义。
test.fixme("ralph-card turns land where the tick names them", async ({ window }) => {
	test.skip(!sample, "本机没有含 Ralph 卡片的会话样本，跳过（不是判据失败）");
	test.setTimeout(240_000);
	await expect(window.locator("#boot-overlay")).toHaveCount(0, {
		timeout: 30_000,
	});
	await window.getByRole("tab", { name: "项目", exact: true }).click();
	const projectRow = window.locator(".conversation", { hasText: project.name }).first();
	await expect(projectRow).toBeVisible({ timeout: 20_000 });
	if ((await window.locator(".conversation").count()) < 3) await projectRow.click();
	await window.locator(".conversation").nth(1).click();
	const timeline = window.locator(".message-timeline").first();
	await expect(timeline).toBeVisible({ timeout: 30_000 });
	await window.waitForTimeout(1500);

	const ticks = window.locator('.outline-hover [data-slot="preview-rail-item"]');
	await expect.poll(async () => ticks.count(), { timeout: 20_000 }).toBeGreaterThan(1);
	const count = await ticks.count();
	const problems: string[] = [];
	for (let index = 1; index < count; index += 1) {
		const label = (await ticks.nth(index).getAttribute("aria-label")) ?? "";
		const title = label
			.split(/\s+\d{2}\/\d{2}/)[0]
			.replace(/\s+/g, " ")
			.trim();
		await ticks.nth(index).click();
		await expect
			.poll(
				async () => {
					const first = await timeline.evaluate((node) => Math.round(node.scrollTop));
					await window.waitForTimeout(200);
					const second = await timeline.evaluate((node) => Math.round(node.scrollTop));
					return first === second;
				},
				{ timeout: 15_000, intervals: [250, 400] },
			)
			.toBe(true);
		const geometry = await timeline.evaluate(
			(node, text) => {
				const view = node.getBoundingClientRect();
				const composer = document.querySelector<HTMLElement>(".session-v-composer")?.getBoundingClientRect();
				const asked = Array.from(node.querySelectorAll<HTMLElement>("article.turn-row")).find((element) => (element.innerText ?? "").replace(/\s+/g, " ").includes(text));
				if (!asked) return null;
				const box = asked.getBoundingClientRect();
				return {
					top: Math.round(box.top),
					bottom: Math.round(box.bottom),
					height: Math.round(box.height),
					viewTop: Math.round(view.top),
					viewBottom: Math.round(view.bottom),
					composerTop: composer ? Math.round(composer.top) : null,
				};
			},
			title.slice(0, 8),
		);
		if (!geometry) {
			problems.push("刻度「" + title + "」这一轮没有挂载");
			continue;
		}
		const fits = geometry.height <= geometry.viewBottom - geometry.viewTop;
		// 装得下：整段在「视口顶 ~ composer 顶」之间；装不下：轮顶对齐视口顶（±8px，只留给亚像素取整）。
		// r12 实测：用 ±40px 且量提问气泡时，elementTop −300 与 settle 目标 −300 两次变异都红不了——容差太松。
		const ok = fits ? geometry.top >= geometry.viewTop - 8 && geometry.bottom <= (geometry.composerTop ?? geometry.viewBottom) + 1 : Math.abs(geometry.top - geometry.viewTop) <= 8;
		if (!ok) problems.push("刻度「" + title + "」落位异常：" + JSON.stringify(geometry));
	}
	expect(problems, "每根刻度的落位都必须达标").toEqual([]);
});
