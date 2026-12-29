import { readFileSync } from "node:fs";

const settingsModalPaths = [
	"src/renderer/src/components/app/SettingsModal.tsx",
	"src/renderer/src/components/app/settings/SettingsModalShellParts.tsx",
	"src/renderer/src/components/app/settings/SettingsModalHeader.tsx",
	"src/renderer/src/components/app/settings/SettingsUnsavedCloseDialog.tsx",
	"src/renderer/src/components/app/settings/SettingsTabPanels.tsx",
];

/**
 * 设置页外壳源码：外壳 `SettingsModal.tsx` + 从外壳拆出的 4 个壳模块。
 * 契约测试扫描这里，而不是只扫 `SettingsModal.tsx`——否则再拆外壳子模块，断言会随搬迁失效。
 */
export const settingsModalSources = settingsModalPaths.map((path) => ({
	path,
	source: readFileSync(path, "utf8"),
}));

export const settingsModalSource = settingsModalSources.map(({ path, source }) => `// ${path}\n${source}`).join("\n");
