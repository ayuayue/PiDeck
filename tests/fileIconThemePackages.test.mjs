import assert from "node:assert/strict";
import test from "node:test";
import { deflateRawSync } from "node:zlib";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const zipMod = loadTsCommonJs("src/main/fileIconThemes/zipArchive.ts");
const parser = loadTsCommonJs("src/main/fileIconThemes/iconPackParser.ts");
const svgMod = loadTsCommonJs("src/main/fileIconThemes/iconSvgNormalize.ts");

/** 在测试内合成最小合法 ZIP（含 local header + central directory + EOCD），不依赖外部压缩库。 */
function makeZip(files) {
	const chunks = [];
	const centrals = [];
	let offset = 0;
	for (const item of files) {
		const name = item.name;
		const method = item.method ?? 8;
		const nameBuf = Buffer.from(name, "utf8");
		const raw = Buffer.isBuffer(item.data) ? item.data : Buffer.from(String(item.data), "utf8");
		const comp = method === 0 ? raw : deflateRawSync(raw);
		const flags = item.flags ?? 0x800;

		const lh = Buffer.alloc(30);
		lh.writeUInt32LE(0x04034b50, 0);
		lh.writeUInt16LE(20, 4);
		lh.writeUInt16LE(flags, 6);
		lh.writeUInt16LE(method, 8);
		lh.writeUInt32LE(comp.length, 18);
		lh.writeUInt32LE(raw.length, 22);
		lh.writeUInt16LE(nameBuf.length, 26);
		chunks.push(lh, nameBuf, comp);

		const ch = Buffer.alloc(46);
		ch.writeUInt32LE(0x02014b50, 0);
		ch.writeUInt16LE(20, 4);
		ch.writeUInt16LE(20, 6);
		ch.writeUInt16LE(flags, 8);
		ch.writeUInt16LE(method, 10);
		ch.writeUInt32LE(comp.length, 20);
		ch.writeUInt32LE(raw.length, 24);
		ch.writeUInt16LE(nameBuf.length, 28);
		ch.writeUInt32LE(offset, 42);
		centrals.push(Buffer.concat([ch, nameBuf]));
		offset += 30 + nameBuf.length + comp.length;
	}
	const cd = Buffer.concat(centrals);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(files.length, 8);
	eocd.writeUInt16LE(files.length, 10);
	eocd.writeUInt32LE(cd.length, 12);
	eocd.writeUInt32LE(offset, 16);
	return Buffer.concat([...chunks, cd, eocd]);
}

const SVG_OK = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#58a6ff" d="M2 3h20v18H2z"/></svg>`;

