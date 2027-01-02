import { mount, setColorScheme, signal, Text, View } from "nsh";
import { Button, ResizablePanel, ResizablePanelGroup, TitleBar } from "nsh/base";
import { Window } from "nsh/desktop";
import { coreApi, type FileContent } from "../ui/api";
import { EditorPane } from "../ui/EditorPane";
import { applyLanguage } from "../ui/i18n";
import { DARK, GAP, LIGHT, SPACE } from "../ui/theme";
import { createWorkbench } from "../ui/workbench";

applyLanguage("zh-CN");
const dark = signal(false);
const longTabFile = "group-rename-dialog-1440-dark.png";
const files = new Map<string, string>([
  ["README.md", "# 编辑器夹具\n\n批量关闭只移除标签，不删除磁盘文件。"],
  ["main.ts", "export const message = 'hello';\n"],
  [longTabFile, "long tab title fixture"],
]);
const wb = createWorkbench({
  ...coreApi,
  fileReadPath: async ({ path }): Promise<FileContent> => ({
    path, name: path, absolutePath: path, content: files.get(path) ?? "", size: 64,
    binary: false, truncated: false, writable: true,
  }),
  fileWritePath: async ({ path, content }) => {
    files.set(path, content);
    return { ok: true, path, absolutePath: path, size: content.length };
  },
});

mount(() => (
  <Window id="main" titleBar={{ style: "hidden", height: 42 }}>
    <View style={{ flex: 1, backgroundColor: dark() ? DARK.canvas : LIGHT.canvas }}>
      <TitleBar style={{ height: 42, minHeight: 42 }}><Text>分屏编辑器测试</Text></TitleBar>
      <View style={{ flexDirection: "row", gap: GAP.group, padding: SPACE.md }}>
        <Button accessibilityLabel="打开测试文件" onPress={() => {
          void wb.openInEditorPane({ path: "README.md" });
          void wb.openInEditorPane({ path: "main.ts" });
        }}><Text>打开测试文件</Text></Button>
        <Button accessibilityLabel="打开长文件名标签" onPress={() => {
          void wb.openInEditorPane({ path: longTabFile });
        }}><Text>打开长文件名标签</Text></Button>
        <Button accessibilityLabel="切换主题" onPress={() => {
          dark.set(!dark()); setColorScheme(dark() ? "dark" : "light");
        }}><Text>切换主题</Text></Button>
        <Button accessibilityLabel="打开分屏编辑器" onPress={() => wb.toggleEditorPane()}><Text>打开分屏编辑器</Text></Button>
        <Text>{`标签数 ${wb.editorPane.tabs().length}`}</Text>
        <Text>{`活动标签 ${wb.editorPane.activeTab()?.name ?? "无"}`}</Text>
      </View>
      <ResizablePanelGroup style={{ flex: 1, minHeight: 0 }}>
        <ResizablePanel minSize={340} style={{ minHeight: 0 }}>
          <Text>本地测试工作区</Text>
        </ResizablePanel>
        <ResizablePanel size={420} minSize={300} maxSize={960} visible={wb.editorPane.open()} style={{ minHeight: 0 }}>
          <Each of={[dark()]} key={(value) => String(value)}>
            {(scheme) => <EditorPane wb={wb} p={scheme() ? DARK : LIGHT} />}
          </Each>
        </ResizablePanel>
      </ResizablePanelGroup>
    </View>
  </Window>
));
