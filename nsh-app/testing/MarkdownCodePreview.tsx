import { mount, setColorScheme, signal, Text, View } from "nsh";
import { Timeline } from "../ui/Timeline";
import { BRIGHT_WHITE, DARK } from "../ui/theme";
import { createWorkbench } from "../ui/workbench";
import { applyLanguage } from "../ui/i18n";

applyLanguage("zh-CN");
const wb = createWorkbench();
const dark = signal(false);
const command = [
  "curl -i -X POST 'https://example.test/api/orders' \\",
  "  -H 'Content-Type: application/json' \\",
  `  -d '{`,
  `    "title": "测试订单",`,
  `    "description": "${"检查长行和中文内容".repeat(8)}结束"`,
  `  }'`,
].join("\n");

function showCode(live: boolean) {
  const lines = ["请求示例", "", "```bash", live ? "curl" : command];
  if (!live) lines.push("```", "", "响应示例", "", "```json", '{"ok": true}', "```");
  const text = lines.join("\n");
  wb.timeline.set([{ id: "code", renderKey: "code", kind: "assistant", streaming: live, blocks: [{ type: "text", text }] }]);
}
showCode(false);

function showLarge(kind: "code" | "log" | "single") {
  const text = kind === "single" ? "开头" + "界".repeat(40000) + "末尾" :
    Array.from({ length: 1200 }, (_, i) => `const value${i} = ${i};`).join("\n");
  wb.timeline.set([{ id: kind, kind: "assistant", blocks: kind === "code"
    ? [{ type: "text", text: `\`\`\`ts\n${text}\n\`\`\`` }]
    : [{ type: "tool", id: kind, name: "bash", summary: "构建日志", done: true, result: text }] }]);
}

function Preview() {
  const actions = {
    切换主题: () => {
      setColorScheme(dark() ? "light" : "dark");
      dark.set(!dark());
    },
    流式: () => showCode(true),
    完成: () => showCode(false),
    长代码: () => showLarge("code"),
    长日志: () => showLarge("log"),
    单行: () => showLarge("single"),
  };
  return (
    <View style={{ flex: 1, backgroundColor: dark() ? DARK.canvas : BRIGHT_WHITE.canvas }}>
      <View style={{ flexDirection: "row", gap: 12, padding: 8 }}>
        <Each of={Object.keys(actions)}>
          {(name) => (
            <View role="button" accessible accessibilityLabel={name()} onPress={() => actions[name() as keyof typeof actions]()}>
              <Text style={{ color: dark() ? DARK.ink : BRIGHT_WHITE.ink }}>{name()}</Text>
            </View>
          )}
        </Each>
      </View>
      <If when={dark()} else={<Timeline wb={wb} p={BRIGHT_WHITE} />}>
        {() => <Timeline wb={wb} p={DARK} />}
      </If>
    </View>
  );
}

mount(Preview);
