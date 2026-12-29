import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");

export const webChatAppPaths = [
	"src/renderer/src/web/WebChatApp.tsx",
	"src/renderer/src/web/WebChatDialogs.tsx",
	"src/renderer/src/web/useWebThemeAndPwa.ts",
	"src/renderer/src/web/useWebSessionRoute.ts",
	"src/renderer/src/web/useNativeShellKeyboardInset.ts",
	"src/renderer/src/web/useWebMessageActions.ts",
	"src/renderer/src/web/useWebQueuedPrompts.ts",
];

/**
 * WebChatApp 源码：组合根 `WebChatApp.tsx` + 拆出的 dialogs 与领域 hooks。
 * 契约测试扫描这里，而不是只扫 `WebChatApp.tsx`——否则再拆一次，断言会随搬迁失效。
 */
export const webChatAppSources = webChatAppPaths.map((path) => ({
	path,
	source: readFileSync(resolve(root, path), "utf8"),
}));

export const webChatAppSource = webChatAppSources.map(({ path, source }) => `// ${path}\n${source}`).join("\n");
