import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { t, type TranslationKey } from "../../i18n";
import { createReelRefs, OnboardingReelScenes } from "./OnboardingReelScenes";
import { ONBOARDING_REEL_DURATION, ONBOARDING_REEL_SCENE_LEN, renderReelFrame, type ReelRenderState, type ReelTimelineLabels } from "./onboardingReelTimeline";

export { ONBOARDING_REEL_DURATION } from "./onboardingReelTimeline";

type DemoMeta = { start: number; end: number; still: number; kickerKey: TranslationKey; titleKey: TranslationKey; subKey: TranslationKey };
export const ONBOARDING_REEL_DEMOS: readonly DemoMeta[] = [
	{ start: 0, end: 5.5, still: 3.9, kickerKey: "onboarding.reel.demo1.kicker", titleKey: "onboarding.reel.demo1.title", subKey: "onboarding.reel.demo1.sub" },
	{ start: 5.5, end: 11, still: 9.2, kickerKey: "onboarding.reel.demo2.kicker", titleKey: "onboarding.reel.demo2.title", subKey: "onboarding.reel.demo2.sub" },
	{ start: 11, end: 16.5, still: 13.6, kickerKey: "onboarding.reel.demo3.kicker", titleKey: "onboarding.reel.demo3.title", subKey: "onboarding.reel.demo3.sub" },
	{ start: 16.5, end: 22, still: 18.9, kickerKey: "onboarding.reel.demo4.kicker", titleKey: "onboarding.reel.demo4.title", subKey: "onboarding.reel.demo4.sub" },
];

export interface OnboardingShowcaseReelProps {
	chapter: number;
	reduceMotion: boolean;
	onChapterChange: (chapter: number) => void;
}

/**
 * 启动引导右侧 22s 真实界面特色片（4 × 5.5s，原生 1:1 像素，无 iframe / 无缩放）。
 * rAF 直接驱动 DOM 样式，不触发 React 60fps 重渲染；减弱动效时停在当前段定格帧。
 */
