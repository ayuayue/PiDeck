import { colorScheme, mount, signal, Text, View } from "nsh";
import { MemorySettings } from "../ui/MemorySettings";
import type { PideckApi } from "../ui/api";
import { BRIGHT_WHITE, DARK } from "../ui/theme";
import { fixtureMemory, memoryPage } from "./fixtureMemory";
import { applyLanguage } from "../ui/i18n";

applyLanguage("zh-CN");
const calls = signal(0);
const notes = ["提交前运行 pnpm lint", "回答优先使用中文", "发布前检查变更记录和迁移步骤，涉及多端适配时需在桌面和移动端分别验证布局。", "请使用工作区的工具链"];
let items = Array.from({ length: 1001 }, (_, i) => ({
  id: i + 1, project: i >= 980 ? "p2" : i % 2 ? "" : "p1",
  content: `${notes[i % notes.length]} #${i + 1}`, source: ["review", "manual", "legacy:MEMORY.md", "pi"][i % 4],
  updated: Date.now() - i * 86400000, pinned: i % 4 === 1, expires: null,
}));
const memory: PideckApi["memory"] = async action => {
  calls.set(calls() + 1);
  if (action.action === "delete") items = items.filter(item => item.id !== action.id);
  const state = await fixtureMemory({ action: "list" });
  if (action.page?.term === "alpha") await new Promise(resolve => setTimeout(resolve, 900));
  return memoryPage({ ...state, items }, action.page);
};
const wb = { api: { memory }, selectedProjectId: () => "p1",
  projects: () => [{ id: "p1", name: "Alpha" }, { id: "p2", name: "Beta" }] };

mount(() => {
  const dark = signal(colorScheme() === "dark");
  const p = () => dark() ? DARK : BRIGHT_WHITE;
  return <View style={{ flex: 1, backgroundColor: p().canvas }}>
    <If when={dark()} else={<MemorySettings p={BRIGHT_WHITE} wb={wb} />}>
      <MemorySettings p={DARK} wb={wb} />
    </If>
    <View role="button" accessible accessibilityLabel="切换主题" onPress={() => dark.set(!dark())}>
      <Text style={{ color: p().graphite }}>{`请求次数 ${calls()}`}</Text>
    </View>
  </View>;
});
