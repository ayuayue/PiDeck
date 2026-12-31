#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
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

// 仅复用旧项目的 Wrapper。仓库中的 gradlew 没有 Unix 可执行位。
const windows = process.platform === "win32";
const wrapper = windows ? ["/d", "/c", "..\\..\\..\\mobile-capacitor\\android\\gradlew.bat"] : ["../../../mobile-capacitor/android/gradlew"];
const result = spawnSync(windows ? "cmd.exe" : "sh", [
	...wrapper, "-p", ".", "--project-cache-dir", "../../.nsh/android-cache", ...args, ":assembleDebug",
], { cwd, stdio: "inherit", env: { ...process.env, ANDROID_USER_HOME: home } });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

const apk = join(root, ".nsh/android-build/outputs/apk/debug/PiDeckRemote-debug.apk");
const size = statSync(apk).size;
console.log(`\nPiDeck Remote · Debug (${(size / 1048576).toFixed(2)} MiB)\n${apk}`);
