import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const androidRoot = path.join(mobileRoot, "android");

function run(command, args, cwd) {
	console.log(`\n> ${command} ${args.join(" ")}`);
	const result = spawnSync(command, args, {
		cwd,
		stdio: "inherit",
		shell: process.platform === "win32",
	});
	if (result.error) {
		console.error(`[apk] ${result.error.message}`);
		process.exit(result.status ?? 1);
	}
	if (result.status !== 0) process.exit(result.status ?? 1);
}

const buildType = process.argv[2];
if (buildType !== "debug" && buildType !== "release") {
	console.error("用法：node scripts/build-apk.mjs <debug|release>");
	process.exit(2);
}

const gradleTask = buildType === "debug" ? ":app:assembleDebug" : ":app:assembleRelease";
const wrapper = path.join(androidRoot, process.platform === "win32" ? "gradlew.bat" : "gradlew");

run("npm", ["run", "build"], mobileRoot);
run("npm", ["run", "cap:sync", "--", "android"], mobileRoot);

const miseAvailable = spawnSync("mise", ["--version"], {
	stdio: "ignore",
	shell: process.platform === "win32",
}).status === 0;
if (miseAvailable) {
	run("mise", ["exec", "--", wrapper, gradleTask], androidRoot);
} else {
	console.log("\n[apk] mise 未安装，直接使用 Gradle wrapper（请确保 JAVA_HOME/Java 与 Android SDK 已配置）。");
	run(wrapper, [gradleTask], androidRoot);
}

const apkName = buildType === "release" ? "app-release-unsigned.apk" : "app-debug.apk";
const apkPath = path.join(androidRoot, "app", "build", "outputs", "apk", buildType, apkName);
console.log(`\n[apk] APK 已生成：${apkPath}`);
if (buildType === "release") {
	console.log("[apk] 本地 release 构建不会自动签名；商店/正式更新请使用受控的签名发布流程。");
}
