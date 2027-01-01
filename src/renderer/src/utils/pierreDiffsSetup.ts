import { useEffect, useState } from "react";
import type { ParseDiffOptions, SupportedLanguages } from "@pierre/diffs";
import type { Marker } from "@pierre/diffs/edit";
import DiffWorker from "@pierre/diffs/worker/worker.js?worker";

/** 单例高亮 Worker 池配置：主线程零 tokenize 阻塞，最后使用方卸载时自动 terminate。 */
export const PIERRE_WORKER_POOL_OPTIONS = {
	poolSize: 2,
	workerFactory: () => new DiffWorker(),
};

/** 主题注册配置：与渲染 options.theme 一致，明暗自动切换。 */
export const PIERRE_THEME_PAIR = {
	dark: "one-dark-pro" as const,
	light: "one-light" as const,
};

/**
 * 虚拟化估算行高/分隔条高度必须与 PiDeck CSS 一致，否则库的布局估算（20px 行高 / 32px 分隔条）
 * 与实际 DOM（--diffs-line-height: 22px、[data-separator="line-info"] height: 28px）差 2px/行，
 * 滚到文件底部时逐行测量会不断修正 scrollHeight，滚动位置被拉回，表现为底部小幅上弹。
 */
export const PIERRE_DIFF_METRICS = {
	hunkLineCount: 50,
	lineHeight: 22,
	diffHeaderHeight: 44,
	hunkSeparatorHeight: 28,
	spacing: 8,
} as const;

/**
 * 高亮/词级 diff 的渲染选项（worker 池与本地高亮共用）。
 * `preferredDiffLib` 显式指定 WASM 版 @pierre/patches：不写时库默认回落 jsdiff（纯 JS Myers），
 * 主线程词级 diff 与大改文件会慢一两个数量级。
 */
export const PIERRE_HIGHLIGHTER_OPTIONS = {
	theme: PIERRE_THEME_PAIR,
	preferredDiffLib: "@pierre/patches" as const,
};

/**
 * 文件 diff 解析选项（模块级常量：必须保持引用稳定，避免每次 render 重算整份 diff）。
 * `context: 0` 让未变化段全部折叠成 hunk 分隔条；`preferredDiffLib` 走 WASM。
 */
export const PIERRE_DIFF_PARSE_OPTIONS: ParseDiffOptions = {
	context: 0,
	preferredDiffLib: "@pierre/patches",
};

/** 扩展名 / 旧语言 id → Shiki 语言 id + 兜底文件名。 */
const EXT_TO_LANG: Record<string, { ext: string; lang: SupportedLanguages }> = {
	ts: { ext: "ts", lang: "typescript" },
	typescript: { ext: "ts", lang: "typescript" },
	tsx: { ext: "tsx", lang: "tsx" },
	js: { ext: "js", lang: "javascript" },
	javascript: { ext: "js", lang: "javascript" },
	jsx: { ext: "jsx", lang: "jsx" },
	mjs: { ext: "mjs", lang: "javascript" },
	cjs: { ext: "cjs", lang: "javascript" },
	json: { ext: "json", lang: "json" },
	jsonc: { ext: "jsonc", lang: "jsonc" },
	json5: { ext: "json5", lang: "json5" },
	jsonl: { ext: "jsonl", lang: "jsonl" },
	md: { ext: "md", lang: "markdown" },
	markdown: { ext: "md", lang: "markdown" },
	mdx: { ext: "mdx", lang: "mdx" },
	css: { ext: "css", lang: "css" },
	scss: { ext: "scss", lang: "scss" },
	sass: { ext: "sass", lang: "sass" },
	less: { ext: "less", lang: "less" },
	html: { ext: "html", lang: "html" },
	htm: { ext: "htm", lang: "html" },
	yaml: { ext: "yaml", lang: "yaml" },
	yml: { ext: "yml", lang: "yaml" },
	xml: { ext: "xml", lang: "xml" },
	svg: { ext: "svg", lang: "xml" },
	sh: { ext: "sh", lang: "shellscript" },
	bash: { ext: "sh", lang: "bash" },
	zsh: { ext: "zsh", lang: "zsh" },
	shell: { ext: "sh", lang: "shellscript" },
	ps1: { ext: "ps1", lang: "powershell" },
	powershell: { ext: "ps1", lang: "powershell" },
	py: { ext: "py", lang: "python" },
	python: { ext: "py", lang: "python" },
	rb: { ext: "rb", lang: "ruby" },
	ruby: { ext: "rb", lang: "ruby" },
	go: { ext: "go", lang: "go" },
	rs: { ext: "rs", lang: "rust" },
	rust: { ext: "rs", lang: "rust" },
	java: { ext: "java", lang: "java" },
	kt: { ext: "kt", lang: "kotlin" },
	swift: { ext: "swift", lang: "swift" },
	c: { ext: "c", lang: "c" },
	h: { ext: "h", lang: "c" },
	cpp: { ext: "cpp", lang: "cpp" },
	"c++": { ext: "cpp", lang: "cpp" },
	hpp: { ext: "hpp", lang: "cpp" },
	cs: { ext: "cs", lang: "csharp" },
	sql: { ext: "sql", lang: "sql" },
	proto: { ext: "proto", lang: "proto" },
	toml: { ext: "toml", lang: "toml" },
	ini: { ext: "ini", lang: "ini" },
	cfg: { ext: "cfg", lang: "ini" },
	env: { ext: "env", lang: "dotenv" },
	dockerfile: { ext: "dockerfile", lang: "dockerfile" },
	graphql: { ext: "graphql", lang: "graphql" },
	gql: { ext: "gql", lang: "graphql" },
	vue: { ext: "vue", lang: "vue" },
	svelte: { ext: "svelte", lang: "svelte" },
	astro: { ext: "astro", lang: "astro" },
	lua: { ext: "lua", lang: "lua" },
	php: { ext: "php", lang: "php" },
	diff: { ext: "diff", lang: "diff" },
	patch: { ext: "patch", lang: "diff" },
	csv: { ext: "csv", lang: "csv" },
	tsv: { ext: "tsv", lang: "tsv" },
	zig: { ext: "zig", lang: "zig" },
	plaintext: { ext: "txt", lang: "text" },
	text: { ext: "txt", lang: "text" },
	txt: { ext: "txt", lang: "text" },
};

