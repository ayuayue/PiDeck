import { useAtomValue } from "jotai";
import { Folder, MessagesSquare, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { groupAcpTools } from "../../../../../shared/acpToolPresets";
import { acpEnabledAtom, acpToolsAtom } from "../../../atoms";
import { t } from "../../../i18n";
import { Button } from "../../ui-shadcn/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../../ui-shadcn/dropdown-menu";
import { AcpToolLogo } from "../SessionSourceBadge";
import type { NewSessionTarget } from "./sessionTabsBarTypes";

/**
 * 新建会话入口（浏览器式 “+”）：固定在标签带末端，下拉选择新建目标。
 * 聊天对话区置顶，之后是已打开的工作区项目；目标列表由 App 装配好传入，
 * 这里只做展示与选择回调，不接触项目库存。
 * （2026-08 收敛调整：仅 Tab 上的小箭头下拉被移除，运行控制上收 ⋯ 菜单；
 *   「+」新建是高频入口，保留独立按钮。）
 */
export function NewSessionMenu(props: { targets: readonly NewSessionTarget[]; onSelect: (projectId: string) => void; onNewAcpSession?: (projectId: string, toolId: string) => void }) {
	const chatTargets = props.targets.filter((target) => target.isChat);
	const projectTargets = props.targets.filter((target) => !target.isChat);
	const acpEnabled = useAtomValue(acpEnabledAtom);
	const acpTools = useAtomValue(acpToolsAtom);
	const acpVisible = Boolean(props.onNewAcpSession) && acpEnabled && acpTools.length > 0 && projectTargets.length > 0;
	// 一次打开只认一个目标（issue #481）：上层（App）每次重渲染都会给 targets 新引用，
	// 菜单项可能在 pointerdown 与 pointerup 之间被重渲染，Radix 随即对同一次点击派发两次
	// onSelect。两次都建会话 = 新建出一条没人写过的空标签（第二次选中，第一次留在 Tab 栏）。
	// 选中即锁定，下次打开菜单再解锁。
	const [open, setOpen] = useState(false);
	const pickedRef = useRef(false);
	const pick = (action: () => void) => {
		if (pickedRef.current) return;
		pickedRef.current = true;
		action();
	};
	return (
		<DropdownMenu
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (next) pickedRef.current = false;
			}}
		>
			<DropdownMenuTrigger asChild>
				<Button type="button" variant="ghost" size="icon-sm" className="session-tabs-new ml-1 inline-grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground" title={t("tabs.new")} aria-label={t("tabs.new")}>
					<Plus className="size-3.5" />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start" side="bottom" className="min-w-44">
				{chatTargets.map((target) => (
					<DropdownMenuItem key={target.projectId} onSelect={() => pick(() => props.onSelect(target.projectId))}>
						<span className="inline-flex items-center gap-2">
							<MessagesSquare className="size-3.5 text-muted-foreground" aria-hidden="true" />
							{target.label}
						</span>
					</DropdownMenuItem>
				))}
				{chatTargets.length > 0 && projectTargets.length > 0 && <DropdownMenuSeparator />}
				{projectTargets.map((target) => (
					<DropdownMenuItem key={target.projectId} onSelect={() => pick(() => props.onSelect(target.projectId))}>
						<span className="inline-flex min-w-0 items-center gap-2">
							<Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
							<span className="truncate">{target.label}</span>
						</span>
					</DropdownMenuItem>
				))}
				{(acpVisible ? groupAcpTools(acpTools) : []).map(({ labelKey, tools }) => (
					<DropdownMenuGroup key={labelKey}>
						<DropdownMenuSeparator />
						<DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{t(labelKey)}</DropdownMenuLabel>
						{tools.map((tool) => (
							<DropdownMenuSub key={tool.id}>
								<DropdownMenuSubTrigger className="gap-2">
									<AcpToolLogo tool={tool} className="size-3.5 shrink-0" />
									<span className="truncate">{tool.name}</span>
								</DropdownMenuSubTrigger>
								<DropdownMenuSubContent>
									{projectTargets.map((target) => (
										<DropdownMenuItem key={target.projectId} onSelect={() => pick(() => props.onNewAcpSession?.(target.projectId, tool.id))}>
											<span className="inline-flex min-w-0 items-center gap-2">
												<Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
												<span className="truncate">{target.label}</span>
											</span>
										</DropdownMenuItem>
									))}
								</DropdownMenuSubContent>
							</DropdownMenuSub>
						))}
					</DropdownMenuGroup>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
