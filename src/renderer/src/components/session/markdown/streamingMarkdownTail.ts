/**
 * 流式 Markdown 尾块平滑收敛预处理器（仅用于 MarkdownStream 活跃流式 tail）。
 *
 * 背景：MarkdownStream 在流式期间固定用 `mode="static"` 规避 streamdown `useTransition` 合并帧
 * 导致的蹦字，但 `mode="static"` 同时跳过了 streamdown 内置的未闭合语法补全（remend）。
 * 逐字吐出时就会出现三类典型的「布局跳动 + 闪烁抽搐」：
 * 1. `**重要结论*` → `**重要结论**`：粗体在闭合前一帧突然变斜体（DOM 拆成 `*` + `<em>`），
 *    下一帧又跳成 `<strong>`，引发双次重排与淡入动画重播；
 * 2. `[文档](https://very/long/url...`：原始长 URL 撑爆行宽甚至多换一行，闭合 `)` 瞬间整行回弹；
 * 3. `### `：刚打出空格还没正文就生成带 1.3em 顶距的空 `<h3>`，正文到来又重排。
 *
 * 原则：
 * - 只对流式活跃 tail 生效，冻结 prefix 与 settled 终态绝不改写原文本；
 * - 代码围栏（``` / ~~~）、行内代码（含跨行未闭合代码）、行内/块级公式（`$` / `$$`）与 URL 区间保持原样；
 * - 末尾裸开符号（如 `这是**`、`这是\``、`###`）保留给 streamFadePlugin 标成淡态 pending，
 *   一旦首个正文字符抵达即刻闭合格式，配合语法符号滑出淡出，实现零跳动的平滑过渡。
 */

type Range = [start: number, end: number];
type FenceState = { marker: string; len: number } | undefined;

function detectFenceState(text: string): { inFence: boolean; lastFenceEnd: number } {
	let fence: FenceState;
	let lastFenceEnd = 0;
	let offset = 0;
	while (offset < text.length) {
		const nl = text.indexOf("\n", offset);
		const end = nl === -1 ? text.length : nl;
		const line = text.slice(offset, end).replace(/\r$/, "");
		const next = nl === -1 ? text.length : nl + 1;
		if (!fence) {
			const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
			if (open) fence = { marker: open[1][0], len: open[1].length };
		} else {
			const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
			if (close && close[1][0] === fence.marker && close[1].length >= fence.len) {
				fence = undefined;
				lastFenceEnd = next;
			}
		}
		offset = next;
	}
	return { inFence: fence !== undefined, lastFenceEnd };
}

function isEscapedAt(text: string, index: number): boolean {
	let slashes = 0;
	for (let i = index - 1; i >= 0 && text[i] === "\\"; i -= 1) slashes += 1;
	return slashes % 2 === 1;
}

