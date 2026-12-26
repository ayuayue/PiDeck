/**
 * pi RPC 的启动参数与小工具（Phase 4 P4.2）。
 *
 * 为什么单独放一个模块：远端运行时（`SshPiRuntimeLauncher` 那条路）**不能**复用 `PiProcess.start()`
 * 里那套本地准备（命令定位、WSL 转换、扩展/技能/提示词白名单、安全快照路径、trust flag）——那些都带
 * 本机路径与本机语义。但两边跑的是同一个 pi、同一套 RPC，**基础参数必须逐字一致**，否则「本机好用、
 * 远端行为不一样」这种漂移极难查。所以把基础参数抽成这里唯一的一份，本地与远端都从这里取。
 *
 * 远端本轮只带基础参数 + 远端项目 trust 决策（P4.4b）：资源白名单/安全快照属 P4.4 的其余部分，
 * 那时也只在这里扩，不在两个调用点各写一份。
 */

import { piVersionAtLeast } from "../extensions/extensionVersionGate";

/** 基础参数只依赖这一个开关（与 `PiProcess` 的用法一致：缺省视为开启）。 */
export type PiRpcBaseArgsSettings = { readonly piRpcOffline?: boolean };

/**
 * oh-my-pi（omp）的 CLI 与 pi 同协议，但旗标集合更小：没有 `--no-themes`，也没有
 * `--approve` / `--no-approve`。传了直接 exit 2，RPC 根本起不来。
 * 判定只认 `--version` 的 stderr（omp 会报 unknown flag，pi 为空），不靠版本号——omp 的 19.x
 * 会被当成「比 0.79 新」，正好把信任旗标误判成支持。
 */
export type PiCliFlavor = "pi" | "omp";

export function detectPiCliFlavor(input: { readonly command?: string; readonly versionStderr?: string }): PiCliFlavor {
	const command = input.command?.replace(/\\/g, "/").split("/").pop()?.toLowerCase();
	if (command === "omp" || command === "omp.cmd" || command === "omp.exe") return "omp";
	if (/unknown flag:\s*--no-themes/i.test(input.versionStderr ?? "")) return "omp";
	return "pi";
}

/**
 * 本地与远端共用的基础 RPC 参数。
 *
 * `--no-themes`：RPC 无 TUI，不需要主题发现/加载（少扫用户/项目/package themes，冷启动更快）。
 * omp 不认这个旗标，flavor 为 omp 时去掉。
 * `--offline`：桌面端模型列表来自本地 models.json，默认跳过 pi 启动期的模型目录网络刷新。
 */
export function cachedCliFlavor(cache: ReadonlyMap<string, { readonly status: string; readonly flavor?: PiCliFlavor }>, command: string): PiCliFlavor {
	const cached = cache.get(command);
	return cached?.status === "done" && cached.flavor ? cached.flavor : detectPiCliFlavor({ command });
}

/** omp 没有 --approve/--no-approve。拒绝决策在 omp 或旧 pi 上无法强制，必须停。 */
export function supportsProjectTrustFlags(flavor: PiCliFlavor, versionOk: boolean, version: string | null): boolean {
	return flavor === "pi" && versionOk && piVersionAtLeast(version, "0.79.0");
}

export function basePiRpcArgs(settings?: PiRpcBaseArgsSettings, flavor: PiCliFlavor = "pi"): string[] {
	const args = flavor === "omp" ? ["--mode", "rpc"] : ["--mode", "rpc", "--no-themes"];
	if (settings?.piRpcOffline !== false) args.push("--offline");
	return args;
}

