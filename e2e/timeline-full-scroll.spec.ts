import { readFileSync } from "node:fs";
import { test, expect } from "./mock-pi-fixture";
import { makeSeedProject } from "./open-session";
import { assessBoundary, type BoundaryFrame } from "./timeline-boundary-evidence";
import type { HistoryPageTracePoint } from "../src/renderer/src/hooks/session/timeline/historyPageTrace";
function installBoundaryProbe(el: Element, probeKey: { key: string; verbose: boolean; expectedId?: string; originId?: string }) {
	const trace = { inputAt: -1, frames: [] as BoundaryFrame[], closed: false, truncated: false };
	Object.assign(window, { boundaryTrace: trace });
	const pageTrace: HistoryPageTracePoint[] = [];
	const pins: { at: number; target: number; before: number; actual: number; rows: [string, number, number][] }[] = [];
	Object.assign(window, { pins });
	if (probeKey.verbose) {
		Object.assign(window, {
			__pideckPinTrace: (target: number) => {
				if (pins.length >= 100) return;
				const top = el.getBoundingClientRect().top;
				const rows = Array.from(el.querySelectorAll<HTMLElement>("[data-flat-timeline-rows] [data-timeline-row-id]"), (row): [string, number, number] => [row.dataset.timelineRowId?.slice(-8) ?? "", Math.round(row.getBoundingClientRect().top - top), row.offsetHeight]);
				const pin = { at: performance.now(), target, before: el.scrollTop, actual: -1, rows };
				pins.push(pin);
				queueMicrotask(() => {
					pin.actual = el.scrollTop;
				});
			},
		});
	}
	Object.assign(window, {
		pageTrace,
		__pideckHistoryPageTrace: (point: HistoryPageTracePoint) => {
			if (pageTrace.length < 100) pageTrace.push(point);
			else trace.truncated = true;
		},
	});
	window.addEventListener(
		"keydown",
		(event) => {
			if (event.key === probeKey.key && trace.inputAt < 0) trace.inputAt = performance.now();
		},
		{ capture: true },
	);
	function sample(at: number) {
		if (trace.inputAt < 0 && trace.frames.length >= 2) trace.frames.shift();
		const observedAt = performance.now();
		const root = el.getBoundingClientRect();
		function inViewport(node: HTMLElement) {
			if (!node.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false;
			const rect = node.getBoundingClientRect();
			return rect.width > 0 && rect.height > 0 && rect.right > root.left + 1 && rect.left < root.right - 1 && rect.bottom > root.top + 1 && rect.top < root.bottom - 1;
		}
		// Require a hit on actual content, not a wrapper with an empty or clipped body.
		function readable(node: HTMLElement) {
			if (!inViewport(node)) return false;
			const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
			const range = document.createRange();
			for (let leaf = walker.nextNode(); leaf; leaf = walker.nextNode()) {
				const parent = leaf.parentElement;
				if (!parent || !leaf.textContent?.trim() || parent.closest("button, time, [aria-hidden=true], [data-answer-pending]")) continue;
				if (!parent.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
				range.selectNodeContents(leaf);
				for (const rect of range.getClientRects()) {
					const left = Math.max(root.left, rect.left);
					const top = Math.max(root.top, rect.top);
					const right = Math.min(root.right, rect.right);
					const bottom = Math.min(root.bottom, rect.bottom);
					if (right - left <= 1 || bottom - top <= 1) continue;
					const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
					if (parent === hit) return true;
				}
			}
			return false;
		}
		const visibleIds: string[] = [];
		let anchorY: number | undefined;
		for (const node of el.querySelectorAll<HTMLElement>("article.user-turn[data-message-id]")) {
			const body = node.querySelector<HTMLElement>(".user-turn-text");
			const id = node.dataset.messageId?.split("-history-").at(-1);
			if (!id || !body || !readable(body)) continue;
			visibleIds.push(id);
			if (id === probeKey.expectedId) anchorY = node.getBoundingClientRect().top - root.top;
		}
		const answerVisible = !visibleIds.length && Array.from(el.querySelectorAll<HTMLElement>("[data-final-answer]")).some(readable);
		const origin = probeKey.originId
			? el.querySelector('article.user-turn[data-message-id$="-history-' + CSS.escape(probeKey.originId) + '"]')?.closest("[data-timeline-row-id]")
			: null;
		// Before Home the old page's first row may be outside the paint window.
		// After the prepend only that exact row can witness the new position.
		const boundary = probeKey.originId && trace.inputAt < 0 ? el.querySelector("[data-flat-timeline-rows]") : origin;
		const originY = boundary ? boundary.getBoundingClientRect().top - root.top : undefined;
		trace.frames.push({ at, observedAt, visibleIds, answerVisible, anchorY, originY, atPhysicalEdge: el.scrollTop <= 2 });
		if (trace.inputAt >= 0 && observedAt >= trace.inputAt + 450) {
			trace.closed = true;
			return;
		}
		requestAnimationFrame(sample);
	}
	requestAnimationFrame(sample);
}

test("boundary sampling excludes hidden rows and waits for a visible answer", async ({ window }) => {
	await window.evaluate(() => {
		const root = document.createElement("section");
		root.id = "probe-viewport";
		root.style.cssText = "position:fixed;top:0;left:0;width:200px;height:200px;overflow:hidden;z-index:999999";
		for (const style of ["visibility:hidden", "opacity:0", "transform:translateY(-500px)", "display:none", "left:500px"]) {
			const row = document.createElement("article");
			row.className = "user-turn";
			row.dataset.messageId = "test-history-hidden";
			row.style.cssText = "position:absolute;top:0;width:100px;height:20px;" + style;
			const body = document.createElement("div");
			body.className = "user-turn-text";
			body.textContent = "Message";
			row.append(body);
			root.append(row);
		}
		for (const style of ["", "visibility:hidden", "transform:translateY(100px)"]) {
			const row = document.createElement("article");
			row.dataset.messageId = "test-history-decoy";
			row.className = "user-turn";
			row.style.cssText = "position:absolute;top:60px;width:120px;height:24px;overflow:hidden";
			if (style) {
				const child = document.createElement("div");
				child.className = "user-turn-text";
				child.textContent = "Clipped or hidden";
				child.style.cssText = style;
				row.append(child);
			}
			root.append(row);
		}
		const answer = document.createElement("div");
		answer.dataset.finalAnswer = "";
		answer.style.cssText = "position:absolute;top:140px;width:100px;height:20px;visibility:hidden";
		answer.textContent = "Ready";
		root.append(answer);
		const covered = document.createElement("article");
		covered.dataset.messageId = "test-history-covered";
		covered.className = "user-turn";
		covered.style.cssText = "position:absolute;top:30px;left:0;width:120px;height:24px";
		const coveredBody = document.createElement("div");
		coveredBody.className = "user-turn-text";
		coveredBody.textContent = "Covered";
		covered.append(coveredBody);
		const cover = document.createElement("div");
		cover.style.cssText = "position:absolute;top:25px;left:0;width:140px;height:34px;background:black;z-index:1";
		root.append(covered, cover);
		document.body.append(root);
	});
	const root = window.locator("#probe-viewport");
	await root.evaluate(installBoundaryProbe, { key: "Home", verbose: false });
	const sample = () => window.evaluate(() => (globalThis as typeof globalThis & { boundaryTrace?: { frames: BoundaryFrame[] } }).boundaryTrace?.frames.at(-1));
	await expect.poll(sample).toMatchObject({ visibleIds: [], answerVisible: false });
	await root.locator("[data-final-answer]").evaluate((node) => {
		node.style.visibility = "visible";
	});
	await expect.poll(sample).toMatchObject({ visibleIds: [], answerVisible: true });
	await root
		.locator("article")
		.first()
		.evaluate((node) => {
			node.style.visibility = "visible";
			node.style.top = "100px";
			node.dataset.messageId = "test-history-ready";
		});
	await expect.poll(sample).toMatchObject({ visibleIds: ["ready"] });
});
test("Home boundary sampling tracks the original shared row after prepend", async ({ window }) => {
	const root = window.locator("body");
	await root.evaluate((body) => {
		const panel = document.createElement("section");
		panel.id = "home-probe";
		panel.style.cssText = "position:fixed;inset:0 auto auto 0;width:200px;height:200px;overflow:auto;z-index:999999";
		const rows = document.createElement("div");
		rows.dataset.flatTimelineRows = "";
		rows.style.cssText = "position:relative;height:400px;top:12px";
		panel.append(rows);
		body.append(panel);
	});
	const panel = window.locator("#home-probe");
	await panel.evaluate(installBoundaryProbe, { key: "Home", originId: "origin", verbose: false });
	const sample = () => window.evaluate(() => (globalThis as typeof globalThis & { boundaryTrace?: { frames: BoundaryFrame[] } }).boundaryTrace?.frames.at(-1));
	await expect.poll(sample).toMatchObject({ originY: 12 });
	await panel.evaluate((el) => {
		const rows = el.querySelector("[data-flat-timeline-rows]")!;
		const row = document.createElement("div");
		row.dataset.timelineRowId = "opaque-row-key";
		row.style.cssText = "position:absolute;top:60px;height:28px";
		const article = document.createElement("article");
		article.className = "user-turn";
		article.dataset.messageId = "test-history-origin";
		row.append(article);
		rows.append(row);
		el.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
	});
	await expect.poll(sample).toMatchObject({ originY: 72 });
	await panel.locator("[data-timeline-row-id]").evaluate((row) => row.remove());
	await expect.poll(async () => (await sample())?.originY).toBeUndefined();
});

const file = process.env.PIDECK_FULL_SCROLL_FILE;
if (file) {
	const project = makeSeedProject("drag-real");
	const entries = readFileSync(file, "utf8")
		.trim()
		.split(/\r?\n/)
		.map((line) => JSON.parse(line));
	const title = entries.filter((e) => e.type === "session_info").at(-1).name;
	const ids: string[] = entries.filter((e) => e.message?.role === "user").map((e) => e.id);
	entries[0].name = title;
	entries[0].cwd = project.path;
	test.use({ seedProjects: [project], seedSessionFiles: [{ projectPath: project.path, entries }], seedSettings: { sessionTabOpenMode: "permanent", standbyRuntimeEnabled: false } });
	test("full session: both endpoints and frame intervals", async ({ app, window }, info) => {
		test.setTimeout(1200000);
		const errors: string[] = [];
		window.on("pageerror", (e) => errors.push(e.message));
		await expect(window.locator("#boot-overlay")).toHaveCount(0, { timeout: 20_000 });
		await app.evaluate(({ BrowserWindow }) => {
			const win = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes("selection-tool"));
			if (win?.isMaximized()) win.unmaximize();
			win?.setBounds({ width: 1850, height: 1180 });
		});
		await window.getByRole("tab", { name: "项目", exact: true }).click();
		const expand = window.getByRole("button", { name: "展开全部项目", exact: true });
		if (await expand.isVisible()) await expand.click();
		await window
			.getByRole("button", { name: new RegExp(title) })
			.first()
			.click();
		const bar = window.locator(".turn-scrollbar");
		await expect(bar).toBeVisible({ timeout: 30000 });
		const timeline = window.locator(".message-timeline");
		await expect(bar).toHaveAttribute("data-count", String(ids.length));
		await expect(timeline.locator("[data-message-id]").first()).toBeAttached({ timeout: 30000 });
		// Opt-in diagnostic: fixture supplies the expected visible id, not the sample under judgment.
		const probeId = process.env.PIDECK_BOUNDARY_EXPECTED_ID;
		if (probeId) {
			expect(ids).toContain(probeId);
			await bar.focus();
			const cursor = process.env.PIDECK_BOUNDARY_CURSOR;
			const newer = process.env.PIDECK_BOUNDARY_DIRECTION === "newer";
			const key = cursor ? (newer ? "End" : "Home") : "PageUp";
			if (cursor) {
				// Position before arming. Preparatory inputs must not leak into the measurement.
				if (newer) {
					await expect
						.poll(
							async () => {
								await window.keyboard.press("Home");
								return timeline.evaluate((el, id) => el.scrollTop < 2 && !!el.querySelector('[data-message-id$="-history-' + CSS.escape(id) + '"]'), ids[0]);
							},
							{ timeout: 140000, intervals: [60] },
						)
						.toBe(true);
					await window.keyboard.press("ArrowDown");
				} else await window.keyboard.press("ArrowUp");
				await expect
					.poll(
						async () =>
							timeline.evaluate((el, forward) => {
								const distance = Math.round(el.clientHeight * 1.25);
								const target = forward ? el.scrollHeight - el.clientHeight - distance : distance;
								if (Math.abs(el.scrollTop - target) > 2) {
									el.scrollTop = target;
									return false;
								}
								return true;
							}, newer),
						{ intervals: [220], timeout: 10000 },
					)
					.toBe(true);
				await window.waitForTimeout(650);
			}
			const homeHeight = key === "Home" ? await timeline.evaluate((el) => el.clientHeight) : undefined;
			await timeline.evaluate(installBoundaryProbe, { key, expectedId: probeId, originId: key === "Home" ? cursor : undefined, verbose: process.env.PIDECK_BOUNDARY_PINS === "1" });
			const readProbe = () => window.evaluate(() => (globalThis as typeof globalThis & { boundaryTrace?: { inputAt: number; frames: BoundaryFrame[]; closed: boolean; truncated: boolean } }).boundaryTrace!);
			await expect.poll(async () => (await readProbe()).frames.length).toBeGreaterThan(0);
			await window.keyboard.press(key);
			await expect.poll(async () => (await readProbe()).closed, { timeout: 2000 }).toBe(true);
			const trace = await readProbe();
			expect(trace.inputAt).toBeGreaterThanOrEqual(0);
			expect(trace.truncated).toBe(false);
			const result = assessBoundary({ ...trace, homeHeight, expectedId: probeId, orderedIds: ids, direction: newer ? 1 : -1, terminal: false, advanceBudget: 250, frameBudget: 50, landingWindowMs: 450, anchorTolerance: 2 });
			const pageTrace = await window.evaluate(() => (globalThis as typeof globalThis & { pageTrace: HistoryPageTracePoint[] }).pageTrace);
			await info.attach("single-page-up", { body: JSON.stringify({ trace, pageTrace, result }), contentType: "application/json" });
			console.log("PROBE_TIMING", JSON.stringify({ inputAt: trace.inputAt, pins: await window.evaluate(() => (globalThis as typeof globalThis & { pins: unknown[] }).pins), frames: trace.frames.map((frame) => [frame.observedAt, frame.visibleIds, frame.answerVisible, frame.at, frame.anchorY, frame.originY]) }));
			console.log(
				"SINGLE_ACTION",
				key,
				JSON.stringify({ before: trace.frames.findLast((frame) => (frame.observedAt ?? frame.at) <= trace.inputAt), tail: trace.frames.at(-1), pageTrace: pageTrace.map(({ commit, ...point }) => ({ ...point, added: commit?.addedEntryKeys.filter((k) => ids.includes(k.slice(2))) })), result }),
			);
			if (cursor) {
				const request = pageTrace.find((point) => point.phase === "requested" && point.cursor === cursor && point.direction === (newer ? "newer" : "older"));
				expect(request).toBeDefined();
				const chain = pageTrace.filter((point) => point.traceId === request!.traceId);
				expect(chain.map((point) => point.phase)).toEqual(["requested", "returned", "applied"]);
				expect(chain[0].at).toBeGreaterThanOrEqual(trace.inputAt);
				expect(chain[2].commit?.source).toBe("disk");
				expect(chain[2].commit?.addedEntryKeys).toContain("e:" + probeId);
				expect(result.advanceMs).not.toBeNull();
				expect(trace.inputAt + result.advanceMs!).toBeGreaterThanOrEqual(chain[2].at);
				expect(trace.frames.at(-1)?.visibleIds).toContain(probeId);
			}
			expect(result.anchorUnverified).toBe(false);
			expect(result.anchorMoved).toBe(false);
			expect(result.observed && !result.stalled && !result.outOfOrder && !result.longFrame).toBe(true);
			return;
		}
		// Read geometry only at the ends. Scanning every row in each frame changes the profile.
		const box = (await bar.boundingBox())!;
		const x = box.x + box.width / 2,
			y = box.y + box.height / 2;
		const thumb = Math.min(112, Math.max(44, box.height * 0.13));
		const modes = (process.env.PIDECK_SCROLL_MODES ?? "drag,middle,wheel,rail,page,home,arrow").split(",");
		const tracePaging = process.env.PIDECK_BOUNDARY_TRACE_SMOKE === "1";
		if (tracePaging) {
			await window.evaluate(() => {
				const points: HistoryPageTracePoint[] = [];
				Object.assign(window, {
					pagingSmoke: points,
					__pideckHistoryPageTrace: (point: HistoryPageTracePoint) => {
						if (points.length < 1000) points.push(point);
					},
				});
			});
		}
		await window.evaluate(() => {
			const samples: number[] = [];
			const visiblePending: number[] = [];
			const pending = new Set<Element>();
			const root = document.querySelector(".message-timeline")!;
			const observer = new IntersectionObserver(
				(entries) => {
					for (const entry of entries) {
						if (entry.isIntersecting) pending.add(entry.target);
						else pending.delete(entry.target);
					}
				},
				{ root },
			);
			const watch = (node: Node) => {
				if (!(node instanceof Element)) return;
				if (node.matches("[data-answer-pending]")) observer.observe(node);
				for (const section of node.querySelectorAll("[data-answer-pending]")) observer.observe(section);
			};
			watch(root);
			new MutationObserver((changes) => {
				for (const change of changes) {
					if (change.type === "attributes") {
						const target = change.target as Element;
						if (target.hasAttribute("data-answer-pending")) observer.observe(target);
						else {
							observer.unobserve(target);
							pending.delete(target);
						}
					} else for (const node of change.addedNodes) watch(node);
				}
			}).observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-answer-pending"] });
			Object.assign(window, { scrollSamples: samples, visiblePending });
			function sample(t: number) {
				samples.push(t);
				if (Array.from(pending).some((node) => node.isConnected && node.hasAttribute("data-answer-pending"))) visiblePending.push(t);
				requestAnimationFrame(sample);
			}
			requestAnimationFrame(sample);
		});
		const endpoint = (dir: number) =>
			timeline.evaluate(
				(el, { dir, id }) => {
					const gap = dir < 0 ? el.scrollTop : el.scrollHeight - el.clientHeight - el.scrollTop;
					if (gap > 2) return false;
					return !!el.querySelector('article.user-turn[data-message-id$="-history-' + CSS.escape(id) + '"]');
				},
				{ dir, id: dir < 0 ? ids[0] : ids.at(-1)! },
			);
		await expect.poll(() => endpoint(1), { timeout: 30000 }).toBe(true);
		for (const mode of modes)
			for (const dir of [-1, 1]) {
				await window.evaluate(() => ((window as unknown as { scrollSamples: number[] }).scrollSamples.length = 0));
				const dragging = mode === "drag" || mode === "middle";
				const button = mode === "drag" ? "left" : "middle";
				if (mode === "drag") {
					await window.mouse.move(x, box.y + thumb / 2 + ((box.height - thumb) * Number(await bar.inputValue())) / 10000);
					await window.mouse.down();
					await window.mouse.move(x, box.y + (dir < 0 ? 1 : box.height - 1), { steps: 40 });
				} else if (mode === "middle") {
					await window.mouse.move(x - 130, y);
					await window.mouse.down({ button });
					await window.mouse.move(x - 130, y + dir * 260, { steps: 6 });
					await expect(bar).toHaveAttribute("data-moving", "middle");
				} else if (mode === "wheel" || mode === "rail") await window.mouse.move(mode === "rail" ? x : x - 130, y);
				else await bar.focus();
				try {
					await expect
						.poll(
							async () => {
								if (mode === "wheel" || mode === "rail") await window.mouse.wheel(0, dir * 520);
								else if (!dragging) {
									const key = mode === "page" ? (dir > 0 ? "PageDown" : "PageUp") : mode === "home" ? (dir > 0 ? "End" : "Home") : dir > 0 ? "ArrowDown" : "ArrowUp";
									for (let i = 0; i < (mode === "arrow" ? 8 : 1); i++) await window.keyboard.press(key);
								}
								return endpoint(dir);
							},
							{ timeout: 240000, intervals: [dragging ? 180 : mode === "arrow" ? 10 : 45] },
						)
						.toBe(true);
				} finally {
					if (dragging) await window.mouse.up({ button });
				}
				await window.waitForTimeout(350);
				expect(await endpoint(dir)).toBe(true);
				const samples = await window.evaluate(() => (window as unknown as { scrollSamples: number[] }).scrollSamples);
				const gaps = samples
					.slice(1)
					.map((v, i) => v - samples[i])
					.sort((a, b) => a - b);
				console.log("FRAMES", mode, dir, JSON.stringify({ n: gaps.length, p95: Math.round(gaps[Math.floor(gaps.length * 0.95)]), slow: gaps.filter((x) => x > 50).length, max: Math.round(gaps.at(-1) ?? 0) }));
				const pendingFrames = await window.evaluate(() => (window as unknown as { visiblePending: number[] }).visiblePending.splice(0));
				expect.soft(pendingFrames.length, mode + ":" + dir + " unformatted frames").toBe(0);
				expect(gaps.length).toBeGreaterThan(0);
			}
		if (tracePaging) {
			const points = await window.evaluate(() => (globalThis as typeof globalThis & { pagingSmoke: HistoryPageTracePoint[] }).pagingSmoke);
			for (const direction of ["older", "newer"] as const) {
				const applied = points.filter((point) => point.direction === direction && point.phase === "applied");
				for (const commit of applied) {
					const sequence = points.filter((point) => point.traceId === commit.traceId);
					expect(sequence.map((point) => point.phase)).toEqual(["requested", "returned", "applied"]);
					expect(commit.commit?.nextRevision).toBe(commit.revision + 1);
					expect(commit.commit?.source).toBe("disk");
					expect(sequence.every((point, index) => point.direction === direction && point.cursor === commit.cursor && point.ownerKey === commit.ownerKey && point.revision === commit.revision && (index === 0 || point.at >= sequence[index - 1].at))).toBe(true);
				}
				console.log("PAGING_SMOKE", direction, JSON.stringify({ count: applied.length, first: applied[0], withNewEntries: applied.filter((point) => (point.commit?.addedEntryKeys.length ?? 0) > 0).length }));
				expect(applied.length).toBeGreaterThan(0);
			}
		}
		expect(errors).toEqual([]);
	});
}
