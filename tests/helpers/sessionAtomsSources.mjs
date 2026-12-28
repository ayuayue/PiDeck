import { readFileSync } from "node:fs";

/**
 * 会话 atoms 源码聚合：入口 `session-atoms.ts` + 按域拆出的同级 `session-*.ts`。
 * 契约测试扫这里，而不是只扫入口——否则域再拆一次，断言会随搬迁失效。
 *
 * 顺序有意义：入口排第一。`thinkingStreamChannel` / `textStreamChannel` 用
 * `indexOf(分支标记)` + 定长切片断言同一条运行时事件机内部的结构，入口在前时
 * 那些偏移仍落在入口文件内，与拆分前一致。
 */
const entryPath = "src/renderer/src/atoms/session-atoms.ts";

/**
 * 显式文件清单（不扫目录）：新增/删除域文件必须同步这里，避免「以为扫到了、
 * 其实没扫」的静默漏断言。加文件时同时补一行来源注释说明这是什么域。
 */
const domainPaths = [
	"src/renderer/src/atoms/session-atoms-types.ts",
	"src/renderer/src/atoms/session-cache-policy.ts",
	"src/renderer/src/atoms/session-message-cache-atoms.ts",
	"src/renderer/src/atoms/session-history-atoms.ts",
	"src/renderer/src/atoms/session-history-window.ts", // 双向驻留窗口与两端恢复边界。
	"src/renderer/src/atoms/sessionRuntimeEquality.ts",
	"src/renderer/src/atoms/session-runtime-ui-atoms.ts",
	"src/renderer/src/atoms/session-state-atoms.ts",
	"src/renderer/src/atoms/session-timeline-atoms.ts",
	// 目录对账：已被目录移除的会话，运行态该不该清（纯判据 + dropSessionRuntimesAtom）。
	"src/renderer/src/atoms/vanished-session-runtimes.ts",
];

export const sessionAtomsSourceFiles = [entryPath, ...domainPaths];

export const sessionAtomsSources = sessionAtomsSourceFiles.map((path) => ({ path, source: readFileSync(path, "utf8") }));

/** 拼成一份源码文本：`// path` 头保留来源，`[\s\S]*?` 形态的跨行断言仍可用。 */
export const sessionAtomsSource = sessionAtomsSources.map(({ path, source }) => `// ${path}\n${source}`).join("\n");
