import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { t } from "../../i18n";

export type ReadOnlySearchMatch = {
	lineNumber: number;
	start: number;
	end: number;
	side?: "additions" | "deletions";
};

const MAX_READONLY_MATCHES = 2000;

/** 编译只读查找正则（普通文本自动转义；空查询返回 null；非法正则返回 error=true）。 */
export function compileReadOnlySearchPattern(query: string, opts: { caseSensitive: boolean; regex: boolean }): { pattern: RegExp | null; error: boolean } {
	if (!query) return { pattern: null, error: false };
	const source = opts.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	try {
		return { pattern: new RegExp(source, opts.caseSensitive ? "g" : "gi"), error: false };
	} catch {
		return { pattern: null, error: true };
	}
}

/** 按行扫描匹配项，返回 1 起行号与字符起止偏移。 */
export function findTextMatchesInLines(lines: readonly string[], pattern: RegExp, maxMatches = MAX_READONLY_MATCHES): ReadOnlySearchMatch[] {
	const matches: ReadOnlySearchMatch[] = [];
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		pattern.lastIndex = 0;
		let m: RegExpExecArray | null = pattern.exec(line);
		while (m !== null) {
			const len = m[0].length;
			if (len === 0) {
				pattern.lastIndex = m.index + 1;
				if (pattern.lastIndex > line.length) break;
				m = pattern.exec(line);
				continue;
			}
			matches.push({ lineNumber: i + 1, start: m.index, end: m.index + len });
			if (matches.length >= maxMatches) return matches;
			m = pattern.exec(line);
		}
	}
	return matches;
}

function getDiffSide(row: Element): "additions" | "deletions" {
	return row.getAttribute("data-line-type") === "change-deletion" || Boolean(row.closest("[data-deletions]")) ? "deletions" : "additions";
}

function createTextRangeInRow(row: HTMLElement, start: number, end: number): Range | null {
	const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
	let offset = 0;
	let startNode: Node | null = null;
	let startOffset = 0;
	let endNode: Node | null = null;
	let endOffset = 0;
	let node = walker.nextNode();
	while (node !== null) {
		const len = node.textContent?.length ?? 0;
		const nextOffset = offset + len;
		if (startNode === null && start < nextOffset) {
			startNode = node;
			startOffset = Math.max(0, start - offset);
		}
		if (startNode !== null && end <= nextOffset) {
			endNode = node;
			endOffset = Math.max(startNode === node ? startOffset : 0, end - offset);
			break;
		}
		offset = nextOffset;
		node = walker.nextNode();
	}
	if (!startNode || !endNode) return null;
	const range = document.createRange();
	range.setStart(startNode, startOffset);
	range.setEnd(endNode, endOffset);
	return range;
}

function getHighlightSet(name: "diffs-search-match" | "diffs-search-current"): Set<AbstractRange> | null {
	const css = typeof CSS !== "undefined" ? (CSS as unknown as { highlights?: Map<string, Set<AbstractRange>> }) : undefined;
	const HighlightCtor = typeof window !== "undefined" ? (window as unknown as { Highlight?: new () => Set<AbstractRange> & { priority?: number } }).Highlight : undefined;
	if (!css?.highlights || !HighlightCtor) return null;
	let set = css.highlights.get(name);
	if (!set) {
		const created = new HighlightCtor();
		if (name === "diffs-search-current") created.priority = 1;
		css.highlights.set(name, created);
		set = created;
	}
	return set;
}

function scanDiffMatches(shadowRoot: ShadowRoot, pattern: RegExp): ReadOnlySearchMatch[] {
	const matches: ReadOnlySearchMatch[] = [];
	const rows = shadowRoot.querySelectorAll<HTMLElement>("[data-line][data-line-type]");
	for (const row of rows) {
		const lineNumber = Number(row.getAttribute("data-line"));
		if (!Number.isInteger(lineNumber) || lineNumber <= 0) continue;
		const side = getDiffSide(row);
		const text = row.textContent ?? "";
		pattern.lastIndex = 0;
		let m: RegExpExecArray | null = pattern.exec(text);
		while (m !== null) {
			const len = m[0].length;
			if (len === 0) {
				pattern.lastIndex = m.index + 1;
				if (pattern.lastIndex > text.length) break;
				m = pattern.exec(text);
				continue;
			}
			matches.push({ lineNumber, start: m.index, end: m.index + len, side });
			if (matches.length >= MAX_READONLY_MATCHES) return matches;
			m = pattern.exec(text);
		}
	}
	return matches;
}

function findRowForMatch(shadowRoot: ShadowRoot, match: ReadOnlySearchMatch): HTMLElement | null {
	if (match.side) {
		const rows = shadowRoot.querySelectorAll<HTMLElement>(`[data-line="${match.lineNumber}"]`);
		for (const row of rows) {
			if (getDiffSide(row) === match.side) return row;
		}
	}
	return shadowRoot.querySelector<HTMLElement>(`[data-line="${match.lineNumber}"]`);
}

