import { computed, linkedSignal, List, Text, View } from "nsh";
import { Bot, ChevronDown, ChevronUp, CircleAlert, CircleCheck, ListTodo } from "nsh-icon-lucide";
import { Icon } from "./icon";
import { type ProgressItem, type ProgressStatus } from "./sessionProgress";
import {
  CONTROL,
  EASE_OUT,
  FONT_SANS,
  GAP,
  RADIUS,
  SPACE,
  TABULAR_NUMS,
  TYPE,
  type Palette,
} from "./theme";
import { Dot, tip } from "./widgets";

const labels = {
  expand: "展开会话进度", collapse: "收起会话进度",
  todos: "待办", agents: "子代理",
  status: {
    pending: "待处理", running: "进行中", completed: "已完成", failed: "失败",
    dispatched: "已派发", unknown: "未确认", cancelled: "已取消",
  },
};

function ProgressRowIcon(props: {
  p: Palette;
  agent: () => boolean;
  status: () => ProgressStatus;
  color: (status: ProgressStatus) => string;
}) {
  const { p, agent, status, color } = props;
  return (
    <If
      when={agent()}
      else={
        <If
          when={status() === "completed"}
          else={
            <If
              when={status() === "failed"}
              else={
                <If
                  when={status() === "running"}
                  else={
                    <View
                      style={{
                        width: 11,
                        height: 11,
                        borderRadius: RADIUS.pill,
                        borderWidth: 1.5,
                        borderColor: p.hairlineBold,
                      }}
                    />
                  }
                >
                  {() => (
                    <View
                      style={{
                        width: 12,
                        height: 12,
                        borderRadius: RADIUS.pill,
                        backgroundColor: p.brandSoft,
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      <Dot color={p.brand} size={6} />
                    </View>
                  )}
                </If>
              }
            >
              {() => <Icon icon={CircleAlert} size={13} style={{ color: p.danger }} />}
            </If>
          }
        >
          {() => <Icon icon={CircleCheck} size={13} style={{ color: p.success }} />}
        </If>
      }
    >
      {() => <Icon icon={Bot} size={13} style={{ color: color(status()) }} />}
    </If>
  );
}

export function SessionProgressBar(props: {
  p: Palette;
  progress: () => { todos: ProgressItem[]; agents: ProgressItem[] };
  contextKey: () => string;
}) {
  const p = props.p;
  const expanded = linkedSignal(() => {
    void props.contextKey();
    return false;
  });
  const rows = computed(() => [
    ...props.progress().todos.map((item) => ({ ...item, agent: false })),
    ...props.progress().agents.map((item) => ({ ...item, agent: true })),
  ]);
  const focusItem = computed(() =>
    rows().find((item) => item.status === "running") ??
    rows().find((item) => item.status === "failed" || item.status === "pending" || item.status === "dispatched") ??
    null,
  );
  const focus = computed(() => {
    const current = focusItem();
    return current ? `${labels.status[current.status]} · ${current.text}` : "";
  });
  const color = (status: ProgressStatus) => {
    if (status === "running") return p.brand;
    if (status === "failed") return p.danger;
    if (status === "completed") return p.success;
    return p.graphite;
  };
  const groups = computed(() => [
    { label: labels.todos, items: props.progress().todos, icon: ListTodo },
    { label: labels.agents, items: props.progress().agents, icon: Bot },
  ].filter((group) => group.items.length));

  return (
    <If when={rows().length > 0}>
      {() => (
        <View>
          <View
            role="button"
            accessible
            accessibilityLabel={expanded() ? labels.collapse : labels.expand}
            onPress={() => expanded.set(!expanded())}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: GAP.related,
              minHeight: 34,
              paddingHorizontal: SPACE.md,
              paddingVertical: SPACE.xs,
              ...EASE_OUT,
            }}
            hoverStyle={{ backgroundColor: p.ash }}
            activeStyle={{ backgroundColor: p.ashHover }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, flexShrink: 0 }}>
              <Each of={groups()} key={(group) => group.label}>
                {(group) => {
                  const done = () => group().items.filter((item) => item.status === "completed").length;
                  const total = () => group().items.length;
                  const iconColor = () => {
                    const items = group().items;
                    if (items.some((item) => item.status === "failed")) return p.danger;
                    if (total() > 0 && done() === total()) return p.success;
                    return p.graphite;
                  };
                  return (
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: GAP.tight,
                        height: 22,
                        paddingHorizontal: SPACE.sm,
                        borderRadius: 6,
                        borderCurve: "continuous",
                        backgroundColor: p.accentSoft,
                        flexShrink: 0,
                      }}
                    >
                      <Icon icon={group().icon} size={12} style={{ color: iconColor() }} />
                      <Text
                        style={{
                          fontSize: TYPE.micro,
                          lineHeight: 14,
                          fontWeight: 500,
                          color: p.charcoal,
                          fontFamily: FONT_SANS,
                          fontVariant: TABULAR_NUMS,
                        }}
                      >
                        {`${group().label} ${done()}/${total()}`}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>

            <If when={!expanded() && !!focusItem()} else={<View style={{ flex: 1 }} />}>
              {() => (
                <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: GAP.related, overflow: "hidden" }}>
                  <View style={{ width: 1, height: 12, backgroundColor: p.hairlineStrong, flexShrink: 0 }} />
                  <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: GAP.tight, overflow: "hidden" }}>
                    <Dot color={color(focusItem()!.status)} size={6} />
                    <Text
                      style={{
                        flex: 1,
                        minWidth: 0,
                        numberOfLines: 1,
                        textOverflow: "ellipsis",
                        fontSize: TYPE.caption,
                        lineHeight: 16,
                        color: p.slate,
                        fontFamily: FONT_SANS,
                      }}
                    >
                      {focus()}
                    </Text>
                  </View>
                </View>
              )}
            </If>

            <View style={{ width: 16, height: 16, alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
              <Icon icon={expanded() ? ChevronDown : ChevronUp} size={13} style={{ color: p.graphite }} />
            </View>
          </View>

          <If when={expanded()}>
            {() => (
              <View
                style={{
                  borderTopWidth: 1,
                  borderTopColor: p.hairline,
                  backgroundColor: p.canvas,
                  paddingVertical: SPACE.xs,
                }}
              >
                <List
                  each={rows()}
                  keyExtractor={(item, index) => `${item.agent}:${item.id}:${index}`}
                  estimatedItemSize={CONTROL.sm}
                  style={{ height: Math.min(5, rows().length) * CONTROL.sm }}
                >
                  {(item) => {
                    const status = () => item().status;
                    const emphasized = () => status() === "running" || status() === "failed";
                    return (
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          height: CONTROL.sm,
                          paddingHorizontal: SPACE.md,
                          gap: GAP.related,
                        }}
                      >
                        <View
                          tooltip={tip(p, item().text)}
                          style={{ width: 14, alignItems: "center", justifyContent: "center", flexShrink: 0 }}
                        >
                          <ProgressRowIcon p={p} agent={() => item().agent} status={status} color={color} />
                        </View>
                        <Text
                          style={{
                            flex: 1,
                            minWidth: 0,
                            numberOfLines: 1,
                            textOverflow: "ellipsis",
                            fontSize: TYPE.caption,
                            lineHeight: 18,
                            fontWeight: status() === "running" ? 500 : 400,
                            fontFamily: FONT_SANS,
                            color:
                              status() === "completed"
                                ? p.graphite
                                : status() === "running"
                                  ? p.inkStrong
                                  : p.charcoal,
                          }}
                        >
                          {item().text}
                        </Text>
                        <If
                          when={emphasized()}
                          else={
                            <Text
                              style={{
                                fontSize: TYPE.micro,
                                lineHeight: 15,
                                fontFamily: FONT_SANS,
                                color: color(status()),
                                flexShrink: 0,
                              }}
                            >
                              {labels.status[status()]}
                            </Text>
                          }
                        >
                          {() => (
                            <View
                              style={{
                                height: 18,
                                paddingHorizontal: 6,
                                justifyContent: "center",
                                borderRadius: 5,
                                borderCurve: "continuous",
                                backgroundColor: status() === "running" ? p.brandSoft : p.dangerBg,
                                flexShrink: 0,
                              }}
                            >
                              <Text
                                style={{
                                  fontSize: TYPE.micro,
                                  lineHeight: 14,
                                  fontWeight: 500,
                                  fontFamily: FONT_SANS,
                                  color: color(status()),
                                }}
                              >
                                {labels.status[status()]}
                              </Text>
                            </View>
                          )}
                        </If>
                      </View>
                    );
                  }}
                </List>
              </View>
            )}
          </If>
        </View>
      )}
    </If>
  );
}