export type RemotePiArgsInput = {
	readonly settings?: PiRpcBaseArgsSettings;
	/**
	 * 远端 pi 自己的会话文件（绝对 POSIX 路径）。只有「重开同一会话」时才带：远端 pi 在远端
	 * `~/.pi/agent/sessions/**` 下维护它的会话，本机不参与这个路径。
	 */
	readonly sessionFile?: string;
	/**
	 * 远端项目 trust 的决策（P4.4b），词表与本机 `PiProcess.start(sessionPath, trustOverride)` 逐字相同。
	 *
	 * **未决策时不要传这个字段**：`undefined` 表示「PiDeck 不表态」，参数里一个 trust flag 都不出现，
	 * 远端行为与历史版本逐字一致（远端项目 `.pi` 资源是否加载仍由远端自己的 `defaultProjectTrust` 决定）。
	 * 只有解析到了明确决策（approve / deny）才传值——禁止任何形式的默认 approve。
	 * 决策来源见 `RemoteProjectTrustService`（key = hostId + endpoint 身份摘要 + 规范项目根）。
	 */
	readonly trust?: PiTrustOverride;
	/**
	 * 要注入的内置扩展绝对 POSIX 路径（`--extension <path>`，顺序即注册顺序）。
	 *
	 * 路径由主进程从**已确认激活**的远端快照根拼出（`<deployRoot>/extensions/<sha>/<name>`），
	 * 这里只做形状门：本机路径、相对路径、控制字节当场拒。未传/空数组 = 一个扩展都不注入
	 * （旧行为逐字不变）。逐个用 `--extension` 而不是目录注入：pi 会递归把目录里的辅助模块当扩展加载。
	 */
	readonly extensions?: readonly string[];
};

/**
 * trust 覆盖值（本机与远端同一套词汇）：approve=信任项目本地文件，no-approve=忽略项目本地文件。
 * 与 pi CLI 的 `--approve/--no-approve` 一一对应，映射只写在这里一处。
 */
export type PiTrustOverride = "approve" | "no-approve";

/**
 * 远端 pi 的参数：基础参数 + 远端专用的少量项。
 *
 * 这里**不做**路径合法性之外的任何解释：`sessionFile` 必须是一条绝对 POSIX 路径（形状检查与仓库其它
 * 远端路径门同款），否则抛稳定码 —— 一个本机 Windows 路径（`C:\…`）或相对路径出现在远端命令行里都是
 * 静默错误，必须当场拒绝。
 *
 * `trust` 是唯一会改变远端项目 `.pi` 资源是否执行的参数：未传 = 一个 flag 都不加（零行为变更），
 * 传了才追加对应的 flag。flag 字面量只允许出现在这个映射里（远端 launcher / plan 构造点不得自己拼，
 * 见 `tests/remoteTrustFlagContract.test.mjs`）。
 */
export function buildRemotePiArgs(input: RemotePiArgsInput = {}): string[] {
	const args = basePiRpcArgs(input.settings);
	for (const extensionPath of input.extensions ?? []) {
		assertRemoteAbsolutePath(extensionPath);
		args.push("--extension", extensionPath);
	}
	if (input.sessionFile !== undefined) {
		assertRemoteAbsolutePath(input.sessionFile);
		args.push("--session", input.sessionFile);
	}
	if (input.trust !== undefined) args.push(input.trust === "approve" ? "--approve" : "--no-approve");
	return args;
}

/** 远端绝对 POSIX 路径的形状门（与 `requireAbsoluteToolPath` / `resolveRemoteBrowseRoot` 同立场）。 */
export function assertRemoteAbsolutePath(value: unknown): asserts value is string {
	if (typeof value !== "string" || value.length === 0 || value.length > 4096) throw new Error("REMOTE_RUNTIME_PATH_INVALID");
	if (!value.startsWith("/") || value.endsWith("/")) throw new Error("REMOTE_RUNTIME_PATH_INVALID");
	if (/[\x00-\x1f\x7f]/.test(value)) throw new Error("REMOTE_RUNTIME_PATH_INVALID");
	if (value.split("/").some((segment) => segment === "." || segment === "..")) throw new Error("REMOTE_RUNTIME_PATH_INVALID");
}
