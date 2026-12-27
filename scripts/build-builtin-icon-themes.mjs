#!/usr/bin/env node
/**
 * 内置文件图标主题（A Material / B Catppuccin / C Symbols）离线资源编译脚本。
 *
 * 产出（提交进仓库，运行时纯离线零网络）：
 *   src/renderer/src/assets/fileIconThemes/material.json
 *   src/renderer/src/assets/fileIconThemes/catppuccin.json
 *   src/renderer/src/assets/fileIconThemes/symbols.json
 *   src/renderer/src/assets/fileIconThemes/<id>.LICENSE.txt （上游 MIT 原文，随包分发合规）
 *
 * 原理：与 VS Code icon-theme.json 同构的官方映射表原样保留，图标定义编译为去重 SVG 字符串池的
 * 整数下标；只保留实际被映射引用的 SVG（未引用项裁剪）。Catppuccin 的 Latte（浅底）与 Mocha（暗底）
 * 两个官方风味共享同一个 SVG 池，运行时按明暗自动选 manifest。
 *
 * 重跑方式（维护者需要升级版本时手动执行，npm run build:fast 不依赖本脚本）：
 *   node scripts/build-builtin-icon-themes.mjs
 * 来源缓存放 `.tmp/builtin-icon-theme-sources/`（gitignore），首次自动从 npm registry / Open VSX 下载。
 */
import fs from "node:fs";
import path from "node:path";
import https from "node:https";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = path.join(ROOT, "src/renderer/src/assets/fileIconThemes");
const CACHE_DIR = path.join(ROOT, ".tmp/builtin-icon-theme-sources");

const { loadTsCommonJs } = await import(pathToFileURL(path.join(ROOT, "tests/helpers/loadTsCommonJs.mjs")).href);
const core = loadTsCommonJs("src/shared/fileIconThemeManifest.ts");
const zipReader = loadTsCommonJs("src/main/fileIconThemes/zipArchive.ts");

function download(url, dest, redirects = 0) {
	if (fs.existsSync(dest) && fs.statSync(dest).size > 0) return Promise.resolve(dest);
	if (redirects > 8) return Promise.reject(new Error("Too many redirects: " + url));
	return new Promise((resolve, reject) => {
		const req = https.get(url, { headers: { "User-Agent": "pideck-icon-theme-builder" } }, (res) => {
			if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
				res.resume();
				const next = new URL(res.headers.location, url).toString();
				return download(next, dest, redirects + 1).then(resolve, reject);
			}
			if (res.statusCode !== 200) {
				res.resume();
				return reject(new Error(`Download failed ${res.statusCode}: ${url}`));
			}
			fs.mkdirSync(path.dirname(dest), { recursive: true });
			const tmp = dest + ".part";
			const ws = fs.createWriteStream(tmp);
			res.pipe(ws);
			ws.on("finish", () =>
				ws.close(() => {
					fs.renameSync(tmp, dest);
					resolve(dest);
				}),
			);
			ws.on("error", reject);
		});
		req.setTimeout(60000, () => req.destroy(new Error("Download timeout: " + url)));
		req.on("error", reject);
	});
}

async function ensureSources() {
	fs.mkdirSync(CACHE_DIR, { recursive: true });
	// 1. Material：npm tgz
	const materialPkgDir = path.join(CACHE_DIR, "material/package");
	fs.mkdirSync(materialPkgDir, { recursive: true });
	if (!fs.existsSync(path.join(materialPkgDir, "dist/material-icons.json"))) {
		const matDir = path.join(CACHE_DIR, "material");
		console.log("Fetching material-icon-theme@5.41.0 from npm...");
		execFileSync("npm pack material-icon-theme@5.41.0 --pack-destination .", { cwd: matDir, stdio: "pipe", shell: true });
		const tgz = fs.readdirSync(matDir).find((f) => /^material-icon-theme-.*\.tgz$/.test(f));
		if (!tgz) throw new Error("material tgz not found after npm pack");
		execFileSync("tar", ["-xzf", tgz, "-C", "."], { stdio: "pipe", cwd: matDir });
	}
	// 2. Catppuccin：Open VSX vsix（内存读取，不落盘解压目录）
	const catVsix = path.join(CACHE_DIR, "catppuccin.vsix");
	await download("https://open-vsx.org/api/Catppuccin/catppuccin-vsc-icons/1.26.0/file/Catppuccin.catppuccin-vsc-icons-1.26.0.vsix", catVsix);
	// 3. Symbols：Open VSX vsix
	const symbolsVsix = path.join(CACHE_DIR, "symbols.vsix");
	await download("https://open-vsx.org/api/miguelsolorio/symbols/0.0.26/file/miguelsolorio.symbols-0.0.26.vsix", symbolsVsix);
}

