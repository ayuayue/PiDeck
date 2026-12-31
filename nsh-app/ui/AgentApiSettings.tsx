import { cleanup, Clipboard, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { AgentApiAction, AgentApiGrant, AgentApiRequest, AgentApiStatus, PideckApi } from "./api";
import { tr } from "./i18n";
import { Btn, Card, inputStyle } from "./SettingsControls";
import { Toggle } from "./SettingsToggle";
import { CONTROL, FONT_MONO, FONT_SANS, GAP, SPACE, TYPE, type Palette } from "./theme";
import { tip } from "./widgets";

const row = { flexDirection: "row", alignItems: "center", gap: GAP.related } as const;
const endpoints = [{ kind: "API", path: "/api/v1" }, { kind: "MCP", path: "/mcp" }];

function readAccessLabel(readHistory: boolean, includeToolOutput: boolean) {
  if (!readHistory) return tr("读取权限：仅摘要");
  return includeToolOutput ? tr("读取权限：摘要、会话正文和工具输出") : tr("读取权限：摘要和会话正文");
}

function writeAccessLabel(sendMessages = false) {
  return sendMessages ? tr("写入权限：创建会话并发送消息") : tr("写入权限：无");
}

const callStates = { running: "运行中", done: "已完成", failed: "已失败", cancelled: "已取消" } as const;

function usage(grant: AgentApiGrant) {
  return tr("已发送 %{count} / %{limit} 次", { count: grant.messageCount ?? 0, limit: grant.messageLimit ?? 64 });
}

function duration(ms: number) {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export function AgentApiSettings(props: { p: Palette; request: PideckApi["agentApi"] }) {
  const p = props.p;
  const status = signal<AgentApiStatus | null>(null);
  const busy = signal(false);
  const error = signal<{ message: string; grant?: boolean } | null>(null);
  const name = signal("");
  const selected = signal<string[]>([]);
  const access = signal<"summary" | "history" | "tools">("summary");
  const readHistory = () => access() !== "summary";
  const includeToolOutput = () => access() === "tools";
  const sendMessages = signal(false);
  const limit = signal("64");
  const validLimit = () => !sendMessages() || (/^[1-9]\d?$/.test(limit()) && Number(limit()) <= 64);
  const details = () => status()?.grants.find(g => g.requests !== undefined);
  const stateColor = (s: AgentApiRequest["status"]) => s === "running" ? p.brand : s === "failed" ? p.danger : s === "done" ? p.success : p.graphite;
  const token = signal("");
  const copied = signal("");
  const running = () => !!status()?.running;
  const projects = () => status()?.projects ?? [];
  const scope = (ids: string[]) => ids.map(id => projects().find(item => item.id === id)?.name ?? id).join(", ");
  const tooLong = () => Array.from(name().trim()).length > 64;
  const canGrant = () => !!name().trim() && !tooLong() && validLimit() && selected().length > 0 && selected().length <= 100;
  const hint = { color: p.graphite, fontFamily: FONT_SANS, fontSize: TYPE.caption, lineHeight: 18 };
  const label = { ...hint, color: p.inkStrong, fontSize: TYPE.control, fontWeight: 500 } as const;
  const mono = { ...hint, flex: 1, minWidth: 0, color: p.charcoal, fontFamily: FONT_MONO };
  let disposed = false;
  cleanup(() => { disposed = true; token.set(""); });

  async function run(action: AgentApiAction) {
    if (busy() || disposed || (action.op === "grant" && !canGrant())) return;
    busy.set(true);
    error.set(null);
    copied.set("");
    try {
      // 凭据只属于这次创建结果，不并入可恢复的服务状态。
      const { token: issued, ...state } = await props.request(action);
      if (disposed) return;
      status.set(state);
      if (action.op === "grant" || !state.running || action.op === "revoke") token.set(issued ?? "");
      if (action.op === "grant" || !state.running) {
        name.set("");
        selected.set([]);
        access.set("summary");
        sendMessages.set(false);
        limit.set("64");
      } else {
        selected.set(selected().filter(id => state.projects.some(item => item.id === id)));
      }
    } catch (e) {
      if (!disposed) error.set({ message: e instanceof Error ? e.message : String(e), grant: action.op === "grant" });
    } finally {
      if (!disposed) busy.set(false);
    }
  }
  async function copy(kind: string, value: string) {
    if (!value || disposed || busy()) return;
    error.set(null);
    copied.set("");
    try {
      if (await Clipboard.writeText(value) === "failed") throw new Error();
      if (!disposed) copied.set(kind);
    } catch {
      if (!disposed) error.set({ message: tr("复制失败，请重试。") });
    }
  }
  void run({ op: "status" });

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <If when={!!details()}>
        <View style={{ flex: 1, minHeight: 0, gap: GAP.group }}>
          <View style={row}>
            <Btn p={p} label="返回授权列表" disabled={busy()} onPress={() => void run({ op: "status" })} />
            <View style={{ flex: 1, minWidth: 0 }} tooltip={tip(p, details()?.name ?? "")}>
              <Text style={{ ...label, fontSize: TYPE.body, fontWeight: 600, numberOfLines: 1 }}>{details()?.name}</Text>
              <Text style={hint}>{details() ? usage(details()!) : ""}</Text>
            </View>
            <Btn p={p} label="刷新" accessibilityLabel={tr("刷新调用记录")} disabled={busy()}
              onPress={() => void run({ op: "activity", id: details()!.id })} />
          </View>
          <Text style={hint}>{tr("仅显示本次授权的发送记录。取消会关闭对应的临时会话，模型仍可能计费。")}</Text>
          <If when={!!error()}><Text style={{ ...hint, color: p.danger }}>{error()?.message}</Text></If>
          <If when={!details()?.requests?.length}><Text style={hint}>{tr("暂无调用记录。")}</Text></If>
          <Scroll style={{ flex: 1, minHeight: 0 }}>
            <Each of={details()?.requests ?? []} key={call => call.requestId}>
              {call => (
                <View style={{ ...row, borderTopWidth: 1, borderColor: p.hairline, paddingVertical: SPACE.sm }}>
                  <View style={{ flex: 1, minWidth: 0 }} tooltip={tip(p, call().requestId)}>
                    <Text style={{ ...label, numberOfLines: 1 }}>{scope([call().projectId])}</Text>
                    <Text style={{ ...hint, fontFamily: FONT_MONO, numberOfLines: 1 }}>{call().requestId}</Text>
                  </View>
                  <Text style={{ ...label, color: stateColor(call().status) }}>{tr(callStates[call().status])}</Text>
                  <Text style={{ ...hint, width: CONTROL.lg * 2, fontFamily: FONT_MONO, textAlign: "right" }}>{duration(call().elapsedMs)}</Text>
                  <View style={{ width: CONTROL.lg * 3, alignItems: "flex-end" }}>
                    <If when={call().status === "running"}>
                      <Btn p={p} tone="danger" small label="取消请求" disabled={busy()}
                        accessibilityLabel={tr("取消请求 %{id}", { id: call().requestId })}
                        onPress={() => void run({ op: "cancelRequest", id: details()!.id, requestId: call().requestId })} />
                    </If>
                  </View>
                </View>
              )}
            </Each>
          </Scroll>
        </View>
      </If>
      <If when={!details()}>
      <Scroll testID="agent-api-settings" style={{ flex: 1, minHeight: 0 }}>
      <View style={{ gap: GAP.group }}>
        <View style={row}>
          <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
            <Text style={{ ...label, fontSize: TYPE.body, fontWeight: 600 }}>{tr("本机 Agent API / MCP")}</Text>
            <Text style={hint}>{tr("仅限本机 Agent 访问所选项目。停止服务或退出 PiDeck 后，所有授权失效。")}</Text>
          </View>
          <If when={status() === null}>
            <Btn p={p} disabled={busy()} label={busy() ? "处理中…" : "重试"} onPress={() => void run({ op: "status" })} />
          </If>
          <If when={!!status() && !running()}>
            <Btn p={p} tone="primary" disabled={busy()} label="启动服务" onPress={() => void run({ op: "start" })} />
          </If>
          <If when={running()}>
            <Text style={{ ...hint, color: p.success }}>{tr("运行中")}</Text>
            <Btn p={p} tone="danger" disabled={busy()} label="停止服务" onPress={() => void run({ op: "stop" })} />
          </If>
        </View>
        <If when={!!error() && !error()?.grant}><Text style={{ ...hint, color: p.danger }}>{error()?.message}</Text></If>
        <If when={running()}>
          <Card p={p} style={{ paddingHorizontal: SPACE.lg, paddingVertical: SPACE.sm, gap: GAP.tight }}>
            {endpoints.map(({ kind, path }) => (
              <View style={row}>
                <Text style={label}>{kind}</Text>
                <Text style={mono}>{(status()?.origin ?? "") + path}</Text>
                <Btn p={p} small label={copied() === kind ? "已复制" : "复制地址"} accessibilityLabel={tr("复制 %{kind} 地址", { kind })}
                  disabled={busy()} onPress={() => void copy(kind, (status()?.origin ?? "") + path)} />
              </View>
            ))}
          </Card>
          <If when={!!token()}>
            <Card p={p} style={{ padding: SPACE.lg, gap: GAP.related }}>
              <Text style={label}>{tr("Bearer 令牌仅显示一次，请立即复制并妥善保管。")}</Text>
              <View style={row}>
                <Text style={mono}>{token()}</Text>
                <Btn p={p} label="隐藏令牌" onPress={() => { token.set(""); copied.set(""); }} />
                <Btn p={p} tone="primary" label={copied() === "token" ? "已复制" : "复制令牌"} disabled={busy()}
                  onPress={() => void copy("token", token())} />
              </View>
            </Card>
          </If>
          <If when={!token() && !projects().length}>
            <Text style={hint}>{tr("暂无可授权的本机项目。请先添加本机项目。")}</Text>
          </If>
          <If when={!token() && projects().length > 0}>
            <Card p={p} style={{ paddingHorizontal: SPACE.lg, paddingTop: SPACE.md, paddingBottom: SPACE.sm, gap: GAP.related }}>
              <View style={row}>
                <Text style={label}>{tr("Agent 名称")}</Text>
                <Input accessibilityLabel={tr("Agent 名称")} placeholder={tr("1–64 个字符")} value={name()} readonly={busy()}
                  style={{ ...inputStyle(p), flex: 1, minWidth: 0 }} onChange={({ value }) => name.set(value)} />
                <If when={sendMessages()}>
                  <Text style={{ ...label, color: validLimit() ? p.inkStrong : p.danger }}>{tr("发送上限（1–64 次）")}</Text>
                  <Input accessibilityLabel={tr("发送上限")} value={limit()} readonly={busy()}
                    style={{ ...inputStyle(p), width: CONTROL.md * 2, borderColor: validLimit() ? p.hairlineStrong : p.danger }}
                    onChange={({ value }) => limit.set(value)} />
                </If>
              </View>
              <If when={tooLong()}><Text style={{ ...hint, color: p.danger }}>{tr("Agent 名称不能超过 64 个字符。")}</Text></If>
              <Text style={hint}>{tr("选择本机项目（已选 %{count}，最多 100 个）", { count: selected().length })}</Text>
              <Scroll style={{ maxHeight: CONTROL.sm * 5 }}>
                <Each of={projects()} key={item => item.id}>
                  {item => (
                    <View style={{ ...row, height: CONTROL.sm }} tooltip={tip(p, item().name)}>
                      <Toggle p={p} label={tr("选择项目 %{name}", { name: item().name })} checked={selected().includes(item().id)}
                        disabled={busy() || (selected().length >= 100 && !selected().includes(item().id))}
                        onChange={next => selected.set(next ? [...selected(), item().id] : selected().filter(id => id !== item().id))} />
                      <Text style={{ ...label, flex: 1, minWidth: 0, numberOfLines: 1 }}>{item().name}</Text>
                    </View>
                  )}
                </Each>
              </Scroll>
              <View style={{ ...row, gap: GAP.section, flexWrap: "wrap" }}>
                <View style={row}>
                  <Toggle p={p} label="读取会话正文" checked={readHistory()} disabled={busy()}
                    onChange={next => access.set(next ? "history" : "summary")} />
                  <Text style={label}>{tr("读取会话正文")}</Text>
                </View>
                <View style={row}>
                  <Toggle p={p} label="包含工具输出" checked={includeToolOutput()} disabled={busy() || !readHistory()}
                    onChange={next => access.set(next ? "tools" : "history")} />
                  <Text style={{ ...label, color: readHistory() ? p.inkStrong : p.graphite }}>{tr("包含工具输出")}</Text>
                  <If when={!readHistory()}><Text style={hint}>{tr("需先开启正文读取")}</Text></If>
                </View>
                <View style={row}>
                  <Toggle p={p} label="创建会话并发送消息" checked={sendMessages()} disabled={busy()} onChange={next => sendMessages.set(next)} />
                  <Text style={label}>{tr("创建会话并发送消息")}</Text>
                </View>
              </View>
              <View style={row}>
                <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                  <View style={{ ...row, flexWrap: "wrap" }}>
                    <Text style={label}>{readAccessLabel(readHistory(), includeToolOutput())}</Text>
                    <Text style={label}>{writeAccessLabel(sendMessages())}</Text>
                  </View>
                  <View>
                    <If when={sendMessages()}>
                      <Text style={hint}>{tr("可新建 pi 纯文本会话，但只能在本令牌创建的会话中发送消息并获取本轮回复。")}</Text>
                      <Text style={{ ...hint, color: p.warning }}>{tr("使用桌面端配置的模型，可能产生费用。撤销授权不保证取消已发出的请求。")}</Text>
                    </If>
                    <Text style={{ ...hint, color: p.warning }}>{tr("会话正文和工具输出可能含有密钥等敏感信息。请仅授权给可信的 Agent。")}</Text>
                  </View>
                </View>
                <View style={{ maxWidth: "32%", alignItems: "flex-end", gap: GAP.tight }}>
                  <If when={!!error()?.grant}>
                    <Text style={{ ...hint, color: p.danger, textAlign: "right" }}>{error()?.message}</Text>
                  </If>
                  <Btn p={p} tone="primary" label="创建授权" disabled={busy() || !canGrant()}
                    onPress={() => void run({ op: "grant", name: name().trim(), projectIds: selected(),
                      readHistory: readHistory(), includeToolOutput: includeToolOutput(), sendMessages: sendMessages(),
                      ...(sendMessages() ? { messageLimit: Number(limit()) } : {}) })} />
                </View>
              </View>
            </Card>
          </If>
          <Each of={status()?.grants ?? []} key={item => item.id}>
            {item => (
              <View style={row}>
                <View style={{ flex: 1, minWidth: 0 }} tooltip={tip(p, `${item().name} · ${scope(item().projectIds)}`)}>
                  <Text style={{ ...label, numberOfLines: 1 }}>{item().name}</Text>
                  <Text style={{ ...hint, numberOfLines: 1 }}>{scope(item().projectIds)}</Text>
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ ...hint, color: p.slate }}>{readAccessLabel(item().readHistory, item().includeToolOutput)}</Text>
                  <Text style={{ ...hint, color: p.slate }}>{writeAccessLabel(item().sendMessages)}</Text>
                </View>
                <If when={item().sendMessages}>
                  <View style={{ alignItems: "flex-end", gap: GAP.tight }}>
                    <Text style={{ ...hint, color: item().messageCount === item().messageLimit ? p.warning : p.graphite }}>{usage(item())}</Text>
                    <Btn p={p} small label="调用记录" accessibilityLabel={tr("查看调用记录 %{name}", { name: item().name })}
                      disabled={busy()} onPress={() => void run({ op: "activity", id: item().id })} />
                  </View>
                </If>
                <Btn p={p} tone="danger" label="撤销" accessibilityLabel={tr("撤销授权 %{name}", { name: item().name })}
                  disabled={busy()} onPress={() => void run({ op: "revoke", id: item().id })} />
              </View>
            )}
          </Each>
        </If>
      </View>
      </Scroll>
      </If>
    </View>
  );
}
