/**
 * 单条 MCP server 的字段规则与整份 `mcp.json` 的校验（pi 原生 schema 的 PiDeck 侧镜像）。
 *
 * 为什么单独成模块：`mcpConfig.ts` 是存量巨文件（只准降不准升），而这里是一组**纯函数**——
 * 名字规则、exposure / oauth / auth / protocol / command 的字段判据与跨字段规则。
 * 校验口径必须与 pi 逐条对齐（`dist/core/mcp-servers.js` 的 `validateMcpServerConfig` 与
 * `@earendil-works/pi-mcp` 的 `validateBaseFields`），否则会出现「PiDeck 页面显示生效、
 * pi 静默跳过该 server」这类最难查的分歧。
 *
 * 不读文件、不 spawn、不依赖主进程状态：主进程与测试都直接调用。
 */

import type { McpConfigFile, McpConfigLayerKind, McpServerDefinition } from "../../shared/types/mcp";
import { resolveExposureAlias } from "../../shared/mcpExposure";

/** 任意 JSON 值是否为普通对象（数组与 null 都不算）。 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** pi 原生：`^[A-Za-z0-9_-]+$`（下划线/短横线开头也合法），无长度上限。 */
const SERVER_NAME_RE = /^[A-Za-z0-9_-]+$/;

export function isMcpServerName(name: string): boolean {
	const trimmed = name.trim();
	return trimmed.length > 0 && !/[\\/]/.test(trimmed) && SERVER_NAME_RE.test(trimmed);
}

/** 服务器名归一后的命名空间（pi 把 `-` 换成 `_`；同名冲突以这个为准）。 */
export function mcpNamespaceKey(name: string): string {
	return name.replace(/-/g, "_");
}

/** 服务名归一后的命名空间是否与另一个名字冲突（pi 据此拒绝同名冲突的 server）。 */
export function mcpNamespacesClash(left: string, right: string): boolean {
	return left !== right && mcpNamespaceKey(left) === mcpNamespaceKey(right);
}

/** pi 1.0.1 项目覆盖条目允许的字段（无传输，只覆盖全局同名 server 的这几项）。 */
export const MCP_PROJECT_OVERRIDE_KEYS = ["enabled", "exposure", "toolExposure"] as const;