/** 合并并按起点排序区间列表，确保 insideRanges 可提前终止。 */
function mergeRanges(ranges: ReadonlyArray<Range>): Range[] {
	if (ranges.length <= 1) return ranges.map(([s, e]) => [s, e]);
	const sorted = [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	const merged: Range[] = [[sorted[0][0], sorted[0][1]]];
	for (let i = 1; i < sorted.length; i += 1) {
		const [start, end] = sorted[i];
		const last = merged[merged.length - 1];
		if (start <= last[1]) {
			if (end > last[1]) last[1] = end;
		} else {
			merged.push([start, end]);
		}
	}
	return merged;
}

function insideRanges(index: number, ranges: ReadonlyArray<Range>): boolean {
	for (const [start, end] of ranges) {
		if (index >= start && index < end) return true;
		if (start > index) break;
	}
	return false;
}

/** 扫描 inline code 区间（遵循 CommonMark 同长度反引号配对），返回已闭合区间及末尾未闭合信息。 */
function scanInlineCode(text: string): {
	spans: Range[];
	unclosed?: { start: number; contentStart: number; len: number };
} {
	const spans: Range[] = [];
	let i = 0;
	while (i < text.length) {
		if (text[i] === "`" && !isEscapedAt(text, i)) {
			let runEnd = i;
			while (runEnd < text.length && text[runEnd] === "`") runEnd += 1;
			const len = runEnd - i;
			// 向后寻找精确同长度反引号闭合
			let search = runEnd;
			let closedEnd = -1;
			while (search < text.length) {
				if (text[search] === "`") {
					let closeEnd = search;
					while (closeEnd < text.length && text[closeEnd] === "`") closeEnd += 1;
					if (closeEnd - search === len) {
						closedEnd = closeEnd;
						break;
					}
					search = closeEnd;
					continue;
				}
				search += 1;
			}
			if (closedEnd !== -1) {
				spans.push([i, closedEnd]);
				i = closedEnd;
				continue;
			}
			return { spans, unclosed: { start: i, contentStart: runEnd, len } };
		}
		i += 1;
	}
	return { spans };
}

/**
 * 词法扫描行内公式（`$...$`）与块级公式（`$$...$$`）：
 * - 先匹配合法的 `$...$` 再识别 `$$...$$`，避免 `$x$$y$` 中相邻的闭合/开启 `$` 被误判为未闭合 `$$`；
 * - 未闭合块级公式 `[start, text.length)` 同步加入保护区间，防止其内部 `*` 被误补。
 */
function scanMathSpans(
	text: string,
	codeSpans: ReadonlyArray<Range>,
): {
	spans: Range[];
	unclosedBlock?: { start: number; contentStart: number };
} {
	const spans: Range[] = [];
	let i = 0;

	while (i < text.length) {
		if (insideRanges(i, codeSpans) || text[i] !== "$" || isEscapedAt(text, i)) {
			i += 1;
			continue;
		}

		// 1. 块级/行间公式 `$$...$$`
		if (i + 1 < text.length && text[i + 1] === "$") {
			let search = i + 2;
			let closedEnd = -1;
			while (search < text.length - 1) {
				if (!insideRanges(search, codeSpans) && text[search] === "$" && text[search + 1] === "$" && !isEscapedAt(text, search)) {
					closedEnd = search + 2;
					break;
				}
				search += 1;
			}
			if (closedEnd !== -1) {
				spans.push([i, closedEnd]);
				i = closedEnd;
				continue;
			}
			spans.push([i, text.length]);
			return { spans, unclosedBlock: { start: i, contentStart: i + 2 } };
		}

		// 2. 行内公式 `$...$`（同行内，开 `$` 后非空白、闭 `$` 前非空白）
		const next = text[i + 1];
		if (next && !/\s/.test(next) && next !== "$") {
			let search = i + 1;
			let closedEnd = -1;
			while (search < text.length && text[search] !== "\n") {
				if (!insideRanges(search, codeSpans) && text[search] === "$" && !isEscapedAt(text, search) && !/\s/.test(text[search - 1])) {
					closedEnd = search + 1;
					break;
				}
				search += 1;
			}
			if (closedEnd !== -1) {
				spans.push([i, closedEnd]);
				i = closedEnd;
				continue;
			}
		}

		i += 1;
	}

	return { spans };
}

/** 扫描已闭合链接目标 `](...)`、尖括号自动链接 `<https://...>` 与裸 URL，保护 URL 内部的 `*`。 */
function scanUrlSpans(text: string, excludedRanges: ReadonlyArray<Range>): Range[] {
	const spans: Range[] = [];

	// 1. 已闭合 Markdown 链接/图片目标 `](url)`（兼容 URL 内单层成对括号）
	for (let i = 0; i < text.length - 1; i += 1) {
		if (text[i] === "]" && text[i + 1] === "(" && !insideRanges(i, excludedRanges) && !isEscapedAt(text, i)) {
			let depth = 1;
			let j = i + 2;
			while (j < text.length && text[j] !== "\n") {
				if (!isEscapedAt(text, j)) {
					if (text[j] === "(") depth += 1;
					else if (text[j] === ")") {
						depth -= 1;
						if (depth === 0) {
							spans.push([i + 1, j + 1]);
							i = j;
							break;
						}
					}
				}
				j += 1;
			}
		}
	}

	// 2. 尖括号自动链接 `<https://...>`
	const autolinkRe = /<https?:\/\/[^\s<>]+>/g;
	for (let match = autolinkRe.exec(text); match !== null; match = autolinkRe.exec(text)) {
		if (!insideRanges(match.index, excludedRanges)) {
			spans.push([match.index, match.index + match[0].length]);
		}
	}

	// 3. 裸 URL（剥除末尾可能属于外层强调/标点的字符，避免吞掉 `**https://x/a*b**` 的闭合 `**`）
	const bareUrlRe = /(?:https?:\/\/|www\.)[^\s<>"'`]+/g;
	for (let match = bareUrlRe.exec(text); match !== null; match = bareUrlRe.exec(text)) {
		if (insideRanges(match.index, excludedRanges)) continue;
		const trimmed = match[0].replace(/[*_~)\]}.,;:!?]+$/, "");
		if (trimmed.length > 0) {
			spans.push([match.index, match.index + trimmed.length]);
		}
	}

	return spans;
}

