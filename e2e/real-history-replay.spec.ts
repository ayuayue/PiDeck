import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type {} from "../src/renderer/src/types";
import { expect, test } from "./mock-pi-fixture";
import { readRealHistoryReplayAppend, requireRealHistoryReplayTurn } from "./realHistoryReplayAppend";
import { REAL_HISTORY_REPLAY_FIXTURES, stageRealHistoryReplay } from "./realHistoryReplaySeed";
import { compareTimelineAuthorWindow } from "./timelineAuthorWindowProbe";
import { measureTimelineLoadedCoverage, measureTimelinePaintSeams, TIMELINE_LAYOUT_ERROR_LIMIT_PX } from "./timelineScaleMetrics";

const requested = process.env.PIDECK_REAL_HISTORY_REPLAY;
const fixture = REAL_HISTORY_REPLAY_FIXTURES.find((key) => key === requested);
if (requested && !fixture) throw new Error("Unknown real history replay fixture");
const writingCalls = 48;
const requiredCalls = Array.from({ length: writingCalls }, (_, i) => `tool-e2e-many-${i}`);

// Real fixture content must not leak into Playwright's default failure artifacts.
test.use({ trace: "off", screenshot: "off", video: "off" });

test.describe("isolated real history", () => {
	test.skip(!fixture, "opt in to exactly one fixture via PIDECK_REAL_HISTORY_REPLAY");
	test.use({
		seedProjects: async ({}, use) => {
			const directory = realpathSync.native(tmpdir());
			const repositoryRoot = realpathSync.native(resolve(__dirname, ".."));
			const relativeToRepository = relative(repositoryRoot, directory);
			if (!relativeToRepository || (relativeToRepository !== ".." && !relativeToRepository.startsWith(`..${sep}`) && !isAbsolute(relativeToRepository))) {
				throw new Error("Real replay requires an OS temp directory outside the source tree");
			}
			const path = mkdtempSync(join(directory, "pideck-seed-real-history-"));
			try {
				await use([{ id: "e2e-isolated-real-history", name: "Isolated real history", path }]);
			} finally {
				rmSync(path, { recursive: true, force: true });
			}
		},
		seedSessionFiles: async ({ seedProjects }, use) => {
			const project = seedProjects?.[0];
			if (!fixture || !project) throw new Error("Missing explicit real history source or isolated project");
			const sourceDirectory = process.env.PIDECK_REAL_HISTORY_SOURCE_DIR?.trim();
			if (!sourceDirectory || !isAbsolute(sourceDirectory)) throw new Error("Set PIDECK_REAL_HISTORY_SOURCE_DIR to an explicit read-only snapshot directory");
			const source = resolve(sourceDirectory, fixture + ".jsonl");
			await use([
				{
					projectPath: project.path,
					entries: [],
					writeSeed: (path) => {
						const receipt = stageRealHistoryReplay(source, path, project.path, "Isolated real history replay");
						console.log("REAL_HISTORY_SEED", JSON.stringify({ fixture, ...receipt }));
					},
				},
			]);
		},
		seedSettings: { standbyRuntimeEnabled: false },
		mockSessionInProject: true,
	});

	test("retains a reading anchor while the isolated source grows", async ({ app, window, seedProjects }) => {
		test.setTimeout(110_000);
		const project = seedProjects?.[0];
		if (!project) throw new Error("Isolated project missing");
		const folder = join(project.path, ".pi", "sessions");
		const candidates = readdirSync(folder).filter((name) => name.endsWith(".jsonl"));
		expect(candidates).toHaveLength(1);
		const file = join(folder, candidates[0]!);
		const initial = statSync(file);
		const startBytes = initial.size;
		const currentBytes = () => {
			const stat = statSync(file);
			expect(stat.ino).toBe(initial.ino);
			return stat.size;
		};

		const openHistory = async () => {
			await window.getByRole("tab", { name: "项目", exact: true }).click();
			const projectRow = window.locator(`[data-project-row-id="${project.id}"]:visible`);
			await expect(projectRow).toHaveCount(1);
			// The selected catalog record must own this isolated file, regardless of view.
			const expand = projectRow.locator("button.project-fold.folded");
			if (await expand.count()) await expand.click();
			const readTarget = () =>
				window.evaluate(
					async ({ projectId, expectedFile }) => {
						const normalize = (value: string) => value.replaceAll("\\", "/").toLowerCase();
						const entries = await globalThis.window.piDesktop.sessions.listCatalog(projectId, { scan: false });
						return entries.filter((entry) => entry.locator?.kind === "local" && entry.locator.filePath && normalize(entry.locator.filePath) === normalize(expectedFile)).map((entry) => ({ id: entry.id, title: entry.title, backend: entry.backend ?? "pi" }));
					},
					{ projectId: project.id, expectedFile: file },
				);
			await expect.poll(async () => (await readTarget()).length, { message: "isolated JSONL must appear in the selected project catalog" }).toBe(1);
			const [target] = await readTarget();
			if (!target || target.backend !== "pi") throw new Error("Expected exactly one isolated Pi record");
			const conversation = window.locator(".conversation:visible").filter({ has: window.getByText(target.title, { exact: true }) });
			await expect(conversation).toHaveCount(1);
			await conversation.click();
			await expect(window.locator(".composer:not([inert] *)")).toHaveAttribute("data-session-id", target.id);
			return target.id;
		};
		if (fixture === "math") {
			await window.evaluate(() => {
				const host = globalThis as typeof globalThis & {
					__pideckHistoryPageTrace?: (point: { direction: string; phase: string; beforeOffset?: number; commit?: { addedEntryKeys: string[]; previousEntryKeys: string[]; retainedEntryKeys: string[]; nextBefore?: number | null } }) => void;
					__mathFirstWindowOlderPhases?: object[];
				};
				const phases: object[] = [];
				host.__mathFirstWindowOlderPhases = phases;
				host.__pideckHistoryPageTrace = ({ direction, phase, beforeOffset, commit }) => {
					if (direction === "older" && phases.length < 24) phases.push({ phase, beforeOffset, ...(commit && { added: commit.addedEntryKeys.length, previous: commit.previousEntryKeys.length, retained: commit.retainedEntryKeys.length, nextBefore: commit.nextBefore }) });
				};
			});
		}
		const targetSession = await openHistory();
		const view = window.locator("[data-flat-timeline-viewport]:visible");
		await expect(view, "selected Pi catalog record did not open the flat timeline").toHaveCount(1);

		const sample = async (captureAuthors = false, includeNewerControl = false) => {
			const { viewport, rows, layout, loaded, authors, newerControl } = await view.evaluate((panel, withAuthors) => {
				const { top, bottom, width } = panel.getBoundingClientRect();
				const column = panel.querySelector("[role=log]");
				const layer = column?.querySelector(":scope > [data-flat-timeline-rows]")?.getBoundingClientRect();
				const tail = column?.querySelector("[data-timeline-unloaded-tail]");
				const bounds = tail?.getBoundingClientRect();
				const unloadedTailHeight = bounds?.height ?? 0;
				const button = tail?.querySelector<HTMLButtonElement>('[data-testid="timeline-load-newer"]');
				const rect = button?.getBoundingClientRect();
				// Only a painted, full-size paging control can account for the 40px row after browsing older history.
				const newerControl =
					bounds &&
					button &&
					rect &&
					button.textContent?.trim() &&
					button.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
					Math.abs(bounds.height - 40) < 1 &&
					Math.abs(rect.top - bounds.top) < 1 &&
					rect.height >= 31 &&
					rect.bottom <= bounds.bottom + 1 &&
					rect.width > 0 &&
					rect.left >= bounds.left - 1 &&
					rect.right <= bounds.right + 1
						? { top: bounds.top, bottom: bounds.bottom }
						: null;
				return {
					viewport: { top, bottom },
					newerControl,
					loaded: layer ? { top: layer.top, bottom: layer.bottom - unloadedTailHeight } : null,
					authors: withAuthors
						? Array.from(panel.querySelectorAll<HTMLElement>(".user-turn[data-message-id]")).flatMap((node) => {
								const bounds = node.getBoundingClientRect();
								return bounds.bottom > top && bounds.top < bottom && bounds.height > 0 ? [node.dataset.messageId ?? ""] : [];
							})
						: [],
					layout: {
						viewportHeight: bottom - top,
						viewportWidth: width,
						scrollTop: panel.scrollTop,
						scrollHeight: panel.scrollHeight,
						following: panel.getAttribute("data-timeline-following") === "true",
						columnAfterHeight: column ? Number.parseFloat(getComputedStyle(column, "::after").height) || 0 : 0,
						unloadedTailHeight,
					},
					rows: Array.from(panel.querySelectorAll<HTMLElement>("[data-timeline-row-id]"), (row) => {
						const bounds = row.getBoundingClientRect();
						return { id: row.dataset.timelineRowId, index: Number(row.dataset.timelineRowIndex), top: bounds.top, bottom: bounds.bottom };
					}),
				};
			}, captureAuthors);
			const visible = rows.filter((row) => row.bottom > viewport.top && row.top < viewport.bottom);
			const anchor = visible.find((row) => row.top >= viewport.top + 40) ?? visible[0];
			const unique = new Set(rows.map((row) => row.id)).size === rows.length;
			const ordered = rows.every((row, i) => Boolean(row.id) && Number.isSafeInteger(row.index) && (!i || row.index === rows[i - 1]!.index + 1));
			return {
				anchor: anchor?.id,
				authors,
				offset: anchor ? anchor.top - viewport.top : 0,
				unique,
				ordered,
				geometry: {
					...layout,
					visible: visible.length,
					loadedCoverage: loaded ? measureTimelineLoadedCoverage(viewport, loaded, visible) : null,
					leading: Math.max(0, (visible[0]?.top ?? viewport.bottom) - viewport.top),
					trailing: Math.max(0, viewport.bottom - (visible.at(-1)?.bottom ?? viewport.top)),
				},
				...measureTimelinePaintSeams(viewport, includeNewerControl && newerControl ? [...visible, newerControl] : visible),
			};
		};
		const check = (paint: Awaited<ReturnType<typeof sample>>) => {
			expect(paint.anchor).toBeTruthy();
			expect(paint.unique && paint.ordered).toBe(true);
			// Numeric paint evidence only: do not print row IDs, titles or history text.
			expect(paint.gap, JSON.stringify(paint.geometry)).toBeLessThan(TIMELINE_LAYOUT_ERROR_LIMIT_PX);
			expect(paint.overlap, JSON.stringify(paint.geometry)).toBeLessThan(TIMELINE_LAYOUT_ERROR_LIMIT_PX);
		};

		const openedAt = Date.now();
		const startupSamples: object[] = [];
		try {
			await expect
				.poll(
					async () => {
						const paint = await sample();
						startupSamples.push({ ms: Date.now() - openedAt, visible: paint.geometry.visible, height: paint.geometry.scrollHeight, following: paint.geometry.following });
						return paint.anchor;
					},
					{ timeout: process.env.PIDECK_REAL_HISTORY_DIAGNOSTIC === "1" ? 30_000 : 10_000 },
				)
				.toBeTruthy();
		} finally {
			console.log("REAL_HISTORY_MOUNT", JSON.stringify({ fixture, startupSamples }));
		}
		const readFirstSourceWindow = () =>
			window
				.evaluate(async (id) => {
					let timer: number | undefined;
					try {
						const page = await Promise.race([
							globalThis.window.piDesktop.sessions.readRecordMessagePage(id, undefined, 9, { deferPlainToolBodies: true }),
							new Promise<undefined>((resolve) => {
								timer = globalThis.window.setTimeout(resolve, 3_000);
							}),
						]);
						if (!page || page.unavailable) return undefined;
						return { authors: page.messages.filter((message) => message.role === "user").map((message) => message.id), hasEarlier: page.nextBefore !== null };
					} finally {
						if (timer !== undefined) globalThis.window.clearTimeout(timer);
					}
				}, targetSession)
				.catch(() => undefined);
		let firstPaint = await sample(fixture === "math");
		if (fixture === "math" && firstPaint.geometry.scrollHeight <= firstPaint.geometry.viewportHeight + 1) {
			const viewportHeight = firstPaint.geometry.viewportHeight;
			try {
				await expect
					.poll(
						async () => {
							firstPaint = await sample(true);
							return firstPaint.geometry.scrollHeight;
						},
						{ timeout: 5_000, message: "initial older-page fill must grow the underfilled math viewport" },
					)
					.toBeGreaterThan(viewportHeight + 1);
			} catch {
				firstPaint = await sample(true);
			}
		}
		if (fixture === "math") {
			// The secondary probe cannot turn missing source evidence into a pass.
			const sourceWindow = await readFirstSourceWindow();
			console.log(
				"REAL_MATH_FIRST_WINDOW",
				JSON.stringify({
					...firstPaint.geometry,
					olderPhases: await window.evaluate(() => {
						const host = globalThis as typeof globalThis & { __pideckHistoryPageTrace?: unknown; __mathFirstWindowOlderPhases?: object[] };
						const phases = host.__mathFirstWindowOlderPhases ?? [];
						delete host.__pideckHistoryPageTrace;
						delete host.__mathFirstWindowOlderPhases;
						return phases;
					}),
					sourceHasEarlier: sourceWindow?.hasEarlier ?? null,
					authors: sourceWindow ? compareTimelineAuthorWindow(sourceWindow.authors, firstPaint.authors) : { relation: "source-unavailable", paintedAuthors: firstPaint.authors.length },
				}),
			);
		}
		if (fixture === "math" || fixture === "world") {
			// The real fixture spans two bounded source windows. Same-file cursor and
			// version evidence is separate from the renderer's first-paint assertion below.
			const pages = await window
				.evaluate(async (id) => {
					const options = { deferPlainToolBodies: true };
					const newest = await globalThis.window.piDesktop.sessions.readRecordMessagePage(id, undefined, 100, options);
					const boundary = newest.nextBefore;
					const count = (messages: typeof newest.messages) => messages.filter(({ role }) => role === "user").map((message) => message.meta?.entryId ?? message.id);
					const newerAuthors = count(newest.messages);
					if (newest.unavailable || typeof boundary !== "number" || boundary <= 0 || boundary >= newest.total) {
						return { status: "newest-window-unavailable-or-not-paged", boundary, total: newest.total, newerAuthors: newerAuthors.length } as const;
					}
					const older = await globalThis.window.piDesktop.sessions.readRecordMessagePage(id, boundary, 100, options);
					const olderAuthors = count(older.messages);
					const uniqueAuthors = new Set([...olderAuthors, ...newerAuthors]).size === olderAuthors.length + newerAuthors.length;
					const addressed = await globalThis.window.piDesktop.sessions.readRecordMessagePage(id, undefined, 100, { ...options, beforeEntryId: newest.nextBeforeEntryId });
					const all = [...older.messages, ...newest.messages];
					const target = all.find((message) => message.role === "tool" && message.meta?.historyGroupId && message.meta.entryId)?.meta?.entryId;
					if (typeof target !== "string" || !newest.nextBeforeEntryId || addressed.unavailable) throw new Error("Missing process address or seam");
					const jump = await globalThis.window.piDesktop.sessions.readRecordMessagePage(id, undefined, 3, { ...options, beforeEntryId: target, includeBeforeEntry: true });
					const key = (message: (typeof all)[number]) => message.meta?.entryId ?? message.id;
					// An exact jump may include context before the oldest sequential page.
					// Extend that same generation until the first returned node is covered.
					let cursor = older.nextBefore;
					while (cursor !== null && jump.messages.length && !all.some((message) => key(message) === key(jump.messages[0]))) {
						const prefix = await globalThis.window.piDesktop.sessions.readRecordMessagePage(id, cursor, 100, options);
						if (prefix.unavailable || prefix.indexVersion !== newest.indexVersion || (prefix.nextBefore !== null && prefix.nextBefore >= cursor)) throw new Error("Sequential context did not advance on the same branch");
						all.unshift(...prefix.messages);
						cursor = prefix.nextBefore;
					}
					const jumpStart = all.findIndex((message) => jump.messages.length && key(message) === key(jump.messages[0]));
					const jumpEnd = all.findIndex((message) => jump.messages.length && key(message) === key(jump.messages[jump.messages.length - 1]));
					const fact = (message: (typeof all)[number]) => {
						const { historyReplyId, historyGroupId, historyOrder, toolName } = message.meta ?? {};
						return JSON.stringify([key(message), message.role, message.stopReason, historyReplyId, historyGroupId, historyOrder, toolName, message.text, message.thinking]);
					};
					const difference = (expected: typeof all, actual: typeof all) => {
						const shared = Math.min(expected.length, actual.length);
						for (let i = 0; i < shared; i++) if (fact(expected[i]) !== fact(actual[i])) return i;
						return expected.length === actual.length ? -1 : shared;
					};
					return {
						status: "two-windows-returned",
						oldCount: older.messages.length,
						addressedCount: addressed.messages.length,
						jumpCount: jump.messages.length,
						jumpStart,
						jumpEnd,
						sameBranch: addressed.indexVersion === newest.indexVersion && jump.indexVersion === newest.indexVersion,
						firstAddressMismatch: difference(older.messages, addressed.messages),
						firstJumpMismatch: difference(all.slice(jumpStart, jumpEnd + 1), jump.messages),
						targetFound: jumpStart >= 0 && jumpEnd >= jumpStart && jump.messages.some((message) => message.meta?.entryId === target),
						groupsCompared: new Set(jump.messages.map((message) => message.meta?.historyGroupId).filter(Boolean)).size,
						boundary,
						total: newest.total,
						olderBoundary: older.nextBefore,
						newerAuthors: newerAuthors.length,
						olderAuthors: olderAuthors.length,
						sameVersion: Boolean(newest.indexVersion && newest.indexVersion === older.indexVersion),
						sameTotal: newest.total === older.total,
						hasCursorSeam: Boolean(newest.nextBeforeEntryId && older.nextAfterEntryId && newest.nextBeforeEntryId !== older.nextAfterEntryId),
						olderAvailable: !older.unavailable,
						uniqueAuthors,
					} as const;
				}, targetSession)
				.catch(() => ({ status: "page-read-failed" }) as const);
			console.log("REAL_MATH_PAGED_SOURCE", JSON.stringify(pages));
			if (pages.status !== "two-windows-returned") throw new Error("math must return two bounded windows from the selected file");
			expect(pages.olderAvailable && pages.sameVersion && pages.sameTotal && pages.hasCursorSeam && pages.uniqueAuthors).toBe(true);
			expect(pages.sameBranch && pages.targetFound && pages.groupsCompared > 0).toBe(true);
			expect(pages.firstAddressMismatch).toBe(-1);
			expect(pages.firstJumpMismatch).toBe(-1);
			if (fixture === "math") expect(pages.olderBoundary).toBeNull();
			expect(Math.min(pages.olderAuthors, pages.newerAuthors)).toBeGreaterThan(0);
		}
		check(firstPaint);
		console.log("REAL_HISTORY_FIRST_PAINT", JSON.stringify({ fixture, ...firstPaint.geometry }));
		expect(firstPaint.geometry.trailing, "first loaded viewport must end on a painted row").toBeLessThan(1);
		await expect(window.locator("[data-timeline-pages]")).toHaveCount(0);
		if (fixture === "math" && process.env.PIDECK_REAL_HISTORY_REFLOW === "1") {
			type ReadingCommit = { kind: string; expectedOffsetPx: number; actualOffsetPx: number | null; residualPx: number | null };
			const trace = () => window.evaluate(() => (globalThis as typeof globalThis & { __reflowTrace?: ReadingCommit[] }).__reflowTrace ?? []);
			await view.hover({ position: { x: 20, y: 100 } });
			await window.evaluate(() => {
				const host = globalThis as typeof globalThis & { __pideckHistoryPageTrace?: (point: { direction: string; phase: string }) => void; __reflowPageApplied?: boolean };
				host.__pideckHistoryPageTrace = ({ direction, phase }) => {
					if (direction === "older" && phase === "applied") host.__reflowPageApplied = true;
				};
			});
			await window.mouse.wheel(0, -5000);
			await expect.poll(() => window.evaluate(() => Boolean((globalThis as typeof globalThis & { __reflowPageApplied?: boolean }).__reflowPageApplied))).toBe(true);
			await window.mouse.wheel(0, 460);
			await expect
				.poll(() =>
					view.evaluate((node) => {
						const top = node.getBoundingClientRect().top;
						return node.getAttribute("data-timeline-following") !== "true" && Array.from(node.querySelectorAll("[data-timeline-row-id]")).some((row) => row.getBoundingClientRect().bottom <= top + 0.01);
					}),
				)
				.toBe(true);
			const growth = await view.evaluate((node) => {
				const top = node.getBoundingClientRect().top;
				const grow = Array.from(node.querySelectorAll<HTMLElement>("[data-timeline-row-id]")).findLast((row) => row.getBoundingClientRect().bottom <= top + 0.01);
				if (!grow?.dataset.timelineRowId) return null;
				const host = globalThis as typeof globalThis & { __pideckTimelineAnchorTrace?: (point: ReadingCommit) => void; __reflowTrace?: ReadingCommit[] };
				host.__reflowTrace = [];
				host.__pideckTimelineAnchorTrace = ({ kind, expectedOffsetPx, actualOffsetPx, residualPx }) => host.__reflowTrace!.push({ kind, expectedOffsetPx, actualOffsetPx, residualPx });
				// Model asynchronously measured content growing above the user's reading position.
				// ResizeObserver, virtualization, and scroll correction remain the application implementations.
				const height = grow.getBoundingClientRect().height;
				grow.style.paddingBottom = "64px";
				return { id: grow.dataset.timelineRowId, delta: grow.getBoundingClientRect().height - height };
			});
			expect(growth, "mounted overscan row above the visible reading position").not.toBeNull();
			expect(Math.abs((growth?.delta ?? 0) - 64)).toBeLessThan(TIMELINE_LAYOUT_ERROR_LIMIT_PX);
			await expect.poll(async () => (await trace()).some((point) => point.kind === "anchored" && point.actualOffsetPx !== null)).toBe(true);
			const commits = await trace();
			const settled = commits.at(-1);
			expect(settled?.kind).toBe("anchored");
			const offsetError = Math.abs((settled?.actualOffsetPx ?? Number.POSITIVE_INFINITY) - (settled?.expectedOffsetPx ?? 0));
			expect(offsetError).toBeLessThan(TIMELINE_LAYOUT_ERROR_LIMIT_PX);
			check(await sample(false, true));
			expect(currentBytes()).toBe(startBytes);
			console.log("REAL_MATH_DYNAMIC_HEIGHT", JSON.stringify({ aboveViewportGrowthPx: growth?.delta, readingOffsetErrorPx: offsetError, injectedGeometryOnly: true }));
			return;
		}
		if (fixture === "math" && process.env.PIDECK_REAL_HISTORY_REVERSE_LATE === "1") {
			type PagePoint = { traceId: number; phase: string; direction: string };
			const trace = () => window.evaluate(() => (globalThis as typeof globalThis & { __reversalTrace?: PagePoint[] }).__reversalTrace ?? []);
			await window.evaluate(() => {
				const host = globalThis as typeof globalThis & { __pideckHistoryPageTrace?: (point: PagePoint) => void; __reversalTrace?: PagePoint[] };
				host.__reversalTrace = [];
				host.__pideckHistoryPageTrace = ({ traceId, phase, direction }) => host.__reversalTrace!.push({ traceId, phase, direction });
			});
			const heldPath = join(project.path, ".test-timeline-page-held");
			const resumePath = join(project.path, ".test-timeline-page-resume");
			await app.evaluate(
				({ ipcMain }, { sessionId, directory, heldPath, resumePath }) => {
					type Handler = (...args: unknown[]) => unknown;
					const fs = process.getBuiltinModule("node:fs") as typeof import("node:fs");
					const channel = "sessions:catalog-read-message-page";
					const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })._invokeHandlers;
					const original = handlers.get(channel);
					if (!original) throw new Error("The real Electron page handler is not registered");
					let released = false;
					let resume: (() => void) | undefined;
					const watcher = fs.watch(directory, { persistent: false }, () => {
						if (!fs.existsSync(resumePath)) return;
						released = true;
						watcher.close();
						if (handlers.get(channel) === wrapped) handlers.set(channel, original);
						resume?.();
					});
					const wrapped: Handler = async (...args) => {
						if (args[1] !== sessionId || typeof args[2] !== "number") return original(...args);
						handlers.set(channel, original);
						const result = await original(...args);
						if (!released)
							await new Promise<void>((resolve) => {
								resume = resolve;
								fs.writeFileSync(heldPath, "", { flag: "wx" });
							});
						return result;
					};
					handlers.set(channel, wrapped);
				},
				{ sessionId: targetSession, directory: project.path, heldPath, resumePath },
			);
			const readHeld = () => existsSync(heldPath);
			const release = () => writeFileSync(resumePath, "");
			const readScrollTop = () => view.evaluate((node) => node.scrollTop);
			try {
				await view.hover({ position: { x: 20, y: 100 } });
				await window.mouse.wheel(0, -1400);
				await expect.poll(readHeld).toBe(true);
				const request = (await trace()).find((point) => point.direction === "older" && point.phase === "requested");
				expect(request).toBeTruthy();
				const oldestTop = await readScrollTop();
				await window.mouse.wheel(0, 40);
				await expect.poll(readScrollTop).toBeGreaterThan(oldestTop + 5);
				const reversed = await sample();
				release();
				await expect.poll(async () => (await trace()).some((point) => point.traceId === request!.traceId && point.phase === "returned")).toBe(true);
				expect((await trace()).filter((point) => point.traceId === request!.traceId).map((point) => point.phase)).toEqual(["requested", "returned"]);
				const afterLate = await sample();
				check(afterLate);
				expect(afterLate.anchor === reversed.anchor).toBe(true);
				expect(Math.abs(afterLate.offset - reversed.offset)).toBeLessThan(TIMELINE_LAYOUT_ERROR_LIMIT_PX);

				await window.mouse.wheel(0, -1400);
				await expect.poll(async () => (await trace()).some((point) => point.traceId !== request!.traceId && point.direction === "older" && point.phase === "applied")).toBe(true);
				check(await sample());
				expect(currentBytes()).toBe(startBytes);
				console.log("REAL_MATH_PAGE_REVERSAL", JSON.stringify({ heldRealOlderPage: true, lateCommit: false, anchorStable: true, offsetDelta: afterLate.offset - reversed.offset, uphillRetryApplied: true }));
			} finally {
				release();
			}
			return;
		}
		if (process.env.PIDECK_REAL_HISTORY_ARCHIVE_MULTISELECT === "1") {
			const cards = view
				.locator("article.turn-row")
				.filter({ has: window.locator('button[title="多选分享"]') })
				.filter({ has: window.locator("[data-final-answer]") });
			for (let page = 0; !(await cards.count()) && page < 5; page++) {
				await view.hover({ position: { x: 48, y: 160 } });
				await window.mouse.wheel(0, -900);
				await view.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
			}
			const card = cards.last();
			const answer = card.locator("[data-final-answer]");
			await expect(answer).toBeAttached();
			const excerpt = (await answer.innerText()).trim().replace(/\s+/gu, " ").slice(0, 12);
			expect(excerpt.length).toBe(12);
			await window.evaluate(() => {
				const host = globalThis as typeof globalThis & { __pideckReplayClipboard?: string };
				Object.defineProperty(navigator.clipboard, "writeText", {
					configurable: true,
					value: async (text: string) => {
						host.__pideckReplayClipboard = text;
					},
				});
			});
			// The original historical action bar only accepts pointer input after hovering the turn.
			await answer.hover();
			await card.locator('button[title="多选分享"]').click();
			const dialog = window.getByRole("dialog", { name: "多选分享" });
			await expect(dialog).toBeVisible();
			const shareText = dialog.getByRole("button", { name: "分享为文本", exact: true });
			if (!(await shareText.isEnabled())) await dialog.getByRole("button", { name: "全选", exact: true }).click();
			await expect(shareText).toBeEnabled();
			await dialog.getByRole("button", { name: "分享为文本", exact: true }).click();
			await expect(dialog).not.toBeVisible();
			const copied = await window.evaluate((excerpt) => {
				const host = globalThis as typeof globalThis & { __pideckReplayClipboard?: string };
				const copied = host.__pideckReplayClipboard?.replace(/\s+/gu, " ").includes(excerpt) ?? false;
				delete host.__pideckReplayClipboard;
				Reflect.deleteProperty(navigator.clipboard, "writeText");
				return copied;
			}, excerpt);
			expect(copied).toBe(true);
			expect(currentBytes()).toBe(startBytes);
			console.log("REAL_HISTORY_ARCHIVE_MULTISELECT", JSON.stringify({ fixture, multiSelectText: true, unchangedHistory: true, clipboard: "captured-at-boundary" }));

			if (process.env.PIDECK_REAL_HISTORY_ARCHIVE_EXPORT === "1") {
				const tab = window.locator(".session-tabs-bar [role='tab']").filter({ hasText: "Isolated real history replay" }).first();
				await tab.click({ button: "right" });
				await window.getByRole("menuitem", { name: "导出 HTML", exact: true }).click();
				const exporter = window.getByRole("dialog", { name: "导出会话", exact: true });
				const save = exporter.getByRole("button", { name: "保存已预览的 HTML", exact: true });
				await expect(save).toBeDisabled();
				await exporter.getByRole("button", { name: "生成脱敏预览", exact: true }).click();
				const preview = exporter.locator("iframe");
				await expect(preview).toBeVisible({ timeout: 40_000 });
				const html = (await preview.getAttribute("srcdoc")) ?? "";
				expect(html.length).toBeGreaterThan(100);
				const reviewedDigest = createHash("sha256").update(html).digest("hex");
				await expect(save).toBeDisabled();
				await exporter.getByRole("checkbox", { name: "我已检查预览，确认这份副本可以分享。" }).check();
				await expect(save).toBeEnabled();
				await save.click();
				await expect(exporter).toHaveCount(0);
				// The file remains in the disposable userData, never shared or attached as a test artifact.
				const exportDir = join(await app.evaluate(({ app }) => app.getPath("userData")), "exports");
				const sharedFile = readdirSync(exportDir).find((name) => /^shared-session-.*\.html$/.test(name));
				if (!sharedFile) throw new Error("The reviewed HTML was not saved");
				const bytes = await readFile(join(exportDir, sharedFile));
				expect(createHash("sha256").update(bytes).digest("hex") === reviewedDigest).toBe(true);
				expect(currentBytes()).toBe(startBytes);
				console.log("REAL_HISTORY_ARCHIVE_EXPORT", JSON.stringify({ fixture, reviewedBytesMatch: true, unchangedHistory: true, bytes: bytes.length }));
			}
			return;
		}
		if (process.env.PIDECK_REAL_HISTORY_FRONTEND_ONLY === "1") {
			const author = view.locator(".user-turn .user-turn-text").first();
			await author.scrollIntoViewIfNeeded();
			const box = await author.boundingBox();
			if (!box) throw new Error("Visible user message has no bounds");
			await window.mouse.move(box.x + 3, box.y + Math.min(10, box.height / 2));
			await window.mouse.down();
			await window.mouse.move(box.x + Math.min(box.width - 2, 100), box.y + Math.min(10, box.height / 2), { steps: 8 });
			await window.mouse.up();
			expect(await window.evaluate(() => (globalThis.getSelection()?.toString().trim().length ?? 0) > 0)).toBe(true);
			await window.locator('[data-quote-action="quote"]').click();
			await expect(window.locator(".composer:not([inert] *) .input-chip--quote")).toHaveCount(1);
			console.log("REAL_HISTORY_FRONTEND_ACTIONS", JSON.stringify({ quoteChip: true }));
			return;
		}
		await window.evaluate((id) => {
			const host = globalThis as typeof globalThis & { __pideckReplayRuntimeCounts?: object[] };
			const counts: object[] = [];
			host.__pideckReplayRuntimeCounts = counts;
			globalThis.window.piDesktop.sessions.onRuntimeEvent((event) => {
				if (event.sessionId !== id || !["sessions:messages", "agents:message"].includes(event.sourceChannel)) return;
				if (counts.length === 64) counts.shift();
				const payload = event.payload as { messages?: { role?: string; text?: string; stopReason?: string; meta?: { entryId?: string; historyViewportSeam?: boolean } }[]; windowStart?: number; upsertFrom?: number; totalLength?: number; fileVersion?: string } | undefined;
				if (payload)
					counts.push({
						channel: event.sourceChannel,
						messages: payload.messages?.length,
						windowStart: payload.windowStart,
						upsertFrom: payload.upsertFrom,
						totalLength: payload.totalLength,
						fileVersionBytes: payload.fileVersion?.split(":").at(-1),
						tail: payload.messages
							?.slice(-8)
							.map((message) => ({ role: message.role, final: message.stopReason === "stop", replayAnswer: message.role === "assistant" && message.text?.includes("TOOLMANY 48 WRITE_EACH_TOOL"), persisted: Boolean(message.meta?.entryId), seam: Boolean(message.meta?.historyViewportSeam) })),
					});
			});
		}, targetSession);
		const prompt = `TOOLMANY ${writingCalls} WRITE_EACH_TOOL`;
		const replayComposer = window.locator('.composer:not([inert] *) .rich-input[contenteditable="true"]').first();
		await replayComposer.fill(prompt);
		await replayComposer.press("Enter");
		const busy = window.getByRole("button", { name: "停止回答", exact: true });
		await expect(busy).toBeVisible();
		await expect.poll(currentBytes).toBeGreaterThan(startBytes);
		await view.hover({ position: { x: 48, y: 160 } });
		await window.mouse.wheel(0, -700);
		await expect(view).not.toHaveAttribute("data-timeline-following", "true");
		await view.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
		const anchor = await sample();
		check(anchor);
		for (let tick = 0; tick < 3; tick++) {
			const before = currentBytes();
			await expect.poll(currentBytes).toBeGreaterThan(before);
			await expect(busy).toBeVisible();
			const paint = await sample();
			console.log(
				"REAL_MATH_APPEND_PAINT",
				JSON.stringify({
					runtimeCounts: await window.evaluate(() => (globalThis as typeof globalThis & { __pideckReplayRuntimeCounts?: object[] }).__pideckReplayRuntimeCounts ?? []),
					tick,
					anchorPreserved: paint.anchor === anchor.anchor,
					offsetDelta: paint.offset - anchor.offset,
					initial: anchor.geometry,
					current: paint.geometry,
				}),
			);
			check(paint);
			expect(paint.anchor).toBe(anchor.anchor);
			expect(Math.abs(paint.offset - anchor.offset)).toBeLessThan(TIMELINE_LAYOUT_ERROR_LIMIT_PX);
		}

		await expect(busy).not.toBeVisible({ timeout: 45_000 });
		const turn = requireRealHistoryReplayTurn(readRealHistoryReplayAppend(file, startBytes), prompt, requiredCalls);
		await window.locator("[data-scroll-to-bottom]:visible").click();
		const question = view.getByText(turn.question.text, { exact: true });
		const answer = view.getByText(turn.answer.text, { exact: true });
		await expect(question).toHaveCount(1);
		await expect(answer).toHaveCount(1);
		await expect(question).toBeInViewport();
		await expect(answer).toBeInViewport();
		const toolCount = `${requiredCalls.length} 次工具调用`;
		const execution = view.locator("button[data-stored-execution]").filter({ has: window.getByText(toolCount, { exact: true }) });
		await expect(execution).toHaveCount(1);
		await expect(execution).toBeInViewport();

		// All three indices must come from the same DOM state. A persisted
		// snapshot can rebase the mounted rows between Playwright calls.
		const order = await view.evaluate(
			(panel, expected) => {
				const normalize = (text: string) =>
					text
						.replace(/[\u200b\u00ad]/g, "")
						.trim()
						.replace(/\s+/g, " ");
				const rows = Array.from(panel.querySelectorAll<HTMLElement>("[data-timeline-row-index]"));
				const byText = (text: string) => rows.filter((row) => [row, ...row.querySelectorAll("*")].some((node) => node.closest("[data-timeline-row-index]") === row && normalize(node.textContent ?? "") === normalize(text)));
				const summaries = rows.filter((row) => Array.from(row.querySelectorAll("button[data-stored-execution]")).some((button) => button.closest("[data-timeline-row-index]") === row && [button, ...button.querySelectorAll("*")].some((node) => normalize(node.textContent ?? "") === expected.toolCount)));
				const questionRows = byText(expected.question);
				const answerRows = byText(expected.answer);
				const indices = (matches: HTMLElement[]) => matches.map((row) => Number(row.getAttribute("data-timeline-row-index") ?? "NaN"));
				const answerRun = answerRows[0]?.querySelector<HTMLElement>("[data-timeline-selection-run]")?.dataset.timelineSelectionRun;
				const summaryRun = summaries[0]?.querySelector<HTMLElement>("button[data-stored-execution]")?.dataset.timelineTurnId;
				const sameTurn = Boolean(answerRun && summaryRun === answerRun);
				return { sameTurn, questions: indices(questionRows), answers: indices(answerRows), summaries: indices(summaries) };
			},
			{ question: turn.question.text, answer: turn.answer.text, toolCount },
		);
		console.log("REAL_MATH_SUMMARY_SAME_FRAME", JSON.stringify(order));
		console.log("REAL_MATH_SETTLED_MESSAGES", JSON.stringify(await window.evaluate(() => (globalThis as typeof globalThis & { __pideckReplayRuntimeCounts?: object[] }).__pideckReplayRuntimeCounts?.slice(-16))));
		expect(order.questions).toHaveLength(1);
		expect(order.answers).toHaveLength(1);
		expect(order.summaries).toHaveLength(1);
		expect(order.sameTurn, "the process summary must belong to this reply").toBe(true);
		const [from] = order.questions,
			[to] = order.answers,
			[summaryIndex] = order.summaries;
		expect(Number.isSafeInteger(from) && Number.isSafeInteger(to) && to > from && to - from <= 65).toBe(true);
		expect(Number.isSafeInteger(summaryIndex)).toBe(true);
		expect(summaryIndex).toBeGreaterThan(from);
		expect(summaryIndex).toBeLessThan(to);
		await expect(execution.getByText(toolCount, { exact: true })).toHaveCount(1);
		await expect(execution).toHaveAttribute("aria-expanded", "false");
		await execution.click();
		await expect(execution).toHaveAttribute("aria-expanded", "true");
		await execution.click();
		await expect(execution).toHaveAttribute("aria-expanded", "false");

		console.log("REAL_HISTORY_APPEND", JSON.stringify({ fixture, ticksWhileReading: 3, bytes: currentBytes() - startBytes, requiredToolResults: turn.results.length, paintedTurnSummary: true }));

		if (process.env.PIDECK_REAL_HISTORY_MULTISELECT === "1") {
			await window.evaluate(() => {
				const host = globalThis as typeof globalThis & { __pideckReplayClipboard?: string };
				Object.defineProperty(navigator.clipboard, "writeText", {
					configurable: true,
					value: async (text: string) => {
						host.__pideckReplayClipboard = text;
					},
				});
			});
			const answerCard = answer.locator("xpath=ancestor::article[1]");
			await answerCard.locator('button[title="多选分享"]').click();
			const dialog = window.getByRole("dialog", { name: "多选分享" });
			await expect(dialog).toBeVisible();
			const shareText = dialog.getByRole("button", { name: "分享为文本", exact: true });
			if (!(await shareText.isEnabled())) await dialog.getByRole("button", { name: "全选", exact: true }).click();
			await expect(shareText).toBeEnabled();
			await dialog.getByRole("button", { name: "分享为文本", exact: true }).click();
			await expect(dialog).not.toBeVisible();
			const copied = await window.evaluate(
				({ prompt, answer }) => {
					const host = globalThis as typeof globalThis & { __pideckReplayClipboard?: string };
					const text = host.__pideckReplayClipboard ?? "";
					delete host.__pideckReplayClipboard;
					Reflect.deleteProperty(navigator.clipboard, "writeText");
					return { prompt: text.includes(prompt), answer: text.includes(answer) };
				},
				{ prompt: turn.question.text, answer: turn.answer.text },
			);
			expect(copied).toEqual({ prompt: true, answer: true });
			console.log("REAL_HISTORY_MULTISELECT_ACTION", JSON.stringify({ multiSelectText: true, clipboard: "captured-at-boundary" }));

			if (process.env.PIDECK_REAL_HISTORY_MULTISELECT_IMAGE === "1") {
				const channel = "clipboard:write-image";
				const captureKey = "__pideckRealHistoryPng";
				await app.evaluate(
					({ ipcMain, nativeImage }, { channel, captureKey }) => {
						const handlers = Reflect.get(ipcMain, "_invokeHandlers") as Map<string, (...args: unknown[]) => unknown>;
						const original = handlers.get(channel);
						if (!original) throw new Error("Native clipboard handler missing");
						const state = { original, png: false, width: 0, height: 0, nonUniform: false, writes: 0 };
						Reflect.set(globalThis, captureKey, state);
						ipcMain.removeHandler(channel);
						ipcMain.handle(channel, (_event, dataUrl: unknown) => {
							state.writes++;
							state.png = typeof dataUrl === "string" && dataUrl.startsWith("data:image/png;base64,");
							if (state.png && typeof dataUrl === "string") {
								const image = nativeImage.createFromDataURL(dataUrl);
								if (!image.isEmpty()) {
									({ width: state.width, height: state.height } = image.getSize());
									const pixels = image.toBitmap();
									if (pixels.length >= 4) {
										const first = pixels.readUInt32LE(0);
										for (let offset = 4; offset + 4 <= pixels.length; offset += 4) {
											if (pixels.readUInt32LE(offset) !== first) {
												state.nonUniform = true;
												break;
											}
										}
									}
								}
							}
							return true; // Acknowledge in the isolated app; never write the user's clipboard.
						});
					},
					{ channel, captureKey },
				);
				try {
					await answer.hover();
					await answerCard.locator('button[title="多选分享"]').click();
					await expect(dialog).toBeVisible();
					const imageButton = dialog.getByRole("button", { name: "分享为图片", exact: true });
					await dialog.getByRole("button", { name: "取消全选", exact: true }).click();
					await expect(imageButton).toBeDisabled();
					await dialog.getByRole("checkbox").first().click();
					await expect(imageButton).toBeEnabled();
					await imageButton.click();
					const readCapture = () =>
						app.evaluate((_electron, key) => {
							const { png, width, height, nonUniform, writes } = Reflect.get(globalThis, key);
							return { png, width, height, nonUniform, writes };
						}, captureKey);
					await expect.poll(async () => (await readCapture()).writes, { timeout: 30_000 }).toBe(1);
					const captured = await readCapture();
					expect(captured.png).toBe(true);
					expect(captured.nonUniform).toBe(true);
					expect(captured.width).toBeGreaterThan(48);
					expect(captured.height).toBeGreaterThan(48);
					console.log("REAL_HISTORY_MULTISELECT_PNG", JSON.stringify({ ...captured, clipboard: "captured-at-native-boundary" }));
				} finally {
					await app.evaluate(
						({ ipcMain }, { channel, captureKey }) => {
							const state = Reflect.get(globalThis, captureKey);
							ipcMain.removeHandler(channel);
							ipcMain.handle(channel, state.original);
							Reflect.deleteProperty(globalThis, captureKey);
						},
						{ channel, captureKey },
					);
				}
			}
		}
	});
});
