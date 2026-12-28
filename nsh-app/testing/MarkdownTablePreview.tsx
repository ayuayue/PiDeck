import { mount, signal, Text, View } from "nsh";
import { Timeline } from "../ui/Timeline";
import { BRIGHT_WHITE, DARK } from "../ui/theme";
import { createWorkbench } from "../ui/workbench";

const wb = createWorkbench();
const darkMode = signal(false);

const fourColTableMd = `根据 NSH 内置的 \`updater.d.ts\` 和 CLI 能力，更新分为两层：

| 层次 | 适用改动 | 产物与体积 | 是否增量 |
| --- | --- | --- | --- |
| **1. 代码包热更新（\`.nshpkg\`）** | 仅改前端 TSX / UI / 样式 / 文案 | \`nsh publish\` 生成签名 \`.nshpkg\`（全量约几百 KB） | **支持增量**：\`nsh update --previous-package\` 生成约几十 KB |
| **2. 外壳整包更新（Shell Update）** | 改了 Rust（\`ext/pideck-core\`）、字体资源或升级 NSH runtime | \`nsh package\` 生成的平台压缩包（当前 ~34 MB） | **支持增量**：\`nsh update\` 生成二进制补丁，旧版本直接打补丁 |`;

const asymmetricTableMd = `三列非对称表：

| ID | 路径 | 说明 |
| --- | --- | --- |
| 1 | \`ui/Timeline.tsx\` | 时间线消息渲染、过程组折叠、Markdown 表格自适应排版与滚动跟随 |
| 2 | \`ui/markdownTable.ts\` | 按单元格视觉宽度计算列宽比例与超宽横滚策略 |`;

const wideTableMd = `超宽多列表：

| 编号 | 模块名称 | 涉及文件路径 | 变更类型说明 | 影响范围描述 | 验证方式说明 | 风险等级评估 | 上线注意事项说明 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 01 | Timeline 渲染层 | \`ui/Timeline.tsx\` | 表格自定义布局与滚动条 | 所有助手回复中的 Markdown 表格 | 无头单测 + Windows 实机截图 | 低风险（纯展示层） | 确认浅色与暗色主题一致 |
| 02 | 表格宽度计算器 | \`ui/markdownTable.ts\` | 新增纯函数列宽分配算法 | 按列文本权重与容器宽自动切换 | 覆盖窄/中/宽/colspan 场景 | 低风险（无外部依赖） | 容器缩放时实时重排 |`;

const actions = {
  fourCol: () => {
    wb.timeline.set([
      { id: "m-four", renderKey: "m-four", kind: "assistant", streaming: false, blocks: [{ type: "text", text: fourColTableMd }] },
    ]);
  },
  all: () => {
    wb.timeline.set([
      {
        id: "m-all",
        renderKey: "m-all",
        kind: "assistant",
        streaming: false,
        blocks: [{ type: "text", text: `${fourColTableMd}\n\n${asymmetricTableMd}\n\n${wideTableMd}` }],
      },
    ]);
  },
  streamHead: () => {
    wb.timeline.set([
      {
        id: "m-stream",
        renderKey: "m-stream",
        kind: "assistant",
        streaming: true,
        blocks: [{ type: "text", text: "流式表格：\n\n| 层次 | 适用改动 | 产物与体积 | 是否增量 |\n| --- | --- | --- | --- |" }],
      },
    ]);
  },
  streamRow: () => {
    wb.timeline.set([
      {
        id: "m-stream",
        renderKey: "m-stream",
        kind: "assistant",
        streaming: true,
        blocks: [{ type: "text", text: `${fourColTableMd}` }],
      },
    ]);
  },
  streamDone: () => {
    wb.timeline.set([
      {
        id: "m-stream",
        renderKey: "m-stream",
        kind: "assistant",
        streaming: false,
        blocks: [{ type: "text", text: `${fourColTableMd}` }],
      },
    ]);
  },
  toggleDark: () => {
    darkMode.set(!darkMode());
  },
};

actions.fourCol();

function Preview() {
  return (
    <View style={{ flex: 1, backgroundColor: darkMode() ? DARK.canvas : BRIGHT_WHITE.canvas }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, padding: 6 }}>
        <Each of={Object.keys(actions)}>
          {(name) => (
            <View
              role="button"
              accessible
              accessibilityLabel={name()}
              onPress={() => actions[name() as keyof typeof actions]()}
            >
              <Text style={{ color: darkMode() ? DARK.charcoal : BRIGHT_WHITE.charcoal }}>{name()}</Text>
            </View>
          )}
        </Each>
      </View>
      <View style={{ flex: 1 }}>
        <If when={darkMode()} else={<Timeline wb={wb} p={BRIGHT_WHITE} />}>
          {() => <Timeline wb={wb} p={DARK} />}
        </If>
      </View>
    </View>
  );
}

mount(Preview);
