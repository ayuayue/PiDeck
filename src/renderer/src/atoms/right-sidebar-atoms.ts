import { atom } from "jotai";

/**
 * 待办 / 子代理是否仅在右侧抽屉「概要」中显示。
 *
 * 由 App 按设置 sessionStatusPlacement 写入（"overview-only" 为 true，默认 false）。
 * SessionView / SessionStartSurface 据此隐藏输入框上方的待办 / 子代理折叠条：
 * 开启后只留概要页一份，关闭时输入框上方与概要页同时显示。
 */
export const sessionStatusOverviewOnlyAtom = atom(false);