/** 剥掉末尾未闭合的图片语法（`![alt](url`）或把未闭合链接 URL（`[label](partial-url`）收敛为纯 `label`。 */
function stabilizeIncompleteLinkOrImage(para: string, codeSpans: ReadonlyArray<Range>): string {
	const lineStart = para.lastIndexOf("\n") + 1;
	const line = para.slice(lineStart);
	const prefix = para.slice(0, lineStart);

	// 1. 检查末尾未闭合的 `[label](partial-url` 或 `![alt](partial-url`
	const linkSep = line.lastIndexOf("](");
	if (linkSep >= 0) {
		const absSep = lineStart + linkSep;
		if (!insideRanges(absSep, codeSpans) && !isEscapedAt(line, linkSep)) {
			const afterSep = line.slice(linkSep + 2);
			// 若后面还没有闭合 `)`，说明 URL 仍在流式吐出中
			if (!afterSep.includes(")")) {
				// 向前找同行的配对 `[`
				let openBracket = -1;
				for (let i = linkSep - 1; i >= 0; i -= 1) {
					if (line[i] === "[" && !isEscapedAt(line, i) && !insideRanges(lineStart + i, codeSpans)) {
						openBracket = i;
						break;
					}
					if (line[i] === "]") break;
				}
				if (openBracket >= 0) {
					const isImage = openBracket > 0 && line[openBracket - 1] === "!" && !isEscapedAt(line, openBracket - 1);
					if (isImage) {
						// 未闭合图片隐藏原始 URL，避免整行暴涨再塌陷
						return prefix + line.slice(0, openBracket - 1);
					}
					const label = line.slice(openBracket + 1, linkSep);
					if (label.length > 0) {
						// 未闭合链接只展示可见文案；闭合 `)` 到达后原地平滑切为 <a>
						return prefix + line.slice(0, openBracket) + label;
					}
				}
			}
		}
	}

	// 2. 未闭合的 `![alt`（尚未吐出 `]`）
	const imgOpen = line.lastIndexOf("![");
	if (imgOpen >= 0 && !insideRanges(lineStart + imgOpen, codeSpans) && !isEscapedAt(line, imgOpen)) {
		if (!line.slice(imgOpen + 2).includes("]")) {
			return prefix + line.slice(0, imgOpen);
		}
	}

	return para;
}

type StarOpener = {
	len: number;
	origLen: number;
	contentStart: number;
	canBoth: boolean;
};

/**
 * 闭合段落内未收口的 `*` / `**` / `***`（跳过代码、公式、URL、转义、列表符与乘号）。
 * 规则：
 * - 按 CommonMark 剩余分隔符规则拆分匹配嵌套强调（如 `**bold *italic***`、`*italic **bold***`、
 *   `***both** still italic`），不再把合法嵌套补出多余 `*`；
 * - 末尾裸开符号（后面 0 字符，如 `这是**`）不补全，留给 streamFadePlugin 做淡态 pending；
 * - 已有正文字符（含英文词间尾空格，如 `**very `）时在尾空格前闭合（`**very** `），
 *   避免空格瞬间闪回未加粗；
 * - 正在输入闭符号的一半（如 `**重要结论*`）补足剩余星号（`**重要结论**`），消除粗→斜→粗抽搐。
 */
