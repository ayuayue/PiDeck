import { mount, signal, Text, View } from "nsh";
import { Timeline } from "../ui/Timeline";
import { LIGHT } from "../ui/theme";
import { createWorkbench, type UiMessage } from "../ui/workbench";

const wb = createWorkbench();
const match = signal<string | null>(null);
const rows = (from: number, count: number): UiMessage[] =>
  Array.from({ length: count }, (_, i) => ({ id: `${from + i}`, kind: "user", text: `消息 ${from + i}` }));
wb.timeline.set(rows(1, 18));

function think(text: string, done = false) {
  wb.timeline.set([{
    id: done ? "final" : "live", renderKey: "live", kind: "assistant", streaming: !done,
    blocks: [{ type: "thinking", text }, ...(done ? [{ type: "text" as const, text: "结果\n\n```ts\nconst n = 42;\n```" }] : [])],
  }]);
}

const readOnly = signal(false);
function fail(notice: boolean) {
  wb.timeline.set([
    ...rows(1, 2),
    notice ? { id: "notice", kind: "notice", tone: "danger", text: "连接失败" }
      : { id: "error", kind: "assistant", errorMessage: "回答中断", blocks: [{ type: "text", text: "部分回复" }] },
  ]);
}

const actions = {
  fail: () => fail(false),
  notice: () => fail(true),
  lock: () => readOnly.set(!readOnly()),
  busy: () => wb.chat.streaming.set(!wb.chat.streaming()),
  draft: () => wb.draft.set("未发送的草稿"),
  append: () => wb.timeline.set([...wb.timeline(), ...rows(wb.timeline().length + 1, 4)]),
  find: () => match.set("4"),
  close: () => match.set(null),
  think: () => think("思路一"),
  delta: () => think("思路二"),
  done: () => think("思路三", true),
};

function Preview() {
  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: "row", gap: 8 }}>
        <Each of={Object.keys(actions)}>
          {(name) => (
            <View role="button" accessible accessibilityLabel={name()} onPress={() => actions[name() as keyof typeof actions]()}>
              <Text>{name()}</Text>
            </View>
          )}
        </Each>
      </View>
      <View testID="reader" style={{ flex: 1 }}>
        <Timeline wb={wb} p={LIGHT} activeMatchId={match} readOnly={readOnly()} />
      </View>
      <Text testID="draft">{wb.draft()}</Text>
    </View>
  );
}
mount(Preview);
