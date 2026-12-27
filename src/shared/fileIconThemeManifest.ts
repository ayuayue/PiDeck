/**
 * 文件图标主题 manifest 纯逻辑模块（与 VS Code FileIconThemeLoader 的 CSS 选择器优先级一致）：
 * 1. 按 (选择器业务 class 数, 样式表先后顺序) 决胜；light 分支多一个 .vs 前缀 class 且排在后面。
 * 2. 支持复合后缀（a.d.ts 先比 d.ts 再比 ts）、语言 ID 映射、文件夹展开态与根目录专属映射。
 * 3. 提供不可信 icon-theme.json（含 JSONC）到纯映射的清洗函数，供主进程导入与构建脚本共用。
 *
 * 纯函数模块：零运行时层 import，可在 Node 单测、主进程、渲染层共用。
 */
import type { IconThemeManifest } from "./types/fileIconTheme";

const SCALAR_FIELDS = ["file", "folder", "folderExpanded", "rootFolder", "rootFolderExpanded"] as const;
const MAP_FIELDS = ["fileNames", "fileExtensions", "languageIds", "folderNames", "folderNamesExpanded", "rootFolderNames", "rootFolderNamesExpanded"] as const;

/** 常见扩展名 → VS Code languageId（仅用于查 languageIds 兜底，扩展名映射本身不依赖它）。 */
export const EXT_TO_LANGUAGE: Readonly<Record<string, string>> = {
	ts: "typescript",
	mts: "typescript",
	cts: "typescript",
	tsx: "typescriptreact",
	js: "javascript",
	mjs: "javascript",
	cjs: "javascript",
	jsx: "javascriptreact",
	json: "json",
	jsonc: "jsonc",
	jsonl: "jsonl",
	md: "markdown",
	mdx: "mdx",
	markdown: "markdown",
	yml: "yaml",
	yaml: "yaml",
	toml: "toml",
	xml: "xml",
	html: "html",
	htm: "html",
	css: "css",
	scss: "scss",
	sass: "sass",
	less: "less",
	styl: "stylus",
	py: "python",
	pyw: "python",
	pyi: "python",
	rb: "ruby",
	erb: "erb",
	go: "go",
	rs: "rust",
	java: "java",
	kt: "kotlin",
	kts: "kotlin",
	c: "c",
	h: "c",
	cpp: "cpp",
	cc: "cpp",
	cxx: "cpp",
	hpp: "cpp",
	hxx: "cpp",
	cs: "csharp",
	php: "php",
	swift: "swift",
	dart: "dart",
	vue: "vue",
	svelte: "svelte",
	astro: "astro",
	sql: "sql",
	sh: "shellscript",
	bash: "shellscript",
	zsh: "shellscript",
	fish: "shellscript",
	ps1: "powershell",
	psm1: "powershell",
	bat: "bat",
	cmd: "bat",
	pl: "perl",
	pm: "perl",
	lua: "lua",
	r: "r",
	jl: "julia",
	ex: "elixir",
	exs: "elixir",
	erl: "erlang",
	hrl: "erlang",
	clj: "clojure",
	cljs: "clojure",
	elm: "elm",
	hs: "haskell",
	ml: "ocaml",
	mli: "ocaml",
	fs: "fsharp",
	fsx: "fsharp",
	scala: "scala",
	groovy: "groovy",
	gradle: "groovy",
	tex: "latex",
	bib: "bibtex",
	graphql: "graphql",
	gql: "graphql",
	proto: "proto",
	tf: "terraform",
	hcl: "hcl",
	nix: "nix",
	zig: "zig",
	gitignore: "ignore",
	gitattributes: "gitattributes",
	env: "dotenv",
	ini: "ini",
	conf: "ini",
	cfg: "ini",
	properties: "properties",
	txt: "plaintext",
	log: "log",
	csv: "csv",
	tsv: "csv",
	prisma: "prisma",
};

export interface IconLookupResult<T> {
	id: T | null;
	specific: boolean;
	via: string;
}

type Candidate<T> = { spec: number; order: number; id: T; via: string; specific: boolean };

function pickBest<T>(cands: Candidate<T>[]): Candidate<T> | null {
	let best: Candidate<T> | null = null;
	for (const c of cands) {
		if (!c || c.id === undefined || c.id === null || c.id === "") continue;
		if (!best || c.spec > best.spec || (c.spec === best.spec && c.order >= best.order)) best = c;
	}
	return best;
}

const hasOwn = (obj: unknown, key: string): obj is Record<string, unknown> => typeof obj === "object" && obj !== null && Object.prototype.hasOwnProperty.call(obj, key);

