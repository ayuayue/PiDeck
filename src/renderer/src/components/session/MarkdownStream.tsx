import { Fragment, startTransition, memo, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Streamdown, defaultRemarkPlugins, type Components } from "streamdown";
import { code, createCodePlugin } from "@streamdown/code";
import { mermaid } from "@streamdown/mermaid";
import { createMathPlugin } from "@streamdown/math";
import { MarkdownLink, remarkLinkifyPaths } from "./MarkdownLink";
import { MarkdownImage } from "./MarkdownImage";
import { useFileLinkBaseDir } from "./FileLinkBase";
import { resolveMarkdownImageSrc } from "./markdownImageSrc";
import { MarkdownImageGroupProvider, imageCountInChildren } from "./MarkdownImageGroup";
import { localImageUrl } from "../../../../shared/localImage";
import { markdownUrlTransform } from "./MarkdownLinkCore";
import { remarkGfmNoSingleTilde, remarkRecoverBoldAutolinks, remarkRecoverCjkBold, remarkRecoverLocalImages } from "../../utils/markdownPlugins";
import { remarkRecoverInlineLinks } from "../../utils/markdownRecoverInlineLinks";
import { remarkInlineMathGuard } from "../../utils/markdownInlineMath";
import { normalizeMathDelimiters } from "../../utils/normalizeMathDelimiters";
import { UNTRUSTED_MARKDOWN_REHYPE_PLUGINS } from "./markdownSanitize";
import { FormulaCopyLayer } from "./FormulaCopyLayer";
import { useSmoothStream } from "../../utils/useSmoothStream";
import { useDocumentPalette, useDocumentTheme } from "../../hooks/useDocumentTheme";
import { STREAM_LIGHT_MAX_CHARS, STREAM_UNFREEZABLE_MIN_CHARS, SETTLE_FULL_MAX_CHARS, SETTLED_CHUNK_CHARS, shouldRenderStreamPlain, shouldKeepLightOnSettle } from "./markdownStreamPolicy";
// 兼容导出：既有引用与源码契约测试从 MarkdownStream 读阈值常量
export { STREAM_LIGHT_MAX_CHARS } from "./markdownStreamPolicy";
import { PI_TUI_SHIKI_THEMES } from "./markdown/piTuiShikiThemes";
import { IncrementalMarkdownFrontier, splitAnswerSections, splitMarkdownChunks, UNSTABLE_TAIL_BLOCKS } from "./markdown/incrementalMarkdown";
import { createStreamFadeTracker, type StreamFadeTracker } from "./markdown/streamFadePlugin";
import { stabilizeStreamingMarkdownTail } from "./markdown/streamingMarkdownTail";

/**
 * 数学公式插件（KaTeX）。@streamdown/math 默认 singleDollarTextMath: false，
 * 只解析 $$...$$；而 AI 输出行内公式普遍用单美元 $...$（如 $E=mc^2$），
 * 不开则整句原样输出（用户可见的“公式没渲染”）。
 * 开启单美元的安全边界（remark-math 行为）：必须成对的 $...$ 才解析，
 * 单独的 $5、$HOME 等不受影响；成对但内容不是公式的写法（`报价 $5 元，含税 $6 元`）
 * 由 remarkInlineMathGuard 在 mdast 层降级为原文，避免被 KaTeX 当公式渲染（2026-10）。
 */
const mathPlugin = createMathPlugin({ singleDollarTextMath: true });

/**
 * `tui` 配色的代码高亮插件。
 *
 * 代码 token 的颜色是 Shiki 写进 inline style 的，CSS 变量改不动，所以 pi 终端配色下的
 * 高亮只能整块换主题（色板见 markdown/piTuiShikiThemes.ts）。其他配色继续用 @streamdown/code
 * 的内置 `code`，保证未选 tui 配色时零变化。
 */
const piTuiCodePlugin = createCodePlugin({ themes: PI_TUI_SHIKI_THEMES });

