import { ChevronDown, Folder, MoreHorizontal, PanelRight, Plus } from "lucide-react";
import { t } from "../../i18n";
import type { ReelRefs } from "./onboardingReelRefs";

const pill = "inline-flex h-6 items-center gap-1 rounded-[6px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-muted)] px-2 text-micro font-medium text-[var(--color-text-secondary)]";
const miniComposer = "flex h-8 items-center justify-between rounded-[10px] border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] px-3 text-micro text-[var(--color-text-faint)] shadow-[var(--shadow-composer-lifted)]";

/** 右侧实录场景 1（多引擎与外部历史迁入）与场景 2（多会话并发拖拽分屏）。 */
export function OnboardingReelScenesTop({ refs }: { refs: ReelRefs }) {
	return (
		<>
			{/* ══ SCENE 01: 起始页 + 后端切换下拉 + 11 种外部历史迁入 ══ */}
			<div ref={refs.s1} className="absolute inset-0 z-10 flex flex-col items-center justify-center px-6 opacity-0">
				<div className="flex w-full max-w-[440px] flex-col items-center gap-2.5">
					<div className="grid size-11 place-items-center rounded-[11px] bg-[#16222D] shadow-[0_6px_18px_rgba(15,23,42,0.14)]">
						<svg viewBox="0 0 16 16" width="26" height="26" aria-hidden="true">
							<path fill="#FAF8F2" d="M2.5 2.5H8A5.5 5.5 0 0 1 8 13.5H6.25V11H8A3 3 0 0 0 8 5H2.5Z" />
							<path fill="#FF7445" d="M2.5 6.25H8A1.75 1.75 0 0 1 8 9.75H5V13.5H2.5Z" />
						</svg>
					</div>
					<div className="inline-flex items-center gap-1 text-caption text-[var(--color-text-secondary)]">
						<Folder className="size-3.5" aria-hidden="true" />
						<span>PiDeck</span>
						<ChevronDown className="size-3" aria-hidden="true" />
					</div>

					<div className="relative flex w-full flex-col gap-2.5 rounded-[16px] border border-[var(--color-border-default)] bg-[var(--color-bg-panel)] px-3.5 pt-3 pb-2.5 shadow-[var(--shadow-composer-lifted)]">
						<div className="min-h-5 text-control text-[var(--color-text-faint)]">{t("onboarding.reel.composerPlaceholder")}</div>
						<div className="flex items-center justify-between gap-2 text-caption text-[var(--color-text-tertiary)]">
							<div className="flex items-center gap-2">
								<span className={pill}>
									<span ref={refs.s1Bki} className="font-mono font-bold">
										π
									</span>
									<span ref={refs.s1Bkl}>Pi</span>
								</span>
								<Plus className="size-3.5" aria-hidden="true" />
							</div>
							<div className="inline-flex items-center gap-1.5 text-caption font-medium text-[var(--color-text-secondary)]">
								<span ref={refs.s1Model}>deepseek/deepseek-v4 · max</span>
								<span className="inline-flex h-2.5 items-end gap-[1.5px]" aria-hidden="true">
									<i className="block h-1 w-0.5 rounded-[1px] bg-[var(--color-success)]" />
									<i className="block h-1.5 w-0.5 rounded-[1px] bg-[var(--color-success)]" />
									<i className="block h-2.5 w-0.5 rounded-[1px] bg-[var(--color-success)]" />
								</span>
							</div>
							<div className="flex items-center gap-1.5">
								<span className="inline-block size-3 rounded-full border-[1.5px] border-[var(--color-border-strong)] border-t-[var(--color-success)]" aria-hidden="true" />
								<span className="font-mono text-micro">dev</span>
								<span className="grid size-6 place-items-center rounded-full bg-[var(--color-success)]/30 text-micro text-[var(--color-text-primary)]">↑</span>
							</div>
						</div>

						<div ref={refs.bkMenu} className="absolute top-[calc(100%+8px)] left-0 z-20 flex w-[228px] origin-top-left flex-col gap-0.5 rounded-[10px] border border-[var(--color-border-default)] bg-[var(--color-bg-popover)] p-1.5 opacity-0 shadow-[var(--shadow-dialog)]">
							<div ref={refs.bkiPi} className="flex h-7 items-center justify-between gap-2 rounded-[6px] px-2 text-caption text-[var(--color-text-secondary)]">
								<span className="flex items-center gap-2">
									<span className="font-mono font-bold">π</span>
									<span>{t("onboarding.reel.backend.pi")}</span>
								</span>
								<span className="rounded-xs bg-[var(--color-bg-muted)] px-1.5 py-0.5 text-micro text-[var(--color-text-tertiary)]">{t("onboarding.reel.backend.piTag")}</span>
							</div>
							<div ref={refs.bkiDsh} className="flex h-7 items-center justify-between gap-2 rounded-[6px] px-2 text-caption text-[var(--color-text-secondary)]">
								<span className="flex items-center gap-2">
									<span className="font-bold text-[var(--color-info)]">D</span>
									<span>{t("onboarding.reel.backend.dsh")}</span>
								</span>
								<span className="rounded-xs bg-[var(--color-bg-muted)] px-1.5 py-0.5 text-micro text-[var(--color-text-tertiary)]">{t("onboarding.reel.backend.dshTag")}</span>
							</div>
							<div ref={refs.bkiAcp} className="flex h-7 items-center justify-between gap-2 rounded-[6px] px-2 text-caption text-[var(--color-text-secondary)]">
								<span className="flex items-center gap-2">
									<span className="font-bold">⌘</span>
									<span>{t("onboarding.reel.backend.acp")}</span>
								</span>
								<span className="rounded-xs bg-[var(--color-bg-muted)] px-1.5 py-0.5 text-micro text-[var(--color-text-tertiary)]">{t("onboarding.reel.backend.acpTag")}</span>
							</div>
						</div>

						<div ref={refs.s1Eco} className="absolute top-[calc(100%+8px)] right-0 z-10 flex w-[228px] flex-col gap-1.5 rounded-[10px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] p-2.5 opacity-0">
							<div className="flex items-center justify-between text-micro font-semibold text-[var(--color-text-primary)]">
								<span>{t("onboarding.reel.import.title")}</span>
								<span className="font-mono text-[var(--color-success)]">+142</span>
							</div>
							<div className="flex flex-wrap gap-1">
								{["Claude Code", "Codex", "Cursor", "OpenCode", "Kimi"].map((name) => (
									<span key={name} data-eco-chip="" className="rounded-xs border border-[var(--color-border-subtle)] bg-[var(--color-bg-panel)] px-1.5 py-0.5 font-mono text-micro text-[var(--color-text-secondary)]">
										{name}
									</span>
								))}
							</div>
						</div>
					</div>
				</div>
			</div>

			{/* ══ SCENE 02: 多会话并发 + 拖拽分屏双任务 ══ */}
			<div ref={refs.s2} className="absolute inset-0 z-10 flex flex-col opacity-0">
				<div className="flex h-9 shrink-0 items-center gap-1 border-b border-[var(--color-border-subtle)] bg-[var(--color-bg-panel)] px-2.5">
					<div className="inline-flex h-7 items-center gap-1.5 rounded-[6px] bg-[var(--color-bg-muted)] px-2.5 text-caption font-medium text-[var(--color-text-primary)]">
						<span ref={refs.sp1} className="inline-block size-2.5 rounded-full border-[1.5px] border-[var(--color-warning)]/25 border-t-[var(--color-warning)]" aria-hidden="true" />
						<span>{t("onboarding.reel.session.preflight")}</span>
						<span className="ml-1 text-micro text-[var(--color-text-faint)]">×</span>
					</div>
					<div ref={refs.tab2} className="inline-flex h-7 items-center gap-1.5 rounded-[6px] px-2.5 text-caption text-[var(--color-text-tertiary)]">
						<span ref={refs.sp2} className="inline-block size-2.5 rounded-full border-[1.5px] border-[var(--color-warning)]/25 border-t-[var(--color-warning)]" aria-hidden="true" />
						<span>{t("onboarding.reel.session.narrow")}</span>
						<span className="ml-1 text-micro text-[var(--color-text-faint)]">×</span>
					</div>
					<Plus className="ml-1 size-3.5 text-[var(--color-text-tertiary)]" aria-hidden="true" />
					<div className="ml-auto flex items-center gap-1 text-[var(--color-text-tertiary)]">
						<MoreHorizontal className="size-3.5" aria-hidden="true" />
						<span className="grid size-6 place-items-center rounded-[5px] bg-[var(--color-success-soft)] text-[var(--color-success)]">
							<PanelRight className="size-3.5" aria-hidden="true" />
						</span>
					</div>
				</div>

				<div className="relative flex min-h-0 flex-1 overflow-hidden">
					<div ref={refs.paneL} className="flex h-full w-full shrink-0 flex-col overflow-hidden">
						<div className="flex h-8 items-center justify-between border-b border-[var(--color-border-subtle)] px-3.5 text-caption">
							<span className="flex items-center gap-1.5 font-medium text-[var(--color-text-primary)]">
								<span className="inline-block size-1.5 rounded-full bg-[var(--color-warning)]" aria-hidden="true" />
								{t("onboarding.reel.session.preflight")}
							</span>
							<span className="rounded-xs border border-[var(--color-border-subtle)] bg-[var(--color-bg-muted)] px-1.5 py-0.5 font-mono text-micro text-[var(--color-text-secondary)]">Pi · sonnet-4</span>
						</div>
						<div className="flex flex-1 flex-col gap-2.5 overflow-hidden px-3.5 py-3">
							<div className="self-end rounded-[12px_12px_4px_12px] bg-[var(--color-bg-muted)] px-2.5 py-1.5 text-caption text-[var(--color-text-primary)]">{t("onboarding.reel.session.prompt1")}</div>
							<div className="flex flex-col gap-1.5">
								<div className="flex items-center gap-1.5 text-caption font-medium text-[var(--color-text-secondary)]">
									<ChevronDown className="size-3" aria-hidden="true" />
									<span ref={refs.s2Shim} className="text-[var(--color-text-secondary)]">
										{t("onboarding.reel.session.running")}
									</span>
								</div>
								<div className="ml-2 flex flex-col gap-1.5 border-l-2 border-[var(--color-border-default)] pl-3">
									<div className="flex items-center justify-between text-caption text-[var(--color-text-secondary)]">
										<span className="flex items-center gap-1.5">
											<span className="font-mono text-micro font-semibold text-[var(--color-info)]">bash</span>
											<span className="font-mono text-micro">npm run typecheck</span>
										</span>
										<span className="font-mono text-micro text-[var(--color-success)]">✓ 2.4s</span>
									</div>
									<div ref={refs.s2L2} className="flex items-center justify-between text-caption text-[var(--color-text-secondary)] opacity-0">
										<span className="flex items-center gap-1.5">
											<span className="font-mono text-micro font-semibold text-[var(--color-info)]">bash</span>
											<span className="font-mono text-micro">check:ipc-wiring</span>
										</span>
										<span className="font-mono text-micro text-[var(--color-success)]">✓ 0.8s</span>
									</div>
								</div>
							</div>
							<div ref={refs.s2Lr} className="text-caption text-[var(--color-text-primary)] opacity-0">
								{t("onboarding.reel.session.done1")}
							</div>
						</div>
						<div className="px-3 pb-2.5">
							<div className={miniComposer}>
								<span>{t("onboarding.reel.session.runningHint")}</span>
								<span>dev</span>
							</div>
						</div>
					</div>

					<div ref={refs.sash} className="w-px shrink-0 bg-[var(--color-border-default)] opacity-0" aria-hidden="true" />

					<div ref={refs.paneR} className="flex min-w-0 flex-1 flex-col overflow-hidden opacity-0">
						<div className="flex h-8 items-center justify-between border-b border-[var(--color-border-subtle)] px-3.5 text-caption">
							<span className="flex items-center gap-1.5 font-medium text-[var(--color-text-primary)]">
								<span className="inline-block size-1.5 rounded-full bg-[var(--color-warning)]" aria-hidden="true" />
								{t("onboarding.reel.session.narrow")}
							</span>
							<span className="rounded-xs border border-[var(--color-border-subtle)] bg-[var(--color-bg-muted)] px-1.5 py-0.5 font-mono text-micro text-[var(--color-text-secondary)]">DSH · deepseek-v4</span>
						</div>
						<div className="flex flex-1 flex-col gap-2.5 overflow-hidden px-3.5 py-3">
							<div className="self-end rounded-[12px_12px_4px_12px] bg-[var(--color-bg-muted)] px-2.5 py-1.5 text-caption text-[var(--color-text-primary)]">{t("onboarding.reel.session.prompt2")}</div>
							<div className="flex flex-col gap-1.5">
								<div className="flex items-center gap-1.5 text-caption font-medium text-[var(--color-text-secondary)]">
									<ChevronDown className="size-3" aria-hidden="true" />
									<span>{t("onboarding.reel.session.done2")}</span>
								</div>
								<div className="ml-2 flex flex-col gap-1.5 border-l-2 border-[var(--color-border-default)] pl-3">
									<div className="flex items-center justify-between text-caption text-[var(--color-text-secondary)]">
										<span className="flex items-center gap-1.5">
											<span className="font-mono text-micro font-semibold text-[var(--color-info)]">read</span>
											<span className="font-mono text-micro">rightSidebarTabs.ts</span>
										</span>
										<span className="font-mono text-micro text-[var(--color-text-faint)]">28ms</span>
									</div>
									<div ref={refs.s2R2} className="flex items-center justify-between text-caption text-[var(--color-text-secondary)] opacity-0">
										<span className="flex items-center gap-1.5">
											<span className="font-mono text-micro font-semibold text-[var(--color-info)]">edit</span>
											<span className="font-mono text-micro">RightDrawerTabs.tsx</span>
										</span>
										<span className="font-mono text-micro text-[var(--color-success)]">+14 -5</span>
									</div>
								</div>
							</div>
							<div ref={refs.s2Rc} className="flex flex-wrap gap-1.5 opacity-0">
								<span className="inline-flex items-center gap-1 rounded-[5px] border border-[var(--color-border-subtle)] bg-[var(--color-bg-page-raised)] px-2 py-0.5 font-mono text-micro text-[var(--color-text-secondary)]">
									RightDrawerTabs.tsx <span className="text-[var(--color-success)]">+14</span>
								</span>
							</div>
						</div>
						<div className="px-3 pb-2.5">
							<div className={miniComposer}>
								<span>{t("onboarding.reel.session.dshHint")}</span>
								<span>{t("onboarding.reel.session.parallel2")}</span>
							</div>
						</div>
					</div>

					<div
						ref={refs.dropZone}
						className="pointer-events-none absolute top-2 right-2 bottom-2 z-20 flex w-[47%] flex-col items-center justify-center gap-1 rounded-[10px] border-[1.5px] border-dashed border-[var(--color-accent)] bg-[var(--color-accent)]/5 text-caption font-semibold text-[var(--color-text-primary)] opacity-0"
					>
						<PanelRight className="size-4" aria-hidden="true" />
						<span>{t("onboarding.reel.session.dropHint")}</span>
					</div>
				</div>
			</div>
		</>
	);
}