/** 解析扩展名或旧语言 id 为 @pierre/diffs 的 FileContents 语言字段。 */
export function resolvePierreLanguage(input?: string): { name: string; lang: SupportedLanguages } {
	if (!input) return { name: "file.txt", lang: "text" };
	const key = input.trim().toLowerCase();
	const match = EXT_TO_LANG[key];
	if (match) return { name: `file.${match.ext}`, lang: match.lang };
	return { name: `file.${key}`, lang: "text" };
}

/** 仅纯 JSON 走即时语法校验（JSONC/JSON5 允许注释，不做误报）。 */
export function isStrictJsonLanguage(input?: string): boolean {
	return input?.trim().toLowerCase() === "json";
}

/** 将文档偏移转换为 0 起行列号。 */
function offsetToPosition(text: string, offset: number): { line: number; character: number } {
	const clamped = Math.max(0, Math.min(text.length, offset));
	let line = 0;
	let lastBreak = -1;
	for (let i = 0; i < clamped; i++) {
		if (text.charCodeAt(i) === 10) {
			line++;
			lastBreak = i;
		}
	}
	return { line, character: clamped - lastBreak - 1 };
}

/** JSON 语法错误转为 @pierre/diffs Editor 的原生诊断 Marker（波浪线 + 悬停说明）。 */
export function computeJsonMarkers(text: string): Marker[] {
	if (!text.trim()) return [];
	try {
		JSON.parse(text);
		return [];
	} catch (err) {
		const message = err instanceof Error ? err.message : "Invalid JSON";
		const posMatch = message.match(/position\s+(\d+)/i);
		const lineColMatch = message.match(/line\s+(\d+)\s+column\s+(\d+)/i);
		let start = { line: 0, character: 0 };
		if (posMatch) {
			start = offsetToPosition(text, Number(posMatch[1]));
		} else if (lineColMatch) {
			start = { line: Math.max(0, Number(lineColMatch[1]) - 1), character: Math.max(0, Number(lineColMatch[2]) - 1) };
		}
		const lines = text.split(/\r?\n/);
		const lineLen = lines[start.line]?.length ?? 1;
		const end = {
			line: start.line,
			character: Math.min(lineLen, start.character + 1),
		};
		return [
			{
				start,
				end: end.character > start.character ? end : { line: start.line, character: Math.max(1, lineLen) },
				severity: "error",
				message,
			},
		];
	}
}

/** 紧凑行号范围文案：`L48` 或 `L48–54`。 */
export function formatLineRangeBadge(startLine: number, endLine: number): string {
	return startLine === endLine ? `L${startLine}` : `L${startLine}–${endLine}`;
}

export function clampLine(line: number, totalLines: number): number {
	return Math.max(1, Math.min(Math.max(1, totalLines), line));
}

export function countLines(text: string): number {
	if (!text) return 1;
	let count = 1;
	for (let i = 0; i < text.length; i++) {
		if (text.charCodeAt(i) === 10) count++;
	}
	return count;
}

export function normalizeSelectionRange(startLine: number, endLine: number): { startLine: number; endLine: number } {
	return startLine <= endLine ? { startLine, endLine } : { startLine: endLine, endLine: startLine };
}

/** 从编辑器 0 起选区换算为 1 起行号（尾端落在下一行行首时不误多算一行）。 */
export function lineRangeFromEditorSelection(start: { line: number; character: number }, end: { line: number; character: number }): { startLine: number; endLine: number } {
	const first = start.line + 1;
	let last = end.line + 1;
	if (end.character === 0 && end.line > start.line) last = end.line;
	return normalizeSelectionRange(first, last);
}

export function normalizeLineEnding(text: string, lineSeparator?: "\n" | "\r\n"): string {
	if (!lineSeparator) return text;
	if (lineSeparator === "\r\n") return text.replace(/\r?\n/g, "\r\n");
	return text.replace(/\r\n/g, "\n");
}

