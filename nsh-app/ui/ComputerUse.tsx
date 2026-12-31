import { computed, Scroll, signal, Text, View } from "nsh";
import { Check, CircleAlert, Image as ImageIcon, Monitor, Square } from "nsh-icon-lucide";
import { tr } from './i18n';
import { Icon } from "./icon";
import { Btn } from "./SettingsControls";
import { CONTROL, FONT_SANS, GAP, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import { Spinner } from "./widgets";
import type { Workbench } from "./workbench";

function scrollStep(step: string) {
  const match = /^向([上下])滚动 (\d+) 逻辑点$/.exec(step);
  return match ? tr(match[1] === "下" ? "向下滚动 %{points} 逻辑点" : "向上滚动 %{points} 逻辑点", { points: match[2] }) : step;
}

function approvalDetail({ title, detail }: { title: string; detail: string }) {
  // 审批详情还包含窗口标题和待输入的原文，只翻译后端固定的披露语。
  if (detail === "结果将发送给模型并保留在对话中。") return tr(detail);
  const notice = "截图将发送给模型并保留在对话中。";
  if (title === "截取窗口并发送给模型" && detail.endsWith(`\n${notice}`)) {
    return detail.slice(0, -notice.length) + tr(notice);
  }
  return detail;
}

function computerProgress(progress: string) {
  const download = /^正在下载驱动 · (\d+) KB$/.exec(progress);
  if (download) return tr("正在下载驱动 · %{size} KB", { size: download[1] });
  const retry = /^正在重试下载驱动 · (\d+\/\d+)$/.exec(progress);
  return retry ? tr("正在重试下载驱动 · %{attempt}", { attempt: retry[1] }) : tr(progress);
}

export function ComputerPanel(props: { wb: Workbench; p: Palette; confirming: () => boolean; cancel: () => void }) {
  const { wb, p } = props;
  const state = wb.chat.computer;
  const busy = wb.chat.computerBusy;
  const caption = { fontFamily: FONT_SANS, fontSize: TYPE.caption, lineHeight: 18, color: p.graphite } as const;
  const recent = computed(() => state()?.recent ?? []);
  const granted = computed(() => state()?.grantedWindows ?? []);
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
    <If when={!!state()?.enabled || props.confirming()}>
      {() => (
        <View style={panel}>
          <If when={props.confirming() && !state()?.enabled}>
            {() => (
              <View style={{ gap: GAP.related }}>
                <Text style={heading}>{tr("在当前会话启用电脑操作？")}</Text>
                <Text style={body}>{tr("默认逐次批准。首次批准时会下载驱动。窗口内容会发送给模型，并保存在会话中。")}</Text>
                <View style={{ ...row, justifyContent: "flex-end" }}>
                  <Btn p={p} label="取消" tone="ghost" disabled={!!busy()} onPress={props.cancel} />
                  <Btn p={p} label="启用电脑操作" tone="primary" disabled={!!busy()} onPress={async () => {
                    await wb.controlComputer({ action: "enable", palette: {
                      paper: p.paper, ink: p.ink, danger: p.danger, info: p.info, running: p.statusRunning, line: p.inkSoft,
                    } });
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
                  {tr(state()?.running ? state()?.operation || "正在操作电脑" : state()?.pending ? "电脑操作待批准" : "电脑操作已启用")}
                </Text>
                <If when={!!state()?.overlay}>
                  {() => <Text style={caption}>{tr("会话 #%{id}", { id: wb.chat.runtimeId() ?? "" })}</Text>}
                </If>
                <If when={!!state()?.previewId}>
                  {() => <Btn p={p} label="查看截图" accessibilityLabel="查看最新窗口截图" small icon={ImageIcon} disabled={!!busy()} onPress={preview} />}
                </If>
                <Btn p={p} label="停止并关闭" small icon={Square} tone="danger" disabled={busy() === "disable"}
                  onPress={() => void wb.controlComputer({ action: "disable" })} />
              </View>
            )}
          </If>
          <If when={!!state()?.enabled && state()?.hotkey !== undefined}>
            {() => <Text style={{ ...caption, color: state()?.hotkey ? p.graphite : p.warning }}>
              {tr(state()?.hotkey ? "Ctrl + Alt + Shift + F10 停止所有会话的电脑操作" : "全局快捷键不可用，请使用「停止并关闭」")}
            </Text>}
          </If>
          <If when={!!state()?.enabled && state()?.overlay === false}>
            {() => <Text style={{ ...caption, color: p.warning }}>{tr("悬浮条不可用，请在这里停止电脑操作。")}</Text>}
          </If>
          <If when={!!state()?.running && !!state()?.operationTarget}>
            {() => <Text style={{ ...body, numberOfLines: 2 }}>{state()?.operationTarget}</Text>}
          </If>
          <If when={!!state()?.progress}>
            {() => <Text style={body}>{computerProgress(state()?.progress ?? "")}</Text>}
          </If>
          <If when={!!state()?.scroll}>
            {() => (
              <View style={row}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={body}>{tr("%{step} · 还可自动执行 %{count} 次", {
                    step: scrollStep(state()?.scroll?.step ?? ""), count: state()?.scroll?.remaining ?? "",
                  })}</Text>
                  <Text style={{ ...caption, numberOfLines: 1 }}>#{state()?.scroll?.window} · {state()?.scroll?.target}</Text>
                </View>
                <Btn p={p} label="撤销滚动" small disabled={!!busy()} onPress={() => void wb.controlComputer({ action: "revokeScroll" })} />
              </View>
            )}
          </If>
          <If when={!!state()?.grant}>
            {() => (
              <View style={{ gap: GAP.tight }}>
                <View style={row}>
                  <Text style={{ ...body, flex: 1, numberOfLines: 1 }}>
                    {granted().length > 1 ? tr("本轮可读取 %{count} 个窗口", { count: granted().length }) : tr("本轮可读取：%{window}", { window: state()?.grant ?? "" })}
                  </Text>
                  <Btn p={p} label="撤销读取" small disabled={!!busy()} onPress={() => void wb.controlComputer({ action: "revoke" })} />
                </View>
                <If when={granted().length > 1}>
                  {() => <Scroll style={{ maxHeight: caption.lineHeight * 2 }}>
                    <Each of={granted()} key={(w) => w.window}>
                      {(w) => <Text style={caption}>#{w().window} · {w().title}</Text>}
                    </Each>
                  </Scroll>}
                </If>
              </View>
            )}
          </If>
          <If when={!state()?.pending && recent().length > 0}>
            {() => (
              <Scroll testID="computer-recent" style={{ maxHeight: CONTROL.sm * 3 }}>
                <Each of={recent()} key={(step) => step.id}>
                  {(step) => (
                    <View style={{ gap: GAP.tight }}>
                      <View style={{ ...row, height: CONTROL.sm }}>
                        <Text style={{ ...body, flex: 1, numberOfLines: 1 }}>
                          {tr(step().title)}{step().target ? ` · ${step().target}` : ""}
                        </Text>
                        <Text style={{ ...caption, color: step().outcome === "失败" ? p.danger : p.graphite }}>{tr(step().outcome)}</Text>
                      </View>
                      <If when={!!step().hint}>{() => <Text style={body}>{tr(step().hint ?? "")}</Text>}</If>
                    </View>
                  )}
                </Each>
              </Scroll>
            )}
          </If>
          <Each of={requests()} key={(req) => req.id}>
            {(req) => {
              // 绑定当前可见的请求，不能把上一条的点击用于刚轮询到的下一条。
              const id = req().id;
              const detailHeight = body.lineHeight * 5;
              const overflow = signal(false);
              const selection = wb.chat.computerSelection;
              const extras = computed(() => {
                const saved = selection();
                return saved?.id === id ? saved.windows : [];
              });
              const options = computed(() => req().otherWindows ?? []);
              return (
                <View style={{ gap: GAP.related }}>
                  <View style={row}>
                    <Text style={{ ...heading, flex: 1 }}>{tr(req().title)}</Text>
                    <If when={!!req().level}>{() => <Text style={caption}>{tr(req().level ?? "")}</Text>}</If>
                    <If when={overflow()}>
                      <Text style={{ fontSize: TYPE.caption, lineHeight: 18, color: p.graphite }}>{tr("滚动查看全文")}</Text>
                    </If>
                  </View>
                  <Scroll testID="computer-detail" style={{ maxHeight: detailHeight }}>
                    <View onLayout={({ bounds }) => overflow.set(bounds.size.height > detailHeight)}>
                      <Text style={body}>{approvalDetail(req())}</Text>
                    </View>
                  </Scroll>
                  <If when={!!req().canAllowScroll}>
                    {() => <Text style={caption}>{tr("本轮仅限这个窗口，方向和幅度不变，含本次共 3 次。")}</Text>}
                  </If>
                  <If when={!!req().canAllowTree && options().length > 0}>
                    {() => (
                      <View style={{ gap: GAP.tight }}>
                        <Text style={caption}>{tr("本轮也可读取同一应用的其他窗口（可选）")}</Text>
                        <Scroll testID="computer-windows" style={{ maxHeight: CONTROL.sm * 3 }}>
                          <Each of={options()} key={(w) => w.window}>
                            {(w) => {
                              const n = w().window;
                              const checked = () => extras().includes(n);
                              return (
                                <View role="checkbox" focusable accessible accessibilityLabel={tr("同时读取窗口 %{number} %{title}", { number: n, title: w().title })}
                                  onPress={() => {
                                    if (busy() || state()?.pending?.id !== id) return;
                                    selection.set({ id, windows: checked() ? extras().filter(v => v !== n) : [...extras(), n] });
                                  }}
                                  hoverStyle={{ backgroundColor: p.ashHover }}
                                  style={{ ...row, minHeight: CONTROL.sm, paddingHorizontal: SPACE.sm, borderRadius: RADIUS.xs,
                                    backgroundColor: checked() ? p.accentSoft : p.canvas }}>
                                  <View style={{ width: 16, height: 16, borderRadius: RADIUS.xs, alignItems: "center", justifyContent: "center",
                                    borderWidth: 1, borderColor: checked() ? p.ink : p.hairlineBold, backgroundColor: checked() ? p.ink : p.paper }}>
                                    <If when={checked()}><Icon icon={Check} size={11} style={{ color: p.paper }} /></If>
                                  </View>
                                  <Text style={{ ...body, flex: 1, minWidth: 0 }}>#{n} · {w().title}</Text>
                                </View>
                              );
                            }}
                          </Each>
                        </Scroll>
                      </View>
                    )}
                  </If>
                  <View style={{ ...row, flexWrap: "wrap", justifyContent: "flex-end" }}>
                    <If when={req().disturb}>
                      {() => (
                        <View style={{ ...row, flexGrow: 1 }}>
                          <Icon icon={CircleAlert} size={14} style={{ color: p.warning }} />
                          <Text style={{ fontSize: TYPE.caption, lineHeight: 18, color: p.warning }}>{tr("可能打断你的操作")}</Text>
                        </View>
                      )}
                    </If>
                    <Btn p={p} label="拒绝" disabled={!!busy()} onPress={() => void wb.controlComputer({ action: "deny", id })} />
                    <If when={!!req().canAllowScroll}>
                      {() => <Btn p={p} label="允许滚动 3 次" disabled={!!busy()}
                        onPress={() => void wb.controlComputer({ action: "allowScroll", id })} />}
                    </If>
                    <If when={!!req().canAllowTree}>
                      {() => <Btn p={p} rawLabel label={extras().length ? tr("本轮可读 %{count} 个窗口", { count: extras().length + 1 }) : tr("本轮可读此窗口")}
                        disabled={!!busy()} onPress={() => void wb.controlComputer({ action: "allowTree", id, extraWindows: extras() })} />}
                    </If>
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
