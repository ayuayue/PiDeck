#!/usr/bin/env node
/**
 * UI 设计纪律静态扫描器（配合 DESIGN.md / docs/ui-and-css.md / pideck-ui-feature）。
 *
 * 锁死五类高复发退化（纯可判定规则，零主观审美猜测）：
 * 1. deadShadowVariables：引用了任何 .css 中未定义的 var(--shadow-*) 变量；
 * 2. arbitraryOrOversizedRadii：桌面自研 TSX 出现 rounded-2xl / rounded-3xl 或白名单外的 rounded-[...]；
 * 3. literalStatusColors：桌面自研 TSX 直接写 emerald/amber/rose/red/green/yellow 字面状态色；
 * 4. fadedReadableText：桌面自研 TSX 用 text-muted-foreground/10..40，或在非装饰文本行用 /45..60 压糊可读字；
 * 5. refOnDisplayContents & webTransitionAll：JSX 同一开标签同时挂 ref={...} 与 display:contents（clientWidth 恒为 0），或 web/ 下回潮 transition-all；
 * 6. unregisteredHexLiterals：桌面自研 TSX 出现未登记于 .impeccable/config.json detector.ignoreFiles 的裸 #hex 颜色字面量（剥离注释后扫描）；
 * 7. rawNativeSelect：桌面自研 TSX 出现原生 <select> 元素（应使用 shadcn Select）。
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_RENDERER_ROOT = join(REPO_ROOT, "src", "renderer", "src");
const DEFAULT_IMPECCABLE_CONFIG = join(REPO_ROOT, ".impeccable", "config.json");

/** DESIGN.md §Shapes 登记的局部字面量圆角 + 极小状态像素块 1px/3px + inherit */
export const ALLOWED_ARBITRARY_RADII = new Set(["rounded-[1px]", "rounded-[2px]", "rounded-[3px]", "rounded-[14px]", "rounded-[inherit]"]);

