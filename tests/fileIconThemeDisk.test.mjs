import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

const disk = loadTsCommonJs("src/main/fileIconThemes/iconThemeDisk.ts");
const parser = loadTsCommonJs("src/main/fileIconThemes/iconPackParser.ts");

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path fill="#58a6ff" d="M1 1h14v14H1z"/></svg>`;

function makeUnit(key, label) {
	return {
		key,
		value: `custom:${key}`,
		label,
		packLabel: "Disk Test Pack",
		version: "1.0.0",
		manifest: { file: "icon0", fileExtensions: { ts: "icon0" }, folder: "icon1" },
		assets: { icon0: "assets/a0.svg", icon1: "assets/a1.svg" },
		files: [
			{ targetPath: "assets/a0.svg", data: Buffer.from(SVG) },
			{ targetPath: "assets/a1.svg", data: Buffer.from(SVG.replace("14v14H1z", "12v12H1z")) },
		],
	};
}

test("磁盘存储：安装 → 列出 → 协议资源读取，幂等覆盖不产生重复目录，崩溃备份自动恢复", async (t) => {
	const base = await mkdtemp(join(tmpdir(), "pideck-icon-disk-"));
	t.after(() => rm(base, { recursive: true, force: true }));

	const installed = await disk.writeIconThemeUnitsOnDisk(base, [makeUnit("pack-one", "Pack One")]);
	assert.equal(installed.length, 1);
	let listed = await disk.listIconThemesOnDisk(base);
	assert.equal(listed.length, 1);
	assert.equal(listed[0].label, "Pack One");
	assert.equal(listed[0].value, "custom:pack-one");
	assert.equal(listed[0].baseUrl, "pideck-icon-theme://pack-one/");

	// 幂等覆盖同一 key 更新内容，目录数不变，无残留 .tmp / .bak
	const updated = makeUnit("pack-one", "Pack One Updated");
	updated.files[0].data = Buffer.from(SVG.replace("#58a6ff", "#ff0000"));
	await disk.writeIconThemeUnitsOnDisk(base, [updated]);
	listed = await disk.listIconThemesOnDisk(base);
	assert.equal(listed.length, 1);
	assert.equal(listed[0].label, "Pack One Updated");
	const rawDirEntries = await readdir(base);
	assert.deepEqual(Array.from(rawDirEntries), ["pack-one"]);
	assert.ok(JSON.parse(await readFile(join(base, "pack-one", "theme.json"), "utf8")).format === 1);

	// 协议资源读取：正常文件可读；路径逃逸、跨 key、非白名单扩展名被拒
	const okAsset = await disk.readIconAssetForProtocol(base, "pack-one", "assets/a0.svg");
	assert.ok(okAsset && okAsset.mime === "image/svg+xml" && okAsset.data.toString("utf8").includes("#ff0000"));
	assert.equal(await disk.readIconAssetForProtocol(base, "pack-one", "../../pack-one/theme.json"), null);
	assert.equal(await disk.readIconAssetForProtocol(base, "pack-one", "theme.json"), null);
	assert.equal(await disk.readIconAssetForProtocol(base, "../other", "assets/a0.svg"), null);
	assert.equal(await disk.readIconAssetForProtocol(base, "pack-one", "..\\pack-one\\theme.json"), null);

	// 目标目录仍在时，残留的 .bak-* 与 .tmp-* 视为冗余临时产物清理掉，现有目录保持不动
	await mkdir(join(base, "pack-one.bak-crash"), { recursive: true });
	await writeFile(join(base, "pack-one.bak-crash", "theme.json"), JSON.stringify({ format: 1, label: "Stale Backup", assets: { icon0: "assets/a0.svg" }, manifest: { file: "icon0" } }));
	await mkdir(join(base, ".tmp-pack-one-leftover"), { recursive: true });
	const recovered = await disk.listIconThemesOnDisk(base);
	assert.deepEqual(Array.from(recovered.map((p) => p.label)), ["Pack One Updated"]);
	assert.deepEqual(Array.from(await readdir(base)), ["pack-one"]);
});

test("磁盘崩溃恢复精确断言：目标缺失时从 <key>.bak-* 还原，且 theme.json 损坏条目跳过不致命", async (t) => {
	const base = await mkdtemp(join(tmpdir(), "pideck-icon-recover-"));
	t.after(() => rm(base, { recursive: true, force: true }));
	await disk.writeIconThemeUnitsOnDisk(base, [makeUnit("recover-me", "Before")]);
	const { rename } = await import("node:fs/promises");
	await rename(join(base, "recover-me"), join(base, "recover-me.bak-999"));
	await mkdir(join(base, "broken-dir"), { recursive: true });
	await writeFile(join(base, "broken-dir", "theme.json"), "{not-json");

	const listed = await disk.listIconThemesOnDisk(base);
	assert.deepEqual(Array.from(listed.map((p) => p.label)), ["Before"]);
	assert.equal(listed[0].key, "recover-me");
});

test("文件夹遍历：读取真实目录结构、跳过非图标文件与坏大小文件", async (t) => {
	const root = await mkdtemp(join(tmpdir(), "pideck-icon-folder-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	await mkdir(join(root, "icons"), { recursive: true });
	await writeFile(join(root, "icon-theme.json"), JSON.stringify({ iconDefinitions: { f: { iconPath: "./icons/f.svg" } }, file: "f" }));
	await writeFile(join(root, "icons", "f.svg"), SVG);
	await writeFile(join(root, "README.md"), "ignore me");
	await writeFile(join(root, "evil.exe"), "MZ");

	const r = await disk.readFolderIconEntries(root);
	assert.equal(r.ok, true);
	assert.deepEqual(Array.from(r.entries.map((e) => e.path)).sort(), ["icon-theme.json", "icons/f.svg"]);
	const parsed = parser.parseIconThemeEntries(r.entries);
	assert.equal(parsed.ok, true);
	assert.equal(parsed.themes[0].label, "icon-theme");
});