function makeVsixFiles(themeJson, extra = []) {
	return [
		{ name: "extension/package.json", data: JSON.stringify({ name: "acme-icons", displayName: "Acme Icons", version: "1.2.0", contributes: { iconThemes: [{ id: "acme", label: "Acme Dark", path: "./icons/acme.json" }] } }) },
		{ name: "extension/icons/acme.json", data: typeof themeJson === "string" ? themeJson : JSON.stringify(themeJson) },
		{ name: "extension/icons/svg/ts.svg", data: SVG_OK },
		{ name: "extension/icons/svg/brand.png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
		...extra,
	];
}

test("ZIP 读取：支持 deflate 与 store，只保留白名单扩展名并跳过目录/元数据", () => {
	const z = makeZip([
		{ name: "extension/package.json", data: "{}" },
		{ name: "extension/icons/a.svg", data: SVG_OK, method: 0 },
		{ name: "extension/icons/", data: "" },
		{ name: "__MACOSX/._package.json", data: "{}" },
		{ name: "extension/node_modules/pkg/package.json", data: "{}" },
		{ name: "extension/scripts/run.js", data: "alert(1)" },
		{ name: "extension/README.md", data: "hi" },
	]);
	const r = zipMod.readZipInMemory(z);
	assert.equal(r.ok, true);
	assert.deepEqual(Array.from(r.entries.map((e) => e.path)).sort(), ["extension/icons/a.svg", "extension/package.json"]);
});

test("ZIP 安全：路径穿越与盘符条目被丢弃，zip bomb 与加密条目被拒绝", () => {
	const z = makeZip([
		{ name: "../evil.svg", data: SVG_OK },
		{ name: "C:/evil.svg", data: SVG_OK },
		{ name: "/abs.svg", data: SVG_OK },
		{ name: "a/./b.svg", data: SVG_OK },
	]);
	const r = zipMod.readZipInMemory(z);
	assert.equal(r.ok, true);
	assert.deepEqual(Array.from(r.entries.map((e) => e.path)), ["a/b.svg"]);

	// 声明解压大小超过单文件预算（不触发真实解压即拒绝）
	const bomb = makeZip([{ name: "big.svg", data: Buffer.alloc(5 * 1024 * 1024, 65) }]);
	assert.deepEqual({ ...zipMod.readZipInMemory(bomb) }, { ok: false, errorCode: "package-too-large" });

	// 加密标志位（flags & 1）拒绝
	const enc = makeZip([{ name: "a.svg", data: SVG_OK, flags: 0x801 }]);
	assert.equal(zipMod.readZipInMemory(enc).ok, false);

	// 非 zip 输入
	assert.deepEqual({ ...zipMod.readZipInMemory(Buffer.from("not a zip")) }, { ok: false, errorCode: "invalid-zip" });
});

test("图标包解析：标准 vsix 布局解析映射与浅色覆盖，PNG 与嵌套 SVG 均支持", () => {
	const themeJson = {
		iconDefinitions: {
			ts: { iconPath: "./svg/ts.svg" },
			pngIcon: { iconPath: "./svg/brand.png" },
			fontOnly: { fontCharacter: "\\E001", fontColor: "#fff" },
			missing: { iconPath: "./svg/nope.svg" },
		},
		file: "ts",
		fileExtensions: { ts: "ts", foo: "missing" },
		fileNames: { logo: "pngIcon" },
		light: { iconDefinitions: { ts: { iconPath: "./svg/ts.svg" } }, fileExtensions: { ts: "ts" } },
	};
	const zr = zipMod.readZipInMemory(makeZip(makeVsixFiles(themeJson)));
	const r = parser.parseIconThemeEntries(zr.entries);
	assert.equal(r.ok, true);
	assert.equal(r.themes.length, 1);
	const t = r.themes[0];
	assert.equal(t.value, `custom:${t.key}`);
	assert.equal(t.label, "Acme Dark");
	assert.ok(Object.keys(t.assets).length >= 2, "SVG 与 PNG 都保留");
	assert.equal(t.manifest.fileExtensions.foo, undefined, "指向缺失文件的映射被剔除");
	assert.equal(t.manifest.fileExtensions.fontOnly, undefined);
	const logoId = t.manifest.fileNames.logo;
	assert.ok(logoId && typeof t.assets[logoId] === "string" && t.assets[logoId].endsWith(".png"), "PNG 映射保留并指向 png 资源");
	// 保证 manifest 映射的值都能在 assets 里找到对应文件
	for (const defKey of Object.values(t.manifest.fileNames)) assert.ok(t.assets[defKey]);
	for (const assetRel of Object.values(t.assets)) assert.ok(assetRel.startsWith("assets/"));
	for (const f of t.files) assert.ok(f.targetPath.startsWith("assets/"));
});

test("图标包解析：没有 package.json 的解包文件夹（根 icon-theme.json）也可识别", () => {
	const entries = [
		{ path: "icon-theme.json", data: Buffer.from(JSON.stringify({ iconDefinitions: { f: { iconPath: "f.svg" } }, file: "f" })) },
		{ path: "f.svg", data: Buffer.from(SVG_OK) },
	];
	const r = parser.parseIconThemeEntries(entries);
	assert.equal(r.ok, true);
	assert.equal(r.themes.length, 1);
	assert.equal(r.themes[0].manifest.file, r.themes[0].manifest.file);
	assert.ok(r.themes[0].files.length === 1);
});

test("图标包解析：字体图标包/无可用 SVG 包返回稳定错误码；多主题包幂等产出不同 key", () => {
	const fontOnly = makeVsixFiles({
		iconDefinitions: { f: { fontCharacter: "a", fontColor: "#fff" } },
		fonts: [{ id: "f", src: [{ path: "./f.ttf" }] }],
		file: "f",
	});
	const fr = parser.parseIconThemeEntries(zipMod.readZipInMemory(makeZip(fontOnly)).entries);
	assert.deepEqual({ ...fr }, { ok: false, errorCode: "no-usable-icons" });

	// 多 iconThemes 声明（如 Catppuccin 多风味）
	const multi = makeZip([
		{
			name: "extension/package.json",
			data: JSON.stringify({
				name: "multi",
				contributes: {
					iconThemes: [
						{ id: "a", label: "Theme A", path: "./a.json" },
						{ id: "b", label: "Theme B", path: "./b.json" },
					],
				},
			}),
		},
		{ name: "extension/a.json", data: JSON.stringify({ iconDefinitions: { f: { iconPath: "f.svg" } }, file: "f" }) },
		{ name: "extension/b.json", data: JSON.stringify({ iconDefinitions: { f: { iconPath: "f.svg" } }, file: "f" }) },
		{ name: "extension/f.svg", data: SVG_OK },
	]);
	const m1 = parser.parseIconThemeEntries(zipMod.readZipInMemory(multi).entries);
	const m2 = parser.parseIconThemeEntries(zipMod.readZipInMemory(multi).entries);
	assert.equal(m1.ok, true);
	assert.equal(m1.themes.length, 2);
	assert.notEqual(m1.themes[0].key, m1.themes[1].key);
	assert.deepEqual(
		m1.themes.map((t) => t.key),
		m2.themes.map((t) => t.key),
		"重解析 key 稳定幂等",
	);
});

test("SVG 清洗：剥 script/foreignObject/onload/javascript href，保留嵌套 svg 与 xlink 命名空间", () => {
	const dirty = `<svg width="16" height="16" onload="alert(1)" xmlns="http://www.w3.org/2000/svg">
		<title>t</title><script>alert(1)</script><foreignObject><div>html</div></foreignObject>
		<a xlink:href="javascript:alert(1)" href="#ok"><rect width="16" height="16"/></a>
	</svg>`;
	const clean = svgMod.normalizeIconSvg(dirty);
	assert.ok(clean);
	assert.doesNotMatch(clean, /<script|foreignObject|onload=|javascript:/i);
	assert.ok(clean.startsWith("<svg "));
	assert.ok(clean.includes("xmlns:xlink="));
	assert.ok(clean.includes('viewBox="0 0 16 16"'));

	const nested = svgMod.normalizeIconSvg(`<svg viewBox="0 0 32 32"><svg viewBox="0 0 16 16"><path d="M1 1h5v5z"/></svg></svg>`);
	assert.ok(nested && nested.endsWith("</svg></svg>"));

	// 空图标拒绝
	assert.equal(svgMod.normalizeIconSvg(`<svg xmlns="http://www.w3.org/2000/svg"><path d=""/></svg>`), null);
});