export { buildPierreBaseCSS } from "./pierreDiffsCss";

/** 订阅文档 data-theme（light/dark），切换主题时编辑器与 Diff 实时跟随。 */
export function useDocumentTheme(explicitTheme?: "light" | "dark"): "light" | "dark" {
	const read = (): "light" | "dark" => {
		if (explicitTheme) return explicitTheme;
		if (typeof document === "undefined") return "light";
		return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
	};
	const [theme, setTheme] = useState<"light" | "dark">(read);
	useEffect(() => {
		if (explicitTheme) {
			setTheme(explicitTheme);
			return;
		}
		if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
		const observer = new MutationObserver(() => setTheme(read()));
		observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
		setTheme(read());
		return () => observer.disconnect();
	}, [explicitTheme]);
	return theme;
}

/** 构造在 Shadow DOM 内可直接渲染的紧凑「引用 / 批注 / 侧边提问」浮条 DOM（Scheme B）。 */
export function createSelectionActionElement(options: { startLine: number; endLine: number; attachLabel: string; annotateLabel?: string; sideChatLabel: string; onAttach?: () => void; onAnnotate?: () => void; onSideChat?: () => void }): HTMLElement {
	const wrap = document.createElement("div");
	wrap.setAttribute("data-editor-selection-toolbar", "true");
	wrap.setAttribute("data-pierre-selection-action", "true");
	wrap.style.cssText = "display:inline-flex;align-items:center;gap:2px;font-family:var(--font-family-base,system-ui,sans-serif);font-size:12px;font-weight:500;color:var(--color-text-primary,#202124);white-space:nowrap;user-select:none;";

	const badge = document.createElement("span");
	badge.textContent = formatLineRangeBadge(options.startLine, options.endLine);
	badge.style.cssText = "display:inline-flex;align-items:center;height:22px;padding:0 6px;margin-right:2px;border-radius:4px;background:var(--color-bg-muted,#f4f4f4);color:var(--color-text-tertiary,#666);font-family:var(--font-family-mono,ui-monospace,monospace);font-size:11px;font-variant-numeric:tabular-nums;";
	wrap.appendChild(badge);

	const makeBtn = (action: "attach" | "annotate" | "side-chat", label: string, svgPath: string, primary: boolean, onClick: () => void) => {
		const btn = document.createElement("button");
		btn.type = "button";
		btn.setAttribute("data-editor-action", action);
		btn.style.cssText = `display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 8px;border:0;border-radius:6px;background:transparent;color:${primary ? "var(--color-accent,#18181b)" : "var(--color-text-primary,#202124)"};font:inherit;cursor:pointer;white-space:nowrap;`;
		btn.addEventListener("pointerenter", () => {
			btn.style.background = "var(--color-bg-hover,#eaeaea)";
		});
		btn.addEventListener("pointerleave", () => {
			btn.style.background = "transparent";
		});
		btn.addEventListener("mousedown", (e) => e.preventDefault());
		btn.addEventListener("click", (e) => {
			e.stopPropagation();
			onClick();
		});
		const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
		svg.setAttribute("viewBox", "0 0 24 24");
		svg.setAttribute("width", "13");
		svg.setAttribute("height", "13");
		svg.setAttribute("fill", "none");
		svg.setAttribute("stroke", "currentColor");
		svg.setAttribute("stroke-width", "1.9");
		svg.setAttribute("stroke-linecap", "round");
		svg.setAttribute("stroke-linejoin", "round");
		svg.setAttribute("aria-hidden", "true");
		svg.innerHTML = svgPath;
		btn.appendChild(svg);
		const text = document.createElement("span");
		text.textContent = label;
		btn.appendChild(text);
		return btn;
	};

	const appendDivider = () => {
		const div = document.createElement("span");
		div.style.cssText = "width:1px;height:13px;background:var(--color-border-subtle,rgba(13,13,13,.1));margin:0 2px;flex-shrink:0;";
		wrap.appendChild(div);
	};

	const quoteSvg = `<path d="M16 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/><path d="M5 3a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2 1 1 0 0 1 1 1v1a2 2 0 0 1-2 2 1 1 0 0 0-1 1v2a1 1 0 0 0 1 1 6 6 0 0 0 6-6V5a2 2 0 0 0-2-2z"/>`;
	const annotateSvg = `<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 10h8"/><path d="M8 14h4"/>`;
	const sideSvg = `<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v6"/><path d="M9 10h6"/>`;

	let count = 0;
	if (options.onAttach) {
		wrap.appendChild(makeBtn("attach", options.attachLabel, quoteSvg, true, options.onAttach));
		count++;
	}
	if (options.onAnnotate && options.annotateLabel) {
		if (count > 0) appendDivider();
		wrap.appendChild(makeBtn("annotate", options.annotateLabel, annotateSvg, false, options.onAnnotate));
		count++;
	}
	if (options.onSideChat) {
		if (count > 0) appendDivider();
		wrap.appendChild(makeBtn("side-chat", options.sideChatLabel, sideSvg, false, options.onSideChat));
	}
	return wrap;
}
