/**
 * 时间线跳转的目标归一（纯函数 + 极小的 DOM 兜底）。
 *
 * 会话内查找（`search-session`）的命中 id 是**会话文件条目 id**：Go 索引读的是
 * JSONL 行的顶层 `id`，在渲染层消息上落在 `meta.entryId`。而时间线节点/消息的
 * `id` 是投影 id（`${agentId}-history-${entryId}`，见 AgentMessageProjector）。
 * 两者不相等，直接拿命中 id 当消息 id 去查 `[data-message-id]` 永远查不到 →
 * 点击命中「什么都没发生」（2027-02 用户反馈）。这里统一归一：未知空间先按稳定的
 * `entryId` 匹配，再按投影 `messageId` 匹配；显式空间只匹配自己的身份。
 */
/**
 * 从消息 meta 里读条目 id。`ChatMessage.meta` 是 `Record<string, unknown> & I18nDescriptor`，
 * 这里按 `unknown` 收窄（不做 `as` 强转）：非对象 / 没有 entryId / 非字符串一律当没有。
 */
function readEntryId(meta: unknown): string | undefined {
	if (meta === null || typeof meta !== "object" || !("entryId" in meta)) return undefined;
	const entryId = meta.entryId;
	return typeof entryId === "string" && entryId.length > 0 ? entryId : undefined;
}

/**
 * 消息下标 → agent-run 序号（第几条 turn）。窗口锚点只要这一个换算。
 *
 * 为什么单独成一个函数（组 2 列的「两套下标要对同一个数组算」）：
 * `resolveJumpMessageIndex` 给的是 messages 下标，`sliceByRunStarts` 吃的是 run 序号。
 * 换算若散落在调用点，错一位的症状是「跳到上一轮」——看不出是 bug，看着像落位不准。
 * 只留这一处，它可以单测。
 *
 * 返回 -1 表示：目标在该数组里没有（未加载／已被 context_edit 移出展示）。
 * 判据：tests/jumpRunIndex.test.mjs。
 */
export function runIndexOfMessage(runs: ReadonlyArray<{ kind: string; items?: ReadonlyArray<{ id: string; meta?: unknown }> }>, target: { messageId?: string; entryId?: string }): number {
	// 两个 id 空间分开扫，entryId 优先。
	// 事故（组 2 实测）：同一条件里 item.id 与 readEntryId 并列，先命中先返回，
	// 于 messageId 恰好等于另一条 entryId 时锚到错的轮（实测 0，应为 2）。
	const runIndexAt = (predicate: (item: { id: string; meta?: unknown }) => boolean): number => {
		let runIndex = -1;
		for (const run of runs) {
			if (run.kind === "agent-run") runIndex += 1;
			for (const item of run.items ?? []) {
				if (predicate(item)) return runIndex < 0 ? 0 : runIndex;
			}
		}
		return -1;
	};
	if (target.entryId) {
		const byEntry = runIndexAt((item) => readEntryId(item.meta) === target.entryId);
		if (byEntry >= 0) return byEntry;
	}
	if (target.messageId) {
		return runIndexAt((item) => item.id === target.messageId);
	}
	return -1;
}
/**
 * 锚点 run id -> 窗口起点。**找不到返回 undefined（退回尾窗），绝不 clamp 到 0。**
 *
 * 为什么单独一层（组 2 的第 8 件）：runIndexOfMessage 找不到时返回 -1，
 * 而 -1 直接喂 selectTimelineTurnWindow 会走 Math.max(0, -1) -> 0 -> **跳到会话开头**。
 * 那是「跳到别处」那一类，比停在原地糟得多。
 *
 * 真会发生的两类：
 *   context_edit 把那条移出展示
 *   prepend 时基线重算、锚点那轮被合并（stalePrefix 分支把 baseMessages 置空）
 *
 * 策略选「退回尾窗 + 清锚点」（调用方清），不选「保留锚点等下次数据变」：
 * 后者在切会话恢复路径上会留下「锚点在、id 已不在、每帧算一次 -1、每帧退回尾窗」，
 * 表现是「切回来在末尾但回底按钮不亮」—— 状态不一致比「回到底部」更难解释。
 * 收敛成一种：没有锚点就是跟流。
 *
 * 判据：tests/jumpWindowAnchorResolve.test.mjs。
 */
