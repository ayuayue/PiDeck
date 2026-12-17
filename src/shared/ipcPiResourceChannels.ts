/**
 * pi 原生资源配置（内置扩展开关 + 包内单项资源过滤）的 IPC 通道。
 *
 * 从 `src/shared/ipc.ts` 拆出（文件体量门禁：存量巨文件只准降不准升）。只声明名字与线上值，
 * `ipcChannels` 用一次展开接入；`scripts/check-ipc-wiring.mjs` 会把本模块一起解析。
 */
export const piResourceChannels = {
	/** pi 原生资源配置摘要（内置扩展开关 + 四类资源数组原文）。 */
	piResourcesSummary: "pi-resources:summary",
	/** 切换 pi 原生内置扩展（mcp / llama.cpp / codemode / tool-search）。 */
	piResourcesSetBuiltin: "pi-resources:set-builtin",
	/** 切换包内单个资源（如某个 skill）的 +/- 过滤规则（全局包条目或项目 delta）。 */
	piResourcesSetPackageResource: "pi-resources:set-package-resource",
} as const;
