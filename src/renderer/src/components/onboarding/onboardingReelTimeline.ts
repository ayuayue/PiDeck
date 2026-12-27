import type { ReelRefs } from "./onboardingReelRefs";

export const ONBOARDING_REEL_SCENE_LEN = 5.5;
export const ONBOARDING_REEL_DURATION = 22;

export type ReelTimelineLabels = {
	pi: string;
	dsh: string;
	acp: string;
	modelPi: string;
	modelDsh: string;
	modelAcp: string;
	toast2: string;
	toast3: string;
	toast4: string;
	typed3: string;
	typed4: string;
	composerPlaceholder: string;
};

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const seg = (v: number, a: number, b: number) => clamp01((v - a) / Math.max(0.0001, b - a));
const easeOut = (x: number) => 1 - Math.pow(1 - clamp01(x), 3);
const easeInOut = (x: number) => {
	const p = clamp01(x);
	return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
};
const pulseAt = (lt: number, at: number) => {
	if (lt < at || lt > at + 0.55) return 0;
	return Math.sin(seg(lt, at, at + 0.55) * Math.PI);
};
const setOpacity = (el: HTMLElement | null, v: number) => {
	if (el) el.style.opacity = String(clamp01(v));
};

type CursorKey = [number, number, number];
function cursorAt(lt: number, keys: readonly CursorKey[], w: number, h: number): [number, number] {
	if (lt <= keys[0][0]) return [keys[0][1] * w, keys[0][2] * h];
	for (let i = 1; i < keys.length; i += 1) {
		const prev = keys[i - 1];
		const next = keys[i];
		if (lt <= next[0]) {
			const p = easeInOut(seg(lt, prev[0], next[0]));
			return [(prev[1] + (next[1] - prev[1]) * p) * w, (prev[2] + (next[2] - prev[2]) * p) * h];
		}
	}
	const last = keys[keys.length - 1];
	return [last[1] * w, last[2] * h];
}

function setCursor(r: ReelRefs, lt: number, start: number, end: number, cx: number, cy: number, clicks: number[]) {
	const cursor = r.cursor.current;
	if (!cursor) return;
	cursor.style.opacity = lt >= start && lt <= end ? "1" : "0";
	cursor.style.transform = `translate3d(${cx}px, ${cy}px, 0)`;
	const ring = r.cursorRing.current;
	if (ring) {
		const click = Math.max(...clicks.map((at) => pulseAt(lt, at)), 0);
		ring.style.opacity = String(click);
		ring.style.transform = `scale(${1 + click * 0.9})`;
	}
}

function setToast(r: ReelRefs, lt: number, start: number, end: number, text: string, topLeft = false, bottomRight = false) {
	const toast = r.toast.current;
	if (!toast) return;
	if (!text) {
		toast.style.opacity = "0";
		return;
	}
	const p = Math.min(seg(lt, start, start + 0.25), 1 - seg(lt, end - 0.2, end));
	toast.style.opacity = String(clamp01(p));
	toast.style.transform = `translateY(${(1 - easeOut(seg(lt, start, start + 0.25))) * 6}px)`;
	if (r.toastText.current) r.toastText.current.textContent = text;
	toast.style.top = topLeft ? "12px" : "auto";
	toast.style.left = topLeft ? "16px" : "auto";
	toast.style.bottom = bottomRight ? "18px" : "auto";
	toast.style.right = bottomRight ? "18px" : "auto";
}

export type ReelRenderState = {
	lastBackend: "pi" | "dsh" | "acp";
};

