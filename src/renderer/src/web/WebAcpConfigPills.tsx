/**
 * ACP 会话的模型/思考/模式。这些值在 agent CLI 上，不在 PiDeck 的 models.json。
 * 模型与思考优先留在底栏，其余进「更多」，避免一排 chip 把发送钮挤出屏幕。
 */
import { useEffect, useMemo, useState } from "react";
import { Check, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui-shadcn/button";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import type { AcpSessionConfigOption } from "../../../shared/types/acp";
import { flattenAcpConfigOptions, isRenderableAcpConfigEntry, resolveAcpConfigSelect, type AcpConfigEntry } from "../components/session/acpConfigSelect";
import { fetchAcpSessionConfig, setAcpSessionConfig } from "./webLaunchApi";
import { sessionFromPath } from "./webSessionRoute";
import { WebBottomSheet } from "./WebBottomSheet";

function pillRank(entry: AcpConfigEntry): number {
	const id = entry.option.id;
	const category = entry.option.category ?? "";
	if (category === "model" || id === "model") return 0;
	if (category === "thought_level" || id === "thought_level" || id === "thinking" || id === "thinking_level") return 1;
	if (category === "mode" || id === "mode") return 2;
	return 3;
}

function pickPills(entries: AcpConfigEntry[]): { inline: AcpConfigEntry[]; overflow: AcpConfigEntry[] } {
	const ordered = [...entries].sort((left, right) => pillRank(left) - pillRank(right));
	return { inline: ordered.slice(0, 2), overflow: ordered.slice(2) };
}

function PillButton(props: { label: string; locked?: string; disabled?: boolean; onClick: () => void }) {
	return (
		<Button
			type="button"
			variant="ghost"
			className="h-8 max-w-28 shrink-0 gap-1 px-1 text-caption text-muted-foreground hover:bg-muted/60 hover:text-foreground pointer-coarse:h-9"
			disabled={props.disabled || Boolean(props.locked)}
			title={props.locked ? props.locked || t("web.acpConfigLocked") : props.label}
			aria-label={props.label}
			onClick={props.onClick}
		>
			<span className="min-w-0 truncate text-micro sm:text-caption">{props.label}</span>
		</Button>
	);
}

export function WebAcpConfigPills() {
	const [options, setOptions] = useState<AcpSessionConfigOption[]>([]);
	const [openId, setOpenId] = useState<string | null>(null);
	const [moreOpen, setMoreOpen] = useState(false);
	const [busy, setBusy] = useState(false);
	const sessionId = sessionFromPath(window.location.pathname);

	useEffect(() => {
		if (!sessionId) {
			setOptions([]);
			return;
		}
		let disposed = false;
		let attempts = 0;
		const load = async () => {
			attempts += 1;
			try {
				const next = await fetchAcpSessionConfig(sessionId);
				if (!disposed) setOptions(next);
				if (next.length > 0 || attempts >= 8) window.clearInterval(timer);
			} catch {
				// 握手还没完成时继续试，到上限就停，避免空转。
			}
		};
		void load();
		const timer = window.setInterval(() => void load(), 2000);
		return () => {
			disposed = true;
			window.clearInterval(timer);
		};
	}, [sessionId]);

	const entries = useMemo(() => flattenAcpConfigOptions(options).filter(isRenderableAcpConfigEntry), [options]);
	const picked = useMemo(() => pickPills(entries), [entries]);
	const openEntry = entries.find((entry) => entry.option.id === openId) ?? null;

	if (!sessionId) return null;
	if (entries.length === 0) {
		return <span className="min-w-0 truncate text-micro text-muted-foreground">{t("web.acpConfigEmpty")}</span>;
	}

	const apply = async (optionId: string, value: string | boolean) => {
		if (busy) return;
		setBusy(true);
		try {
			setOptions(await setAcpSessionConfig(sessionId, optionId, value));
			setOpenId(null);
			setMoreOpen(false);
		} catch {
			// 拒绝时保留原值，下一轮拉取会对齐。
		} finally {
			setBusy(false);
		}
	};

	const activate = (entry: AcpConfigEntry) => {
		if (entry.option.lockedReason) return;
		if (entry.option.type === "boolean") {
			void apply(entry.option.id, entry.option.currentValue !== true);
			return;
		}
		setMoreOpen(false);
		setOpenId(entry.option.id);
	};

	const sheet = openEntry ? resolveAcpConfigSelect(openEntry.option, openEntry.values) : null;

	return (
		<>
			{picked.inline.map((entry) => {
				const model = resolveAcpConfigSelect(entry.option, entry.values);
				const label = entry.option.type === "boolean" ? entry.option.name : model.label;
				return <PillButton key={entry.option.id} label={label} locked={entry.option.lockedReason} disabled={busy} onClick={() => activate(entry)} />;
			})}
			{picked.overflow.length > 0 ? (
				<Button type="button" variant="ghost" className="h-8 shrink-0 gap-1 px-1 text-caption text-muted-foreground pointer-coarse:h-9" aria-label={t("web.acpConfigMore")} onClick={() => setMoreOpen(true)}>
					<SlidersHorizontal className="size-4 shrink-0" aria-hidden="true" />
					<span className="text-micro sm:text-caption">{t("web.acpConfigMore")}</span>
				</Button>
			) : null}
			<WebBottomSheet open={moreOpen} onOpenChange={setMoreOpen} title={t("web.acpConfigMore")}>
				<ul className="pb-[max(env(safe-area-inset-bottom),var(--space-2))]">
					{picked.overflow.map((entry) => {
						const model = resolveAcpConfigSelect(entry.option, entry.values);
						const label = entry.option.type === "boolean" ? entry.option.name : `${entry.option.name}: ${model.label}`;
						return (
							<li key={entry.option.id}>
								<button type="button" className="flex h-12 w-full items-center px-4 text-left text-sm disabled:opacity-50" disabled={Boolean(entry.option.lockedReason) || busy} title={entry.option.lockedReason} onClick={() => activate(entry)}>
									<span className="min-w-0 flex-1 truncate">{label}</span>
								</button>
							</li>
						);
					})}
				</ul>
			</WebBottomSheet>
			<WebBottomSheet open={sheet != null} onOpenChange={(open) => !open && setOpenId(null)} title={openEntry?.option.name ?? t("web.acpConfigMore")}>
				<ul className="pb-[max(env(safe-area-inset-bottom),var(--space-2))]">
					{sheet?.values.map((value) => (
						<li key={value.value}>
							<button type="button" className={cn("flex h-12 w-full items-center gap-2 px-4 text-left text-sm", value.value === sheet.value && "text-primary")} disabled={busy} onClick={() => openEntry && void apply(openEntry.option.id, value.value)}>
								<span className="min-w-0 flex-1 truncate">{value.name}</span>
								{value.value === sheet.value ? <Check className="size-4 shrink-0 text-primary" aria-hidden="true" /> : null}
							</button>
						</li>
					))}
				</ul>
			</WebBottomSheet>
		</>
	);
}
