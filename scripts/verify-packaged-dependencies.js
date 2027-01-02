const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const asar = require("@electron/asar");

// The Feishu SDK is deliberately shipped outside app.asar (pack-feishu-sdk.mjs).
function verifyFeishu(root) {
	const dir = path.join(root, "feishu-sdk");
	const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
	const archive = fs.readFileSync(path.join(dir, path.basename(manifest.archive)));
	if (!manifest.packages.includes("@larksuiteoapi/node-sdk") || crypto.createHash("sha256").update(archive).digest("hex") !== manifest.sha256) throw new Error("Invalid packaged Feishu SDK");
}

// Resolve from the importing package up to the ASAR root. require.resolve here
// would also search the build machine and hide broken transitive dependencies.
module.exports = function verifyPackagedDependencies(archive) {
	const entries = new Set(asar.listPackage(archive).map((name) => name.split(path.sep).join("/").slice(1)));
	const visited = new Set();
	const errors = [];
	function hasFile(file) {
		if (!entries.has(file)) return false;
		const entry = asar.statFile(archive, path.normalize(file));
		return !entry.files && (!entry.unpacked || fs.existsSync(path.join(archive + ".unpacked", file)));
	}
	function visit(dir) {
		if (visited.has(dir)) return;
		visited.add(dir);
		const manifest = JSON.parse(asar.extractFile(archive, path.normalize(dir + "package.json")).toString("utf8"));
		// Check explicit CommonJS main entries. Exports-only packages may expose
		// only subpaths or platform-specific conditions, with no root entry.
		if (typeof manifest.main === "string" && manifest.main) {
			const main = path.posix.join(dir, manifest.main).replace(/\/$/, "");
			if (!["", ".js", ".json", ".node", "/index.js", "/index.json", "/index.node"].some((ext) => hasFile(main + ext))) errors.push(dir + "package.json -> " + manifest.main);
		}
		for (const name of Object.keys(manifest.dependencies ?? {})) {
			if (Object.hasOwn(manifest.optionalDependencies ?? {}, name)) continue;
			if (!dir && name === "@larksuiteoapi/node-sdk") {
				verifyFeishu(path.dirname(archive));
				continue;
			}
			let base = dir;
			for (;;) {
				const child = base + "node_modules/" + name + "/";
				if (hasFile(child + "package.json")) {
					visit(child);
					break;
				}
				if (!base) {
					errors.push(dir + "package.json -> " + name);
					break;
				}
				base = base.slice(0, base.lastIndexOf("node_modules/"));
			}
		}
	}
	visit("");
	if (errors.length) throw new Error("Incomplete packaged dependencies:\n" + errors.join("\n"));
	return visited.size - 1;
};
