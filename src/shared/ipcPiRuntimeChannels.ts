/**
 * Pi 运行时安装进度推送子通道表：由 src/shared/ipc.ts 展开组装，
 * 并登记在 scripts/check-ipc-wiring.mjs 的 CHANNEL_MODULES 中。
 * 前缀归属既有 pi 域（channelPrefix: ["pi"]），不新增 IPC 前缀。
 */
export const piRuntimeChannels = {
	/** 主进程 → 渲染层：便携 Node 下载 / 校验 / 解压 与 Pi CLI 安装实时进度推送。 */
	piRuntimeInstallProgress: "pi:runtime-install-progress",
} as const;
