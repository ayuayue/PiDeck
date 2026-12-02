const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

function reportBuildFailure(name, message) {
	console.warn(`[build:${name}] ${message}`);
	if (process.env.PIDECK_RELEASE_BUILD === "1") process.exitCode = 1;
}

/** Check the copied binaries before signing, including when the packaging host differs from the target. */
function verifyPackagedGoSidecars(resourcesDir, targetPlatform) {
	const [platform, arch] = targetPlatform.split("-");
	const goos = platform === "win32" ? "windows" : platform;
	const goarch = { x64: "amd64", ia32: "386", armv7l: "arm" }[arch] ?? arch;
	for (const name of ["session-index", "file-index", "session-store", "xue-index", "remote-sftp"]) {
		const binary = path.join(resourcesDir, name, platform === "win32" ? `${name}.exe` : name);
		if (!fs.statSync(binary).isFile()) throw new Error(`Expected a packaged Go executable at ${binary}`);
		if (platform !== "win32") fs.accessSync(binary, fs.constants.X_OK);
		const info = JSON.parse(execFileSync("go", ["version", "-m", "-json", binary], { encoding: "utf8" }));
		const settings = Object.fromEntries(info.Settings.map(({ Key, Value }) => [Key, Value]));
		if (info.Path !== `pideck/native/${name}` || settings.GOOS !== goos || settings.GOARCH !== goarch) {
			throw new Error(`Expected ${name} for ${goos}/${goarch} at ${binary}, found ${info.Path} for ${settings.GOOS}/${settings.GOARCH}`);
		}
	}
}

module.exports = { reportBuildFailure, verifyPackagedGoSidecars };