/** 有效 exposure 值（pi 0.99.2：`codemode-deferred` 是别名，不在 canonical 列表里）。 */
export const MCP_CANONICAL_EXPOSURES = ["codemode", "deferred", "direct", "hidden"] as const;
const MCP_EXPOSURE_VALUES = new Set<string>([...MCP_CANONICAL_EXPOSURES, "codemode-deferred"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isExposureValue(value: unknown): value is NonNullable<McpServerDefinition["exposure"]> {
	return typeof value === "string" && MCP_EXPOSURE_VALUES.has(value);
}

function validateOAuth(oauth: unknown): string | null {
	if (oauth === undefined) return null;
	if (!isPlainObject(oauth)) return "oauth must be an object";
	if (oauth.clientId !== undefined && typeof oauth.clientId !== "string") return "oauth.clientId must be a string";
	if (oauth.clientSecret !== undefined && typeof oauth.clientSecret !== "string") return "oauth.clientSecret must be a string";
	const port = oauth.callbackPort;
	if (port !== undefined && (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535)) {
		return "oauth.callbackPort must be a port number";
	}
	if (oauth.callbackUrl !== undefined) {
		if (typeof oauth.callbackUrl !== "string") return "oauth.callbackUrl must be a string";
		let parsed: URL;
		try {
			parsed = new URL(oauth.callbackUrl);
		} catch {
			return "oauth.callbackUrl must be an http URI on localhost, 127.0.0.1, or [::1] without query or fragment";
		}
		if (parsed.protocol !== "http:" || !LOOPBACK_HOSTS.has(parsed.hostname) || parsed.search !== "" || parsed.hash !== "") {
			return "oauth.callbackUrl must be an http URI on localhost, 127.0.0.1, or [::1] without query or fragment";
		}
		if (parsed.port !== "" && typeof port === "number" && Number(parsed.port) !== port) {
			return "oauth.callbackUrl and oauth.callbackPort name different ports";
		}
	}
	if (oauth.scope !== undefined && typeof oauth.scope !== "string") return "oauth.scope must be a string";
	if (oauth.clientName !== undefined && (typeof oauth.clientName !== "string" || !oauth.clientName.trim())) {
		return "oauth.clientName must be a non-empty string";
	}
	// pi 1.5.0：clientRegistration 取值 auto（默认：支持 CIMD 时用 CIMD，否则动态注册）/ dcr / cimd。
	// 与 pi 自己的 validateMcpServer 同口径：cimd 不能与预注册的 clientId/clientName 组合，
	// 且回调地址必须是 localhost/127.0.0.1 上的 /callback（[::1] 不行）。
	if (oauth.clientRegistration !== undefined && oauth.clientRegistration !== "auto" && oauth.clientRegistration !== "dcr" && oauth.clientRegistration !== "cimd") {
		return 'oauth.clientRegistration must be "auto", "dcr", or "cimd"';
	}
	if (oauth.clientRegistration === "cimd") {
		if (oauth.clientId !== undefined || oauth.clientName !== undefined) {
			return 'oauth.clientRegistration "cimd" cannot be combined with oauth.clientId or oauth.clientName';
		}
		if (typeof oauth.callbackUrl === "string") {
			let callbackUrl: URL;
			try {
				callbackUrl = new URL(oauth.callbackUrl);
			} catch {
				return "oauth.callbackUrl must be an http URI on localhost, 127.0.0.1, or [::1] without query or fragment";
			}
			if (callbackUrl.hostname === "[::1]" || callbackUrl.pathname !== "/callback") {
				return 'oauth.clientRegistration "cimd" requires oauth.callbackUrl on localhost or 127.0.0.1 with path /callback';
			}
		}
	}
	if (oauth.authServerMetadataUrl !== undefined) {
		if (typeof oauth.authServerMetadataUrl !== "string") return "oauth.authServerMetadataUrl must be a string";
		let metadataUrl: URL;
		try {
			metadataUrl = new URL(oauth.authServerMetadataUrl);
		} catch {
			return "oauth.authServerMetadataUrl must be an https URL, or http on localhost, 127.0.0.1, or [::1]";
		}
		if (metadataUrl.protocol !== "https:" && !LOOPBACK_HOSTS.has(metadataUrl.hostname)) {
			return "oauth.authServerMetadataUrl must be an https URL, or http on localhost, 127.0.0.1, or [::1]";
		}
	}
	return null;
}

/** 只接受字符串记录；非字符串值时返回 undefined 让上层报“must map names to strings”。 */
function allStrings(value: unknown): value is Record<string, string> {
	return isPlainObject(value) && Object.values(value).every((item) => typeof item === "string");
}

/**
 * 校验**原始** server 值，遵守 pi 0.99.2 `validateMcpServerConfig` 的字段规则。
 * 在归一化之前调用，保证非法类型被报错而不是被静默丢弃。
 */
export function validateMcpServerValue(name: string, value: unknown, options: { scope?: McpConfigLayerKind } = {}): string | null {
	if (!isMcpServerName(name)) {
		return `invalid server name "${name}" (use letters, digits, "_" and "-")`;
	}
	if (!isPlainObject(value)) return `server "${name}" must be an object`;

	// exposure 兼容别名先归一，与 pi 一致。
	const exposure = resolveExposureAlias(value.exposure);
	const toolExposure = value.toolExposure;
	const type = value.type;

	if (exposure !== undefined && !isExposureValue(exposure)) {
		return `server "${name}": exposure must be one of "codemode", "deferred", "direct", "hidden"`;
	}
	if (toolExposure !== undefined) {
		if (!isPlainObject(toolExposure)) return `server "${name}": toolExposure must map tool names to exposures`;
		for (const [tool, entry] of Object.entries(toolExposure)) {
			if (!isExposureValue(resolveExposureAlias(entry))) return `server "${name}": toolExposure "${tool}" must be one of "codemode", "deferred", "direct", "hidden"`;
		}
	}
	if (value.enabled !== undefined && typeof value.enabled !== "boolean") return `server "${name}": enabled must be a boolean`;
	if (value.description !== undefined && typeof value.description !== "string") return `server "${name}": description must be a string`;
	if (value.timeout !== undefined && (typeof value.timeout !== "number" || !(value.timeout > 0))) {
		return `server "${name}": timeout must be a positive number of seconds`;
	}
	// pi 1.8.0（pi-mcp validateBaseFields）：`protocol` 只接受 auto 或 2026-07-28。
	// 其它值 pi 会判该 server 无效并跳过，PiDeck 必须同口径报错，不能让页面上显示“生效”而 pi 不加载。
	if (value.protocol !== undefined && value.protocol !== "auto" && value.protocol !== "2026-07-28") {
		return `server "${name}": protocol must be "auto" or "2026-07-28"`;
	}

	if (type === "sse") return `server "${name}": legacy SSE transport is not supported; use the streamable HTTP URL`;
	if (type !== undefined && type !== "stdio" && type !== "http" && type !== "streamable-http") {
		return `server "${name}": type must be "stdio", "http", or "streamable-http"`;
	}

	if (typeof value.url === "string" && (type === undefined || type === "http" || type === "streamable-http")) {
		let parsed: URL;
		try {
			parsed = new URL(value.url);
		} catch {
			return `server "${name}": url must be an http or https URL`;
		}
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return `server "${name}": url must be an http or https URL`;
		if (value.headers !== undefined && !allStrings(value.headers)) return `server "${name}": headers must map names to strings`;
		const oauthError = validateOAuth(value.oauth);
		if (oauthError) return `server "${name}": ${oauthError}`;
		if (value.auth !== undefined) {
			if (!isPlainObject(value.auth) || typeof value.auth.provider !== "string" || !value.auth.provider) {
				return `server "${name}": auth.provider must be a provider name`;
			}
			if (options.scope === "project-pi") return `server "${name}": auth is only allowed in the global mcp.json`;
			if (parsed.protocol !== "https:" && !LOOPBACK_HOSTS.has(parsed.hostname)) {
				return `server "${name}": auth requires an https URL, or http on localhost, 127.0.0.1, or [::1]`;
			}
		}
		return null;
	}

	if (typeof value.command === "string" && (type === undefined || type === "stdio")) {
		// pi 1.8.0（cross-spawn 7.1.2）：Windows 上带特殊字符的整条 command 会被引号包裹成一个 token，
		// 所以 `"command": "npx -y foo"` 现在真的失败（Linux 一向如此，参数必须拆到 args）。
		// 判据只看「无路径分隔符 + 带空白」：那是把参数写进了 command；带分隔符的绝对路径
		// （如 `C:\Program Files\nodejs\npx.cmd`，含空格但是合法可执行路径）不能误拦。
		const commandText = value.command.trim();
		if (/\s/.test(commandText) && !/[\\/]/.test(commandText)) {
			return `server "${name}": command must be a single executable without arguments; put them in args`;
		}
		if (value.args !== undefined && !(Array.isArray(value.args) && value.args.every((arg) => typeof arg === "string"))) {
			return `server "${name}": args must be an array of strings`;
		}
		if (value.env !== undefined && !allStrings(value.env)) return `server "${name}": env must map names to strings`;
		if (value.cwd !== undefined && typeof value.cwd !== "string") return `server "${name}": cwd must be a string`;
		return null;
	}

	// pi 1.0.1 项目覆盖形态：无 command/url/type 的条目只覆盖全局同名 server 的
	// enabled/exposure/toolExposure（传输与凭据继承全局）。仅项目层合法；
	// 全局层仍必须给出完整传输定义。
	if (options.scope === "project-pi" && value.command === undefined && value.url === undefined && type === undefined) {
		const extra = Object.keys(value).filter((key) => !(MCP_PROJECT_OVERRIDE_KEYS as readonly string[]).includes(key));
		if (extra.length > 0) return `server "${name}": a project override can only set ${MCP_PROJECT_OVERRIDE_KEYS.join(", ")}`;
		return null;
	}

	return `server "${name}" needs either "command" (stdio) or "url" (streamable HTTP)`;
}

/** 兼容入口：已归一化的定义。`enabled:false` 仍必需传输（pi 也是这样）。 */
export function validateMcpServer(name: string, def: McpServerDefinition, options: { scope?: McpConfigLayerKind } = {}): string | null {
	return validateMcpServerValue(name, def, options);
}

export function validateMcpConfigFile(file: McpConfigFile, options: { scope?: McpConfigLayerKind } = {}): string | null {
	const servers = file.mcpServers ?? {};
	if (!isPlainObject(servers)) return "mcpServers must be an object";
	if (file.autoEnableCodemode !== undefined && typeof file.autoEnableCodemode !== "boolean") {
		return "autoEnableCodemode must be a boolean";
	}
	const seen: string[] = [];
	for (const [name, raw] of Object.entries(servers)) {
		// 先校验原始值（归一化会丢掉非法类型，不能让它变成“没有错误”）。
		const error = validateMcpServerValue(name, raw, options);
		if (error) return error;
		const clash = seen.find((other) => mcpNamespacesClash(other, name));
		if (clash) return `server "${name}" conflicts with "${clash}" (names that differ only in "-" and "_" share a namespace)`;
		seen.push(name);
	}
	return null;
}