export type AnchorStartRun =
	| { kind: "ok"; startRun: number }
	/** 各空间都没找到：context_edit 移出展示 / 数据还没到 */
	| { kind: "missing" }
	/** 多个空间都命中但指向不同轮：我们的锚点写错了空间，是真 bug */
	| { kind: "conflict"; hits: { run?: number; entry?: number; message?: number } };

export function resolveAnchorStartRun(runs: ReadonlyArray<{ kind: string; id?: string; items?: ReadonlyArray<{ id: string; meta?: unknown }> }>, anchor: { runId?: string; entryId?: string; messageId?: string }): AnchorStartRun {
	// 输入空间必须与名字对齐（组 2 的第 9 件），且三种结局必须可区分（第 10 件）。
	//
	// 为什么不能只返回 number | undefined：undefined 是二义的 ——
	//   missing（数据侧的事，等数据/改数据层）
	//   conflict（我们的锚点写错了空间，是真 bug 却长得像 missing）
	// 两者都退回尾窗，用户看到的都是「点了刻度落到别处」，但修法完全不同。
	// 分开之后，conflict 能打日志计数：频繁出现就说明写锚点那一侧存错了空间。
	const byRunId = (id: string): number | undefined => {
		let runIndex = -1;
		for (const run of runs) {
			if (run.kind === "agent-run") runIndex += 1;
			if (run.id === id) return runIndex < 0 ? 0 : runIndex;
		}
		return undefined;
	};

	const hits: { run?: number; entry?: number; message?: number } = {};
	if (anchor.runId) hits.run = byRunId(anchor.runId);
	if (anchor.entryId) {
		const index = runIndexOfMessage(runs, { entryId: anchor.entryId });
		if (index >= 0) hits.entry = index;
	}
	if (anchor.messageId) {
		const index = runIndexOfMessage(runs, { messageId: anchor.messageId });
		if (index >= 0) hits.message = index;
	}
	const found = [hits.run, hits.entry, hits.message].filter((value) => typeof value === "number") as number[];
	if (found.length === 0) return { kind: "missing" };
	// 多个空间命中但指向不同轮：不猜（不静默取一个）
	if (new Set(found).size > 1) return { kind: "conflict", hits };
	return { kind: "ok", startRun: found[0] };
}

/**
 * 跳转目标的 id 空间。入口拿到 id 时并不知道它属于哪个空间，所以要有 unknown。
 *
 * 为什么不是 { messageId?: string; entryId?: string }（第一版，已回归过）：
 * 那个类型逼调用方在「不知道空间」时猜一个字段。猜 messageId 就把 entryId 那条路剪断 ——
 * 实测 resolveJumpMessageIndex(messages, { messageId: "525018cf" }) 返回 -1，
 * 而旧的两趟实现返回 1。于是 index = -1 -> jumpToMessage 静默 return -> 点任何刻度都不跳。
 *
 * 这是把「未知空间」塞进「已判别空间」的类型错误，不是逻辑错。
 * unknown 的语义：同一个 id 的两种解释，按 entryId（重投影后仍稳定）优先试，命中即用，
 * 不判冲突 —— 它与「两个独立来源指向不同轮」是两件事，后者才是真矛盾
 * （见 resolveAnchorStartRun 的 conflict 分支）。
 */
export type JumpTargetId =
	| { kind: "message"; id: string }
	| { kind: "entry"; id: string }
	/** 入口拿到的不确定空间 id：先 entryId 后 messageId，命中即用 */
	| { kind: "unknown"; id: string };

type JumpMessage = { id: string; meta?: unknown };
type JumpMessageIndex = { entry: Map<string, number>; message: Map<string, number>; indexedLength: number };

/**
 * 按数组身份缓存查找索引，追加时增量更新，截短后重建；
 * 不可变替换会自然创建新的 WeakMap 条目。
 */
const jumpMessageIndexCache = new WeakMap<ReadonlyArray<JumpMessage>, JumpMessageIndex>();