export function lookupFileIcon<T>(m: IconThemeManifest<T>, rawName: string, isDark: boolean): IconLookupResult<T> {
	const lower = String(rawName).split(/[\\/]/).pop()?.toLowerCase() ?? "";
	const light = isDark ? undefined : m.light;
	const cands: Candidate<T>[] = [];
	const push = (spec: number, order: number, id: T | undefined, via: string, specific: boolean) => {
		if (id !== undefined && id !== null) cands.push({ spec, order, id, via, specific });
	};

	push(1, 0, m.file, "default", false);
	if (light) push(2, 1, light.file, "light:default", false);

	const lastDot = lower.lastIndexOf(".");
	const primaryExt = lastDot !== -1 ? lower.slice(lastDot + 1) : lower;
	const lang = EXT_TO_LANGUAGE[primaryExt];
	if (lang) {
		if (m.languageIds) push(2, 0, m.languageIds[lang], "lang:" + lang, true);
		if (light && light.languageIds) push(3, 1, light.languageIds[lang], "light:lang:" + lang, true);
		// VS Code 官方行为：jsonc 缺省回退 json 的 languageIds
		if (lang === "jsonc") {
			if (m.languageIds && !m.languageIds.jsonc) push(2, 0, m.languageIds.json, "lang:json", true);
			if (light && light.languageIds && !light.languageIds.jsonc) push(3, 1, light.languageIds.json, "light:lang:json", true);
		}
	}

	if (m.fileExtensions || (light && light.fileExtensions)) {
		for (let dot = lower.indexOf("."); dot !== -1; dot = lower.indexOf(".", dot + 1)) {
			const extKey = lower.slice(dot + 1);
			if (!extKey) continue;
			const spec = extKey.split(".").length + 2;
			if (m.fileExtensions && hasOwn(m.fileExtensions, extKey)) push(spec, 0, m.fileExtensions[extKey], "ext:" + extKey, true);
			if (light && light.fileExtensions && hasOwn(light.fileExtensions, extKey)) push(spec + 1, 1, light.fileExtensions[extKey], "light:ext:" + extKey, true);
		}
	}

	const nameSpec = lower.split(".").length + 3;
	if (m.fileNames && hasOwn(m.fileNames, lower)) push(nameSpec, 0, m.fileNames[lower], "fileName", true);
	if (light && light.fileNames && hasOwn(light.fileNames, lower)) push(nameSpec + 1, 1, light.fileNames[lower], "light:fileName", true);

	const best = pickBest(cands);
	return best ? { id: best.id, specific: best.specific, via: best.via } : { id: null, specific: false, via: "default" };
}

export function lookupFolderIcon<T>(m: IconThemeManifest<T>, rawName: string, isExpanded: boolean, isRoot: boolean, isDark: boolean): IconLookupResult<T> {
	const lower = String(rawName).split(/[\\/]/).pop()?.toLowerCase() ?? "";
	const light = isDark ? undefined : m.light;
	const cands: Candidate<T>[] = [];
	const push = (spec: number, order: number, id: T | undefined, via: string, specific: boolean) => {
		if (id !== undefined && id !== null) cands.push({ spec, order, id, via, specific });
	};

	const folderDef = isRoot && m.rootFolder !== undefined ? m.rootFolder : m.folder;
	const folderExDef = isRoot && m.rootFolderExpanded !== undefined ? m.rootFolderExpanded : m.folderExpanded;
	push(1, 0, folderDef, isRoot ? "rootFolder" : "folder", false);
	if (isExpanded) push(5, 0, folderExDef, "folderExpanded", false);

	if (m.folderNames && hasOwn(m.folderNames, lower)) push(2, isRoot ? 1 : 0, m.folderNames[lower], "folderName", true);
	if (isExpanded && m.folderNamesExpanded && hasOwn(m.folderNamesExpanded, lower)) push(6, isRoot ? 1 : 0, m.folderNamesExpanded[lower], "folderNameExpanded", true);
	if (isRoot) {
		if (m.rootFolderNames && hasOwn(m.rootFolderNames, lower)) push(2, 2, m.rootFolderNames[lower], "rootFolderName", true);
		if (isExpanded && m.rootFolderNamesExpanded && hasOwn(m.rootFolderNamesExpanded, lower)) push(6, 2, m.rootFolderNamesExpanded[lower], "rootFolderNameExpanded", true);
	}

	if (light) {
		const lFolder = isRoot && light.rootFolder !== undefined ? light.rootFolder : light.folder;
		const lFolderEx = isRoot && light.rootFolderExpanded !== undefined ? light.rootFolderExpanded : light.folderExpanded;
		push(2, 1, lFolder, "light:folder", false);
		if (isExpanded) push(6, 1, lFolderEx, "light:folderExpanded", false);
		if (light.folderNames && hasOwn(light.folderNames, lower)) push(3, 1, light.folderNames[lower], "light:folderName", true);
		if (isExpanded && light.folderNamesExpanded && hasOwn(light.folderNamesExpanded, lower)) push(7, 1, light.folderNamesExpanded[lower], "light:folderNameExpanded", true);
		if (isRoot) {
			if (light.rootFolderNames && hasOwn(light.rootFolderNames, lower)) push(3, 2, light.rootFolderNames[lower], "light:rootFolderName", true);
			if (isExpanded && light.rootFolderNamesExpanded && hasOwn(light.rootFolderNamesExpanded, lower)) push(7, 2, light.rootFolderNamesExpanded[lower], "light:rootFolderNameExpanded", true);
		}
	}

	const best = pickBest(cands);
	return best ? { id: best.id, specific: best.specific, via: best.via } : { id: null, specific: false, via: "folder" };
}

