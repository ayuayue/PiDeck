import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { MessageScroller, type MessageScrollerScrollApi } from "../../src/renderer/src/components/agents/message-scroller";
import { Collapsible, CollapsibleContent } from "../../src/renderer/src/components/ui-shadcn/collapsible";
import { VirtualRunList } from "../../src/renderer/src/components/session/timeline/VirtualRunList";
import { animateExecutionReveal } from "../../src/renderer/src/components/session/turn/executionReveal";
import "../../src/renderer/src/styles.css";

type Run = { id: string; kind: "agent"; index: number };

function Fold({ run }: { run: Run }) {
	const [open, setOpen] = useState(false);
	const [mounted, setMounted] = useState(open);
	const detailsRef = useRef<HTMLDivElement | null>(null);
	const cancelRef = useRef<(() => void) | null>(null);
	useEffect(() => {
		if (open) setMounted(true);
	}, [open]);
	useEffect(
		() => () => {
			cancelRef.current?.();
			cancelRef.current = null;
		},
		[],
	);
	useLayoutEffect(() => {
		if (!open) return;
		const block = detailsRef.current;
		if (!block) return;
		cancelRef.current?.();
		cancelRef.current = animateExecutionReveal({ block });
		return () => {
			cancelRef.current?.();
			cancelRef.current = null;
		};
	}, [open]);
	return (
		<Collapsible open={open} className="execution-summary">
			<button type="button" data-testid={`toggle-${run.index}`} className="execution-summary-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
				执行过程 #{run.index}
			</button>
			{(open || mounted) && (
				<CollapsibleContent ref={detailsRef} inert={!open} motionClassName="motion-safe:data-[state=open]:animate-pideck-execution-expand motion-safe:data-[state=closed]:animate-pideck-execution-collapse" className="execution-summary-details data-[state=open]:overflow-visible">
					<div>
						{Array.from({ length: 40 }, (_, index) => (
							<div key={index} className="min-h-7 py-0.5 text-chat-row">
								第 {index + 1} 步：读取文件并运行检查命令
							</div>
						))}
						<button type="button" className="execution-summary-collapse" onClick={() => setOpen(false)}>
							收起
						</button>
					</div>
				</CollapsibleContent>
			)}
		</Collapsible>
	);
}

function RunView({ run }: { run: Run }) {
	return (
		<div className="mb-6 min-w-0">
			<div data-testid={`run-${run.index}`}>轮次 #{run.index} 内容占位</div>
			<div style={{ height: 220 }} className="text-chat-row">
				正文占位
			</div>
			<Fold run={run} />
			<div style={{ height: 160 }} className="text-chat-row">
				最终回答占位
			</div>
		</div>
	);
}

const RUNS: Run[] = Array.from({ length: 10 }, (_, index) => ({ id: `run-${index}`, kind: "agent", index }));

function Fixture() {
	const scrollRef = useRef<HTMLElement | null>(null);
	const scrollApi = useRef<MessageScrollerScrollApi | null>(null);
	const [following, setFollowing] = useState(false);
	const [, setTick] = useState(0);
	useEffect(() => {
		const t1 = window.setTimeout(() => setTick((v) => v + 1), 80);
		const t2 = window.setTimeout(() => {
			const scroller = scrollRef.current;
			if (!scroller) return;
			// 把虚拟区里的第 3 轮滚到视口上部（该轮在虚拟区：10 轮 - 尾部 3 轮真实渲染）。
			scrollApi.current?.restoreAt(3 * 460 - 60);
			(scroller as HTMLElement & { __ready?: boolean }).__ready = true;
		}, 320);
		return () => {
			window.clearTimeout(t1);
			window.clearTimeout(t2);
		};
	}, []);
	return (
		<main className="mx-auto flex w-full max-w-[760px] flex-col gap-2 p-4">
			<div style={{ height: 500 }}>
				<MessageScroller className="h-full" viewportClassName="message-timeline" smooth={false} followOutput={following} onFollowChange={setFollowing} scrollApiRef={scrollApi} viewportRef={scrollRef}>
					<div className="message-list min-w-0 w-full">
						<VirtualRunList<Run> runs={RUNS} scrollRef={scrollRef} cacheKey="fixture" following={following} renderRun={(run) => <RunView run={run} />} getRunId={(run) => run.id} isAgentRun={() => true} isRenderable={() => true} />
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
