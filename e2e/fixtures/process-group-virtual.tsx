import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Provider } from "jotai";
import { MessageScroller, type MessageScrollerScrollApi } from "../../src/renderer/src/components/agents/message-scroller";
import { ProcessGroupStep } from "../../src/renderer/src/components/session/turn/ProcessGroupStep";
import { VirtualRunList } from "../../src/renderer/src/components/session/timeline/VirtualRunList";
import type { TurnProcessNode } from "../../src/renderer/src/components/session/timeline/groupTurnProcess";
import { TooltipProvider } from "../../src/renderer/src/components/ui-shadcn/tooltip";
import type { ChatMessage } from "../../src/shared/types";
import "../../src/renderer/src/styles.css";

const noop = () => {};

type Run = { id: string; index: number };

function toolMessages(count: number): ChatMessage[] {
	return Array.from({ length: count }, (_, index) => {
		const output = `output-${index}\n${Array.from({ length: 40 }, (_, line) => `result line ${index}-${line}`).join("\n")}`;
		return {
			id: `tool-${index}`,
			agentId: "process-group-virtual",
			role: "tool",
			text: output,
			timestamp: 1000 + index,
			meta: { toolName: "bash", status: "success", args: { command: `echo step-${index}` }, detailText: output },
		};
	});
}

function RunView({ run, open, onToggle }: { run: Run; open: boolean; onToggle: (open: boolean) => void }) {
	const group = useMemo<TurnProcessNode | null>(() => {
		if (run.index !== 3) return null;
		const messages = toolMessages(20);
		return {
			kind: "group",
			id: "group-target",
			members: messages.map((message) => ({ kind: "tool-entry", id: message.id, group: { kind: "tool-group", id: message.id, messages: [message] } })),
			counts: [{ kind: "commands", count: messages.length }],
			toolCount: messages.length,
			hasThinking: false,
			extensionCount: 0,
		};
	}, [run.index]);
	return (
		<div className="mb-6 min-w-0 px-3">
			<div data-testid={`run-${run.index}`}>轮次 #{run.index} 内容占位</div>
			<div style={{ height: 220 }} className="text-chat-row">
				正文占位
			</div>
			{group?.kind === "group" && <ProcessGroupStep group={group} running={false} open={open} onToggle={onToggle} showThinking={false} onOpenExternal={noop} />}
			<div style={{ height: 160 }} className="text-chat-row">
				最终回答占位
			</div>
		</div>
	);
}

const RUNS: Run[] = Array.from({ length: 10 }, (_, index) => ({ id: `run-${index}`, index }));

function Fixture() {
	const scrollRef = useRef<HTMLElement | null>(null);
	const scrollApi = useRef<MessageScrollerScrollApi | null>(null);
	const [following, setFollowing] = useState(false);
	const [open, setOpen] = useState(false);
	const [ready, setReady] = useState(false);
	useEffect(() => {
		const t1 = window.setTimeout(() => setReady(true), 80);
		const t2 = window.setTimeout(() => {
			const scroller = scrollRef.current;
			if (!scroller) return;
			// 目标轮在虚拟区（10 轮 - 尾部 3 轮真实渲染）：把该轮滚到视口上部。
			scrollApi.current?.restoreAt(3 * 420 - 40);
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
						{ready && <VirtualRunList<Run> runs={RUNS} scrollRef={scrollRef} cacheKey="fixture" following={following} renderRun={(run) => <RunView run={run} open={open && run.index === 3} onToggle={setOpen} />} getRunId={(run) => run.id} isAgentRun={() => true} isRenderable={() => true} />}
					</div>
				</MessageScroller>
			</div>
			<output data-testid="following">{String(following)}</output>
			<output data-testid="open">{String(open)}</output>
		</main>
	);
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
createRoot(root).render(
	<Provider>
		<TooltipProvider>
			<Fixture />
		</TooltipProvider>
	</Provider>,
);
