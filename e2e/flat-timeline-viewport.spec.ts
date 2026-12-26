import { expect, launchFixtureElectron, test } from "./fixtures";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import type { FlatTimelineFixture } from "./fixtures/flat-timeline-viewport/fixture";

test("flat paint rebases page and height commits before showing the new window", async ({ userDataRoot }) => {
	const directory = await mkdtemp(join(tmpdir(), "pideck-flat-timeline-"));
	try {
		await build({
			root: join(__dirname, "fixtures", "flat-timeline-viewport"),
			configFile: false,
			base: "./",
			logLevel: "error",
			esbuild: { jsx: "automatic" },
			build: { outDir: directory, emptyOutDir: false },
		});
		const main = join(directory, "main.cjs");
		await writeFile(
			main,
			`const {app,BrowserWindow}=require("electron");
			app.setPath("userData", process.env.PIDECK_E2E_USER_DATA_DIR);
			app.whenReady().then(()=>{const w=new BrowserWindow({width:900,height:700});w.loadFile(require("node:path").join(__dirname,"index.html"));});`,
		);
		const app = await launchFixtureElectron(main, userDataRoot);
		try {
			const paths = await app.evaluate(({ app }) => [process.env.HOME, process.env.USERPROFILE, app.getPath("userData"), app.getPath("sessionData")]);
			expect(paths).toEqual([userDataRoot, userDataRoot, join(userDataRoot, "profile"), join(userDataRoot, "profile")]);
			const page = await app.firstWindow();
			await page.waitForFunction(() => Boolean((window as Window & { flatTimelineFixture?: FlatTimelineFixture }).flatTimelineFixture?.range?.end));
			const run = await page.evaluate(async () => {
				const fixtureWindow = window as unknown as { flatTimelineFixture: FlatTimelineFixture };
				const panel = document.querySelector<HTMLDivElement>("[data-flat-timeline-viewport]");
				if (!panel) throw new Error("Missing timeline viewport");
				const paint = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
				const state = () => {
					const viewTop = panel.getBoundingClientRect().top;
					const rows = Array.from(panel.querySelectorAll<HTMLElement>("[data-timeline-row-id]"), (node) => {
						const rect = node.getBoundingClientRect();
						return { id: node.dataset.timelineRowId, index: Number(node.dataset.timelineRowIndex), top: rect.top - viewTop, bottom: rect.bottom - viewTop };
					});
					const visible = rows.filter((row) => row.bottom > 0 && row.top < panel.clientHeight);
					return {
						scrollTop: panel.scrollTop,
						first: visible[0],
						mounted: rows.map((row) => row.index),
						mountedIds: rows.map((row) => row.id),
						range: fixtureWindow.flatTimelineFixture.range,
						coverage: visible.reduce((sum, row) => sum + Math.min(row.bottom, panel.clientHeight) - Math.max(row.top, 0), 0),
					};
				};
				panel.scrollTop = 2003;
				await paint();
				const before = state();
				const frames = [];
				for (let i = 0; i < 8; i++) {
					fixtureWindow.flatTimelineFixture.replacePage(i % 2 === 0 ? -50 : 30, i % 2 === 0 ? 80 : 150);
					frames.push(state()); // same commit, before a native scroll event
					await paint();
					frames.push(state());
				}
				fixtureWindow.flatTimelineFixture.revealMeasurement();
				await paint();
				await paint();
				const measured = state();
				const target = "120";
				const mountedBeforeJump = Boolean(panel.querySelector('[data-timeline-row-id="120"]'));
				const jump = fixtureWindow.flatTimelineFixture.scrollToRow(target);
				const jumped = state();
				const missing = fixtureWindow.flatTimelineFixture.scrollToRow("not-in-projection");
				const fastScroll = [];
				for (const targetTop of [280, 3700, 340, 2100]) {
					panel.scrollTop = targetTop;
					await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
					fastScroll.push({ targetTop, ...state() });
				}
				const childJump = fixtureWindow.flatTimelineFixture.scrollToRow("82");
				const insideChild = state();
				await Promise.resolve();
				const issuedBeforeFold = fixtureWindow.flatTimelineFixture.demand().issued.length;
				fixtureWindow.flatTimelineFixture.setFolded(true);
				const folded = state();
				fixtureWindow.flatTimelineFixture.finishReads();
				await paint();
				const foldedDemand = fixtureWindow.flatTimelineFixture.demand();
				fixtureWindow.flatTimelineFixture.setFolded(false);
				const reopened = state();
				fixtureWindow.flatTimelineFixture.replacePage(30, 170);
				const appended = state();
				await paint();
				const search = fixtureWindow.flatTimelineFixture.scrollToRow("120", "center");
				const hitTop = () => {
					const target = panel.querySelector('[data-timeline-row-id="120"]');
					return target ? target.getBoundingClientRect().top - panel.getBoundingClientRect().top : null;
				};
				const beforeSearchMeasure = hitTop();
				fixtureWindow.flatTimelineFixture.revealMeasurement("118", 520);
				await paint();
				const afterSearchMeasure = hitTop();
				fixtureWindow.flatTimelineFixture.replacePage(30, 195);
				await paint();
				const afterUnpinnedAppend = hitTop();
				// 原生滚动事件派发前就可能收到下一次布局提交。此时读者已离开居中的搜索命中。
				fixtureWindow.flatTimelineFixture.scrollToRow("75", "center");
				await paint();
				const child = panel.querySelector('[data-timeline-row-id="76"]')!;
				panel.scrollTop += child.getBoundingClientRect().top - panel.getBoundingClientRect().top + 2;
				// 同一批流式正文更新会先重绘内容，不改变行序或测量值。
				fixtureWindow.flatTimelineFixture.revealMeasurement("119", 40);
				fixtureWindow.flatTimelineFixture.setFolded(true);
				const foldedBeforeEvent = state();
				fixtureWindow.flatTimelineFixture.setFolded(false);
				const gapFromBottom = () => panel.scrollHeight - panel.clientHeight - panel.scrollTop;
				fixtureWindow.flatTimelineFixture.followEnd();
				fixtureWindow.flatTimelineFixture.replacePage(30, 215);
				await paint();
				const followingGap = gapFromBottom();
				panel.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: -240 }));
				panel.scrollTop -= 240;
				await paint();
				const interruptedAt = panel.scrollTop;
				fixtureWindow.flatTimelineFixture.replacePage(30, 230);
				await paint();
				const interruptedAppendTop = panel.scrollTop;
				return {
					foldedBeforeEvent,
					before,
					frames,
					measured,
					jump,
					jumped,
					mountedBeforeJump,
					missing,
					fastScroll,
					childJump,
					insideChild,
					folded,
					reopened,
					issuedBeforeFold,
					foldedDemand,
					appended,
					search,
					beforeSearchMeasure,
					afterSearchMeasure,
					afterUnpinnedAppend,
					followingGap,
					interruptedAt,
					interruptedAppendTop,
				};
			});
			expect(run.foldedBeforeEvent.first?.id).toBe("75");
			expect(Math.abs(run.foldedBeforeEvent.first.top)).toBeLessThan(1);
			expect(run.search).toBe(true);
			expect(run.beforeSearchMeasure).not.toBeNull();
			expect(run.afterSearchMeasure).not.toBeNull();
			expect(Math.abs(run.afterSearchMeasure! - run.beforeSearchMeasure!)).toBeLessThan(1);
			expect(run.afterUnpinnedAppend).not.toBeNull();
			expect(Math.abs(run.afterUnpinnedAppend! - run.afterSearchMeasure!)).toBeLessThan(1);
			expect(run.followingGap).toBeLessThan(1);
			expect(Math.abs(run.interruptedAppendTop - run.interruptedAt)).toBeLessThan(1);
			expect(run.before.first.id).toBe("50");
			expect(run.mountedBeforeJump).toBe(false);
			expect(run.jump).toBe(true);
			expect(run.jumped.first?.id).toBe("120");
			expect(Math.abs(run.jumped.first.top)).toBeLessThan(1);
			expect(run.jumped.coverage).toBeGreaterThan(399.5);
			expect(run.missing).toBe(false);
			expect(run.childJump).toBe(true);
			expect(run.insideChild.first?.id).toBe("82");
			expect(run.issuedBeforeFold).toBeGreaterThan(0);
			expect(run.foldedDemand.issued).toHaveLength(run.issuedBeforeFold);
			expect(run.foldedDemand.received).toEqual([]);
			for (const frame of [run.folded, run.reopened, run.appended]) {
				expect(frame.first?.id, JSON.stringify({ folded: run.folded, reopened: run.reopened })).toBe("75");
				expect(Math.abs(frame.first.top)).toBeLessThan(1);
				expect(frame.coverage).toBeGreaterThan(399.5);
			}
			expect(run.folded.mountedIds.some((id) => Number(id) > 75 && Number(id) <= 96)).toBe(false);
			expect(run.reopened.mountedIds).toContain("76");
			for (const frame of run.fastScroll) {
				expect(frame.scrollTop).toBeCloseTo(frame.targetTop, 0);
				expect(frame.coverage).toBeGreaterThan(399.5);
			}
			expect(run.measured.scrollTop - run.frames.at(-1)!.scrollTop).toBeCloseTo(120, 0);
			for (const frame of [...run.frames, run.measured]) {
				expect(frame.first?.id).toBe("50");
				expect(Math.abs(frame.first.top - run.before.first.top)).toBeLessThan(1);
				expect(frame.coverage).toBeGreaterThan(399.5);
				expect(frame.range).toBeDefined();
				const { start, end } = frame.range!;
				expect(frame.mounted).toEqual(Array.from({ length: end - start }, (_, i) => start + i));
			}
			const panel = page.locator("[data-flat-timeline-viewport]");
			await panel.hover();
			// The wheel coverage probe measures unbounded movement away from either end.
			await panel.evaluate(async (node) => {
				node.scrollTop = Math.floor((node.scrollHeight - node.clientHeight) / 2);
				await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
			});
			for (const delta of [1050, -1100, 1300, -1100]) {
				const before = await panel.evaluate((node) => node.scrollTop);
				await panel.evaluate((node) => {
					delete node.dataset.nextCoverage;
					node.addEventListener(
						"scroll",
						() =>
							requestAnimationFrame(() => {
								const top = node.getBoundingClientRect().top;
								const bottom = top + node.clientHeight;
								const covered = Array.from(node.querySelectorAll("[data-timeline-row-id]"), (row) => {
									const rect = row.getBoundingClientRect();
									return Math.max(0, Math.min(rect.bottom, bottom) - Math.max(rect.top, top));
								}).reduce((a, b) => a + b, 0);
								node.dataset.nextCoverage = String(covered);
							}),
						{ once: true },
					);
				});
				await page.mouse.wheel(0, delta);
				await expect(panel).toHaveAttribute("data-next-coverage", /.+/);
				expect(Number(await panel.getAttribute("data-next-coverage"))).toBeGreaterThan(399.5);
				expect(await panel.evaluate((node) => node.scrollTop)).toBeCloseTo(before + delta, 0);
			}
		} finally {
			await app.close();
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
