import { Brain } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { t } from "../../i18n";
import { useShortcutBindings } from "../../hooks/useShortcutBindings";
import { formatAccelerator } from "../../../../shared/shortcuts";
import { Button } from "../ui-shadcn/button";
import { Popover, PopoverContent, PopoverTrigger } from "../ui-shadcn/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui-shadcn/tooltip";
import { clampThinkingLevelToAllowed } from "../../utils/thinkingDisplay";
import { ModelVendorMark } from "../common/modelVendor/ModelVendorMark";
import { THINKING_LEVELS, type ThinkingPickerLevel } from "./sessionPickerOptions";
import { orderEffortIds } from "./thinking-effort/effortLadder";
import { EffortSlider } from "./thinking-effort/EffortSlider";

/**
 * 紧凑的模型/思考组合：模型直接打开完整选择器，思考保留独立的就地入口。
 * modelLabel 只放模型名；modelTitle 是悬停展示的完整标识（provider/model）。
 * 芯片宽度有上限（模型名长时会省略），所以完整标识交给悬停气泡——原生 title 要
 * 等系统延迟、且和底栏其它控件（增强/上下文圆环）的气泡风格不一致，改成同一套 Tooltip。
 */
export function ModelThinkingChip(props: { modelLabel: string; modelTitle?: string; modelId?: string; modelName?: string; modelPendingTo?: string; modelPendingTitle?: string; disabled?: boolean; onPickModel: () => void; thinkingControl: ReactNode; startSurface?: boolean }) {
	const modelValue = props.modelPendingTo ? `${props.modelLabel} → ${props.modelPendingTo}` : props.modelLabel;
	const modelHint = props.modelPendingTitle ?? props.modelTitle ?? t("app.modelPickerTitle");
	return (
		<div className={`composer-bar-btn model-thinking inline-flex h-7 min-w-0 max-w-[30ch] items-center rounded-md text-control ${props.startSurface ? "font-normal" : "font-medium"}`}>
			<Tooltip>
				<TooltipTrigger asChild>
					<Button
						variant="ghost"
						size="sm"
						// shadcn Button 基类带 shrink-0（按钮按内容取宽、永不收缩），模型名很长时会撑出外层
						// max-w-[30ch]，把文字画过右侧「思考」与 git 分支/发送按钮（视觉上分支被压没、文字硬截断
						// 且没有省略号）。行内 flexShrink 优先于任何 class 的层叠顺序，让名称在芯片内省略。
						style={{ flexShrink: 1 }}
						className={`h-7 min-w-0 gap-1 rounded-md px-2 text-control hover:bg-muted/60 ${props.startSurface ? "font-normal text-text-secondary" : "font-medium text-foreground"}`}
						disabled={props.disabled}
						onClick={props.onPickModel}
						aria-label={t("app.modelPickerTitle")}
					>
						<ModelVendorMark modelId={props.modelId} modelName={props.modelName} className="size-4" />
						<span className="min-w-0 truncate">{modelValue}</span>
					</Button>
				</TooltipTrigger>
				<TooltipContent className="max-w-80 break-words">{modelHint}</TooltipContent>
			</Tooltip>
			<span className="shrink-0 text-muted-foreground/70" aria-hidden="true">
				·
			</span>
			{props.thinkingControl}
		</div>
	);
}

/** 按强度升序重排档位：认得的 id 填回原槽位，认不得的未来 id 留在原位不动。 */
function orderEffortLevels(levels: ThinkingPickerLevel[]): ThinkingPickerLevel[] {
	const ids = orderEffortIds(levels.map((level) => level.value));
	const byId = new Map(levels.map((level) => [level.value, level]));
	const ordered: ThinkingPickerLevel[] = [];
	for (const id of ids) {
		const level = byId.get(id);
		if (level) ordered.push(level);
	}
	return ordered;
}

/**
 * 思考强度选择（dsh-claude-style effort 控件移植）：
 * 弹层里一条凹槽滑条——26px 凹槽 + 16×30 胶囊滑块、五级配色与爆发特效、
 * 名称两层切换、最高档 canvas 点阵流光、拖拽阻尼吸附。壳仍是 Popover：
 * Radix Menu 会劫持方向键（typeahead/导航），滑条键盘操作会被吞；Popover 不拦截。
 * 关闭弹层是唯一提交点：拖拽/点刻度/方向键/滚轮全程只改本地 draft。
 */
