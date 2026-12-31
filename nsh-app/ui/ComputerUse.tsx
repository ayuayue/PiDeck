import { computed, Scroll, signal, Text, View } from "nsh";
import { CircleAlert, Image as ImageIcon, Monitor, Square } from "nsh-icon-lucide";
import { Icon } from "./icon";
import { Btn } from "./SettingsControls";
import { FONT_SANS, GAP, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import { Spinner } from "./widgets";
import type { Workbench } from "./workbench";

export function ComputerPanel(props: { wb: Workbench; p: Palette; confirming: () => boolean; cancel: () => void }) {
  const { wb, p } = props;
  const state = wb.chat.computer;
  const busy = wb.chat.computerBusy;
  const requests = computed(() => {
    const req = state()?.enabled ? state()?.pending : null;
    return req ? [req] : [];
  });
  const row = { flexDirection: "row", alignItems: "center", gap: GAP.related } as const;
  const heading = { fontFamily: FONT_SANS, fontSize: TYPE.body, lineHeight: 20, fontWeight: 600, color: p.inkStrong } as const;
  const body = { fontFamily: FONT_SANS, fontSize: TYPE.control, lineHeight: 20, color: p.charcoal } as const;
  const panel = { padding: SPACE.md, gap: GAP.related, backgroundColor: p.paper, borderWidth: 1,
    borderColor: p.hairlineStrong, borderRadius: RADIUS.panel } as const;
  const preview = () => {
    const id = state()?.previewId;
    if (id) void wb.controlComputer({ action: "preview", id });
  };
  return (
    <If when={state()?.enabled ? !!(state()?.pending || state()?.running || state()?.previewId) : props.confirming()}>
      {() => (
        <View style={panel}>
          <If when={props.confirming() && !state()?.enabled}>
            {() => (
              <View style={{ gap: GAP.related }}>
                <Text style={heading}>在当前会话启用电脑操作？</Text>
                <Text style={body}>每次操作都需要你批准。首次批准时会下载驱动。窗口内容会发送给模型，并保存在会话中。</Text>
                <View style={{ ...row, justifyContent: "flex-end" }}>
                  <Btn p={p} label="取消" tone="ghost" disabled={!!busy()} onPress={props.cancel} />
                  <Btn p={p} label="启用电脑操作" tone="primary" disabled={!!busy()} onPress={async () => {
                    await wb.controlComputer({ action: "enable" });
                    if (state()?.enabled) props.cancel();
                  }} />
                </View>
              </View>
            )}
          </If>
          <If when={!!state()?.enabled}>
            {() => (
              <View style={{ ...row, flexWrap: "wrap" }}>
                <If when={!!state()?.running} else={<Icon icon={Monitor} size={14} style={{ color: p.graphite }} />}>
                  {() => <Spinner p={p} size={14} color={p.charcoal} />}
                </If>
                <Text style={{ ...body, flex: 1, fontWeight: 500 }}>
                  {state()?.running ? "正在操作电脑" : state()?.pending ? "电脑操作待批准" : "电脑操作已启用"}
                </Text>
                <If when={!!state()?.previewId}>
                  {() => <Btn p={p} label="查看截图" accessibilityLabel="查看最新窗口截图" small icon={ImageIcon} disabled={!!busy()} onPress={preview} />}
                </If>
                <If when={!!state()?.running}>
                  {() => <Btn p={p} label="停止并关闭" small icon={Square} tone="danger" disabled={busy() === "disable"}
                    onPress={() => void wb.controlComputer({ action: "disable" })} />}
                </If>
              </View>
            )}
          </If>
          <Each of={requests()} key={(req) => req.id}>
            {(req) => {
              // 绑定当前可见的请求，不能把上一条的点击用于刚轮询到的下一条。
              const id = req().id;
              const detailHeight = body.lineHeight * 5;
              const overflow = signal(false);
              return (
                <View style={{ gap: GAP.related }}>
                  <View style={row}>
                    <Text style={{ ...heading, flex: 1 }}>{req().title}</Text>
                    <If when={overflow()}>
                      <Text style={{ fontSize: TYPE.caption, lineHeight: 18, color: p.graphite }}>滚动查看全文</Text>
                    </If>
                  </View>
                  <Scroll testID="computer-detail" style={{ maxHeight: detailHeight }}>
                    <View onLayout={({ bounds }) => overflow.set(bounds.size.height > detailHeight)}>
                      <Text style={body}>{req().detail}</Text>
                    </View>
                  </Scroll>
                  <View style={{ ...row, flexWrap: "wrap", justifyContent: "flex-end" }}>
                    <If when={req().disturb}>
                      {() => (
                        <View style={{ ...row, flexGrow: 1 }}>
                          <Icon icon={CircleAlert} size={14} style={{ color: p.warning }} />
                          <Text style={{ fontSize: TYPE.caption, lineHeight: 18, color: p.warning }}>可能打断你的操作</Text>
                        </View>
                      )}
                    </If>
                    <Btn p={p} label="拒绝" disabled={!!busy()} onPress={() => void wb.controlComputer({ action: "deny", id })} />
                    <Btn p={p} label="仅允许一次" tone="primary" disabled={!!busy()} onPress={() => void wb.controlComputer({ action: "allow", id })} />
                  </View>
                </View>
              );
            }}
          </Each>
        </View>
      )}
    </If>
  );
}