export function OnboardingShowcaseReel({ chapter, reduceMotion, onChapterChange }: OnboardingShowcaseReelProps) {
	const frameRef = useRef<HTMLDivElement | null>(null);
	const refs = useMemo(() => createReelRefs(), []);
	const renderStateRef = useRef<ReelRenderState>({ lastBackend: "pi" });
	const timeRef = useRef(0);
	const rafRef = useRef<number | null>(null);
	const lastTickRef = useRef(0);
	const activeChapterRef = useRef(chapter);
	const onChapterChangeRef = useRef(onChapterChange);
	onChapterChangeRef.current = onChapterChange;
	const [activeChapter, setActiveChapter] = useState(chapter);
	const fillRefs = useRef<Array<HTMLDivElement | null>>([]);
	const timecodeRef = useRef<HTMLSpanElement | null>(null);
	const labels = useMemo<ReelTimelineLabels>(
		() => ({
			pi: t("onboarding.reel.backend.pi"),
			dsh: t("onboarding.reel.backend.dsh"),
			acp: t("onboarding.reel.backend.acp"),
			modelPi: t("onboarding.reel.model.pi"),
			modelDsh: t("onboarding.reel.model.dsh"),
			modelAcp: t("onboarding.reel.model.acp"),
			toast2: t("onboarding.reel.toast.parallel"),
			toast3: t("onboarding.reel.toast.skill"),
			toast4: t("onboarding.reel.toast.browser"),
			typed3: "/skill:release-preflight",
			typed4: t("onboarding.reel.browser.typed"),
			composerPlaceholder: t("onboarding.reel.composerPlaceholder"),
		}),
		[],
	);

	const draw = useCallback(
		(time: number) => {
			const frame = frameRef.current;
			if (!frame) return;
			renderReelFrame(refs, renderStateRef.current, time, frame.clientWidth, frame.clientHeight, labels);
			for (let i = 0; i < ONBOARDING_REEL_DEMOS.length; i += 1) {
				const demo = ONBOARDING_REEL_DEMOS[i];
				const fill = fillRefs.current[i];
				if (fill) fill.style.width = `${Math.max(0, Math.min(1, (time - demo.start) / (demo.end - demo.start))) * 100}%`;
			}
			if (timecodeRef.current) timecodeRef.current.textContent = `00:${String(Math.floor(time)).padStart(2, "0")} / 00:22`;
		},
		[labels, refs],
	);

	const seek = useCallback(
		(next: number) => {
			const clamped = Math.max(0, Math.min(ONBOARDING_REEL_DURATION - 0.001, next));
			timeRef.current = clamped;
			draw(clamped);
			const nextChapter = Math.min(ONBOARDING_REEL_DEMOS.length - 1, Math.floor(clamped / ONBOARDING_REEL_SCENE_LEN));
			if (activeChapterRef.current !== nextChapter) {
				activeChapterRef.current = nextChapter;
				setActiveChapter(nextChapter);
				onChapterChangeRef.current(nextChapter);
			}
		},
		[draw],
	);

	const jumpToChapter = useCallback(
		(index: number) => {
			const demo = ONBOARDING_REEL_DEMOS[index] ?? ONBOARDING_REEL_DEMOS[0];
			activeChapterRef.current = index;
			setActiveChapter(index);
			seek((reduceMotion ? demo.still : demo.start) + 0.01);
		},
		[reduceMotion, seek],
	);

	// 外部切换章节：跳到该段起点（减弱动效则停在定格帧）
	useEffect(() => {
		const demo = ONBOARDING_REEL_DEMOS[chapter] ?? ONBOARDING_REEL_DEMOS[0];
		const target = reduceMotion ? demo.still : demo.start;
		if (activeChapterRef.current !== chapter || Math.abs(timeRef.current - target) > 0.2) {
			activeChapterRef.current = chapter;
			setActiveChapter(chapter);
			timeRef.current = target;
			draw(target);
		}
	}, [chapter, reduceMotion, draw]);

	// rAF 主循环：减弱动效时停帧不跑循环
	useEffect(() => {
		if (reduceMotion) {
			if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
			rafRef.current = null;
			const demo = ONBOARDING_REEL_DEMOS[chapter] ?? ONBOARDING_REEL_DEMOS[0];
			timeRef.current = demo.still;
			draw(demo.still);
			return;
		}
		lastTickRef.current = performance.now();
		const tick = (now: number) => {
			const dt = Math.min(0.05, (now - lastTickRef.current) / 1000);
			lastTickRef.current = now;
			let next = timeRef.current + dt;
			if (next >= ONBOARDING_REEL_DURATION) next = 0;
			timeRef.current = next;
			draw(next);
			const nextChapter = Math.min(ONBOARDING_REEL_DEMOS.length - 1, Math.floor(next / ONBOARDING_REEL_SCENE_LEN));
			if (activeChapterRef.current !== nextChapter) {
				activeChapterRef.current = nextChapter;
				setActiveChapter(nextChapter);
				onChapterChangeRef.current(nextChapter);
			}
			rafRef.current = requestAnimationFrame(tick);
		};
		rafRef.current = requestAnimationFrame(tick);
		return () => {
			if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
			rafRef.current = null;
		};
	}, [reduceMotion, draw, chapter]);

	const activeDemo = ONBOARDING_REEL_DEMOS[activeChapter] ?? ONBOARDING_REEL_DEMOS[0];

	return (
		<div className="flex w-full flex-col gap-3">
			<div ref={frameRef} className="relative aspect-[16/10] w-full overflow-hidden rounded-[14px] border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] shadow-[var(--shadow-card)]">
				<div className="pointer-events-none absolute inset-0 opacity-50" style={{ backgroundImage: "radial-gradient(circle, var(--color-border-subtle) 1px, transparent 1px)", backgroundSize: "16px 16px" }} aria-hidden="true" />
				<OnboardingReelScenes refs={refs} />
			</div>

			<div className="flex items-center gap-2">
				<div className="flex flex-1 items-center gap-1">
					{ONBOARDING_REEL_DEMOS.map((demo, index) => (
						<button key={demo.titleKey} type="button" aria-label={t("onboarding.reel.chapterAria", { index: index + 1 })} onClick={() => jumpToChapter(index)} className="group relative h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--color-border-default)]">
							<div
								ref={(el) => {
									fillRefs.current[index] = el;
								}}
								className="h-full rounded-full bg-[var(--color-accent)]"
								style={{ width: "0%" }}
							/>
						</button>
					))}
				</div>
				<span ref={timecodeRef} className="shrink-0 text-right font-mono text-micro whitespace-nowrap text-[var(--color-text-tertiary)]">
					00:00 / 00:22
				</span>
			</div>

			<div className="flex flex-wrap items-center gap-1.5">
				{ONBOARDING_REEL_DEMOS.map((demo, index) => (
					<button
						key={demo.titleKey}
						type="button"
						onClick={() => jumpToChapter(index)}
						className={
							index === activeChapter
								? "inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-[var(--color-border-default)] bg-[var(--color-bg-page-raised)] px-2.5 text-caption font-medium text-[var(--color-text-primary)]"
								: "inline-flex h-8 items-center gap-1.5 rounded-[6px] border border-transparent px-2.5 text-caption text-[var(--color-text-tertiary)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-text-secondary)]"
						}
					>
						<span className="font-mono text-micro opacity-70">{String(index + 1).padStart(2, "0")}</span>
						<span>{t(demo.titleKey)}</span>
					</button>
				))}
			</div>

			<div className="flex flex-col gap-1 rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] px-3 py-2.5">
				<span className="text-micro font-semibold tracking-wide text-[var(--color-text-tertiary)] uppercase">{t(activeDemo.kickerKey)}</span>
				<span className="text-title font-semibold text-[var(--color-text-primary)]">{t(activeDemo.titleKey)}</span>
				<span className="text-caption leading-relaxed text-[var(--color-text-secondary)]">{t(activeDemo.subKey)}</span>
			</div>
		</div>
	);
}
