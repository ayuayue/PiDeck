import { existsSync, readdirSync, readFileSync } from "node:fs";

const entryPath = "src/renderer/src/components/session/SessionTabsBar.tsx";
const tabsDirectory = "src/renderer/src/components/session/tabs";
const preferredOrder = ["sessionTabsBarTypes.ts", "WorkbenchAuxTabs.tsx", "SplitGroupTabCluster.tsx", "SessionTab.tsx", "NewSessionMenu.tsx"];

const orderIndex = (name) => {
	const index = preferredOrder.indexOf(name);
	return index === -1 ? preferredOrder.length : index;
};

/**
 * 会话 Tab 栏源码：外壳 `SessionTabsBar.tsx` + 拆出的 `components/session/tabs/*.ts(x)`。
 * 契约测试扫描这里，而不是只扫 `SessionTabsBar.tsx`——避免再拆子组件时断言随搬迁失效。
 * 固定顺序与拆分前一致，目录不存在时按空处理。
 */
export const sessionTabsBarSources = [
	{ path: entryPath, source: readFileSync(entryPath, "utf8") },
	...(existsSync(tabsDirectory) ? readdirSync(tabsDirectory) : [])
		.filter((name) => name.endsWith(".tsx") || name.endsWith(".ts"))
		.sort((a, b) => orderIndex(a) - orderIndex(b) || a.localeCompare(b))
		.map((name) => {
			const path = `${tabsDirectory}/${name}`;
			return { path, source: readFileSync(path, "utf8") };
		}),
];

export const sessionTabsBarSource = sessionTabsBarSources.map(({ path, source }) => `// ${path}\n${source}`).join("\n");