/** 只读文件与 Git Diff 的轻量查找条（复用 @pierre/diffs 的 CSS Custom Highlight 样式）。 */
export function PierreReadOnlySearchBar(props: { hostRef: RefObject<HTMLDivElement | null>; open: boolean; focusNonce: number; onClose: () => void; sourceText?: string; mode: "file" | "diff" }) {
	const { hostRef, open, focusNonce, onClose, sourceText, mode } = props;
	const inputRef = useRef<HTMLInputElement | null>(null);
	const paintedRef = useRef<Array<{ set: Set<AbstractRange>; range: Range }>>([]);
	const [query, setQuery] = useState("");
	const [caseSensitive, setCaseSensitive] = useState(false);
	const [regex, setRegex] = useState(false);
	const [matches, setMatches] = useState<ReadOnlySearchMatch[]>([]);
	const [activeIndex, setActiveIndex] = useState(0);
	const [domRevision, setDomRevision] = useState(0);

	const compiled = useMemo(() => compileReadOnlySearchPattern(query, { caseSensitive, regex }), [query, caseSensitive, regex]);

	const clearHighlights = useCallback(() => {
		for (const entry of paintedRef.current) {
			entry.set.delete(entry.range);
		}
		paintedRef.current = [];
	}, []);

	const paintHighlights = useCallback(
		(list: ReadOnlySearchMatch[], currentIdx: number) => {
			clearHighlights();
			if (!open || list.length === 0) return;
			const shadowRoot = hostRef.current?.querySelector("diffs-container")?.shadowRoot;
			if (!shadowRoot) return;
			const matchSet = getHighlightSet("diffs-search-match");
			const currentSet = getHighlightSet("diffs-search-current");
			if (!matchSet || !currentSet) return;
			const painted: Array<{ set: Set<AbstractRange>; range: Range }> = [];
			const rowCache = new Map<string, HTMLElement | null>();
			for (let i = 0; i < list.length; i++) {
				const item = list[i];
				const key = `${item.side ?? "file"}:${item.lineNumber}`;
				let row = rowCache.get(key);
				if (row === undefined) {
					row = findRowForMatch(shadowRoot, item);
					rowCache.set(key, row);
				}
				if (!row) continue;
				const range = createTextRangeInRow(row, item.start, item.end);
				if (!range) continue;
				const targetSet = i === currentIdx ? currentSet : matchSet;
				targetSet.add(range);
				painted.push({ set: targetSet, range });
			}
			paintedRef.current = painted;
		},
		[clearHighlights, hostRef, open],
	);

	// 打开或再次按 Ctrl+F 时聚焦并全选输入
	useEffect(() => {
		if (!open) return;
		const id = requestAnimationFrame(() => {
			inputRef.current?.focus();
			inputRef.current?.select();
		});
		return () => cancelAnimationFrame(id);
	}, [open, focusNonce]);

	// Diff 展开 hunk / 滚动挂载新行时自动刷新匹配与高亮
	useEffect(() => {
		if (!open) return;
		const host = hostRef.current;
		if (!host) return;
		let rafId = 0;
		const scheduleRefresh = () => {
			cancelAnimationFrame(rafId);
			rafId = requestAnimationFrame(() => {
				if (mode === "diff") setDomRevision((n) => n + 1);
				else paintHighlights(matches, activeIndex);
			});
		};
		const onScroll = () => scheduleRefresh();
		host.addEventListener("scroll", onScroll, true);
		const shadowRoot = host.querySelector("diffs-container")?.shadowRoot;
		const observer = mode === "diff" && shadowRoot && typeof MutationObserver !== "undefined" ? new MutationObserver(scheduleRefresh) : null;
		if (observer && shadowRoot) {
			observer.observe(shadowRoot, { childList: true, subtree: true });
		}
		return () => {
			cancelAnimationFrame(rafId);
			host.removeEventListener("scroll", onScroll, true);
			observer?.disconnect();
		};
	}, [activeIndex, hostRef, matches, mode, open, paintHighlights]);

	// 扫描匹配项
	useEffect(() => {
		if (!open || !compiled.pattern) {
			setMatches([]);
			setActiveIndex(0);
			clearHighlights();
			return;
		}
		if (mode === "file" && sourceText !== undefined) {
			const next = findTextMatchesInLines(sourceText.split(/\r?\n/), compiled.pattern);
			setMatches(next);
			setActiveIndex((idx) => (next.length === 0 ? 0 : Math.min(idx, next.length - 1)));
			return;
		}
		const shadowRoot = hostRef.current?.querySelector("diffs-container")?.shadowRoot;
		if (!shadowRoot) {
			setMatches([]);
			setActiveIndex(0);
			return;
		}
		const next = scanDiffMatches(shadowRoot, compiled.pattern);
		setMatches(next);
		setActiveIndex((idx) => (next.length === 0 ? 0 : Math.min(idx, next.length - 1)));
	}, [clearHighlights, compiled.pattern, domRevision, hostRef, mode, open, sourceText]);

	// 重绘高亮并在关闭/卸载时只清除自己添加的 Range
	useEffect(() => {
		paintHighlights(matches, activeIndex);
		return clearHighlights;
	}, [activeIndex, clearHighlights, matches, paintHighlights]);

	const scrollToMatch = useCallback(
		(idx: number) => {
			const match = matches[idx];
			const host = hostRef.current;
			if (!match || !host) return;
			const shadowRoot = host.querySelector("diffs-container")?.shadowRoot;
			const row = shadowRoot ? findRowForMatch(shadowRoot, match) : null;
			if (row) {
				row.scrollIntoView({ block: "center" });
				requestAnimationFrame(() => paintHighlights(matches, idx));
				return;
			}
			if (mode === "file" && sourceText !== undefined) {
				const totalLines = Math.max(1, sourceText.split(/\r?\n/).length);
				const scroller = host.querySelector<HTMLElement>(".overflow-y-auto, .overflow-auto");
				if (scroller) {
					scroller.scrollTop = Math.max(0, ((match.lineNumber - 1) / totalLines) * scroller.scrollHeight - scroller.clientHeight * 0.4);
					requestAnimationFrame(() => {
						const mounted = hostRef.current?.querySelector("diffs-container")?.shadowRoot;
						const nextRow = mounted ? findRowForMatch(mounted, match) : null;
						nextRow?.scrollIntoView({ block: "center" });
						paintHighlights(matches, idx);
					});
				}
			}
		},
		[hostRef, matches, mode, paintHighlights, sourceText],
	);

	const stepMatch = (delta: 1 | -1) => {
		if (matches.length === 0) return;
		const next = (activeIndex + delta + matches.length) % matches.length;
		setActiveIndex(next);
		scrollToMatch(next);
	};

	if (!open) return null;

	const counterText = compiled.error ? "!" : matches.length === 0 ? "0/0" : `${activeIndex + 1}/${matches.length}`;

	return (
		<div data-pierre-search-bar="true" className="no-drag flex shrink-0 items-center justify-end gap-1 border-b border-border-subtle bg-bg-muted/45 px-3 py-1.5 text-caption text-text-primary" onPointerDown={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
			<input
				ref={inputRef}
				type="text"
				data-slot="input"
				value={query}
				aria-label={t("editor.pierre.searchPlaceholder")}
				placeholder={t("editor.pierre.searchPlaceholder")}
				onChange={(e) => {
					setQuery(e.target.value);
					setActiveIndex(0);
				}}
				onKeyDown={(e) => {
					if (e.key === "Escape") {
						e.preventDefault();
						e.stopPropagation();
						clearHighlights();
						onClose();
						return;
					}
					if (e.key === "Enter") {
						e.preventDefault();
						e.stopPropagation();
						stepMatch(e.shiftKey ? -1 : 1);
					}
				}}
				className={`h-6 min-w-0 flex-1 max-w-56 rounded-xs border bg-bg-panel px-2 font-sans text-caption text-text-primary outline-none placeholder:text-text-tertiary ${compiled.error ? "border-destructive" : "border-border-subtle focus:border-border-strong"}`}
			/>
			<button
				type="button"
				aria-pressed={caseSensitive}
				title={t("editor.pierre.matchCase")}
				onClick={() => setCaseSensitive((v) => !v)}
				className={`inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-xs font-mono text-micro transition-colors ${caseSensitive ? "bg-accent text-text-inverse" : "text-text-secondary hover:bg-bg-hover hover:text-text-primary"}`}
			>
				Aa
			</button>
			<button
				type="button"
				aria-pressed={regex}
				title={t("editor.pierre.regularExpression")}
				onClick={() => setRegex((v) => !v)}
				className={`inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-xs font-mono text-micro transition-colors ${regex ? "bg-accent text-text-inverse" : "text-text-secondary hover:bg-bg-hover hover:text-text-primary"}`}
			>
				.*
			</button>
			<span className={`min-w-[3ch] px-1 text-center font-mono text-micro tabular-nums ${compiled.error ? "text-destructive" : "text-text-tertiary"}`} title={compiled.error ? t("editor.search.invalidRegex") : undefined}>
				{counterText}
			</span>
			<button
				type="button"
				disabled={matches.length === 0}
				title={t("editor.pierre.previousMatch")}
				aria-label={t("editor.pierre.previousMatch")}
				onClick={() => stepMatch(-1)}
				className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-xs text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-35"
			>
				<ChevronUp size={13} aria-hidden="true" />
			</button>
			<button
				type="button"
				disabled={matches.length === 0}
				title={t("editor.pierre.nextMatch")}
				aria-label={t("editor.pierre.nextMatch")}
				onClick={() => stepMatch(1)}
				className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-xs text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-35"
			>
				<ChevronDown size={13} aria-hidden="true" />
			</button>
			<button
				type="button"
				title={t("editor.pierre.closeSearch")}
				aria-label={t("editor.pierre.closeSearch")}
				onClick={() => {
					clearHighlights();
					onClose();
				}}
				className="inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-xs text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary"
			>
				<X size={13} aria-hidden="true" />
			</button>
		</div>
	);
}
