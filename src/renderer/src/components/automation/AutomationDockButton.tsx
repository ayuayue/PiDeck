import { useAtomValue, useSetAtom } from "jotai";
import { Clock } from "lucide-react";
import { automationActiveRunsAtom, automationUnreadRunsAtom, openAutomationPageAtom } from "../../atoms/automation-atoms";
import { automationModuleHiddenAtom } from "../../atoms/app-ui-atoms";
import { t } from "../../i18n";

/**
 * 侧栏顶部动作区的定时任务入口（新建会话 / 搜索会话下方）。
 * 点击打开（或激活）会话 Tab 栏里的定时任务页面 Tab；
 * 有正在执行的任务时显示状态指示点，空闲时若有未读收件箱结果则显示温和计数。
 */
export function AutomationDockButton() {
	const openAutomationPage = useSetAtom(openAutomationPageAtom);
	const activeRuns = useAtomValue(automationActiveRunsAtom);
	const unreadRuns = useAtomValue(automationUnreadRunsAtom);
	// 外观设置→功能模块里隐藏了「定时任务」：只摘掉入口，调度器与已建任务不受影响
	const hidden = useAtomValue(automationModuleHiddenAtom);
	if (hidden) return null;
	const hasActive = activeRuns.length > 0;
	const unreadCount = unreadRuns.length;
	const title = t("automation.title");
	const label = hasActive ? t("automation.dockRunningLabel", { title, count: activeRuns.length }) : unreadCount > 0 ? t("automation.dockUnreadLabel", { title, count: unreadCount }) : title;

	return (
		<button
			type="button"
			className="group flex h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-control text-text-secondary transition-[color,background-color,transform] duration-fast ease-out-quint hover:bg-bg-hover hover:text-foreground active:scale-[0.99]"
			aria-label={label}
			title={label}
			onClick={() => openAutomationPage()}
		>
			<span className="relative shrink-0">
				<Clock className="size-4 text-muted-foreground" aria-hidden="true" />
				{hasActive && <span className="pointer-events-none absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-info animate-pulse" aria-hidden="true" />}
			</span>
			<span className="min-w-0 flex-1 truncate">{title}</span>
			{hasActive ? <span className="shrink-0 text-micro font-medium tabular-nums text-info">{activeRuns.length}</span> : unreadCount > 0 ? <span className="shrink-0 rounded-full bg-surface-ink px-2 text-micro font-medium tabular-nums text-foreground">{unreadCount}</span> : null}
		</button>
	);
}
