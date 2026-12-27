import { Check, ChevronDown, ChevronRight, Folder, Globe, Sparkles, Terminal } from "lucide-react";
import { t } from "../../i18n";
import type { ReelRefs } from "./onboardingReelRefs";

const pill = "inline-flex h-6 items-center gap-1 rounded-[6px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-muted)] px-2 text-micro font-medium text-[var(--color-text-secondary)]";
const card = "rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)]";

/** 右侧实录场景 3（Skill 技能沉淀）与场景 4（内置浏览器元素批注）+ 光标 / Toast / 拖拽浮标。 */
export function OnboardingReelScenesBottom({ refs }: { refs: ReelRefs }) {
	return (
		<>
			{/* ══ SCENE 03: Skill 技能沉淀（提示条 → 预览审批 → /skill 复用） ══ */}
			<div ref={refs.s3} className="absolute inset-0 z-10 flex flex-col gap-2.5 px-4 py-3.5 opacity-0">
				<div className="flex flex-1 flex-col gap-2 overflow-hidden">
					<div className="self-end rounded-[12px_12px_4px_12px] bg-[var(--color-bg-muted)] px-2.5 py-1.5 text-caption text-[var(--color-text-primary)]">{t("onboarding.reel.skill.prompt")}</div>
					<div className="flex flex-col gap-1">
						<div className="flex items-center gap-1.5 text-caption font-medium text-[var(--color-text-secondary)]">
							<ChevronRight className="size-3" aria-hidden="true" />
							<span>{t("onboarding.reel.skill.tools")}</span>
						</div>
					</div>
					<div className="text-caption text-[var(--color-text-primary)]">{t("onboarding.reel.skill.reply")}</div>
					<div className="flex flex-wrap gap-1.5">
						<span className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] px-2 py-0.5 font-mono text-micro text-[var(--color-text-secondary)]">
							fileSizeBaseline.json <span className="text-[var(--color-success)]">+2</span>
						</span>
						<span className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] px-2 py-0.5 font-mono text-micro text-[var(--color-text-secondary)]">
							rendererCopy.zh-TW.ts <span className="text-[var(--color-success)]">+6</span>
						</span>
					</div>
				</div>

				<div ref={refs.sedStrip} className="flex min-h-9 items-center justify-between gap-2 rounded-[10px] border border-[var(--color-border-default)] bg-[var(--color-bg-page-raised)] px-2.5 py-1.5 opacity-0">
					<div className="flex min-w-0 items-center gap-2">
						<Sparkles className="size-3.5 shrink-0 text-[var(--color-text-primary)]" aria-hidden="true" />
						<span className="shrink-0 rounded-[5px] border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] px-1.5 py-0.5 font-mono text-micro text-[var(--color-text-primary)]">release-preflight</span>
						<span className="truncate text-caption text-[var(--color-text-secondary)]">{t("onboarding.reel.skill.strip")}</span>
					</div>
					<span className="inline-flex h-6 shrink-0 items-center rounded-[5px] bg-[var(--color-accent)] px-2 text-micro font-medium text-[var(--color-text-inverse)]">{t("onboarding.reel.skill.preview")}</span>
				</div>

				<div className="relative flex flex-col gap-2 rounded-[16px] border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] px-3.5 pt-3 pb-2.5 shadow-[var(--shadow-composer-lifted)]">
					<div ref={refs.s3Input} className="min-h-5 text-control text-[var(--color-text-primary)]">
						<span className="text-[var(--color-text-faint)]">{t("onboarding.reel.composerPlaceholder")}</span>
					</div>
					<div className="flex items-center justify-between text-caption text-[var(--color-text-tertiary)]">
						<div className="flex items-center gap-2">
							<span className={pill}>
								<span className="font-mono font-bold">π</span> Pi
							</span>
							<span className="text-caption font-medium text-[var(--color-text-secondary)]">claude-sonnet-4 · high</span>
						</div>
						<div className="flex items-center gap-1.5">
							<span className="font-mono text-micro">dev</span>
							<span className="grid size-6 place-items-center rounded-full bg-[var(--color-accent)] text-micro text-[var(--color-text-inverse)]">↑</span>
						</div>
					</div>
				</div>

				<div ref={refs.slashPop} className="absolute bottom-[86px] left-4 z-20 flex w-[330px] flex-col gap-0.5 rounded-[10px] border border-[var(--color-border-default)] bg-[var(--color-bg-popover)] p-1.5 opacity-0 shadow-[var(--shadow-dialog)]">
					<div className="flex h-7 items-center justify-between rounded-[6px] bg-[var(--color-bg-muted)] px-2 text-caption font-semibold text-[var(--color-text-primary)]">
						<span className="font-mono">/skill:release-preflight</span>
						<span className="rounded-xs bg-[var(--color-success-soft)] px-1.5 py-0.5 text-micro text-[var(--color-success)]">{t("onboarding.reel.skill.newBadge")}</span>
					</div>
					<div className="flex h-7 items-center justify-between rounded-[6px] px-2 text-caption text-[var(--color-text-secondary)]">
						<span className="font-mono">/skill:pideck-ui-feature</span>
						<span className="text-micro text-[var(--color-text-tertiary)]">{t("onboarding.reel.skill.projectSkill")}</span>
					</div>
				</div>

				<div ref={refs.sedMask} className="absolute inset-0 z-30 flex items-center justify-center bg-[var(--color-bg-app)]/70 opacity-0 backdrop-blur-[2px]">
					<div ref={refs.sedDlg} className="flex w-[430px] flex-col gap-2.5 rounded-[12px] border border-[var(--color-border-default)] bg-[var(--color-bg-popover)] p-3.5 shadow-[var(--shadow-dialog)]">
						<div className="flex items-center justify-between">
							<div className="flex items-center gap-2 text-control font-semibold text-[var(--color-text-primary)]">
								<Sparkles className="size-3.5" aria-hidden="true" />
								<span>{t("onboarding.reel.skill.dialogTitle")}</span>
								<span className="rounded-[5px] border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] px-1.5 py-0.5 font-mono text-micro font-normal">{t("onboarding.reel.skill.createBadge")}</span>
							</div>
							<span className="text-micro text-[var(--color-text-tertiary)]">{t("onboarding.reel.skill.dialogHint")}</span>
						</div>
						<div className="grid grid-cols-[1.3fr_0.7fr] gap-2">
							<div className="flex flex-col gap-0.5 rounded-[6px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] px-2.5 py-1.5">
								<span className="text-micro text-[var(--color-text-tertiary)]">{t("onboarding.reel.skill.target")}</span>
								<span className="font-mono text-micro font-medium text-[var(--color-text-primary)]">.agents/skills</span>
							</div>
							<div className="flex flex-col gap-0.5 rounded-[6px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] px-2.5 py-1.5">
								<span className="text-micro text-[var(--color-text-tertiary)]">{t("onboarding.reel.skill.name")}</span>
								<span className="font-mono text-micro font-medium text-[var(--color-text-primary)]">release-preflight</span>
							</div>
						</div>
						<div className="flex flex-col gap-0.5 rounded-[7px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-muted)] px-2.5 py-2 font-mono text-micro leading-4 text-[var(--color-text-secondary)]">
							<div className="text-[var(--color-info)]">---</div>
							<div>
								<span className="text-[var(--color-info)]">name:</span> release-preflight
							</div>
							<div>
								<span className="text-[var(--color-info)]">description:</span> {t("onboarding.reel.skill.desc")}
							</div>
							<div className="text-[var(--color-info)]">---</div>
							<div className="mt-1 font-semibold text-[var(--color-text-primary)]">## {t("onboarding.reel.skill.heading")}</div>
							<div>1. {t("onboarding.reel.skill.tip1")}</div>
							<div>2. {t("onboarding.reel.skill.tip2")}</div>
						</div>
						<div className="flex items-center justify-between">
							<span className="text-micro text-[var(--color-text-tertiary)]">{t("onboarding.reel.skill.footer")}</span>
							<span ref={refs.sedSave} className="inline-flex h-7 items-center rounded-[6px] bg-[var(--color-accent)] px-3 text-caption font-medium text-[var(--color-text-inverse)]">
								{t("onboarding.reel.skill.approve")}
							</span>
						</div>
					</div>
				</div>
			</div>

			{/* ══ SCENE 04: 内置浏览器元素批注 + 右抽屉 ══ */}
			<div ref={refs.s4} className="absolute inset-0 z-10 flex flex-row opacity-0">
				<div className="flex min-w-0 flex-[1.12] flex-col gap-2.5 px-3.5 py-3">
					<div className="flex flex-1 flex-col gap-2 overflow-hidden">
						<div ref={refs.s4U1} className="self-end rounded-[12px_12px_4px_12px] bg-[var(--color-bg-muted)] px-2.5 py-1.5 text-caption text-[var(--color-text-primary)] opacity-0">
							{t("onboarding.reel.browser.prompt")}
						</div>
						<div ref={refs.s4Pg} className="flex flex-col gap-1.5 opacity-0">
							<div className="flex items-center gap-1.5 text-caption font-medium text-[var(--color-text-secondary)]">
								<ChevronDown className="size-3" aria-hidden="true" />
								<span>{t("onboarding.reel.browser.found")}</span>
							</div>
							<div className="ml-2 flex flex-col gap-1.5 border-l-2 border-[var(--color-border-default)] pl-3">
								<div className="flex items-center justify-between text-caption text-[var(--color-text-secondary)]">
									<span className="flex items-center gap-1.5">
										<span className="font-mono text-micro font-semibold text-[var(--color-info)]">edit</span>
										<span className="font-mono text-micro">SetupCard.tsx</span>
									</span>
									<span className="font-mono text-micro text-[var(--color-success)]">✓ {t("onboarding.reel.browser.refreshed")}</span>
								</div>
							</div>
						</div>
						<div ref={refs.s4A1} className="text-caption text-[var(--color-text-primary)] opacity-0">
							{t("onboarding.reel.browser.reply")}
						</div>
					</div>

					<div className="flex flex-col gap-2 rounded-[16px] border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] px-3 pt-2.5 pb-2 shadow-[var(--shadow-composer-lifted)]">
						<div className="flex min-h-5 flex-wrap items-center gap-1.5 text-caption text-[var(--color-text-primary)]">
							<span ref={refs.s4Chip} className="inline-flex items-center gap-1 rounded-full border border-[#ed5528]/30 bg-[#ed5528]/10 px-2 py-0.5 font-mono text-micro font-semibold text-[#ed5528] opacity-0">
								#1 button.cta
							</span>
							<span ref={refs.s4Typed} />
							<span ref={refs.s4Ph} className="text-[var(--color-text-faint)]">
								{t("onboarding.reel.browser.composerHint")}
							</span>
						</div>
						<div className="flex items-center justify-between text-caption">
							<div className="flex items-center gap-1.5">
								<span className={pill}>{t("onboarding.reel.browser.sideAsk")}</span>
								<span className={pill}>{t("onboarding.reel.browser.mobile")}</span>
							</div>
							<span className="grid size-6 place-items-center rounded-full bg-[var(--color-accent)] text-micro text-[var(--color-text-inverse)]">↑</span>
						</div>
					</div>
				</div>

				<aside className="flex min-w-0 flex-[0.88] flex-col border-l border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)]">
					<div className="flex h-9 shrink-0 items-center gap-1 border-b border-[var(--color-border-subtle)] px-2.5 text-[var(--color-text-tertiary)]">
						<Folder className="size-3.5" aria-hidden="true" />
						<Globe className="size-3.5" aria-hidden="true" />
						<Terminal className="size-3.5" aria-hidden="true" />
						<span className="grid size-6 place-items-center rounded-[5px] bg-[var(--color-bg-active)] text-[var(--color-text-primary)]">
							<Globe className="size-3.5" aria-hidden="true" />
						</span>
					</div>
					<div className="flex flex-1 flex-col gap-2 p-2.5">
						<div className="flex h-6 items-center justify-between rounded-[6px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-panel)] px-2 font-mono text-micro text-[var(--color-text-secondary)]">
							<span>localhost:5173</span>
							<span className="font-semibold text-[#ed5528]">{t("onboarding.reel.browser.annotating")}</span>
						</div>
						<div className="flex flex-1 flex-col gap-2 rounded-[8px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-panel)] p-3">
							<div className="text-caption font-semibold text-[var(--color-text-primary)]">{t("onboarding.reel.browser.cardTitle")}</div>
							<div className="text-micro leading-4 text-[var(--color-text-tertiary)]">{t("onboarding.reel.browser.cardDesc")}</div>
							<div className={card + " flex flex-col gap-1.5 p-2.5"}>
								<span className="text-caption font-medium text-[var(--color-text-primary)]">{t("onboarding.reel.browser.connectModel")}</span>
								<div ref={refs.brBtn} className="relative grid h-7 place-items-center rounded-[6px] bg-[var(--color-accent)] text-micro font-medium text-[var(--color-text-inverse)]">
									<span>{t("onboarding.reel.browser.cta")}</span>
									<div ref={refs.annoOutline} className="pointer-events-none absolute -inset-[3px] rounded-[8px] border-[1.5px] border-[#ed5528] bg-[#ed5528]/10 opacity-0" />
									<div ref={refs.annoPin} className="absolute -top-2 -right-2 grid size-[18px] place-items-center rounded-full bg-[#ed5528] font-mono text-micro font-bold text-white opacity-0 shadow-[0_2px_6px_rgba(237,85,40,0.42)]">
										1
									</div>
								</div>
							</div>
							<div ref={refs.annoCap} className="flex flex-col gap-1 rounded-[6px] border border-[#ed5528]/30 bg-[var(--color-bg-popover)] px-2 py-1.5 text-micro opacity-0 shadow-[var(--shadow-popover)]">
								<div className="flex items-center justify-between">
									<span className="font-mono font-semibold text-[#ed5528]">#1 button.cta</span>
									<span className="text-[var(--color-success)]">{t("onboarding.reel.browser.synced")}</span>
								</div>
								<span className="text-[var(--color-text-secondary)]">{t("onboarding.reel.browser.capNote")}</span>
							</div>
						</div>
					</div>
				</aside>
			</div>

			{/* 浮动拖拽 Tab、Toast 与鼠标光标 */}
			<div ref={refs.dragGhost} className="pointer-events-none absolute top-0 left-0 z-40 inline-flex h-7 items-center gap-1.5 rounded-[7px] border border-[var(--color-border-strong)] bg-[var(--color-bg-popover)] px-2.5 text-caption font-medium text-[var(--color-text-primary)] opacity-0 shadow-[var(--shadow-dialog)]">
				<span className="inline-block size-2 rounded-full bg-[var(--color-warning)]" aria-hidden="true" />
				<span>{t("onboarding.reel.session.narrow")}</span>
			</div>
			<div ref={refs.toast} className="pointer-events-none absolute top-3 left-4 z-30 inline-flex items-center gap-1.5 rounded-[8px] bg-[var(--color-accent)] px-3 py-1.5 text-caption font-medium text-[var(--color-text-inverse)] opacity-0 shadow-[var(--shadow-dialog)]">
				<Check className="size-3.5 text-[var(--color-success)]" aria-hidden="true" />
				<span ref={refs.toastText} />
			</div>
			<div ref={refs.cursor} className="pointer-events-none absolute top-0 left-0 z-50 size-5 opacity-0 drop-shadow-[0_3px_6px_rgba(0,0,0,0.22)]">
				<div ref={refs.cursorRing} className="absolute -top-2 -left-2 size-[22px] rounded-full border-[1.5px] border-[var(--color-accent)] opacity-0" />
				<svg width="18" height="20" viewBox="0 0 18 20" fill="none" aria-hidden="true">
					<path d="M2 1.5L2 15.8L5.8 12.2L8.6 17.8L10.8 16.7L8 11.1L13.4 10.6L2 1.5Z" fill="var(--color-accent)" stroke="var(--color-bg-app)" strokeWidth="1.5" strokeLinejoin="round" />
				</svg>
			</div>
		</>
	);
}
