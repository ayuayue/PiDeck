import { Lightbulb } from "lucide-react";
import { useState } from "react";
import { useAtomValue } from "jotai";
import { formatAccelerator, resolveShortcutBindings } from "../../../../shared/shortcuts";
import { useShortcutBindings } from "../../hooks/useShortcutBindings";
import { t } from "../../i18n";
import { respondingTipsHiddenAtom } from "../../atoms";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui-shadcn/tooltip";
import { SESSION_FEATURE_TIPS } from "./sessionFeatureTips";

/** 只在悬停或聚焦时展示提示，关闭后再换下一条，阅读中不轮播。 */
export function RespondingTips() {
	const hidden = useAtomValue(respondingTipsHiddenAtom);
	const { bindings, platform } = useShortcutBindings();
	const [index, setIndex] = useState(() => Math.floor(Math.random() * SESSION_FEATURE_TIPS.length));
	if (hidden) return null;

	const tip = SESSION_FEATURE_TIPS[index];
	const shortcutTable = bindings ?? resolveShortcutBindings(undefined, platform);
	const shortcut = tip.shortcutId ? formatAccelerator(shortcutTable[tip.shortcutId], platform) : undefined;

	return (
		<Tooltip
			onOpenChange={(open) => {
				if (!open) setIndex((current) => (current + 1) % SESSION_FEATURE_TIPS.length);
			}}
		>
			<TooltipTrigger type="button" aria-label={t("settings.modules.respondingTips")} className="ml-auto inline-flex h-6 w-7 shrink-0 cursor-help items-center justify-center rounded-sm text-text-tertiary hover:text-text-primary focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]">
				<Lightbulb className="size-3.5" aria-hidden="true" />
			</TooltipTrigger>
			<TooltipContent side="top" sideOffset={4} className="max-w-xs">
				{t(tip.textKey, shortcut ? { shortcut } : undefined)}
			</TooltipContent>
		</Tooltip>
	);
}