// 流式精简插件集合：必须是模块级稳定引用（不能每帧内联 []）——
// pipe 的 useMemo 依赖 resolvedRemarkPlugins，内联新数组会让 pipe 每帧重建，
// FrozenMarkdownChunk 的 memo 比较 props.pipe 引用变化 → 冻结 prefix 每帧全量重解析。
// 行内公式判别挂在这里的原因：plugins.math 流式期间也生效，不同步会让中文货币文本
// 流式中被 KaTeX 渲染、settle 后变回原文，出现可见闪变。
// remarkRecoverLocalImages 必须同时在流式集合里：带空格的本地图片路径在流式中
// 就是一行原始 `![..](..)` 文本，settle 后才变图的话等于「图晚一拍出现」。
// remarkRecoverInlineLinks 同理：带空格本地路径的 `[text](path)` 链接在流式中同样是
// 一行原始语法，晚一拍出现会让链接文字「先散架后合拢」，用户感知是文字在抖。
const NO_STREAM_REMARK_PLUGINS: Parameters<typeof Streamdown>[0]["remarkPlugins"] = [remarkInlineMathGuard, remarkRecoverLocalImages, remarkRecoverInlineLinks, remarkRecoverCjkBold];
const NO_STREAM_REHYPE_PLUGINS: Parameters<typeof Streamdown>[0]["rehypePlugins"] = [];

/**
 * 纯文本兜底路径的拆分渲染（2026-08 内存/CPU 治理）。
 *
 * 背景：超长/不可冻结流式文本回退为单个 whitespace-pre-wrap 文本节点时，
 * 每次内容到达都整体替换文本节点 → Chromium 对整段重新断行（layout O(n)），
 * 大文本（100K+）下主线程被排满 → IPC 消息积压 → 渲染进程原生内存 GB 级爬升。
 *
 * 方案：按 4K 步长把文本切成「冻结段（memo 稳定字符串）+ 活动段（≤4K）」。
 * 冻结段只在跨过 4K 步进时变更一次文本节点（均摊 O(1)），活动段每帧最多
 * 变更 4K 字符；纯文本在中途切分视觉上不可见（无块结构），无接缝问题。
 */
const PLAIN_SPLIT_STEP = 4_096;

const PlainStreamSplit = memo(function PlainStreamSplit(props: { text: string }) {
	const text = props.text;
	// 冻结段字符串缓存：split 未跨步进且缓存片段仍是当前文本前缀时复用上次
	// 切片对象，避免每帧新分配大字符串（slice 会产生引用父串的 SlicedString，
	// 阻碍旧串回收）。前缀校验兜底非追加替换/收缩（冻结段必须随内容重切，
	// 否则会显示过期文本）。
	const frozenCacheRef = useRef<{ split: number; text: string }>({ split: 0, text: "" });
	const split = Math.floor(text.length / PLAIN_SPLIT_STEP) * PLAIN_SPLIT_STEP;
	let frozenText = frozenCacheRef.current.text;
	if (frozenCacheRef.current.split !== split || !text.startsWith(frozenText)) {
		frozenText = text.slice(0, split);
		frozenCacheRef.current = { split, text: frozenText };
	}
	return (
		<div className="whitespace-pre-wrap break-words">
			{split > 0 && <span data-md-plain-frozen="1">{frozenText}</span>}
			<span data-md-plain-live="1">{text.slice(split)}</span>
		</div>
	);
});

/**
 * Streamdown 渲染管线（唯一 markdown 引擎）。
 *
 * 内置能力（由 streamdown 官方插件接管，不再自研）：
 * - 代码高亮：@streamdown/code（shiki 3.x JS 引擎 + 按语言懒加载；行号/复制/下载由
 *   streamdown 内置外壳提供，观感由 streamdownChrome.css（utilities 层）压掉官方双层皮；
 *   2026-08 曾因全语言常驻移除，恢复时按 memory-profile 复测）
 * - 数学公式：@streamdown/math（KaTeX，$...$/$$...$$）
 * - mermaid 图表：@streamdown/mermaid（```mermaid 代码块 → 交互式 SVG + 全屏/缩放/下载控件）
 * - 表格：GFM + 内建复制/下载（CSV/TSV/Markdown）控件
 * - HTML 标签：raw 渲染后走 markdownSanitize.ts 的白名单（未知标签剥掉、危险子树整棵丢弃）
 *
 * 有意保留的项目能力（streamdown 无对应内置或桌面语义不同）：
 * - a 仍走 MarkdownLink：file:// 本地路径可点击打开、外链经 onOpenExternal
 *   走系统浏览器（linkSafety 内置的「打开」用 window.open，桌面端不可用）；
 *   危险协议（javascript:/data:）由 urlTransform 拦截
 * - cytoscape / wardley 图表：streamdown 只有 mermaid，经 plugins.renderers
 *   注册自定义渲染器保留（见 MarkdownDiagramRenderers）
 * - img 走 MarkdownImage：本地路径解析（盘符/相对 cwd/file://）、懒加载、限高、
 *   点击放大、失败降级为「失败文案 + alt/原路径」，不在正文里裸渲染 <img>
 *
 * 流式冻结（学 dsh IncrementalMarkdownParser）：
 * - 追加文本只重塑解析前沿，prefix 用 generation+offset 钉 key，只重解析尾部
 *   UNSTABLE_TAIL_BLOCKS 个内容块；settle 后整篇一次渲染自愈跨边界链接/脚注。
 * - 不替换 Streamdown，不引入 marked。
 *
 * 注：plugins 传参处对第三方边界类型做了收窄（streamdown 官方组合用法）。
 */