/** 直接驱动 DOM 样式渲染指定时间点的帧（不经过 React 重渲染）。 */
export function renderReelFrame(r: ReelRefs, state: ReelRenderState, time: number, w: number, h: number, labels: ReelTimelineLabels): void {
	const show = (el: HTMLElement | null, start: number, end: number) => {
		if (!el) return;
		const o = Math.min(seg(time, start, start + 0.28), 1 - seg(time, end - 0.22, end));
		el.style.opacity = String(clamp01(o));
	};
	show(r.s1.current, 0, 5.5);
	show(r.s2.current, 5.5, 11);
	show(r.s3.current, 11, 16.5);
	show(r.s4.current, 16.5, 22);

	// ── Scene 1 (0–5.5) ──
	{
		const lt = time;
		const menuIn = easeOut(seg(lt, 0.55, 0.95));
		const menuOut = 1 - seg(lt, 4.75, 5.1);
		if (r.bkMenu.current) {
			r.bkMenu.current.style.opacity = String(clamp01(menuIn * menuOut));
			r.bkMenu.current.style.transform = `translateY(${(1 - menuIn) * -8}px) scale(${0.96 + menuIn * 0.04})`;
		}
		const ecoIn = easeOut(seg(lt, 2.35, 2.85));
		const ecoOut = 1 - seg(lt, 4.85, 5.2);
		if (r.s1Eco.current) {
			r.s1Eco.current.style.opacity = String(clamp01(ecoIn * ecoOut));
			r.s1Eco.current.style.transform = `translateY(${(1 - ecoIn) * 8}px)`;
			const chips = r.s1Eco.current.querySelectorAll<HTMLElement>("[data-eco-chip]");
			chips.forEach((chip, index) => {
				const p = easeOut(seg(lt, 2.55 + index * 0.09, 2.95 + index * 0.09));
				chip.style.opacity = String(clamp01(p));
				chip.style.transform = `translateY(${(1 - p) * 5}px)`;
			});
		}
		const dshHover = lt >= 1.55 && lt < 2.35;
		const acpHover = lt >= 2.75 && lt < 3.55;
		if (r.bkiDsh.current) r.bkiDsh.current.style.backgroundColor = dshHover ? "var(--color-bg-muted)" : "transparent";
		if (r.bkiAcp.current) r.bkiAcp.current.style.backgroundColor = acpHover ? "var(--color-bg-muted)" : "transparent";
		if (r.bkiPi.current) r.bkiPi.current.style.backgroundColor = lt < 1.55 || lt >= 4.35 ? "var(--color-bg-muted)" : "transparent";
		const nextBackend: "pi" | "dsh" | "acp" = lt >= 2.35 && lt < 3.55 ? "dsh" : lt >= 3.55 && lt < 4.35 ? "acp" : "pi";
		if (state.lastBackend !== nextBackend) {
			state.lastBackend = nextBackend;
			if (r.s1Bki.current) r.s1Bki.current.textContent = nextBackend === "pi" ? "π" : nextBackend === "dsh" ? "D" : "⌘";
			if (r.s1Bkl.current) r.s1Bkl.current.textContent = nextBackend === "pi" ? labels.pi : nextBackend === "dsh" ? labels.dsh : labels.acp;
			if (r.s1Model.current) r.s1Model.current.textContent = nextBackend === "pi" ? labels.modelPi : nextBackend === "dsh" ? labels.modelDsh : labels.modelAcp;
		}
		const [cx, cy] = cursorAt(
			lt,
			[
				[0.9, 0.62, 0.44],
				[1.55, 0.36, 0.47],
				[2.05, 0.36, 0.47],
				[2.75, 0.36, 0.55],
				[3.15, 0.36, 0.55],
				[3.9, 0.74, 0.52],
				[4.4, 0.62, 0.62],
				[5.2, 0.62, 0.62],
			],
			w,
			h,
		);
		setCursor(r, lt, 0.8, 5.35, cx, cy, [2.02, 3.12, 4.0]);
		setToast(r, lt, 0, 0, "");
	}

	// ── Scene 2 (5.5–11) ──
	{
		const lt = time - 5.5;
		const dragIn = easeOut(seg(lt, 0.45, 0.85));
		const split = easeInOut(seg(lt, 1.55, 2.45));
		const dropFade = 1 - seg(lt, 2.5, 2.8);
		if (r.paneL.current) r.paneL.current.style.width = `${100 - split * 50}%`;
		if (r.sash.current) r.sash.current.style.opacity = String(split > 0.02 ? 1 : 0);
		if (r.paneR.current) {
			r.paneR.current.style.opacity = String(split);
			r.paneR.current.style.transform = `translateX(${(1 - split) * 16}px)`;
		}
		if (r.dropZone.current) r.dropZone.current.style.opacity = String(clamp01(seg(lt, 1.45, 1.75) * dropFade));
		const ghostVisible = dragIn * (1 - seg(lt, 2.45, 2.75));
		if (r.dragGhost.current) {
			const x = (0.16 + split * 0.42) * w;
			const y = 14 + split * (h * 0.34);
			r.dragGhost.current.style.opacity = String(clamp01(ghostVisible));
			r.dragGhost.current.style.transform = `translate3d(${x}px, ${y}px, 0) rotate(${-2 + split * 3}deg) scale(${1 + dragIn * 0.02})`;
		}
		if (r.tab2.current) {
			const lift = easeOut(seg(lt, 0.35, 0.75)) * (1 - seg(lt, 2.45, 2.8));
			r.tab2.current.style.opacity = String(0.72 - lift * 0.5);
			r.tab2.current.style.backgroundColor = lift > 0.05 ? "var(--color-bg-muted)" : "transparent";
		}
		const spin = lt * 300;
		if (r.sp1.current) r.sp1.current.style.transform = `rotate(${spin}deg)`;
		if (r.sp2.current) r.sp2.current.style.transform = `rotate(${spin}deg)`;
		if (r.s2Shim.current) r.s2Shim.current.style.opacity = String(0.55 + 0.45 * Math.abs(Math.sin(lt * 4)));
		setOpacity(r.s2L2.current, easeOut(seg(lt, 2.9, 3.2)));
		setOpacity(r.s2Lr.current, easeOut(seg(lt, 3.35, 3.7)));
		if (r.s2Lr.current) r.s2Lr.current.style.transform = `translateY(${(1 - easeOut(seg(lt, 3.35, 3.7))) * 4}px)`;
		setOpacity(r.s2R2.current, easeOut(seg(lt, 3.05, 3.35)));
		const rc = easeOut(seg(lt, 3.6, 3.95));
		setOpacity(r.s2Rc.current, rc);
		if (r.s2Rc.current) r.s2Rc.current.style.transform = `translateY(${(1 - rc) * 4}px)`;
		const [cx, cy] = cursorAt(
			lt,
			[
				[0.1, 0.24, 0.06],
				[0.55, 0.24, 0.06],
				[1.5, 0.55, 0.3],
				[2.35, 0.72, 0.42],
				[2.9, 0.72, 0.42],
			],
			w,
			h,
		);
		setCursor(r, lt, 0.05, 2.85, cx, cy, [2.32]);
		setToast(r, lt, 3.95, 5.35, labels.toast2);
	}

	// ── Scene 3 (11–16.5) ──
	{
		const lt = time - 11;
		const stripIn = easeOut(seg(lt, 0.35, 0.8));
		if (r.sedStrip.current) {
			r.sedStrip.current.style.opacity = String(clamp01(stripIn * (1 - seg(lt, 2.95, 3.2))));
			r.sedStrip.current.style.transform = `translateY(${(1 - stripIn) * 8}px)`;
		}
		const mask = clamp01(seg(lt, 1.45, 1.85) * (1 - seg(lt, 2.75, 3.1)));
		if (r.sedMask.current) r.sedMask.current.style.opacity = String(mask);
		if (r.sedDlg.current) {
			r.sedDlg.current.style.opacity = String(clamp01(seg(lt, 1.55, 1.95) * (1 - seg(lt, 2.7, 2.98))));
			const dlgIn = easeOut(seg(lt, 1.55, 1.98));
			r.sedDlg.current.style.transform = `translateY(${(1 - dlgIn) * 10}px) scale(${0.97 + dlgIn * 0.03})`;
		}
		if (r.sedSave.current) r.sedSave.current.style.filter = pulseAt(lt, 2.42) > 0.2 ? "brightness(1.12)" : "none";
		const slashIn = easeOut(seg(lt, 3.25, 3.6));
		if (r.slashPop.current) {
			r.slashPop.current.style.opacity = String(clamp01(slashIn * (1 - seg(lt, 4.45, 4.75))));
			r.slashPop.current.style.transform = `translateY(${(1 - slashIn) * 6}px)`;
		}
		const typedCount = Math.floor(seg(lt, 3.02, 3.42) * labels.typed3.length);
		if (r.s3Input.current) r.s3Input.current.textContent = typedCount > 0 ? labels.typed3.slice(0, typedCount) : labels.composerPlaceholder;
		const [cx, cy] = cursorAt(
			lt,
			[
				[0.9, 0.72, 0.8],
				[1.45, 0.9, 0.66],
				[2.1, 0.9, 0.66],
				[2.42, 0.83, 0.79],
				[3.0, 0.83, 0.79],
				[3.9, 0.25, 0.5],
				[4.25, 0.25, 0.5],
				[4.7, 0.3, 0.6],
			],
			w,
			h,
		);
		setCursor(r, lt, 0.85, 4.9, cx, cy, [1.5, 2.42, 4.25]);
		setToast(r, lt, 4.55, 5.35, labels.toast3, true);
	}

	// ── Scene 4 (16.5–22) ──
	{
		const lt = time - 16.5;
		const u1 = easeOut(seg(lt, 0.3, 0.7));
		setOpacity(r.s4U1.current, u1);
		if (r.s4U1.current) r.s4U1.current.style.transform = `translateY(${(1 - u1) * 5}px)`;
		setOpacity(r.s4Pg.current, easeOut(seg(lt, 1.0, 1.4)));
		setOpacity(r.s4A1.current, easeOut(seg(lt, 1.45, 1.8)));
		setOpacity(r.annoOutline.current, easeOut(seg(lt, 1.75, 2.1)));
		const pin = easeOut(seg(lt, 1.95, 2.3));
		setOpacity(r.annoPin.current, pin);
		if (r.annoPin.current) r.annoPin.current.style.transform = `scale(${0.6 + pin * 0.4 + pulseAt(lt, 2.95) * 0.12})`;
		const cap = easeOut(seg(lt, 2.25, 2.6));
		setOpacity(r.annoCap.current, cap);
		if (r.annoCap.current) r.annoCap.current.style.transform = `translateY(${(1 - cap) * 5}px)`;
		const chip = easeOut(seg(lt, 3.2, 3.55));
		setOpacity(r.s4Chip.current, chip);
		if (r.s4Chip.current) r.s4Chip.current.style.transform = `translateY(${(1 - chip) * 3}px)`;
		const typedCount = Math.floor(seg(lt, 3.55, 4.35) * labels.typed4.length);
		if (r.s4Typed.current) r.s4Typed.current.textContent = labels.typed4.slice(0, typedCount);
		setOpacity(r.s4Ph.current, typedCount > 0 ? 0 : 1);
		const [cx, cy] = cursorAt(
			lt,
			[
				[0.8, 0.55, 0.3],
				[1.9, 0.72, 0.6],
				[2.5, 0.72, 0.6],
				[2.95, 0.76, 0.67],
				[3.3, 0.76, 0.67],
				[3.9, 0.3, 0.86],
				[5.2, 0.3, 0.86],
			],
			w,
			h,
		);
		setCursor(r, lt, 0.7, 5.35, cx, cy, [2.95]);
		setToast(r, lt, 4.45, 5.4, labels.toast4, false, true);
	}
}
