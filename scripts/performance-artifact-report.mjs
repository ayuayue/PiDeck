import { readdir, lstat, readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Logical file bytes, not filesystem allocation; do not follow links outside the selected artifact. */
export async function measureArtifactTree(root) {
	const info = await lstat(root);
	if (info.isSymbolicLink()) return { bytes: 0, files: 0 };
	if (!info.isDirectory()) return { bytes: info.size, files: 1 };
	let bytes = 0;
	let files = 0;
	for (const entry of await readdir(root)) {
		const size = await measureArtifactTree(join(root, entry));
		bytes += size.bytes;
		files += size.files;
	}
	return { bytes, files };
}

/** Inventory a freshly packaged directory; components partition the tree without double counting. */
export async function reportArtifact(root) {
	const components = [];
	for (const name of await readdir(root)) {
		components.push({ name, ...(await measureArtifactTree(join(root, name))) });
	}
	components.sort((a, b) => b.bytes - a.bytes);
	const resources = join(root, "resources");
	const resourceComponents = [];
	try {
		for (const name of await readdir(resources)) {
			resourceComponents.push({ name, ...(await measureArtifactTree(join(resources, name))) });
		}
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	resourceComponents.sort((a, b) => b.bytes - a.bytes);
	return { root, ...(await measureArtifactTree(root)), components, resourceComponents };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const root = process.argv[2];
	if (!root) throw new Error("Usage: node scripts/performance-artifact-report.mjs <unpacked-directory> [output.json]");
	const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
	const report = { version: pkg.version, platform: process.platform, arch: process.arch, measuredAt: new Date().toISOString(), ...(await reportArtifact(resolve(root))) };
	const json = JSON.stringify(report, null, 2);
	if (process.argv[3]) await writeFile(resolve(process.argv[3]), `${json}\n`);
	console.log(json);
}