/**
 * 把不可信的 icon-theme.json 关联表清洗为 IconThemeManifest<U>。
 * mapDef 返回非 null 的映射目标才会保留；值为 null/undefined 的映射位置直接省略（自然回退）。
 * 所有键统一小写；跳过含 `/` 的路径限定键（文件树按文件名匹配，路径键由上游部分主题用于特定目录嵌套，体积收益低）。
 */
export function pickIconThemeAssociations<U>(raw: unknown, mapDef: (defId: string) => U | null, mapLightDef?: (defId: string) => U | null): IconThemeManifest<U> {
	const src = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
	const buildLevel = (level: Record<string, unknown>, resolveDef: (defId: string) => U | null) => {
		const out: Record<string, unknown> = {};
		for (const field of SCALAR_FIELDS) {
			const v = level[field];
			if (typeof v === "string" && v) {
				const mapped = resolveDef(v);
				if (mapped !== null && mapped !== undefined && mapped !== "") out[field] = mapped;
			}
		}
		for (const field of MAP_FIELDS) {
			const map = level[field];
			if (!map || typeof map !== "object" || Array.isArray(map)) continue;
			const clean: Record<string, U> = {};
			for (const [k, v] of Object.entries(map as Record<string, unknown>)) {
				const key = k.toLowerCase();
				if (!key || key.includes("/") || key.length > 120) continue;
				const values = Array.isArray(v) ? v : [v];
				for (const item of values) {
					if (typeof item !== "string" || !item) continue;
					const mapped = resolveDef(item);
					if (mapped !== null && mapped !== undefined && mapped !== "") {
						clean[key] = mapped;
						break;
					}
				}
			}
			if (Object.keys(clean).length) out[field] = clean;
		}
		return out;
	};

	const base = buildLevel(src, mapDef);
	const baseOut = base as IconThemeManifest<U>;
	const lightRaw = src.light;
	if (lightRaw && typeof lightRaw === "object" && !Array.isArray(lightRaw)) {
		const lightOut = buildLevel(lightRaw as Record<string, unknown>, mapLightDef ?? mapDef) as IconThemeManifest<U>["light"];
		if (lightOut && Object.keys(lightOut).length) baseOut.light = lightOut;
	}
	return baseOut;
}

/** 剥离 JSONC 注释与尾逗号（状态机实现，字符串里的 http:// 或 /* 不会被误删）。 */
export function stripJsoncText(text: string): string {
	let out = "";
	let inString = false;
	let escaped = false;
	let i = 0;
	while (i < text.length) {
		const ch = text[i];
		const next = text[i + 1];
		if (inString) {
			out += ch;
			if (escaped) escaped = false;
			else if (ch === "\\") escaped = true;
			else if (ch === '"') inString = false;
			i++;
			continue;
		}
		if (ch === '"') {
			inString = true;
			out += ch;
			i++;
			continue;
		}
		if (ch === "/" && next === "/") {
			i += 2;
			while (i < text.length && text[i] !== "\n") i++;
			continue;
		}
		if (ch === "/" && next === "*") {
			i += 2;
			while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
			i += 2;
			continue;
		}
		if (ch === ",") {
			let j = i + 1;
			while (j < text.length && /\s/.test(text[j])) j++;
			if (text[j] === "}" || text[j] === "]") {
				i++;
				continue;
			}
		}
		out += ch;
		i++;
	}
	return out;
}