export function ThinkingLevelDropdown(props: { current?: string; levels?: ThinkingPickerLevel[]; open: boolean; onOpenChange: (open: boolean) => void; disabled?: boolean; onPick: (level: string) => void }) {
	// undefined 表示能力尚未知，沿用旧版全量回退；[] 则是后端明确表示不支持。
	const levels = orderEffortLevels(props.levels ?? THINKING_LEVELS);
	const effectiveLevel = levels.some((level) => level.value === props.current) ? props.current : clampThinkingLevelToAllowed(props.current, levels);
	const currentIndex = Math.max(
		0,
		levels.findIndex((level) => level.value === (effectiveLevel ?? props.current)),
	);
	const currentLevel = levels[currentIndex];
	const thinkingText = currentLevel?.labelKey ? t(currentLevel.labelKey) : (currentLevel?.label ?? effectiveLevel ?? props.current ?? t("app.think"));
	const { bindings: shortcutTable, platform } = useShortcutBindings();
	const cycleThinkingShortcut = useMemo(() => (shortcutTable ? formatAccelerator(shortcutTable.cycleThinking, platform) : undefined), [shortcutTable, platform]);
	// 拖拽预览值：外部 current 变化（快捷键 Ctrl+T 循环、模型切换 clamp、RPC 应用回执）时同步；
	// 头行/说明实时跟随预览档位，触发按钮保持「已应用」档位。
	// ref 是提交逻辑的真值源（关闭时读到拖拽终点，单次渲染内同样即时可见），
	// state 只驱动渲染。appliedIndexRef 记录「后端已应用」的基准：
	// 关闭时只有 draft 与它不同才提交，打开又原样关闭不发无意义 RPC。
	const draftIndexRef = useRef(currentIndex);
	const appliedIndexRef = useRef(currentIndex);
	const [draftIndexState, setDraftIndexState] = useState(currentIndex);
	useEffect(() => {
		draftIndexRef.current = currentIndex;
		appliedIndexRef.current = currentIndex;
		setDraftIndexState(currentIndex);
	}, [currentIndex]);
	const setDraftIndex = (value: number) => {
		draftIndexRef.current = value;
		setDraftIndexState(value);
	};
	const draftIndex = draftIndexState;
	const steps = levels.map((level) => ({
		id: level.value,
		name: level.labelKey ? t(level.labelKey) : (level.label ?? level.value),
		description: level.descriptionKey ? t(level.descriptionKey) : level.description,
	}));

	/** 退出选择 = 唯一提交点。
	 *  拖拽/点刻度/方向键全程只改本地 draft：底栏触发器始终显示已应用档位
	 *  （off/minimal/…/max 字母长度不同，实时回写会让底栏宽度来回漂移），
	 *  后端命令也只在关闭这一刻发一次，不在中途乱点/滑动时反复发。
	 *  打开时把 draft/基准同步回当前已应用值：上次提交失败或 RPC 未落地时，
	 *  不能带着旧预览开弹层（否则一关闭就把旧值当新选择发回去）。 */
	const handleOpenChange = (next: boolean) => {
		if (next) {
			setDraftIndex(currentIndex);
			appliedIndexRef.current = currentIndex;
			props.onOpenChange(true);
			return;
		}
		props.onOpenChange(false);
		const level = levels[draftIndexRef.current];
		if (level && draftIndexRef.current !== appliedIndexRef.current) {
			appliedIndexRef.current = draftIndexRef.current;
			props.onPick(level.value);
		}
	};
	return (
		<Popover open={props.open} onOpenChange={handleOpenChange}>
			<PopoverTrigger asChild>
				<Button
					variant="ghost"
					size="sm"
					className={`h-7 min-w-0 shrink-0 gap-1 rounded-md px-1 text-control font-medium hover:bg-muted/60 ${effectiveLevel === "off" ? "text-text-tertiary" : "text-muted-foreground"}`}
					disabled={props.disabled}
					title={t("app.thinkingPickerTitle")}
					aria-label={t("app.thinkingPickerTitle")}
				>
					{/* 档位值沿用 pi 的英文术语（off/low/high…），单看一个「off」不知道关的是什么；脑形图标点明这是思考档位，关闭时整体再退一档。 */}
					<Brain className="size-3.5 shrink-0" aria-hidden="true" />
					<span className="max-w-[16ch] truncate">{thinkingText}</span>
				</Button>
			</PopoverTrigger>
			{/* 宽度交给内容：标签行的自然宽度即弹层下限，界面字号越大弹层越宽。
			    写死 w-72 时（fontSize=large，标签 13px）标签行正好 264px，与内容宽零余量——
			    字体更宽或缩放更高时首尾标签挤出内容盒、贴着卡片边框（实测 scrollWidth 264 > 262）。 */}
			<PopoverContent align="end" side="top" className="w-auto min-w-72 max-w-[min(24rem,calc(100vw-var(--space-6)))] p-3" aria-label={t("app.thinkingPickerTitle")}>
				{levels.length === 0 ? (
					<div className="px-1 py-2 text-caption text-muted-foreground">{t("app.thinkingPickerUnsupported")}</div>
				) : (
					<EffortSlider
						steps={steps}
						index={draftIndex}
						disabled={props.disabled}
						label={t("thinking.pickerIntensityLabel")}
						fasterLabel={t("thinking.effortFaster")}
						smarterLabel={t("thinking.effortSmarter")}
						ariaLabel={t("thinking.pickerIntensityAria")}
						trailing={
							cycleThinkingShortcut ? (
								<kbd className="rounded-sm border border-border-subtle bg-bg-muted px-1 py-1 font-mono text-micro leading-none text-muted-foreground" aria-hidden="true">
									{cycleThinkingShortcut}
								</kbd>
							) : undefined
						}
						onIndexChange={(next) => setDraftIndex(next)}
						onConfirm={() => handleOpenChange(false)}
					/>
				)}
			</PopoverContent>
		</Popover>
	);
}
