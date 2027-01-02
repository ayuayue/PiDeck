function mathTokens() {
	// 保护区优先匹配；围栏允许缺少结束行，避免流式代码被当成公式。
	// CommonMark 允许关闭围栏长于开启围栏；分别匹配两种字符，不能混用。
	const fence = /^(?: {0,3})(`{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1`*[ \t]*(?=\r?$)|(?![\s\S]))|^(?: {0,3})(~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\2~*[ \t]*(?=\r?$)|(?![\s\S]))/;
	const protectedOrMath = /^(?: {4}|\t)[^\n]*|(`+)[\s\S]*?\3(?!`)|(?<!\\)(\${1,2})(?!\$)[\s\S]*?\4(?!\$)|\\\\|\\\(([^\n]*?)\\\)|\\\[([\s\S]*?)\\\]/;
	// 捕获组编号跨两个表达式连续：1/2 围栏，3 代码，4 美元，5/6 新公式。
	return new RegExp(`${fence.source}|${protectedOrMath.source}`, "gm");
}

/**
 * 将模型常用的 LaTeX 括号分隔符转换为 remark-math 支持的美元分隔符。
 * 只改渲染副本；代码、已有美元公式和未闭合的流式片段必须原样保留。
 */
export function normalizeMathDelimiters(text: string): string {
	if (!text.includes("\\(") && !text.includes("\\[")) return text;
	return text.replace(mathTokens(), (match: string, _indent: string | undefined, _fence: string | undefined, _code: string | undefined, _dollar: string | undefined, inline: string | undefined, display: string | undefined) => {
		if (inline !== undefined) return `$${inline}$`;
		// 两端换行确保结束 $$ 独占一行，不能让后续正文落进公式块。
		if (display !== undefined) return `\n$$\n${display.trim()}\n$$\n`;
		return match;
	});
}

/** User bubbles keep literal text, commands and references outside math. */
export function userFormulaRanges(text: string) {
	const ranges: { start: number; end: number; raw: string; tex: string; display: boolean }[] = [];
	if (!text.includes("\\(") && !text.includes("\\[") && !text.includes("$")) return ranges;
	for (const match of text.matchAll(mathTokens())) {
		const [raw, , , , dollar, inline, block] = match;
		if (!dollar && inline === undefined && block === undefined) continue;
		const tex = inline ?? block ?? raw.slice(dollar.length, -dollar.length);
		// A price pair like "$20 and $30" is prose. Do not swallow adjacent digits.
		if (dollar === "$" && (/^\s|\s$|\n/.test(tex) || /\d/.test(text[match.index + raw.length] ?? ""))) continue;
		if (!tex.trim() || tex.length > 16384) continue;
		ranges.push({ start: match.index, end: match.index + raw.length, raw, tex: tex.trim(), display: block !== undefined || dollar === "$$" });
	}
	return ranges;
}