type StreamdownPipe = {
	isAnimating?: boolean;
	remarkPlugins: Parameters<typeof Streamdown>[0]["remarkPlugins"];
	rehypePlugins: Parameters<typeof Streamdown>[0]["rehypePlugins"];
	urlTransform: (url: string, key: string) => string;
	plugins: Parameters<typeof Streamdown>[0]["plugins"];
	mermaid: Parameters<typeof Streamdown>[0]["mermaid"];
	components: Components;
};

/**
 * 单段 Streamdown。text 不变时 memo bailout，冻结前缀每帧零解析。
 * key 由调用方用 generation+offset 钉住，非 append 时整段重建。
 */
const FrozenMarkdownChunk = memo(function FrozenMarkdownChunk(props: { text: string; frozen?: boolean; pipe: StreamdownPipe }) {
	return (
		<div data-md-frozen={props.frozen ? "1" : "0"} className="contents">
			<Streamdown mode="static" isAnimating={props.pipe.isAnimating} remarkPlugins={props.pipe.remarkPlugins} rehypePlugins={props.pipe.rehypePlugins} urlTransform={props.pipe.urlTransform} plugins={props.pipe.plugins} mermaid={props.pipe.mermaid} components={props.pipe.components}>
				{props.text}
			</Streamdown>
		</div>
	);
});
// 同一帧收到很多相交通知时，只预排一个远区块。近区和图片导出不排队。
const answerQueue = new Set<() => void>();
let answerFrame = 0;
function drainAnswers() {
	answerFrame = 0;
	const next = answerQueue.values().next().value;
	if (!next) return;
	answerQueue.delete(next);
	startTransition(next);
	if (answerQueue.size) answerFrame = requestAnimationFrame(drainAnswers);
}

// 同一时间线的近区决定在一次提交执行，而不是给每个分节同步提交一次。
const urgentByRoot = new WeakMap<Element, { observer: IntersectionObserver; callbacks: Map<Element, () => void> }>();
function watchUrgentAnswer(root: Element, node: Element, reveal: () => void) {
	let state = urgentByRoot.get(root);
	if (!state) {
		const callbacks = new Map<Element, () => void>();
		const observer = new IntersectionObserver(
			(entries) => {
				const ready = entries.flatMap((entry) => {
					const callback = callbacks.get(entry.target);
					return callback && entry.isIntersecting && entry.target.hasAttribute("data-answer-pending") ? [callback] : [];
				});
				if (!ready.length) return;
				flushSync(() => {
					for (const callback of ready) {
						answerQueue.delete(callback);
						callback();
					}
				});
			},
			{ root, rootMargin: "600px 0px" },
		);
		state = { observer, callbacks };
		urgentByRoot.set(root, state);
	}
	const { observer, callbacks } = state;
	callbacks.set(node, reveal);
	observer.observe(node);
	return () => {
		callbacks.delete(node);
		observer.unobserve(node);
		if (!callbacks.size) urgentByRoot.delete(root);
	};
}