function readVsixJsonMap(vsixPath) {
	const zr = zipReader.readZipInMemory(fs.readFileSync(vsixPath), undefined, [".txt"]);
	if (!zr.ok) throw new Error(`Cannot read ${vsixPath}: ${zr.errorCode}`);
	const map = new Map();
	for (const e of zr.entries) map.set(e.path, e.data);
	return map;
}

function makeSvgLoader(fullThemeDirInSource, fromDiskDir, vsixMap) {
	const lowerKeys = new Map();
	if (vsixMap) for (const k of vsixMap.keys()) lowerKeys.set(k.toLowerCase(), k);
	return (iconPath) => {
		const cleanRel = path.posix.normalize(path.posix.join(fullThemeDirInSource, iconPath.replace(/\\/g, "/")));
		if (cleanRel.startsWith("..") || cleanRel.startsWith("/")) return null;
		if (fromDiskDir) {
			const p = path.resolve(fromDiskDir, cleanRel);
			if (!fs.existsSync(p) || !fs.statSync(p).isFile()) return null;
			return fs.readFileSync(p, "utf8");
		}
		const direct = vsixMap.get(cleanRel);
		if (direct) return direct.toString("utf8");
		const actualKey = lowerKeys.get(cleanRel.toLowerCase());
		return actualKey ? vsixMap.get(actualKey).toString("utf8") : null;
	};
}

/** 把官方 icon-theme.json 编译成 { manifest(整数索引), icons(SVG池) }，只保留被映射引用到的图标。 */
function compileOfficialManifest(raw, loadSvg, poolState) {
	const defToIdx = new Map();
	const mapDef = (defId) => {
		if (defToIdx.has(defId)) return defToIdx.get(defId);
		const def = raw.iconDefinitions?.[defId];
		const iconPath = def && typeof def.iconPath === "string" ? def.iconPath.trim() : "";
		if (!iconPath || !/\.svg$/i.test(iconPath)) {
			defToIdx.set(defId, null);
			return null;
		}
		const svgRaw = loadSvg(iconPath);
		const clean = svgRaw ? cleanSvg(svgRaw) : null;
		if (!clean) {
			defToIdx.set(defId, null);
			return null;
		}
		let idx = poolState.index.get(clean);
		if (idx === undefined) {
			idx = poolState.icons.length;
			poolState.icons.push(clean);
			poolState.index.set(clean, idx);
		}
		defToIdx.set(defId, idx);
		return idx;
	};
	return core.pickIconThemeAssociations(raw, mapDef);
}