function indexJumpMessage(index: JumpMessageIndex, message: JumpMessage, position: number): void {
	// 保持 findIndex 的首次匹配语义，后续投影不得覆盖。
	if (!index.message.has(message.id)) index.message.set(message.id, position);
	const entryId = readEntryId(message.meta);
	if (entryId && !index.entry.has(entryId)) index.entry.set(entryId, position);
}

function buildJumpMessageIndex(messages: ReadonlyArray<JumpMessage>): JumpMessageIndex {
	const cached = jumpMessageIndexCache.get(messages);
	if (cached && messages.length >= cached.indexedLength) {
		for (let position = cached.indexedLength; position < messages.length; position += 1) {
			indexJumpMessage(cached, messages[position], position);
		}
		cached.indexedLength = messages.length;
		return cached;
	}
	const index: JumpMessageIndex = { entry: new Map(), message: new Map(), indexedLength: 0 };
	for (let position = 0; position < messages.length; position += 1) {
		indexJumpMessage(index, messages[position], position);
	}
	index.indexedLength = messages.length;
	jumpMessageIndexCache.set(messages, index);
	return index;
}

export function resolveJumpMessageIndex(messages: ReadonlyArray<JumpMessage>, target: JumpTargetId): number {
	if (!target.id) return -1;
	const index = buildJumpMessageIndex(messages);
	switch (target.kind) {
		case "entry":
			return index.entry.get(target.id) ?? -1;
		case "message":
			return index.message.get(target.id) ?? -1;
		default:
			// entryId 优先：它是文件里的稳定身份；messageId 是投影 id，重投影会变。
			return index.entry.get(target.id) ?? index.message.get(target.id) ?? -1;
	}
}

/**
 * 落位元素可能被折叠隐藏：轮内中间回答（阶段正文）随「执行过程」折叠区一起
 * `display:none`，几何矩形全为 0；对它 `scrollTop = 0` 等于跳到时间线顶部。
 * 命中不可见时退到所属轮次行（`.turn-row` / `.user-turn`），用户至少落在这一轮，
 * 折叠区就在眼前。
 *
 * 但「几何为 0」有两个来源，混在一起就会在运行时跳到轮顶（2026-12 用户反馈
 * 「运行时跳转是乱的，上下文」）：
 *  1. 折叠隐藏 —— 应退到轮次行；
 *  2. 这一帧还没布局（流式中刚插入的行，rects 也是空）—— 不能退，目标就是它自己，
 *     落位后的 settle 循环会在下一帧按实测漂移补到位。
 * 两者必须分开判，采样交给 DOM，判定留给这个纯函数（判据 tests/jumpScrollAnchorChoice.test.mjs）。
 */
export function chooseJumpScrollAnchor(input: { hasBox: boolean; hiddenByCollapse: boolean }): "element" | "turn-row" {
	// 有盒子就一定没被藏起来：折叠的节点不可能有几何。
	if (input.hasBox) return "element";
	return input.hiddenByCollapse ? "turn-row" : "element";
}

/** 祖先链上是否有明确的折叠隐藏标记。限 20 层：DOM 深到 20 层已不是会话内容区。 */
function isHiddenByCollapse(element: HTMLElement): boolean {
	let node: HTMLElement | null = element;
	for (let depth = 0; node && depth < 20; depth += 1) {
		if (node.hidden) return true;
		if (node.getAttribute("aria-hidden") === "true") return true;
		const style = node.ownerDocument.defaultView?.getComputedStyle(node);
		if (!style) break;
		if (style.display === "none" || style.visibility === "hidden") return true;
		node = node.parentElement;
	}
	return false;
}

export function resolveJumpScrollTarget(element: HTMLElement): HTMLElement {
	const anchor = chooseJumpScrollAnchor({
		hasBox: element.getClientRects().length > 0,
		hiddenByCollapse: isHiddenByCollapse(element),
	});
	if (anchor === "element") return element;
	// closest 的默认泛型返回 Element：这里限定到 HTMLElement（轮次行/用户气泡都是 HTMLElement）
	// 落位优先对齐「用户提问行」：turn-row 往往把前置上下文/执行过程包在里面，
	// 对齐 turn-row 顶部会让提问行落在视口下方（2026-12 e2e 实测偏 349px）。
	return element.closest<HTMLElement>(".user-turn") ?? element.closest<HTMLElement>(".turn-row") ?? element;
}