/** 按实际像素距离回收纯文本/数学排版。保留原文和实测高度，不回收交互组件或选区。 */
const AnswerSection = memo(function AnswerSection(props: { text: string; pipe: StreamdownPipe }) {
	const ref = useRef<HTMLDivElement>(null);
	const [height, setHeight] = useState<number | null>(0);
	useEffect(() => {
		const node = ref.current;
		if (!node) return;
		const root = node.closest(".message-timeline");
		const reveal = () => setHeight(null);
		if (!root || typeof IntersectionObserver === "undefined") {
			reveal();
			return;
		}
		const nearby = new IntersectionObserver(
			(entries) => {
				const entry = entries.at(-1);
				if (!entry) return;
				if (!entry.isIntersecting) {
					answerQueue.delete(reveal);
					return;
				}
				if (!node.hasAttribute("data-answer-pending")) return;
				answerQueue.add(reveal);
				if (!answerFrame) answerFrame = requestAnimationFrame(drainAnswers);
			},
			{ root, rootMargin: "1600px 0px" },
		);
		const stopUrgent = watchUrgentAnswer(root, node, reveal);
		const distant = new IntersectionObserver(
			(entries) => {
				const entry = entries.at(-1);
				if (!entry) return;
				if (entry.isIntersecting || !entry.rootBounds?.height || !entry.boundingClientRect.height || node.hasAttribute("data-answer-pending")) return;
				if (node.querySelector("pre, img, video, button:not([data-math-copy-btn]), input, iframe, details, :focus") || document.getSelection()?.containsNode(node, true)) return;
				setHeight(entry.boundingClientRect.height);
			},
			{ root, rootMargin: "3200px 0px" },
		);
		nearby.observe(node);
		distant.observe(node);
		node.addEventListener("pideck:render-answer", reveal);
		return () => {
			answerQueue.delete(reveal);
			node.removeEventListener("pideck:render-answer", reveal);
			nearby.disconnect();
			stopUrgent();
			distant.disconnect();
		};
	}, [props.text, height === null]);
	return (
		<div ref={ref} className="answer-section" data-answer-pending={height === null ? undefined : ""} style={height ? { height, overflow: "clip" } : undefined}>
			{height === null ? <FrozenMarkdownChunk {...props} /> : <div className="whitespace-pre-wrap">{props.text}</div>}
		</div>
	);
});

