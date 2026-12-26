const fs = require("node:fs");
const path = require("node:path");
const asar = require("@electron/asar");

function main() {
	const archivePath = process.argv[2];
	if (!archivePath) throw new Error("Usage: node scripts/verify-packaged-runtime-deps.cjs <app.asar>");
	if (!fs.existsSync(archivePath)) throw new Error("Packaged app.asar not found: " + archivePath);
	const normalize = (entry) => entry.split(String.fromCharCode(92)).join("/");
	const entries = new Set(asar.listPackage(archivePath).map(normalize));
	const required = ["node_modules/proper-lockfile/index.js", "node_modules/proper-lockfile/lib/lockfile.js", "node_modules/graceful-fs/graceful-fs.js"];
	for (const relative of required) {
		if (!entries.has("/" + relative)) throw new Error("Packaged runtime dependency missing from app.asar: " + relative);
		console.log("present " + relative);
	}
	const manifestPath = path.join("node_modules", "proper-lockfile", "package.json");
	const manifest = JSON.parse(asar.extractFile(archivePath, manifestPath).toString("utf8"));
	for (const dependency of Object.keys(manifest.dependencies ?? {})) {
		const packageManifest = "/node_modules/" + dependency + "/package.json";
		if (!entries.has(packageManifest)) throw new Error("proper-lockfile dependency missing from app.asar: " + dependency);
		console.log("present proper-lockfile dependency " + dependency);
	}
	console.log("Packaged runtime dependencies verified");
}

try {
	main();
} catch (error) {
	console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
	process.exitCode = 1;
}