/**
 * 命中片段在行内的落点。
 *
 * 会话内查找只给得到「哪一条消息」+ 命中处摘要（`SessionSearchMatch.snippet`，见
 * shared/types/session.ts），没有字符偏移。落位若只对齐**消息行顶**，命中的那句话在行内
 * 深处时用户就看不到它——2026-12 真机实测：目标行高 ~3900px、命中在行内 2356px、视口 734px，
 * 跳转后「收敛成功」但命中在屏幕外（这正是「运行时跳转是乱的，上下文」）。
 *
 * 所以用摘要的**词块**在行内反查叶子元素：归一化（去空白与 markdown 记号）后按 ≥4 字切块，
 * 长块优先（更能唯一定位）。找不到就返回 null，调用方退回「按行顶落位」的旧行为——
 * 宁可停在行首，也不要把视口滚到没有命中的地方。
 */
const FOCUS_MARKDOWN_NOISE = /[\s`*_#>|~[\]()]+/g;

function normalizeForFocusMatch(value: string): string {
	return value.replace(FOCUS_MARKDOWN_NOISE, "");
}

/** 摘要切词块：只在「归一化后仍是同一段连续文本」时才可能匹配，所以按非字母数字汉字切。 */
export function splitFocusChunks(focusText: string): string[] {
	return normalizeForFocusMatch(focusText)
		.split(/[^\p{Script=Han}\p{L}\p{N}]+/u)
		.filter((chunk) => chunk.length >= 4)
		.slice(0, 8);
}

export function pickJumpFocusElement(row: HTMLElement, focusText: string): HTMLElement | null {
	const chunks = splitFocusChunks(focusText).sort((left, right) => right.length - left.length);
	if (chunks.length === 0) return null;
	// 只看叶子：命中要落在最小的可滚动单位上，父容器会对齐到自己顶部，等于没定位。
	const leaves: HTMLElement[] = [];
	for (const element of Array.from(row.querySelectorAll<HTMLElement>("*"))) {
		if (element.children.length === 0) leaves.push(element);
	}
	for (const chunk of chunks) {
		for (const leaf of leaves) {
			if (normalizeForFocusMatch(leaf.textContent ?? "").includes(chunk)) return leaf;
		}
	}
	return null;
}

/**
 * 命中片段的落位矩形。
 *
 * 为什么不能只用 pickJumpFocusElement：它返回的是**叶子元素**，而真实会话里叶子可能是一整个
 * 3891px 高的段落（回答是一段长文本，Markdown 不拆段）。对齐它的顶部 = 把命中留在屏幕外。
 * 实测：命中在第 31 轮回答末尾，落位后命中在视口下方 3943px。
 *
 * 规则：叶子装得进视口（≤ 80% 高）就用叶子；装不下就按文本节点用 Range 量出**命中那一行**。
 */
export function pickJumpFocusRect(row: HTMLElement, focusText: string, viewportHeight: number): { top: number; height: number } | null {
	const leaf = pickJumpFocusElement(row, focusText);
	const leafRect = leaf?.getBoundingClientRect();
	const leafFits = leafRect && leafRect.height > 0 && leafRect.height <= Math.max(0, viewportHeight) * 0.8;
	// 诊断走 window 全局而不是 console.log：Playwright 的行输出会把渲染层日志折叠掉，
	// e2e 里 evaluate 直接读才是可靠证据（r13 轮 7 就栽在这里，白跑一轮）。
	const diag: Record<string, unknown> = {
		focusText: String(focusText ?? "").slice(0, 60),
		viewportHeight,
		leafTag: leaf?.tagName ?? null,
		leafHeight: Math.round(leafRect?.height ?? -1),
		leafFits: Boolean(leafFits),
		branch: leafFits ? "leaf" : "range",
	};
	const publish = (result: { top: number; height: number } | null) => {
		diag.result = result ? { top: Math.round(result.top), height: Math.round(result.height) } : null;
		// 累积数组而不是「每次覆盖」：settle 每帧都会调用，最后一次可能是收尾的兜底调用，
		// 覆盖写法会把它当成「唯一一次」，导致把「找到了」误读成「找不到」（r14 轮 2 白猜一轮）。
		const store = globalThis as { __focusRectDiags?: Array<Record<string, unknown>> };
		const list = store.__focusRectDiags ?? [];
		list.push({ t: Math.round(performance.now()), ...diag });
		if (list.length > 20) list.shift();
		store.__focusRectDiags = list;
		return result;
	};
	if (leafRect && leafFits) return publish({ top: leafRect.top, height: leafRect.height });
	// 注意：这里必须用**原文切分**。splitFocusChunks 先把分隔符归一化掉，会把 "TALL-NEEDLE-31" 拼成
	// "tallneedle31"，而 DOM 文本里仍带连字符，indexOf 永远找不到——这是本函数第一版失败的实测原因。
	// 关键：搜索给的 focusText 是**上下文片段**（命中前后各几十字符），里面既有命中词，也有
	// 上下文里的常见词。实测片段是 "…er line filler line filler … TALL-NEEDLE-31 收尾一句。"，
	// 按「第一个能匹配的块」会命中开头的 "filler"（段落第 10 字符处），于是对齐到段落顶 = 又回到 bug。
	// 所以按「在片段里越靠近中心越优先」排序：命中通常被放在片段中间，上下文词在两端。
	const snippet = String(focusText ?? "");
	const snippetCenter = snippet.length / 2;
	const chunks = [...new Set(snippet.split(/[^\p{Script=Han}\p{L}\p{N}]+/u).filter((chunk) => chunk.length >= 4))]
		.map((chunk) => {
			const at = snippet.indexOf(chunk);
			return { chunk, distance: Math.abs(at + chunk.length / 2 - snippetCenter) };
		})
		.sort((left, right) => left.distance - right.distance || right.chunk.length - left.chunk.length)
		.map((item) => item.chunk);
	diag.chunks = chunks;
	if (!leaf || chunks.length === 0 || typeof document === "undefined") {
		diag.reason = !leaf ? "no-leaf" : chunks.length === 0 ? "no-chunks" : "no-document";
		return publish(leafRect && leafRect.height > 0 ? { top: leafRect.top, height: leafRect.height } : null);
	}
	// 外层必须是 chunk、内层才是文本节点：反过来的话，第一个文本节点里只要出现任何一个块
	// （实测是段落开头的 "filler"）就立刻返回，最优先的命中词永远轮不到。
	for (const chunk of chunks) {
		const scope = row.closest("article.turn-row") ?? row;
		diag.scopeTag = scope.tagName;
		const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
		for (let current = walker.nextNode(); current; current = walker.nextNode()) {
			const value = current.nodeValue ?? "";
			if (value.trim().length === 0) continue;
			const lower = value.toLowerCase();
			// chunk 来自 focusText 原文（可能是大写 TALL），lower 是小写文本 —— 必须统一大小写再找，
			// 否则大写 chunk 永远 indexOf -1，只剩上下文里的全小写词（filler）能匹配。
			const at = lower.indexOf(chunk.toLowerCase());
			if (at < 0) continue;
			const range = document.createRange();
			range.setStart(current, at);
			range.setEnd(current, Math.min(at + chunk.length, value.length));
			const first = range.getClientRects()[0] ?? range.getBoundingClientRect();
			diag.matched = { chunk, at, nodeLength: value.length, textSample: value.slice(Math.max(0, at - 20), at + chunk.length + 20) };
			if (first && first.height > 0) {
				diag.matchedRects = range.getClientRects().length;
				return publish({ top: first.top, height: first.height });
			}
			diag.reason = "rect-zero";
		}
	}
	diag.reason = diag.reason ?? "no-match";
	return publish(leafRect && leafRect.height > 0 ? { top: leafRect.top, height: leafRect.height } : null);
}