export const MarkdownStream = memo(function MarkdownStream(props: {
	answer?: boolean;
	text: string;
	isStreaming?: boolean;
	/**
	 * 非激活栏暂停：冻结打字机与 Markdown 重排，保持轻量渲染（不做 settle 全量高亮）。
	 * 恢复时由 useSmoothStream 一次性对齐到最新文本，再按空闲调度补全量渲染。
	 */
	paused?: boolean;
	/**
	 * 可见但未聚焦（非焦点分屏）：停打字机，文本随上游 1s 粗刷新跳变；
	 * 不做 settle 全量高亮，等聚焦后再补。
	 */
	background?: boolean;
	onOpenExternal: (url: string, forceSystem?: boolean) => void;
	/**
	 * 会话内文件链接打开（path 为规范化后的绝对/可解析路径；line 为可选的
	 * `path:line` 位置标记，打开后应滚动定位到该行）。
	 */
	onOpenFile?: (path: string, line?: number) => void;
	/** 静态 Markdown 场景（FileDiffViewer/ScratchPad）可覆盖默认插件 */
	remarkPlugins?: Parameters<typeof Streamdown>[0]["remarkPlugins"];
	rehypePlugins?: Parameters<typeof Streamdown>[0]["rehypePlugins"];
	urlTransform?: (url: string) => string;
	components?: Parameters<typeof Streamdown>[0]["components"];
	/** 是否禁用图表/代码高亮等重型渲染（静态小场景如更新日志可关以省内存） */
	light?: boolean;
}) {
	// 订阅式读主题（2027-02 修正）：直读 dataset 拿不到切主题后的变化，mermaid
	// 配置会保持旧明暗档直到下次无关重渲染。观察器见 hooks/useDocumentTheme。
	const isDark = useDocumentTheme() === "dark";
	// 配色（data-palette）同样是 root 属性，需要订阅才能跟着切换代码高亮色板。
	const palette = useDocumentPalette();
	// 逐字打字机：默认参数见 useSmoothStream（16ms / 每帧最多 10 字；长文本按长度再降频）。
	const { displayedContent } = useSmoothStream({
		content: props.text,
		isStreaming: Boolean(props.isStreaming),
		paused: Boolean(props.paused),
		background: Boolean(props.background),
	});
	// 暂停/后台时即使 isStreaming 已经变 false 也继续用 displayedContent：
	// 流可能在暂停期间结束，此时直接读 props.text 会把全文一次性铺出来，暂停失效。
	// displayedContent 由 useSmoothStream 冻结在暂停瞬间 / 按粗刷新推进，恢复时一次性追平。
	const rawDisplayText = props.paused || props.background ? displayedContent : props.isStreaming ? displayedContent : props.text;
	// 在分块前统一分隔符，避免公式跨冻结边界；消息原文与复制内容不改写。
	const displayText = useMemo(() => normalizeMathDelimiters(rawDisplayText), [rawDisplayText]);
	const isStreamingNow = Boolean(props.isStreaming);
	// 流式期间走轻量渲染：跳过代码高亮/mermaid/数学等重插件，只跑 marked 核心解析，
	// 否则 30fps 逐字渲染会让插件管线（每帧全量树遍历）占满主线程，React concurrent
	// 把多帧 setState 合并提交 → DOM 一帧蹦多字（所以流式期间只跑轻量渲染）。
	// 流结束 isStreaming 变 false 后，全量渲染（高亮/mermaid/表格/元素树）是一次
	// 实测 70-100ms 的同步长任务：若发生在用户滚动/交互期间会造成可见卡顿与滚动跳动。
	// 因此 settle 后先保持流式末帧的轻量渲染，requestIdleCallback 空闲时再切全量
	// （timeout 兜底防永久延迟）。静态场景（从未流式，如 FileDiffViewer）分屏打开时，旁边
	// 常是正在流式渲染的会话：小文档立即全量无可感卡顿；大文档（>40K）同样走 idle
	// 调度，避免 shiki 全量高亮与会话流式渲染抢主线程（2027-02 分屏卡顿修复）。
	const wasStreamingRef = useRef(false);
	// 已完成的历史正文直接进入最终渲染，避免翻页时先挂冻结树再整棵替换，导致公式重复排版和锚点漂移。
	const [settleFull, setSettleFull] = useState(() => !isStreamingNow && !props.paused && !props.background && displayText.length <= STREAM_LIGHT_MAX_CHARS);
	const effectiveLight = props.light || isStreamingNow || !settleFull || Boolean(props.paused) || Boolean(props.background) || shouldKeepLightOnSettle(props.text.length);
	useEffect(() => {
		// 暂停/后台不调度 settle 全量：非激活栏做 shiki/mermaid 同步长任务只会和
		// 激活栏的流式渲染抢主线程。恢复后本 effect 重新运行，再按空闲调度补全量。
		if (props.paused || props.background) return;
		if (isStreamingNow) {
			// 新一轮流式：复位，等待下次 settle 再调度全量
			wasStreamingRef.current = true;
			setSettleFull(false);
			return;
		}
		if (!wasStreamingRef.current) {
			// 静态场景（从未流式）：小文档（≤40K）立即全量；大文档首帧先轻量渲染，
			// 空闲再补全量高亮（与流式 settle 同款调度）。首帧轻量期间 frozenSplit
			// 走冻结切分渲染，文本立即可读可滚，不是白屏。
			if (displayText.length <= STREAM_LIGHT_MAX_CHARS) {
				setSettleFull(true);
				return;
			}
		} else {
			wasStreamingRef.current = false;
		}
		const schedule = () => setSettleFull(true);
		const id = typeof window.requestIdleCallback === "function" ? window.requestIdleCallback(schedule, { timeout: 1500 }) : window.setTimeout(schedule, 50);
		return () => {
			if (typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(id);
			else window.clearTimeout(id);
		};
	}, [isStreamingNow, props.paused, props.background]);
	// ── 冻结切分必须先于 streamPlain：不可冻结（prefixEnd=0）时需要据此回退纯文本 ──
	// 每条 MarkdownStream 实例跟一段流：非 append 升 generation，冻结节点整段重建。
	// settle 等待全量渲染期间（settleFull=false）继续用冻结渲染展示完整文本（轻量插件），
	// 空闲调度切全量后（usingFrozen=false）才 reset frontier。
	const frontierRef = useRef<IncrementalMarkdownFrontier | undefined>(undefined);
	if (!frontierRef.current) frontierRef.current = new IncrementalMarkdownFrontier();
	const usingFrozen = isStreamingNow || !settleFull || Boolean(props.paused) || Boolean(props.background);
	const frozenSplit = usingFrozen && !props.light && displayText.length <= STREAM_LIGHT_MAX_CHARS ? frontierRef.current.update(displayText) : undefined;
	if (!usingFrozen) frontierRef.current.reset();
	// 流式纯文本兜底（长度单调递增，一旦触发保持到 settle，不会反复横跳）：
	// 1. 整体超长（>40K）：marked 解析成本线性增长，流式期间回退纯文本；
	// 2. 不可冻结（未闭合代码围栏等，prefixEnd=0）且超过小阈值：每帧都是全量
	//    重渲染（大代码块流式输出时 GC 追不上，原生内存实测 200-450MB/min 爬升），
	//    同样回退纯文本，settle 后一次全量渲染。
	const streamPlain = (isStreamingNow && displayText.length > STREAM_LIGHT_MAX_CHARS) || (frozenSplit !== undefined && frozenSplit.prefixEnd === 0 && displayText.length > STREAM_UNFREEZABLE_MIN_CHARS);
	// ── settled 长文渐进分块（2026-10-27「展开全文」秒级冻结事故）──
	// >40K 的 settled 文本本来走「单次全量 Streamdown」（frozenSplit 因超长为 undefined），
	// 205KB 一次 commit 是秒级冻结。改为按顶层块切成 ≈32K 的组：首组同步出（秒开开头），
	// 其余组 rIC 每次挂一组（每次 commit 几毫秒），总 DOM 与不分块时完全一致。
	// 已挂块经 FrozenMarkdownChunk memo（key 钉 index+start），后续挂载零重解析。
	// light（更新日志等轻插件场景）同样适用：light 只省重插件，marked 解析 + sanitize
	// + commit 的成本照旧，125KB 的 changelog 全文单次 commit 一样卡（2026-10-27 更新日志）。
	const settledChunks = useMemo(() => {
		if (isStreamingNow || streamPlain || displayText.length <= STREAM_LIGHT_MAX_CHARS) return undefined;
		return splitMarkdownChunks(displayText, SETTLED_CHUNK_CHARS);
	}, [isStreamingNow, streamPlain, displayText]);
	const [mountedChunkCount, setMountedChunkCount] = useState(1);
	useEffect(() => {
		setMountedChunkCount(1);
	}, [settledChunks]);
	useEffect(() => {
		// 暂停中只保留首块（首块已在同步路径挂出），其余块等恢复后再按空闲逐块挂载：
		// 非激活栏不应该在后台持续做大文本解析 + DOM commit。
		if (!settledChunks || mountedChunkCount >= settledChunks.length || props.paused || props.background) return;
		let cancelled = false;
		const schedule = typeof window.requestIdleCallback === "function" ? (callback: () => void) => window.requestIdleCallback(callback, { timeout: 400 }) : (callback: () => void) => window.setTimeout(callback, 32);
		const cancel = typeof window.cancelIdleCallback === "function" ? (handle: number) => window.cancelIdleCallback(handle) : (handle: number) => window.clearTimeout(handle);
		const handle = schedule(() => {
			if (!cancelled) setMountedChunkCount((current) => Math.min(current + 1, settledChunks.length));
		});
		return () => {
			cancelled = true;
			cancel(handle);
		};
	}, [settledChunks, mountedChunkCount, props.paused, props.background]);
	// 流式中精简插件：gfm/codeMeta/linkifyPaths 与 math 等插件都留到静态渲染；
	// 外部显式传入的插件（FileDiffViewer 等场景）不受流式精简影响。
	const resolvedRemarkPlugins = isStreamingNow ? NO_STREAM_REMARK_PLUGINS : (props.remarkPlugins ?? [remarkGfmNoSingleTilde, remarkRecoverBoldAutolinks, remarkInlineMathGuard, remarkRecoverLocalImages, remarkRecoverInlineLinks, remarkRecoverCjkBold, defaultRemarkPlugins.codeMeta, remarkLinkifyPaths]);
	const resolvedRehypePlugins = isStreamingNow ? NO_STREAM_REHYPE_PLUGINS : (props.rehypePlugins ?? UNTRUSTED_MARKDOWN_REHYPE_PLUGINS);
	// 显式 Components 标注：让 a 的 props 走上下文类型推断（streamdown 的
	// Components 是「具名槽位 | 索引签名」联合，直接内联会触发索引签名分支的类型不兼容）
	// useMemo 依赖回调 props：回调引用变化时 components 重建，streamElement 随之重建，
	// 闭包不会捕获过期回调（比裸对象 + eslint-disable 的做法依赖链完整）。
	// 公式复制不再走 p 层拦截：rehype-katex 产物不进组件 map，p 层只能覆盖
	// “单个行内公式独占一段”的罕见场景；改为 FormulaCopyLayer 事件委托浮层。
	const components: Components = useMemo(
		() =>
			props.components ?? {
				a: (linkProps) => <MarkdownLink {...(linkProps as unknown as React.AnchorHTMLAttributes<HTMLAnchorElement>)} onOpenExternal={props.onOpenExternal} onOpenFile={props.onOpenFile} />,
				// 图片统一走 MarkdownImage（懒加载/限高/点击放大/失败降级），不要在组件里直接渲染 img
				img: (imageProps) => <MarkdownImage destination={imageProps.src ?? ""} alt={imageProps.alt ?? ""} />,
				// 同段多图：属性会被 rehype-sanitize 剥掉，只能在 p 这一层数出子级图片数、经 context 传下去
				p: (paragraphProps) => (
					<MarkdownImageGroupProvider count={imageCountInChildren(paragraphProps.node)}>
						<p>{paragraphProps.children}</p>
					</MarkdownImageGroupProvider>
				),
			},
		[props.components, props.onOpenExternal, props.onOpenFile],
	);
	// 图片 URL 在 urlTransform 这一步就解析完（流式/hast 之后就只剩「能加载的地址」）：
	// - 本地路径（盘符/相对/畸形空格）在组件之外变成 pideck-file://，否则可能被后面的
	//   URL 规范化/清洗环节静默丢掉，到组件里只剩空串（那种 bug 表现为「图不显示且没有报错」）；
	// - 解不出就返回空串，MarkdownImage 会降级成 alt 文本，不会出现空 src 白图。
	const baseDir = useFileLinkBaseDir();
	const urlTransform = useMemo(() => {
		const fallback = props.urlTransform ?? markdownUrlTransform;
		const streaming = Boolean(props.isStreaming);
		return (url: string, key: string) => {
			if (key !== "src") return fallback(url);
			const resolved = resolveMarkdownImageSrc(url, { baseDir, toLocalUrl: localImageUrl }) ?? "";
			// 流式时不解析本地图：路径正写到一半（`C:\Users\a` → `.png`）会打空请求，
			// 还会先闪一下「加载失败」。settle 后一次性解析（dsh 同样在 streaming 期间
			// 跳过本地路径）。远程图不受影响。
			return streaming && resolved.startsWith("pideck-file:") ? "" : resolved;
		};
	}, [baseDir, props.isStreaming, props.urlTransform]);
	const pipe: StreamdownPipe = useMemo(
		() => ({
			// 流式期间也用 static 模式（同步渲染）。streamdown 的 streaming 模式
			// 内部用 useTransition 低优先级更新块，React 会把多帧 transition 合并提交 →
			// DOM 一帧跳多帧步进（视觉蹦字）；static 模式是同步提交，每帧独立渲染，
			// DOM 增量 = useSmoothStream 每帧步进，不会被 transition 合并成跳帧。
			isAnimating: props.isStreaming,
			remarkPlugins: resolvedRemarkPlugins,
			rehypePlugins: resolvedRehypePlugins,
			urlTransform,
			plugins: (effectiveLight
				? { math: mathPlugin }
				: {
						code: palette === "tui" ? piTuiCodePlugin : code,
						mermaid,
						math: mathPlugin,
					}) as Parameters<typeof Streamdown>[0]["plugins"],
			mermaid: {
				config: {
					// 亮色用 neutral（灰阶）而非 default（紫色节点）：默认紫与界面中性色系格格不入。
					theme: isDark ? "dark" : "neutral",
					securityLevel: "strict",
				},
			},
			components,
		}),
		[components, props.isStreaming, effectiveLight, resolvedRemarkPlugins, resolvedRehypePlugins, urlTransform, isDark, palette],
	);
	// 仅在活跃流式尾部启用出字淡入（冻结 prefix 与 settled 保持 0 span，不破坏 memo 与 TPS）。
	const streamFadeActive = isStreamingNow && !streamPlain && !props.paused && !props.background && !props.light && !props.rehypePlugins;
	const streamFadeRef = useRef<StreamFadeTracker | undefined>(undefined);
	if (streamFadeActive && !streamFadeRef.current) streamFadeRef.current = createStreamFadeTracker();
	const streamFadePlugins = streamFadeRef.current?.sync(streamFadeActive, frozenSplit ? `${frozenSplit.generation}:${frozenSplit.prefixEnd}` : "0:0", displayText.length > 24);
	const tailPipe = useMemo(() => (streamFadePlugins ? { ...pipe, rehypePlugins: streamFadePlugins as unknown as Parameters<typeof Streamdown>[0]["rehypePlugins"] } : pipe), [pipe, streamFadePlugins]);
	const sections = useMemo(() => (props.answer && !isStreamingNow && !settledChunks ? splitAnswerSections(displayText) : undefined), [props.answer, isStreamingNow, settledChunks, displayText]);
	// 冻结切分与 streamPlain 已在上面（settle effect 之后）先行计算，
	// 此处直接消费 frozenSplit：节流窗口内 displayText 不变时 useMemo 返回
	// 同一 element 引用，React 直接 bailout，Streamdown 子树（含 marked 解析）完全跳过。
	const streamElement = useMemo(() => {
		if (sections) return sections.map((section) => <AnswerSection key={section.start} text={section.text} pipe={pipe} />);
		if (streamPlain) {
			// 超长兜底：流式期间纯文本节点（主线程只做字符串切片），
			// 排版交给容器 markdown-body（pre-wrap 语义由此处补上）。
			// 冻结/活动两段拆分：每帧 layout 成本 ≤4K 字符，不随全文增长。
			return <PlainStreamSplit text={displayText} />;
		}
		// settled 长文：渐进分块挂载（frozen=0——data-md-frozen 归零是 e2e 判定
		// 「全量渲染已提交」的语义，流式冻结路径专属，settled 块不冒充）。
		if (settledChunks) {
			return (
				<Fragment>
					{settledChunks.slice(0, mountedChunkCount).map((chunk, index) => (
						<FrozenMarkdownChunk key={`${index}:${chunk.start}`} text={chunk.text} pipe={pipe} />
					))}
				</Fragment>
			);
		}
		// settle 后整篇一次渲染：自愈跨冻结边界的链接/脚注/表格，并恢复高亮插件。
		if (!frozenSplit || frozenSplit.prefixEnd === 0) {
			const tailText = streamFadeActive ? stabilizeStreamingMarkdownTail(displayText) : displayText;
			return (
				<Streamdown mode="static" isAnimating={tailPipe.isAnimating} remarkPlugins={tailPipe.remarkPlugins} rehypePlugins={tailPipe.rehypePlugins} urlTransform={tailPipe.urlTransform} plugins={tailPipe.plugins} mermaid={tailPipe.mermaid} components={tailPipe.components}>
					{tailText}
				</Streamdown>
			);
		}
		// 流式冻结：prefix 用 generation+offset 钉 key，tail 每帧重解析（UNSTABLE_TAIL_BLOCKS）。
		const tailText = streamFadeActive ? stabilizeStreamingMarkdownTail(frozenSplit.tail) : frozenSplit.tail;
		return (
			<Fragment>
				<FrozenMarkdownChunk key={`${frozenSplit.generation}:0`} text={frozenSplit.prefix} frozen pipe={pipe} />
				<FrozenMarkdownChunk key={`${frozenSplit.generation}:${frozenSplit.prefixEnd}`} text={tailText} pipe={tailPipe} />
			</Fragment>
		);
	}, [displayText, frozenSplit, pipe, streamPlain, streamFadeActive, tailPipe, settledChunks, mountedChunkCount, sections]);
	return (
		<Fragment>
			{streamElement}
			<FormulaCopyLayer />
		</Fragment>
	);
});