function stabilizeUnclosedStars(para: string, protectedRanges: ReadonlyArray<Range>): string {
	const stack: StarOpener[] = [];
	let i = 0;

	while (i < para.length) {
		if (insideRanges(i, protectedRanges)) {
			i += 1;
			continue;
		}
		if (para[i] !== "*" || isEscapedAt(para, i)) {
			i += 1;
			continue;
		}

		let runEnd = i;
		while (runEnd < para.length && para[runEnd] === "*") runEnd += 1;
		const runLen = runEnd - i;
		if (runLen > 3 && stack.length === 0) {
			i = runEnd;
			continue;
		}

		const prev = i > 0 ? para[i - 1] : "";
		const next = runEnd < para.length ? para[runEnd] : "";

		// 跳过行首无序列表标记（`* item`）
		const lineStart = para.lastIndexOf("\n", i - 1) + 1;
		const isLineStartBullet = runLen === 1 && /^[ \t]*$/.test(para.slice(lineStart, i)) && (next === " " || next === "\t");
		// 跳过两侧空白的乘号（`a * b`）
		const isIsolatedMultiply = runLen === 1 && (!prev || /\s/.test(prev)) && (!next || /\s/.test(next));
		if (isLineStartBullet || isIsolatedMultiply) {
			i = runEnd;
			continue;
		}

		const canClose = Boolean(prev && !/\s/.test(prev));
		const canOpen = Boolean(next && !/\s/.test(next));
		const closerCanBoth = canOpen && canClose;
		const atEnd = runEnd === para.length;

		let remaining = runLen;
		if (canClose && stack.length > 0) {
			while (remaining > 0 && stack.length > 0) {
				let matchIndex = -1;
				for (let idx = stack.length - 1; idx >= 0; idx -= 1) {
					const opener = stack[idx];
					if (i <= opener.contentStart) continue;
					// CommonMark §6.2 模 3 守卫：可同时开闭的分隔符之和为 3 的倍数（且双方非 3 的倍数）时不配对，
					// 防止 `**a*b**` 中的词内 `*` 误拆外层 `**`。
					if ((opener.canBoth || closerCanBoth) && (opener.origLen + runLen) % 3 === 0 && opener.origLen % 3 !== 0 && runLen % 3 !== 0) {
						continue;
					}
					matchIndex = idx;
					break;
				}
				if (matchIndex === -1) {
					// 流式末尾正在吐出半个闭符号（如中文无空格场景 `这是**重要结论*`）：允许消费栈顶，随后补足剩余星号。
					if (atEnd) {
						const top = stack[stack.length - 1];
						if (i > top.contentStart && remaining < top.len) {
							top.len -= remaining;
							remaining = 0;
						}
					}
					break;
				}
				// 跳过中间未闭合的孤立开符号（如 `**a*b**` 中的词内 `*`）
				if (matchIndex < stack.length - 1) {
					stack.splice(matchIndex + 1);
				}
				const opener = stack[matchIndex];
				const take = Math.min(remaining, opener.len);
				opener.len -= take;
				remaining -= take;
				if (opener.len === 0) stack.pop();
			}
		}

		if (remaining > 0 && remaining <= 3 && canOpen) {
			stack.push({ len: remaining, origLen: remaining, contentStart: runEnd, canBoth: closerCanBoth });
		}

		i = runEnd;
	}

	if (stack.length === 0) return para;

	// 从栈顶到栈底依次补齐闭合星号；若末尾有尾随空白（如英文词间空格 `**very `），插在空白之前。
	const trailingSpaceMatch = /([ \t]+)$/.exec(para);
	const trailingSpace = trailingSpaceMatch ? trailingSpaceMatch[1] : "";
	const body = trailingSpace ? para.slice(0, para.length - trailingSpace.length) : para;

	let suffix = "";
	for (let idx = stack.length - 1; idx >= 0; idx -= 1) {
		const entry = stack[idx];
		if (body.length > entry.contentStart) {
			suffix += "*".repeat(entry.len);
		}
	}
	return suffix ? body + suffix + trailingSpace : para;
}

