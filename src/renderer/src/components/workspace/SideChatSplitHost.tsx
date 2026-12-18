import { useEffect, useRef, type ReactNode } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "../ui-shadcn/resizable";

export type SideChatSplitHostProps = {
	open: boolean;
	children: ReactNode;
	sidePane: ReactNode;
	onSideWidthChange?: (width: number) => void;
};

/**
 * 中间栏主工作台 + 右侧临时「侧边提问」分栏的可折叠左右分屏宿主。
 * 主工作区（WorkbenchStage）始终保持挂载不卸载，只通过 collapsible panel 丝滑展开/收起。
 */
export function SideChatSplitHost(props: SideChatSplitHostProps) {
	const mainPanelRef = useRef<PanelImperativeHandle>(null);
	const sidePanelRef = useRef<PanelImperativeHandle>(null);
	const sideFrameRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		const element = sideFrameRef.current;
		if (!element) return;
		const update = () => {
			props.onSideWidthChange?.(props.open ? Math.round(element.getBoundingClientRect().width) : 0);
		};
		update();
		const observer = new ResizeObserver(update);
		observer.observe(element);
		return () => {
			observer.disconnect();
			props.onSideWidthChange?.(0);
		};
	}, [props.onSideWidthChange, props.open]);

	useEffect(() => {
		const mainPanel = mainPanelRef.current;
		const sidePanel = sidePanelRef.current;
		if (!mainPanel || !sidePanel) return;
		// 与 WorkbenchStage 同序：关闭时先 expand 主工作区再 collapse 侧分栏，避免库把空白补回侧栏。
		if (!props.open) {
			mainPanel.expand();
			sidePanel.collapse();
		} else {
			mainPanel.expand();
			sidePanel.expand();
		}
	}, [props.open]);

	return (
		<ResizablePanelGroup orientation="horizontal" className="h-full min-h-0 w-full min-w-0 flex-1">
			<ResizablePanel id="workbench-main" panelRef={mainPanelRef} minSize="38%" defaultSize="58%" className="workbench-session-pane">
				<div className="flex h-full min-h-0 min-w-0 flex-col">{props.children}</div>
			</ResizablePanel>
			<ResizableHandle withHandle className="workbench-stage-sash" disabled={!props.open} style={!props.open ? { display: "none" } : undefined} />
			<ResizablePanel id="side-chat-split" panelRef={sidePanelRef} collapsible collapsedSize="0%" minSize="28%" defaultSize="42%" className="workbench-content-pane">
				<div ref={sideFrameRef} className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
					{props.open ? props.sidePane : null}
				</div>
			</ResizablePanel>
		</ResizablePanelGroup>
	);
}
