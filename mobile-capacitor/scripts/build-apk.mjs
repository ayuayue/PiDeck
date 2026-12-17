import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const androidRoot = path.join(mobileRoot, "android");

function run(command, args, cwd, env = process.env) {
	console.log(`\n> ${command} ${args.join(" ")}`);
	const result = spawnSync(command, args, {
		cwd,
		env,
		stdio: "inherit",
		shell: process.platform === "win32",
	});
	if (result.error) {
		console.error(`[apk] ${result.error.message}`);
		process.exit(result.status ?? 1);
	}
	if (result.status !== 0) process.exit(result.status ?? 1);
}

function projectJavaHome() {
	const result = spawnSync("mise", ["exec", "--", "java", "-XshowSettings:properties", "-version"], {
		encoding: "utf8",
		env: { ...process.env, MISE_QUIET: "1" },
		stdio: ["ignore", "pipe", "pipe"],
	});
	const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
	const match = output.match(/^\s*java\.home\s*=\s*(.+)$/m);
	if (result.status !== 0 || !match) {
		console.error("[apk] 无法从 .mise.toml 解析项目 JDK。请先运行 `mise trust .mise.toml` 和 `mise install`。");
		if (result.error) console.error(`[apk] ${result.error.message}`);
		else console.error(output.trim());
		process.exit(result.status ?? 1);
	}
	return match[1].trim();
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
const miseConfigExists = existsSync(path.resolve(mobileRoot, "..", ".mise.toml"));
if (miseAvailable && miseConfigExists) {
	// Windows 上 `mise exec -- gradlew.bat` 会按二进制名查找失败。只用 mise 解析钉住的 JDK，再直接跑 wrapper。
	const javaHome = projectJavaHome();
	const javaBin = path.join(javaHome, "bin");
	const pathKey = process.platform === "win32" ? "Path" : "PATH";
	const gradleEnv = {
		...process.env,
		JAVA_HOME: javaHome,
		[pathKey]: [javaBin, process.env[pathKey] ?? process.env.PATH ?? ""].filter(Boolean).join(path.delimiter),
	};
	console.log(`[apk] 使用项目 JDK：${javaHome}`);
	run(wrapper, [gradleTask], androidRoot, gradleEnv);
} else {
	console.log("\n[apk] mise 不可用或项目未配置 mise，直接使用 Gradle wrapper（请确保 JAVA_HOME/Java 与 Android SDK 已配置）。");
	run(wrapper, [gradleTask], androidRoot);
}

const apkName = buildType === "release" ? "app-release-unsigned.apk" : "app-debug.apk";
const apkPath = path.join(androidRoot, "app", "build", "outputs", "apk", buildType, apkName);
console.log(`\n[apk] APK 已生成：${apkPath}`);
if (buildType === "release") {
	console.log("[apk] 本地 release 构建不会自动签名；商店/正式更新请使用受控的签名发布流程。");
}
