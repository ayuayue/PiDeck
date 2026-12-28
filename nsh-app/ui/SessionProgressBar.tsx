import { computed, linkedSignal, Scroll, Text, View } from "nsh";
import { Bot, ChevronDown, ChevronUp, ListTodo } from "nsh-icon-lucide";
import { Icon } from "./icon";
import { deriveSessionProgress, progressEvents, type ProgressStatus } from "./sessionProgress";
import { GAP, CONTROL, LAYOUT, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import { tip } from "./widgets";
import type { TodoItem } from "./api";
import type { UiMessage } from "./workbench";

const labels = {
  expand: "展开会话进度", collapse: "收起会话进度",
  todos: "待办", agents: "子代理",
  status: {
    pending: "待处理", running: "进行中", completed: "已完成", failed: "失败",
    dispatched: "已派发", unknown: "未确认", cancelled: "已取消",
  },
};

export function SessionProgressBar(props: {
  p: Palette;
  messages: () => UiMessage[];
  todos: () => TodoItem[] | null;
  contextKey: () => string;
}) {
  const p = props.p;
  const expanded = linkedSignal(() => {
    void props.contextKey();
    return false;
  });
  const events = computed(() => progressEvents(props.messages()), {
    equals: (a, b) => a.length === b.length && a.every((event, i) => event === b[i]),
  });
  const progress = computed(() => deriveSessionProgress(events(), props.todos()));
  const rows = computed(() => [
    ...progress().todos.map((item) => ({ ...item, agent: false })),
    ...progress().agents.map((item) => ({ ...item, agent: true })),
  ]);
  const focus = computed(() => {
    const current = rows().find((item) => item.status === "running") ??
      rows().find((item) => item.status === "failed" || item.status === "pending" || item.status === "dispatched");
    return current ? `${labels.status[current.status]} · ${current.text}` : "";
  });
  const color = (status: ProgressStatus) => {
    if (status === "running") return p.brand;
    if (status === "failed") return p.danger;
    if (status === "completed") return p.success;
    return p.graphite;
  };
  const groups = computed(() => [
    { label: labels.todos, items: progress().todos, icon: ListTodo },
    { label: labels.agents, items: progress().agents, icon: Bot },
  ].filter((group) => group.items.length));

  return (
    <If when={rows().length > 0}>
      {() => (
        <View style={{ flexShrink: 0, paddingHorizontal: LAYOUT.gutter, paddingTop: SPACE.xs }}>
          <View style={{ width: "100%", maxWidth: LAYOUT.contentMax, alignSelf: "center" }}>
            <View
              role="button"
              accessible
              accessibilityLabel={expanded() ? labels.collapse : labels.expand}
              onPress={() => expanded.set(!expanded())}
              style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, height: CONTROL.md,
                paddingHorizontal: SPACE.sm, borderRadius: RADIUS.control }}
              hoverStyle={{ backgroundColor: p.ashHover }}
              activeStyle={{ backgroundColor: p.ashActive }}
            >
              <Each of={groups()} key={(group) => group.label}>
                {(group) => (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, flexShrink: 0 }}>
                    <Icon icon={group().icon} size={14} style={{ color: p.graphite }} />
                    <Text style={{ fontSize: TYPE.caption, fontWeight: 500, color: p.inkStrong }}>
                      {`${group().label} ${group().items.filter((item) => item.status === "completed").length}/${group().items.length}`}
                    </Text>
                  </View>
                )}
              </Each>
              <Text style={{ flex: 1, minWidth: 0, numberOfLines: 1, textOverflow: "ellipsis",
                fontSize: TYPE.caption, color: p.graphite }}>
                {expanded() ? "" : focus()}
              </Text>
              <Icon icon={expanded() ? ChevronDown : ChevronUp} size={14} style={{ color: p.graphite }} />
            </View>
            <If when={expanded()}>
              {() => (
                <Scroll style={{ height: Math.min(5, rows().length) * CONTROL.sm }}>
                  <Each of={rows()} key={(item, index) => `${item.agent}:${item.id}:${index}`}>
                    {(item) => (
                      <View
                        style={{ flexDirection: "row", alignItems: "center", height: CONTROL.sm,
                          paddingHorizontal: SPACE.sm, gap: GAP.related }}
                      >
                        <View tooltip={tip(p, item().text)}>
                          <Icon icon={item().agent ? Bot : ListTodo} size={13} style={{ color: p.graphite }} />
                        </View>
                        <Text style={{ flex: 1, minWidth: 0, numberOfLines: 1, textOverflow: "ellipsis",
                          fontSize: TYPE.control, color: item().status === "completed" ? p.graphite : p.inkStrong }}>
                          {item().text}
                        </Text>
                        <Text style={{ fontSize: TYPE.caption, color: color(item().status) }}>
                          {labels.status[item().status]}
                        </Text>
                      </View>
                    )}
                  </Each>
                </Scroll>
              )}
            </If>
          </View>
        </View>
      )}
    </If>
  );
}
