import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { MessageScroller, type MessageScrollerScrollApi } from "../../src/renderer/src/components/agents/message-scroller";
import { MessageScrollerGeometryContext, usePauseSessionFollow } from "../../src/renderer/src/components/agents/message-scroller-context";
import { Collapsible, CollapsibleContent } from "../../src/renderer/src/components/ui-shadcn/collapsible";
import { animateExecutionReveal, shouldKeepFollowingOnExpand } from "../../src/renderer/src/components/session/turn/executionReveal";
import "../../src/renderer/src/styles.css";

const params = new URLSearchParams(location.search);
const virtual = params.has("virtual");
const paused = params.has("paused");
const live = params.has("live");
const rows = Number(params.get("rows") ?? 40);
const viewportHeight = Number(params.get("vh") ?? 500);
const belowHeight = Number(params.get("below") ?? 40);

declare global {
	interface Window {
		__followEvents?: boolean[];
		__samples?: number[];
		__row?: { scrollApi: MessageScrollerScrollApi | null };
	}
}
window.__followEvents = [];
window.__samples = [];

/** 复刻 TurnRow 外层「执行过程」折叠的最小宿主：同一套 Collapsible / 几何上下文 / 决策接线。 */
function Fold(props: { liveLatest: boolean }) {
	const geometry = useContext(MessageScrollerGeometryContext);
	const pauseSessionFollow = usePauseSessionFollow();
	const [open, setOpen] = useState(false);
	// 与 TurnRow 一致：历史行首次挂载不挂折叠内容；首次打开后才常驻（Radix 会压制首开 keyframes）。
	const [mounted, setMounted] = useState(open);
	useEffect(() => {
		if (open) setMounted(true);
	}, [open]);
	const detailsRef = useRef<HTMLDivElement | null>(null);
	const cancelRef = useRef<(() => void) | null>(null);
	const pendingRef = useRef<{ following: boolean; at: number } | null>(null);
	useEffect(
		() => () => {
			cancelRef.current?.();
			cancelRef.current = null;
		},
		[],
	);
	const setOpenFromUser = (next: boolean) => {
		cancelRef.current?.();
		cancelRef.current = null;
		if (next) {
			pendingRef.current = { following: geometry?.isFollowing?.() === true, at: Date.now() };
		} else {
			pendingRef.current = null;
			pauseSessionFollow();
		}
		setOpen(next);
	};
	useLayoutEffect(() => {
		const pending = pendingRef.current;
		if (!open || !pending) return;
		pendingRef.current = null;
		if (Date.now() - pending.at > 1000) return;
		const scroller = geometry?.scrollRef.current;
		const block = detailsRef.current;
		if (!scroller || !block || !geometry) return;
		const scrollerRect = scroller.getBoundingClientRect();
		const blockRect = block.getBoundingClientRect();
		const blockBottom = blockRect.bottom - scrollerRect.top + scroller.scrollTop;
		const belowBlockPx = scroller.scrollHeight - blockBottom;
		const blockHeightPx = Math.max(blockRect.height, block.scrollHeight);
		const keepFollowing = shouldKeepFollowingOnExpand({
			following: pending.following,
			liveLatest: props.liveLatest,
			virtualRow: block.closest("[data-virtual-run-id]") !== null,
			blockHeightPx,
			belowBlockPx,
			clientHeightPx: scroller.clientHeight,
		});
		if (!keepFollowing) geometry.restoreAt(scroller.scrollTop);
		cancelRef.current?.();
		cancelRef.current = animateExecutionReveal({ block });
	}, [open, geometry, props.liveLatest]);
	useLayoutEffect(() => {
		if (open) return;
		pendingRef.current = null;
		cancelRef.current?.();
		cancelRef.current = null;
	}, [open]);
	const body = (
		<Collapsible open={open} className="execution-summary">
			<button type="button" className="execution-summary-toggle" aria-expanded={open} onClick={() => setOpenFromUser(!open)}>
				执行过程
			</button>
			{(open || mounted) && (
				<CollapsibleContent ref={detailsRef} inert={!open} motionClassName="motion-safe:data-[state=open]:animate-pideck-execution-expand motion-safe:data-[state=closed]:animate-pideck-execution-collapse" className="execution-summary-details data-[state=open]:overflow-visible">
					<div>
						{Array.from({ length: rows }, (_, index) => (
							<div key={index} className="min-h-7 py-0.5 text-chat-row">
								第 {index + 1} 步：读取文件并运行检查命令
							</div>
						))}
						<button type="button" className="execution-summary-collapse" onClick={() => setOpenFromUser(false)}>
							收起
						</button>
					</div>
				</CollapsibleContent>
			)}
		</Collapsible>
	);
	return (
		<div data-testid="fold-block">
			{virtual ? <div data-virtual-run-id="row-1">{body}</div> : body}
			<div data-testid="below" style={{ height: belowHeight }}>
				正在等待响应…
			</div>
		</div>
	);
}

function Fixture() {
	const [following, setFollowing] = useState(true);
	const scrollApi = useRef<MessageScrollerScrollApi | null>(null);
	const onFollowing = (value: boolean) => {
		setFollowing(value);
		window.__followEvents?.push(value);
	};
	useEffect(() => {
		// 初始贴底；paused 模式再模拟读者已上滚/暂停跟底（位置仍能看到折叠头）。
		const timer = window.setTimeout(() => {
			scrollApi.current?.scrollToBottom({ animation: "instant" });
			if (paused) {
				// 模拟读者上滚暂停：把折叠摘要放到视口上部可见处（不触发 Playwright 自动滚动）。
				const scroller = document.querySelector<HTMLElement>(".message-timeline");
				const toggle = document.querySelector<HTMLElement>(".execution-summary-toggle");
				if (scroller && toggle) scrollApi.current?.restoreAt(Math.max(0, toggle.getBoundingClientRect().top + scroller.scrollTop - 140));
			}
		}, 60);
		return () => window.clearTimeout(timer);
	}, []);
	return (
		<main className="mx-auto flex w-full max-w-[760px] flex-col gap-2 p-4">
			<div style={{ height: viewportHeight }}>
				<MessageScroller className="h-full" viewportClassName="message-timeline" smooth followOutput={following} onFollowChange={onFollowing} scrollApiRef={scrollApi}>
					<div className="message-list min-w-0 w-full">
						<div style={{ height: 1500 }}>会话历史正文</div>
						<Fold liveLatest={live} />
					</div>
				</MessageScroller>
			</div>
			<output data-testid="following">{String(following)}</output>
		</main>
	);
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
createRoot(root).render(<Fixture />);