function cleanSvg(svgText) {
	const cleanSrc = svgText.replace(/<\?xml[\s\S]*?\?>/g, "").replace(/<!--[\s\S]*?-->/g, "");
	const startIdx = cleanSrc.indexOf("<svg");
	const endIdx = cleanSrc.lastIndexOf("</svg>");
	if (startIdx < 0 || endIdx <= startIdx) return null;
	const openEnd = cleanSrc.indexOf(">", startIdx);
	const rawAttrs = cleanSrc.slice(startIdx + 4, openEnd);
	let inner = cleanSrc
		.slice(openEnd + 1, endIdx)
		.replace(/<title\b[\s\S]*?<\/title>/gi, "")
		.replace(/<desc\b[\s\S]*?<\/desc>/gi, "")
		.replace(/<metadata\b[\s\S]*?<\/metadata>/gi, "")
		.replace(/<sodipodi:[a-zA-Z-]+\b[\s\S]*?(?:<\/sodipodi:[a-zA-Z-]+>|\/>)/gi, "")
		.replace(/<inkscape:[a-zA-Z-]+\b[\s\S]*?(?:<\/inkscape:[a-zA-Z-]+>|\/>)/gi, "")
		.replace(/\s(?:sodipodi|inkscape|serif):[a-zA-Z0-9_-]+\s*=\s*("[^"]*"|'[^']*')/g, "")
		.replace(/\s+xml:space\s*=\s*("[^"]*"|'[^']*')/g, "")
		.trim();
	if (!inner) return null;
	let vb = (rawAttrs.match(/\bviewBox\s*=\s*"([^"]+)"/i) || [])[1];
	if (!vb) {
		const w = parseFloat((rawAttrs.match(/\bwidth\s*=\s*"([^"]+)"/i) || [])[1] || "");
		const h = parseFloat((rawAttrs.match(/\bheight\s*=\s*"([^"]+)"/i) || [])[1] || "");
		vb = w > 0 && h > 0 ? `0 0 ${w} ${h}` : "0 0 24 24";
	}
	const kept = rawAttrs
		.replace(/\s(width|height|viewBox|xml:space)\s*=\s*("[^"]*"|'[^']*')/gi, "")
		.replace(/\sxmlns(?::[a-zA-Z0-9_-]+)?\s*=\s*("[^"]*"|'[^']*')/gi, "")
		.replace(/\s(?:sodipodi|inkscape|serif):[a-zA-Z0-9_-]+\s*=\s*("[^"]*"|'[^']*')/g, "")
		.replace(/\s(?!xlink:)[a-zA-Z][a-zA-Z0-9-]*:[a-zA-Z0-9_-]+\s*=\s*("[^"]*"|'[^']*')/g, "")
		.trim();
	return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="${vb}"${kept ? " " + kept : ""}>${inner.replace(/>\s+</g, "><")}</svg>`;
}

function writeBundle(id, bundle, licenseText) {
	fs.mkdirSync(OUT_DIR, { recursive: true });
	const jsonPath = path.join(OUT_DIR, `${id}.json`);
	const json = JSON.stringify(bundle);
	fs.writeFileSync(jsonPath, json, "utf8");
	fs.writeFileSync(path.join(OUT_DIR, `${id}.LICENSE.txt`), licenseText.trim() + "\n", "utf8");
	console.log(`${id}.json written: pool=${bundle.icons.length} icons, size=${(Buffer.byteLength(json) / 1024).toFixed(0)} KB`);
}

async function main() {
	await ensureSources();
	const materialDir = path.join(CACHE_DIR, "material/package");
	const materialRaw = JSON.parse(fs.readFileSync(path.join(materialDir, "dist/material-icons.json"), "utf8"));
	const materialPool = { icons: [], index: new Map() };
	const materialManifest = compileOfficialManifest(materialRaw, makeSvgLoader("dist", materialDir, null), materialPool);
	writeBundle("material", { id: "material", label: "Material Icon Theme", manifest: materialManifest, icons: materialPool.icons }, fs.readFileSync(path.join(materialDir, "LICENSE"), "utf8"));

	const catMap = readVsixJsonMap(path.join(CACHE_DIR, "catppuccin.vsix"));
	const catPool = { icons: [], index: new Map() };
	const latteManifest = compileOfficialManifest(JSON.parse(catMap.get("extension/dist/latte/theme.json").toString("utf8")), makeSvgLoader("extension/dist/latte", null, catMap), catPool);
	const mochaManifest = compileOfficialManifest(JSON.parse(catMap.get("extension/dist/mocha/theme.json").toString("utf8")), makeSvgLoader("extension/dist/mocha", null, catMap), catPool);
	writeBundle("catppuccin", { id: "catppuccin", label: "Catppuccin Icons", manifest: latteManifest, darkManifest: mochaManifest, icons: catPool.icons }, catMap.get("extension/LICENSE.txt").toString("utf8"));

	const symMap = readVsixJsonMap(path.join(CACHE_DIR, "symbols.vsix"));
	const symPool = { icons: [], index: new Map() };
	const symRaw = JSON.parse(symMap.get("extension/src/symbol-icon-theme.json").toString("utf8"));
	const symManifest = compileOfficialManifest(symRaw, makeSvgLoader("extension/src", null, symMap), symPool);
	writeBundle("symbols", { id: "symbols", label: "Symbols", manifest: symManifest, icons: symPool.icons }, symMap.get("extension/LICENSE.txt").toString("utf8"));
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
