import type { Page } from "@playwright/test";
import { expect } from "./mock-pi-fixture";
export async function checkLocalSlider(window: Page) {
	const bar = window.locator(".turn-scrollbar"),
		timeline = window.locator(".message-timeline");
	await expect(bar).toBeVisible();
	await window.waitForTimeout(400);
	const barBox = (await bar.boundingBox())!;
	const x = barBox.x + barBox.width / 2,
		h = barBox.height;
	const thumb = Math.min(112, Math.max(44, h * 0.13));
	const y = async () => barBox.y + thumb / 2 + ((h - thumb) * Number(await bar.inputValue())) / 10000;
	const press = async () => {
		const start = await y();
		await expect
			.poll(
				async () =>
					bar.evaluate(
						(el, { x, start }) => {
							const hit = document.elementFromPoint(x, start);
							return hit === el ? "slider" : [hit?.tagName, hit?.getAttribute("data-state"), hit?.getAttribute("data-slot"), hit?.className, document.querySelector("[role=dialog]")?.textContent?.slice(0, 65)].join(":");
						},
						{ x, start },
					),
				{ timeout: 3500 },
			)
			.toBe("slider");
		await window.mouse.move(x, start);
		await window.mouse.down();
		await expect(bar).toHaveAttribute("data-moving", "drag", { timeout: 1500 });
		return start;
	};
	const measure = () => timeline.evaluate((el) => [el.scrollTop, el.scrollHeight - el.clientHeight - el.scrollTop, el.clientHeight]);
	await window.waitForTimeout(400);
	const before = await measure();
	// 上方行补测高度时 scrollTop 和正文可同向移动。以同一可见行核对实际阅读位移。
	const anchor = await timeline.evaluate((el) => {
		const box = el.getBoundingClientRect();
		return Array.from(el.querySelectorAll<HTMLElement>("[data-timeline-row-id]")).find((row) => {
			const rect = row.getBoundingClientRect();
			return !row.closest("[data-process-group-scroller]") && rect.bottom > box.top && rect.top < box.top + box.height / 2;
		})?.dataset.timelineRowId;
	});
	expect(anchor).toBeTruthy();
	const position = () =>
		timeline.evaluate((el, id) => {
			const row = Array.from(el.querySelectorAll<HTMLElement>("[data-timeline-row-id]")).find((item) => item.dataset.timelineRowId === id);
			if (!row) throw new Error("Reading anchor disappeared during a short drag");
			return el.getBoundingClientRect().top - row.getBoundingClientRect().top;
		}, anchor);
	const initial = await position();
	const start = await press();
	// 同一抓取中反向拖动，停住后不得滑走。
	let previous = initial,
		offset = 0;
	for (const distance of [36, 12, 45, 10]) {
		await window.mouse.move(x, start - distance, { steps: 12 });
		const actual = await position();
		expect((previous - actual) * Math.sign(distance - offset)).toBeGreaterThan(1);
		expect(Math.abs((await y()) - (start - distance))).toBeLessThan(2);
		await window.waitForTimeout(135);
		expect(Math.abs((await position()) - actual)).toBeLessThan(2);
		previous = actual;
		offset = distance;
	}
	const held = await y();
	await window.mouse.up();
	await window.waitForTimeout(250);
	const after = await measure();
	const released = await y();
	const final = await position();
	expect(Math.abs(final - previous)).toBeLessThan(2);
	console.log("short drag", before, after, "thumb", start, held, released);
	expect(start - held).toBeGreaterThan(6);
	expect(Math.abs(released - held)).toBeLessThan(3);
	await window.mouse.move(x - 105, barBox.y + h / 2);
	// 反向滚轮减速时滑块可能先进入 3px 容差区。等每次原生滚动结束再划分采样区间，
	// 否则下个单向样本会把上次滚轮的末帧误记为反向。
	for (const delta of [-110, 110]) {
		await timeline.evaluate((el) => {
			el.dataset.wheelProbe = "pending";
			el.addEventListener("scrollend", () => delete el.dataset.wheelProbe, { once: true });
		});
		await window.mouse.wheel(0, delta);
		await expect(timeline).not.toHaveAttribute("data-wheel-probe", "pending");
		if (delta < 0) await expect.poll(y).toBeLessThan(released - 3);
		else await expect.poll(y).toBeGreaterThan(released - 3);
	}
	expect(initial - final).toBeGreaterThan(1);
	expect(initial - final).toBeLessThan(100);
	async function run(mode: string, dir: number, until: () => Promise<boolean>) {
		const cy = barBox.y + h / 2;
		if (mode === "drag") {
			await press();
			await window.mouse.move(x, barBox.y + (dir > 0 ? h - 1 : 1), { steps: 24 });
		} else {
			await window.mouse.move(x - 105, cy);
			if (mode === "middle") {
				await window.mouse.down({ button: "middle" });
				await window.mouse.move(x - 105, cy + dir * 135, { steps: 6 });
			}
		}
		try {
			await expect
				.poll(
					async () => {
						if (mode === "wheel") await window.mouse.wheel(0, dir * 290);
						return until();
					},
					{ timeout: 60000, intervals: [100] },
				)
				.toBe(true);
		} finally {
			if (mode !== "wheel") await window.mouse.up({ button: mode === "drag" ? "left" : "middle" });
		}
		await window.waitForTimeout(380);
		console.log(mode, dir, await measure(), await bar.inputValue());
		expect(await until()).toBe(true);
	}

	return { measure, run };
}
