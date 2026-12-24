import type { PiProcess } from "./PiProcess";

export type RuntimeExitPayload = {
	code: number | null;
	signal: string | null;
};

type RuntimeExitEnv = {
	platform: string;
	arch: string;
};

function formatExitCode(code: number | null, platform: string): string {
	if (code === null) return "null";
	if (platform === "win32" && (code >= 0x80000000 || code < 0)) {
		const hex = (code >>> 0).toString(16).toUpperCase().padStart(8, "0");
		return `${code} (0x${hex})`;
	}
	return String(code);
}

/**
 * 把「已启动后的运行期异常退出」整理成可复制的诊断文案。
 * 与 `buildStartupFailureMessage` 严格区分：运行期崩溃不应误报成「Pi RPC 启动失败」，
 * 并在 Windows NTSTATUS 退出码上附带十六进制形式（如 `3221226505 (0xC0000409)`）。
 */
export function formatRuntimeExitMessage(payload: RuntimeExitPayload, diag: ReturnType<PiProcess["getDiagnostics"]>, env: RuntimeExitEnv = { platform: globalThis.process.platform, arch: globalThis.process.arch }): string {
	const summary = `pi 进程退出 code=${payload.code ?? "null"}${payload.signal ? ` signal=${payload.signal}` : ""}`;
	if (!diag) {
		return `⚠️ Pi 进程运行期异常退出\n\n${summary}\n\nplatform=${env.platform} arch=${env.arch}`;
	}
	const lines: string[] = [];
	lines.push(`退出码: ${formatExitCode(payload.code, env.platform)}${payload.signal ? ` (signal: ${payload.signal})` : ""}`);
	const stderrText = diag.stderr.join("").trim();
	if (stderrText) {
		const snippet = stderrText.length > 600 ? `…${stderrText.slice(-600)}` : stderrText;
		lines.push(`进程错误输出:\n${snippet}`);
	} else {
		lines.push("进程错误输出: （空，可能是原生层崩溃或被外部终止）");
	}
	lines.push(`pi 路径: ${diag.command}`);
	if (diag.customPiPath) lines.push(`自定义路径: ${diag.customPiPath}`);
	lines.push(`工作目录: ${diag.cwd}`);
	lines.push(`运行环境: ${env.platform}/${env.arch}`);
	if (diag.blockedExtensions && diag.blockedExtensions.length > 0) {
		lines.push(`已自动隔离扩展: ${diag.blockedExtensions.join(", ")}`);
	}
	lines.push("");
	lines.push("━━━ 排查步骤 ━━━");
	lines.push("1. 该会话已正常启动并在运行过程中意外终止（并非启动失败），可直接重新打开/重启会话继续工作");
	lines.push("2. 若总在执行特定工具调用或扩展钩子时崩溃，可在 设置 → 开发设置 中临时开启「禁用扩展启动」排查是否为扩展触发");
	lines.push("3. 如问题持续，可在 GitHub 提交 Issue 并附上以上信息与应用日志");
	return `⚠️ Pi 进程运行期异常退出\n\n${summary}\n\n${lines.join("\n")}`;
}
