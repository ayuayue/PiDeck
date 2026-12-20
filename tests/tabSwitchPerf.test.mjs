import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { rendererAppSource } from "./helpers/rendererAppSources.mjs";

const appSource = rendererAppSource;
const historyReaderSource = readFileSync("src/main/pi/SessionHistoryReader.ts", "utf8");
const fileServiceSource = readFileSync("src/main/fs/FileSystemService.ts", "utf8");
const filesIpcSource = readFileSync("src/main/ipc/filesIpc.ts", "utf8");
const composerSource = readFileSync("src/renderer/src/hooks/useSessionComposerController.ts", "utf8");
const fileTreeControllerSource = readFileSync("src/renderer/src/hooks/files/useProjectFileTreeController.ts", "utf8");

test("tab switch does not refresh the project file tree or git branches", () => {
	// 切会话只改 currentSessionId / displayAgents.length；把它们绑进 files.list
	// 会让空白新 tab 也整棵扫盘 + 巨大 IPC，两边切都会假死。
	const effectStart = appSource.indexOf("setExpandedDirs(new Set());\n    void api.files");
	assert.equal(effectStart, -1, "files.list effect must not clear expandedDirs (that belongs to project switch only)");
	// 文件抽屉走共用 lazyDirTree（每层 maxDepth 0）；切会话不得把 currentSessionId 绑进扫盘。
	// （文件树加载已迁入 useProjectFileTreeController，断言跟随迁移。）
	assert.match(fileTreeControllerSource, /createLazyDirTreeController\(/);
	// 每层只拉一层；用项目 scope 的 target 调服务目录页（远端项目不会进入本机 files:list）。
	assert.match(fileTreeControllerSource, /active\.files\.listDirectory\(\s*\{\s*projectId,\s*relativePath: dir\s*\}/);
	assert.match(fileTreeControllerSource, /ProjectDirectoryEntry/);
	assert.match(appSource, /api\.git\.branches\(activeProjectId\)/);
	assert.match(appSource, /\}, \[activeProjectId, activeProjectIsRemote\]\);/);
	assert.doesNotMatch(appSource, /api\.git\.branches\(activeProjectId\)[\s\S]{0,400}\}, \[activeProjectId, currentSessionId/);
});

test("solo ChatSessionPane is reused across tab switches", () => {
	// 分屏栏仍按 sessionId 挂独立实例；单栏禁止 key=currentSessionId 整栏销毁。
	// 复用下沉到 SoloSessionPane：打开的 Tab 都留下，切换只做显隐，不按 currentSessionId 卸载。
	const soloBlock = appSource.slice(appSource.indexOf("solo={"), appSource.indexOf("soloSessionId="));
	assert.match(soloBlock, /<SoloSessionPane/);
	assert.doesNotMatch(soloBlock, /key=\{currentSessionId\}/);
	const soloPane = readFileSync("src/renderer/src/components/session/SoloSessionPane.tsx", "utf8");
	assert.match(soloPane, /retainMountedSessionIds/);
	assert.match(soloPane, /<div key=\{sessionId\}[^>]*>[\s\S]*<ChatSessionPane sessionId=\{sessionId\}/);
	assert.match(soloPane, /hidden=\{!active\}/);
	assert.match(soloPane, /parked=\{!active\}/);
	assert.doesNotMatch(soloPane, /key=\{(?:currentSessionId|props\.activeSessionId|activeSessionId)\}/);
	assert.match(appSource, /renderSession=\{\(sessionId\) => \(?\s*<ChatSessionPane\s+key=\{sessionId\}/);
});

test("file tree list is shallow by default in the drawer and accepts a scoped directory", () => {
	assert.match(fileServiceSource, /hasChildren/);
	assert.match(filesIpcSource, /maxDepth/);
	assert.match(filesIpcSource, /directory/);
	// （文件树加载已迁入 useProjectFileTreeController：改走公共目录页，仍只读当前层）
	assert.match(fileTreeControllerSource, /active\.files\.listDirectory\(/);
	// composer @ 引用跟文件抽屉同一套懒加载，只跟项目（effectiveProjectId），不跟 sessionId
	// （@ 引用取数已从 ComposerArea 迁入 useSessionComposerController）
	assert.match(composerSource, /maxDepth:\s*0/);
	// 链式调用与括号表达式可能被格式化调整（desktopApi.files 与 .list 分行、外层补括号）：
	// 只锁「按 effectiveProjectId + maxDepth 0 拉一层」的语义；实参可带额外选项（如 skipGeneratedDirs），用 [^}]* 容忍。
	assert.match(composerSource, /desktopApi\s*\.?\s*files\s*\.?\s*list\(\s*effectiveProjectId,\s*\{\s*maxDepth: 0\b[^}]*\}/);
	assert.match(composerSource, /\}, \[effectiveProjectId\]\);/);
});

test("session display index yields during a full rebuild", () => {
	// 2026-09 流式化：让出事件循环的实现搬进 jsonlLineStream.scanJsonlLines
	// （按 yieldEveryLines 节流），SessionHistoryReader 只负责传节拍常量。
	const jsonlLineStreamSource = readFileSync("src/main/sessions/jsonlLineStream.ts", "utf8");
	assert.match(historyReaderSource, /INDEX_PARSE_YIELD_EVERY/);
	assert.match(historyReaderSource, /yieldEveryLines: SessionHistoryReader\.INDEX_PARSE_YIELD_EVERY/);
	assert.match(jsonlLineStreamSource, /setImmediate/);
	assert.match(historyReaderSource, /getSessionDisplayIndex/);
	// 不要再退回整文件读成字符串（V8 单字符串上限 / 主进程 384MB 堆上限，见 jsonlLineStream 注释）
	assert.doesNotMatch(historyReaderSource, /readFile\(/);
});