/** 仅在词法扫描确认存在未闭合块级公式 `$$` 且已有非空内容时补齐，避免 `$x$$y$` 误判或原始 LaTeX 闪动。 */
function stabilizeUnclosedBlockMath(segment: string, unclosedBlock: { start: number; contentStart: number } | undefined): string {
	if (!unclosedBlock) return segment;
	const inner = segment.slice(unclosedBlock.contentStart);
	if (inner.trim().length === 0) return segment;
	return segment + (inner.includes("\n") ? "\n$$" : "$$");
}

/**
 * 稳定流式活跃 tail 的未闭合 Markdown 语法。
 * 保证幂等、O(tail.length)、零外部依赖，且绝不改写代码围栏内部内容。
 */
export function stabilizeStreamingMarkdownTail(tail: string): string {
	if (!tail) return tail;

	const { inFence, lastFenceEnd } = detectFenceState(tail);
	if (inFence) return tail;

	const safePrefix = tail.slice(0, lastFenceEnd);
	const activeRegion = tail.slice(lastFenceEnd);

	// 仅处理最后一个段落（空行之后），前面段落已稳定
	let paraStart = 0;
	const blankSplit = /\n[ \t]*\n/g;
	for (let match = blankSplit.exec(activeRegion); match !== null; match = blankSplit.exec(activeRegion)) {
		paraStart = match.index + match[0].length;
	}

	const beforePara = activeRegion.slice(0, paraStart);
	let para = activeRegion.slice(paraStart);
	if (!para) return tail;

	// 1. 末尾空标题行（`### ` 尚无标题正文）：暂压掉尾空格避免提前生成空 <h3> 撑高再回弹
	const lastNl = para.lastIndexOf("\n");
	const lastLine = para.slice(lastNl + 1);
	if (/^ {0,3}#{1,6}[ \t]+$/.test(lastLine)) {
		para = para.slice(0, lastNl + 1) + lastLine.trimEnd();
		return safePrefix + beforePara + para;
	}

	// 2. 行内代码扫描：
	//    - 末尾裸反引号或跨行未闭合行内代码：整体跳过后续稳定逻辑，绝不改写代码内容；
	//    - 同行未闭合且已有正文：补齐反引号并加入保护区间，允许外层已开的强调继续正常闭合。
	const codeScan = scanInlineCode(para);
	const codeSpans: Range[] = [...codeScan.spans];
	if (codeScan.unclosed) {
		const inner = para.slice(codeScan.unclosed.contentStart);
		if (inner.length === 0 || inner.includes("\n")) {
			return safePrefix + beforePara + para;
		}
		para = para + "`".repeat(codeScan.unclosed.len);
		codeSpans.push([codeScan.unclosed.start, para.length]);
	}

	// 3. 稳定未闭合链接/图片 URL
	para = stabilizeIncompleteLinkOrImage(para, codeSpans);

	// 4. 扫描并保护行内代码、行内/块级公式与 URL 区间，再稳定未闭合 `*` / `**` / `***`
	const rescanCode = scanInlineCode(para).spans;
	const mathScan = scanMathSpans(para, rescanCode);
	const codeAndMath = mergeRanges([...rescanCode, ...mathScan.spans]);
	const urlSpans = scanUrlSpans(para, codeAndMath);
	const protectedRanges = mergeRanges([...codeAndMath, ...urlSpans]);

	para = stabilizeUnclosedStars(para, protectedRanges);

	// 5. 稳定未闭合块级公式 `$$`（基于词法扫描，`$x$$y$` 不会误判）
	const finalCodeSpans = scanInlineCode(para).spans;
	const finalMathScan = scanMathSpans(para, finalCodeSpans);
	para = stabilizeUnclosedBlockMath(para, finalMathScan.unclosedBlock);

	return safePrefix + beforePara + para;
}