const SHADOW_DEF_RE = /(--shadow-[a-z0-9-]+)\s*:/g;
const SHADOW_USE_RE = /var\(\s*(--shadow-[a-z0-9-]+)\b/g;
const BAD_RADIUS_RE = /\brounded-(?:2xl|3xl|\[[^\]]+\])/g;
const LITERAL_STATUS_COLOR_RE = /\b(?:text|bg|border|ring|from|to|via)-(?:emerald|amber|rose|red|green|yellow)-\d{2,3}\b/g;
const ULTRA_FADED_MUTED_RE = /\btext-muted-foreground\/(?:[1-3]\d|40)\b/g;
const SEMI_FADED_MUTED_RE = /\btext-muted-foreground\/(?:45|50|55|60)\b/g;
const JSX_OPEN_TAG_RE = /<[A-Za-z][\w.]*\b(?:[^>"'{]|"[^"]*"|'[^']*'|\{[^{}]*\})*>/g;
const HEX_COLOR_RE = /(?<![&\w])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g;
const RAW_SELECT_RE = /<select\b/g;

function normalizeIgnorePath(entry) {
	const posix = toPosix(String(entry).trim()).replace(/^\.\//, "");
	return posix.startsWith("src/renderer/src/") ? posix.slice("src/renderer/src/".length) : posix;
}

function loadIgnoredFiles({ impeccableConfigPath = DEFAULT_IMPECCABLE_CONFIG, ignoreFiles } = {}) {
	if (Array.isArray(ignoreFiles)) {
		return new Set(ignoreFiles.map(normalizeIgnorePath));
	}
	if (!existsSync(impeccableConfigPath)) return new Set();
	const parsed = JSON.parse(readFileSync(impeccableConfigPath, "utf8"));
	const list = Array.isArray(parsed?.detector?.ignoreFiles) ? parsed.detector.ignoreFiles : [];
	return new Set(list.map(normalizeIgnorePath));
}

/**
 * 使用 TypeScript AST 剥离 JS/TS/TSX 的 // 与 /* 注释（正确处理正则字面量、JSX 注释、
 * 模板字符串与 URL 中的 ://），并保留换行符以便行号对齐。
 */
function stripComments(source, fileName = "file.tsx") {
	const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
	const ranges = [];
	const seen = new Set();
	const addRange = (r) => {
		const key = `${r.pos}:${r.end}`;
		if (!seen.has(key)) {
			seen.add(key);
			ranges.push(r);
		}
	};
	const visit = (node) => {
		const leading = ts.getLeadingCommentRanges(source, node.pos);
		if (leading) leading.forEach(addRange);
		const trailing = ts.getTrailingCommentRanges(source, node.end);
		if (trailing) trailing.forEach(addRange);
		for (const child of node.getChildren(sf)) {
			const childLeading = ts.getLeadingCommentRanges(source, child.pos);
			if (childLeading) childLeading.forEach(addRange);
			const childTrailing = ts.getTrailingCommentRanges(source, child.end);
			if (childTrailing) childTrailing.forEach(addRange);
			visit(child);
		}
	};
	visit(sf);
	if (ranges.length === 0) return source;
	const chars = source.split("");
	for (const r of ranges) {
		for (let i = r.pos; i < r.end; i++) {
			if (chars[i] !== "\n" && chars[i] !== "\r") chars[i] = " ";
		}
	}
	return chars.join("");
}

function toPosix(p) {
	return p.split(sep).join("/");
}

function walkFiles(dir, exts, out = []) {
	if (!existsSync(dir)) return out;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) walkFiles(full, exts, out);
		else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
	}
	return out;
}

function isDesktopSelfAuthoredTsx(relPosix) {
	if (!relPosix.endsWith(".tsx")) return false;
	if (relPosix.includes("/ui-shadcn/") || relPosix.startsWith("ui-shadcn/")) return false;
	if (relPosix.includes("/components/motion/") || relPosix.startsWith("components/motion/")) return false;
	if (relPosix.includes("/web/") || relPosix.startsWith("web/")) return false;
	return true;
}

function isDecorativeMutedLine(line) {
	if (line.includes('aria-hidden="true"') || line.includes("aria-hidden={true}")) return true;
	if (line.includes("iconClassName") || line.includes("select-none")) return true;
	if (/\b(?:SETUP_STEP_TONE|\w*ICON\w*)\b/.test(line)) return true;
	if (/>\s*[·•/|-]\s*</.test(line)) return true;
	return false;
}

function tagHasDisplayContents(tag) {
	return /\bclassName=(?:"[^"]*\bcontents\b[^"]*"|'[^']*\bcontents\b[^']*'|\{[^}]*["'`]\bcontents\b["'`][^}]*\})/.test(tag);
}

export function scanUiDesignDiscipline({ rendererRoot = DEFAULT_RENDERER_ROOT, impeccableConfigPath, ignoreFiles } = {}) {
	const allFiles = walkFiles(rendererRoot, [".css", ".ts", ".tsx"]);
	const cssFiles = allFiles.filter((f) => f.endsWith(".css"));
	const tsxFiles = allFiles.filter((f) => f.endsWith(".tsx"));
	const ignoredHexFiles = loadIgnoredFiles({ impeccableConfigPath, ignoreFiles });

	const definedShadows = new Set();
	for (const file of cssFiles) {
		const content = readFileSync(file, "utf8");
		for (const match of content.matchAll(SHADOW_DEF_RE)) definedShadows.add(match[1]);
	}

	const violations = {
		deadShadowVariables: [],
		arbitraryOrOversizedRadii: [],
		literalStatusColors: [],
		fadedReadableText: [],
		refOnDisplayContents: [],
		webTransitionAll: [],
		unregisteredHexLiterals: [],
		rawNativeSelect: [],
	};

	for (const file of allFiles) {
		const rel = toPosix(relative(rendererRoot, file));
		const content = readFileSync(file, "utf8");
		for (const match of content.matchAll(SHADOW_USE_RE)) {
			if (!definedShadows.has(match[1])) {
				violations.deadShadowVariables.push(`${rel}: ${match[1]}`);
			}
		}
	}

	for (const file of tsxFiles) {
		const rel = toPosix(relative(rendererRoot, file));
		const content = readFileSync(file, "utf8");

		for (const match of content.matchAll(JSX_OPEN_TAG_RE)) {
			const tag = match[0];
			if (/\bref=\{/.test(tag) && tagHasDisplayContents(tag)) {
				violations.refOnDisplayContents.push(`${rel}: ${tag.replace(/\s+/g, " ").slice(0, 96)}`);
			}
		}

		if (rel.startsWith("web/") || rel.includes("/web/")) {
			if (/\btransition-all\b/.test(content)) {
				violations.webTransitionAll.push(rel);
			}
			continue;
		}

		if (!isDesktopSelfAuthoredTsx(rel)) continue;

		for (const match of content.matchAll(BAD_RADIUS_RE)) {
			if (!ALLOWED_ARBITRARY_RADII.has(match[0])) {
				violations.arbitraryOrOversizedRadii.push(`${rel}: ${match[0]}`);
			}
		}

		const colorHits = [...new Set([...content.matchAll(LITERAL_STATUS_COLOR_RE)].map((m) => m[0]))];
		if (colorHits.length > 0) {
			violations.literalStatusColors.push(`${rel}: ${colorHits.join(", ")}`);
		}

		const lines = content.split("\n");
		lines.forEach((line, idx) => {
			const trimmed = line.trim();
			if (trimmed.startsWith("//") || trimmed.startsWith("*")) return;
			for (const match of line.matchAll(ULTRA_FADED_MUTED_RE)) {
				violations.fadedReadableText.push(`${rel}:${idx + 1}: ${match[0]}`);
			}
			if (!isDecorativeMutedLine(line)) {
				for (const match of line.matchAll(SEMI_FADED_MUTED_RE)) {
					violations.fadedReadableText.push(`${rel}:${idx + 1}: ${match[0]}`);
				}
			}
		});

		const stripped = stripComments(content, rel);
		const strippedLines = stripped.split("\n");
		if (!ignoredHexFiles.has(rel)) {
			strippedLines.forEach((line, idx) => {
				const hexHits = [...new Set([...line.matchAll(HEX_COLOR_RE)].map((m) => m[0]))];
				for (const hit of hexHits) {
					violations.unregisteredHexLiterals.push(`${rel}:${idx + 1}: ${hit}`);
				}
			});
		}
		strippedLines.forEach((line, idx) => {
			for (const _match of line.matchAll(RAW_SELECT_RE)) {
				violations.rawNativeSelect.push(`${rel}:${idx + 1}: <select>`);
			}
		});
	}

	return { definedShadows: [...definedShadows].sort(), violations };
}

function main() {
	const { definedShadows, violations } = scanUiDesignDiscipline();
	const entries = Object.entries(violations).filter(([, items]) => items.length > 0);
	if (entries.length > 0) {
		console.error("[check-ui-discipline] 发现 UI 设计纪律违例：");
		for (const [rule, items] of entries) {
			console.error(`  [${rule}] (${items.length})`);
			for (const item of items) console.error(`    - ${item}`);
		}
		process.exit(1);
	}
	console.log(`[check-ui-discipline] ok：阴影变量 ${definedShadows.length} 项已核对，圆角 / 语义状态色 / 文本可读性 / 测宽容器 / 裸 hex / 原生 select 零违例`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
