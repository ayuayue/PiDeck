// @aparajita/capacitor-secure-storage 9.0.0 ships only a SwiftPM manifest.
// cap sync regenerates the CocoaPods path in App/Podfile from the plugin root.
// Mirror Package.swift's target and KeychainSwift range without changing its sources.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export function prepareStoragePod(root) {
	const name = "AparajitaCapacitorSecureStorage";
	const target = join(root, name + ".podspec.json");
	if (existsSync(join(root, name + ".podspec"))) return;
	const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
	const sources = "ios/Sources/SecureStoragePlugin";
	if (pkg.name !== "@aparajita/capacitor-secure-storage" || pkg.version !== "9.0.0" || !existsSync(join(root, sources, "Plugin.swift"))) {
		throw new Error("Review the secure storage plugin's CocoaPods support and Package.swift before changing versions");
	}
	const spec = {
		name,
		version: pkg.version,
		summary: pkg.description,
		license: pkg.license,
		authors: pkg.author,
		homepage: "https://github.com/aparajita/capacitor-secure-storage",
		source: { git: pkg.repository.url, tag: pkg.version },
		platforms: { ios: "16.0" },
		swift_versions: ["5.9"],
		source_files: sources + "/**/*.swift",
		dependencies: { Capacitor: ["~> 9.0"], KeychainSwift: [">= 21.0.0", "< 25.0.0"] },
	};
	const content = JSON.stringify(spec, null, 2) + "\n";
	if (existsSync(target) && readFileSync(target, "utf8") === content) return;
	writeFileSync(target, content, { flag: "wx" });
}

if (process.env.CAPACITOR_PLATFORM_NAME === "ios") {
	prepareStoragePod(fileURLToPath(new URL("../node_modules/@aparajita/capacitor-secure-storage/", import.meta.url)));
}
