#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdirSync, statSync } from "node:fs";
import { join, delimiter } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && args[0] !== "--offline")) {
	console.error("用法：npm run apk:nsh [-- --offline]");
	process.exit(2);
}

const root = fileURLToPath(new URL("../", import.meta.url));
const cwd = join(root, "mobile-native/android");
const home = process.env.ANDROID_USER_HOME || join(root, ".nsh/android-user");
mkdirSync(home, { recursive: true });

function projectJavaHome() {
	const result = spawnSync("mise", ["exec", "--", "java", "-XshowSettings:properties", "-version"], {
		cwd: root,
		encoding: "utf8",
		env: { ...process.env, MISE_QUIET: "1" },
		stdio: ["ignore", "pipe", "pipe"],
	});
	const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
	const match = output.match(/^\s*java\.home\s*=\s*(.+)$/m);
	if (result.status !== 0 || !match) {
		console.error("[apk] 无法从项目 .mise.toml 解析 JDK。请确保 mise 已安装，并运行 `mise trust .mise.toml` 和 `mise install`。");
		if (result.error) console.error(`[apk] ${result.error.message}`);
		else console.error(output.trim());
		process.exit(result.status ?? 1);
	}
	return match[1].trim();
}

const javaHome = projectJavaHome();
const javaBin = join(javaHome, "bin");
const pathKey = process.platform === "win32" ? "Path" : "PATH";
const gradleEnv = {
	...process.env,
	JAVA_HOME: javaHome,
	JAVA_TOOL_OPTIONS: [
		process.env.JAVA_TOOL_OPTIONS,
		...(process.platform === "win32" ? ["-Djava.net.preferIPv6Addresses=true"] : []),
	].filter(Boolean).join(" "),
	[pathKey]: [javaBin, process.env[pathKey] ?? process.env.PATH ?? ""].filter(Boolean).join(delimiter),
};
console.log(`[apk] 使用项目 JDK：${javaHome}`);

// 仅复用旧项目的 Wrapper。仓库中的 gradlew 没有 Unix 可执行位。
const windows = process.platform === "win32";
const wrapper = windows ? ["/d", "/c", "..\\..\\..\\mobile-capacitor\\android\\gradlew.bat"] : ["../../../mobile-capacitor/android/gradlew"];
const result = spawnSync(windows ? "cmd.exe" : "sh", [
	...wrapper, "-p", ".", "--project-cache-dir", "../../.nsh/android-cache", ...args, ":assembleDebug",
], { cwd, stdio: "inherit", env: { ...gradleEnv, ANDROID_USER_HOME: home } });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

const apk = join(root, ".nsh/android-build/outputs/apk/debug/PiDeckRemote-debug.apk");
const size = statSync(apk).size;
console.log(`\nPiDeck Remote · Debug (${(size / 1048576).toFixed(2)} MiB)\n${apk}`);
