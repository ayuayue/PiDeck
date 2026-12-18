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
 * - 代码围栏（``` / ~~~）与行内代码内部保持原样；
 * - 末尾裸开符号（如 `这是**`、`这是\``、`###`）保留给 streamFadePlugin 标成淡态 pending，
 *   一旦首个正文字符抵达即刻闭合格式，配合语法符号滑出淡出，实现零跳动的平滑过渡。
 */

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

/** 扫描 inline code 区间（遵循 CommonMark 同长度反引号配对），返回已闭合区间及末尾未闭合信息。 */
function scanInlineCode(text: string): {
	spans: Array<[start: number, end: number]>;
	unclosed?: { start: number; contentStart: number; len: number };
} {
	const spans: Array<[number, number]> = [];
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

function insideRanges(index: number, ranges: ReadonlyArray<[number, number]>): boolean {
	for (const [start, end] of ranges) {
		if (index >= start && index < end) return true;
		if (start > index) break;
	}
	return false;
}

/** 剥掉末尾未闭合的图片语法（`![alt](url`）或把未闭合链接 URL（`[label](partial-url`）收敛为纯 `label`。 */
function stabilizeIncompleteLinkOrImage(para: string, codeSpans: ReadonlyArray<[number, number]>): string {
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

/**
 * 闭合段落内未收口的 `*` / `**` / `***`（跳过代码区间、转义、列表符与乘号）。
 * 规则：
 * - 末尾裸开符号（后面 0 字符，如 `这是**`）不补全，留给 streamFadePlugin 做淡态 pending；
 * - 已有正文字符（含英文词间尾空格，如 `**very `）时在尾空格前闭合（`**very** `），
 *   避免空格瞬间闪回未加粗；
 * - 正在输入闭符号的一半（如 `**重要结论*`）补足剩余星号（`**重要结论**`），消除粗→斜→粗抽搐。
 */
function stabilizeUnclosedStars(para: string, codeSpans: ReadonlyArray<[number, number]>): string {
	const stack: Array<{ len: 1 | 2 | 3; contentStart: number }> = [];
	let i = 0;

	while (i < para.length) {
		if (insideRanges(i, codeSpans)) {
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
		if (runLen > 3) {
			i = runEnd;
			continue;
		}
		const len = runLen as 1 | 2 | 3;
		const prev = i > 0 ? para[i - 1] : "";
		const next = runEnd < para.length ? para[runEnd] : "";

		// 跳过行首无序列表标记（`* item`）
		const lineStart = para.lastIndexOf("\n", i - 1) + 1;
		const isLineStartBullet = len === 1 && /^[ \t]*$/.test(para.slice(lineStart, i)) && (next === " " || next === "\t");
		// 跳过两侧空白的乘号（`a * b`）
		const isIsolatedMultiply = len === 1 && (!prev || /\s/.test(prev)) && (!next || /\s/.test(next));
		if (isLineStartBullet || isIsolatedMultiply) {
			i = runEnd;
			continue;
		}

		const top = stack[stack.length - 1];
		// 末尾正在输入闭符号的一半（如 `**重要结论*` 或 `***重要**`）：直接补足缺失星号
		if (runEnd === para.length && top && len < top.len && prev && !/\s/.test(prev)) {
			const missing = top.len - len;
			return para + "*".repeat(missing);
		}

		const canClose = Boolean(prev && !/\s/.test(prev));
		const canOpen = Boolean(next && !/\s/.test(next));

		if (canClose && top && top.len === len && i > top.contentStart) {
			stack.pop();
		} else if (canOpen) {
			stack.push({ len, contentStart: runEnd });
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

/** 仅在存在非空公式内容且未闭合 `$$` 时补齐块级公式，避免原始 LaTeX 闪动。 */
function stabilizeUnclosedBlockMath(segment: string, codeSpans: ReadonlyArray<[number, number]>): string {
	let count = 0;
	let lastEnd = -1;
	for (let i = 0; i < segment.length - 1; i += 1) {
		if (segment[i] === "$" && segment[i + 1] === "$" && !isEscapedAt(segment, i) && !insideRanges(i, codeSpans)) {
			count += 1;
			lastEnd = i + 2;
			i += 1;
		}
	}
	if (count % 2 === 1 && lastEnd >= 0 && segment.slice(lastEnd).trim().length > 0) {
		const multiline = segment.slice(lastEnd).includes("\n");
		return segment + (multiline ? "\n$$" : "$$");
	}
	return segment;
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

	// 2. 行内代码扫描：若有未闭合且已有正文，先补齐反引号（裸尾反引号留作 pending）
	const codeScan = scanInlineCode(para);
	if (codeScan.unclosed) {
		const inner = para.slice(codeScan.unclosed.contentStart);
		if (inner.length > 0 && !inner.includes("\n")) {
			para = para + "`".repeat(codeScan.unclosed.len);
		}
		return safePrefix + beforePara + para;
	}

	// 3. 稳定未闭合链接/图片 URL
	para = stabilizeIncompleteLinkOrImage(para, codeScan.spans);

	// 4. 稳定未闭合 `*` / `**` / `***`
	para = stabilizeUnclosedStars(para, codeScan.spans);

	// 5. 稳定未闭合块级公式 `$$`
	const rescan = scanInlineCode(para);
	para = stabilizeUnclosedBlockMath(para, rescan.spans);

	return safePrefix + beforePara + para;
}
