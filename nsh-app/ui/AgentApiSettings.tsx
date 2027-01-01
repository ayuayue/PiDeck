import { cleanup, Clipboard, Scroll, signal, Text, View } from "nsh";
import { Input, Tab, Tabs } from "nsh/base";
import type { AgentApiAction, AgentApiDelegation, AgentApiGrant, AgentApiStatus, PideckApi } from "./api";
import { tr } from "./i18n";
import { Btn, Card, inputStyle } from "./SettingsControls";
import { Toggle } from "./SettingsToggle";
import { CONTROL, FONT_MONO, FONT_SANS, GAP, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import { tip } from "./widgets";

const row = { flexDirection: "row", alignItems: "center", gap: GAP.related } as const;
const endpoints = [{ kind: "API", path: "/api/v1" }, { kind: "MCP", path: "/mcp" }];

// Templates take the listener address only. Never interpolate a grant, a name or a credential.
function clientExample(origin: string, mcp: boolean) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(origin)) return "";
  if (mcp) {
    const headers = { Authorization: "Bearer ${PIDECK_TOKEN}" };
    return JSON.stringify({ mcpServers: { pideck: { url: origin + "/mcp", headers } } }, null, 2);
  }
  return `const token = process.env.PIDECK_TOKEN;
if (!token) throw new Error("Set PIDECK_TOKEN");
const url = "${origin}/api/v1/projects?limit=100";
const res = await fetch(url, {
  headers: { Authorization: "Bearer " + token },
  redirect: "error", signal: AbortSignal.timeout(10000)
});
if (!res.ok) throw new Error("PiDeck HTTP " + res.status);
console.log((await res.json()).total);`;
}

function readAccessLabel(readHistory: boolean, includeToolOutput: boolean) {
  if (!readHistory) return tr("读取权限：仅摘要");
  return includeToolOutput ? tr("读取权限：摘要、会话正文和工具输出") : tr("读取权限：摘要和会话正文");
}

function writeAccessLabel(sendMessages: boolean, delegateTasks: boolean) {
  if (delegateTasks) return sendMessages ? tr("写入权限：创建会话并发送消息、逐条审批委派") : tr("写入权限：仅限逐条审批的委派");
  return sendMessages ? tr("写入权限：创建会话并发送消息") : tr("写入权限：无");
}

const callStates = { pending: "待审批", rejected: "已拒绝", running: "运行中", done: "已完成", failed: "已失败", cancelled: "已取消" } as const;
const delegationWarning = "批准后，任务说明将保存到新的 pi 会话。工具可写入文件、执行命令，模型调用可能产生费用。最终回复会回传给发起委派的 Agent，可能包含敏感信息。";

function pending(grant: AgentApiGrant) {
  return tr("待审批 %{count} 项", { count: grant.pendingCount ?? 0 });
}

function usage(grant: AgentApiGrant) {
  return tr("已发送 %{count} / %{limit} 次", { count: grant.messageCount ?? 0, limit: grant.messageLimit ?? 64 });
}

function duration(ms: number) {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export function AgentApiSettings(props: { p: Palette; request: PideckApi["agentApi"]; initialGrantId?: string }) {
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
  const delegateTasks = signal(false);
  const limit = signal("64");
  const validLimit = () => !sendMessages() || (/^[1-9]\d?$/.test(limit()) && Number(limit()) <= 64);
  const details = () => status()?.grants.find(g => g.requests !== undefined || g.delegations !== undefined);
  const nextGrant = () => {
    const grants = status()?.grants ?? [];
    const current = grants.findIndex(g => g.id === details()?.id);
    return [...grants.slice(current + 1), ...grants.slice(0, current)].find(g => g.pendingCount);
  };
  // 仅打开或手动刷新时把待审项置顶，避免审批后下一项按钮立刻移到原处。
  let pinned = new Set<string>();
  const tasks = () => [...(details()?.delegations ?? [])].sort((a, b) => Number(pinned.has(b.requestId)) - Number(pinned.has(a.requestId)));
  const stateColor = (s: AgentApiDelegation["status"]) => s === "pending" ? p.warning : s === "running" ? p.brand : s === "failed" ? p.danger : s === "done" ? p.success : p.graphite;
  const token = signal("");
  const setupId = signal("");
  const setup = () => status()?.grants.find(g => g.id === setupId());
  const mcp = signal(true);
  const example = () => clientExample(status()?.origin ?? "", mcp());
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
      if (action.op === "activity") {
        const rows = state.grants.find(g => g.id === action.id)?.delegations ?? [];
        pinned = new Set(rows.filter(t => t.status === "pending").map(t => t.requestId));
      }
      if (setupId() && !state.grants.some(g => g.id === setupId())) {
        setupId.set("");
        token.set("");
        error.set({ message: tr("授权已失效") });
      }
      status.set(state);
      if (action.op === "grant" || !state.running || action.op === "revoke") token.set(issued ?? "");
      if (action.op === "grant" || !state.running) {
        name.set("");
        selected.set([]);
        access.set("summary");
        sendMessages.set(false);
        delegateTasks.set(false);
        limit.set("64");
      } else {
        selected.set(selected().filter(id => state.projects.some(item => item.id === id)));
      }
    } catch (e) {
      if (disposed) return;
      error.set({ message: e instanceof Error ? e.message : String(e), grant: action.op === "grant" });
      // 入口快照可能已失效。只重新读取授权，不重放任何审批操作。
      if (action.op === "activity" || "requestId" in action) {
        status.set(null);
        try {
          const current = await props.request({ op: "status" });
          if (!disposed) status.set(current);
        } catch { /* 保留原错误和重试入口。 */ }
      }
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
  void run(props.initialGrantId ? { op: "activity", id: props.initialGrantId } : { op: "status" });

  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <If when={!!details()}>
        <View style={{ flex: 1, minHeight: 0, gap: GAP.group }}>
          <View style={row}>
            <Btn p={p} label="返回授权列表" disabled={busy()} onPress={() => void run({ op: "status" })} />
            <View style={{ flex: 1, minWidth: 0 }} tooltip={tip(p, details()?.name ?? "")}>
              <Text style={{ ...label, fontSize: TYPE.body, fontWeight: 600 }}>{tr("来源：%{name}", { name: details()?.name ?? "" })}</Text>
              <View style={{ ...row, flexWrap: "wrap" }}>
                <If when={details()?.delegateTasks}><Text style={hint}>{pending(details()!)}</Text></If>
                <If when={details()?.sendMessages}><Text style={hint}>{usage(details()!)}</Text></If>
              </View>
            </View>
            <If when={!!nextGrant()}>
              <Btn p={p} label="下一待审授权" disabled={busy()} onPress={() => void run({ op: "activity", id: nextGrant()!.id })} />
            </If>
            <Btn p={p} label="刷新" accessibilityLabel={tr("刷新调用记录")} disabled={busy()}
              onPress={() => void run({ op: "activity", id: details()!.id })} />
          </View>
          <If when={!!error()}><Text style={{ ...hint, color: p.danger }}>{error()?.message}</Text></If>
          <Each of={details() ? [details()!.id] : []} key={id => id}>
          {() => (
          <Scroll testID="agent-api-activity" style={{ flex: 1, minHeight: 0 }}>
            <View style={{ paddingRight: SPACE.sm }}>
            <If when={details()?.delegateTasks}>
              <Text style={label}>{tr("项目委派")}</Text>
              <If when={!details()?.delegations?.length}><Text style={hint}>{tr("暂无委派任务。")}</Text></If>
              <Each of={tasks()} key={task => task.requestId}>
                {task => (
                  <View style={{ gap: GAP.related, paddingVertical: SPACE.md, borderTopWidth: 1, borderColor: p.hairline }}>
                    <View style={row}>
                      <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                        <Text style={label}>{task().projectName}</Text>
                        <Text style={{ ...hint, color: p.charcoal, fontFamily: FONT_MONO }}>{task().projectPath}</Text>
                        <Text style={hint}>{tr("请求 ID：%{id}", { id: task().requestId })}</Text>
                      </View>
                      <Text style={{ ...label, color: stateColor(task().status) }}>{tr(callStates[task().status])}</Text>
                      <If when={task().status === "running"}>
                        <Btn p={p} tone="danger" label="取消委派" disabled={busy()}
                          accessibilityLabel={tr("取消委派 %{id}", { id: task().requestId })}
                          onPress={() => void run({ op: "cancelDelegation", id: details()!.id, requestId: task().requestId })} />
                      </If>
                    </View>
                    <If when={task().status === "pending"}>
                      <View style={{ gap: GAP.tight, padding: SPACE.md, backgroundColor: p.codeSurface, borderWidth: 1, borderColor: p.hairlineStrong, borderRadius: RADIUS.control }}>
                        <Text style={label}>{tr("任务说明（Agent 原文，未经审核）")}</Text>
                        <Text style={{ fontFamily: FONT_MONO, fontSize: TYPE.body, lineHeight: TYPE.chatLine, color: p.codeInk, numberOfLines: 0 }}>{task().message}</Text>
                      </View>
                      <Text style={{ ...hint, color: p.warning }}>{tr(delegationWarning)}</Text>
                      <View style={{ ...row, justifyContent: "flex-end" }}>
                        <Text style={mono}>{tr("运行目录：%{path}", { path: task().projectPath })}</Text>
                        <Btn p={p} label="拒绝" disabled={busy()} accessibilityLabel={tr("拒绝委派 %{id}", { id: task().requestId })}
                          onPress={() => void run({ op: "rejectDelegation", id: details()!.id, requestId: task().requestId })} />
                        <Btn p={p} label="批准并运行" tone="primary" disabled={busy() || !task().message?.trim() || !task().projectPath}
                          accessibilityLabel={tr("批准委派 %{id}", { id: task().requestId })}
                          onPress={() => void run({ op: "approveDelegation", id: details()!.id, requestId: task().requestId })} />
                      </View>
                    </If>
                  </View>
                )}
              </Each>
            </If>
            <If when={details()?.sendMessages}>
              <Text style={label}>{tr("发送记录")}</Text>
              <Text style={hint}>{tr("仅显示本次授权的发送记录。取消会关闭对应的临时会话，模型仍可能计费。")}</Text>
              <If when={!details()?.requests?.length}><Text style={hint}>{tr("暂无调用记录。")}</Text></If>
            </If>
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
            </View>
          </Scroll>
          )}
          </Each>
        </View>
      </If>
      <If when={!!setup()}>
        <View style={{ flex: 1, minHeight: 0, gap: GAP.group }}>
          <View style={row}>
            <Btn p={p} label="返回授权列表" disabled={busy()} onPress={() => { setupId.set(""); copied.set(""); error.set(null); }} />
            <View style={{ flex: 1, minWidth: 0 }} tooltip={tip(p, setup()?.name ?? "")}>
              <Text style={{ ...label, fontSize: TYPE.body, fontWeight: 600, numberOfLines: 1 }}>{setup()?.name}</Text>
              <Text style={{ ...hint, numberOfLines: 1 }}>{scope(setup()?.projectIds ?? [])}</Text>
            </View>
            <Btn p={p} label={busy() ? "处理中…" : "刷新诊断"} disabled={busy()} onPress={() => void run({ op: "status" })} />
          </View>
          <Scroll testID="agent-api-setup" style={{ flex: 1, minHeight: 0 }}>
            <View style={{ gap: GAP.group, paddingRight: SPACE.sm }}>
              <If when={!!error()}><Text style={{ ...hint, color: p.danger }}>{error()?.message}</Text></If>
              <View style={{ gap: GAP.tight }}>
                <View style={{ ...row, flexWrap: "wrap", columnGap: GAP.block }}>
                  <Text style={label}>{tr("连接诊断")}</Text>
                  <Text style={{ ...hint, color: setup()?.mcpToolsSeen ? p.success : p.graphite }}>{tr(setup()?.mcpToolsSeen ? "MCP 工具列表：已响应" : "MCP 工具列表：暂无成功请求")}</Text>
                  <Text style={{ ...hint, color: setup()?.restProjectsSeen ? p.success : p.graphite }}>{tr(setup()?.restProjectsSeen ? "REST 项目列表：已响应" : "REST 项目列表：暂无成功请求")}</Text>
                </View>
                <Text style={hint}>{tr("仅记录此授权下成功处理过的查询，不表示客户端当前在线。两种方式任选其一。")}</Text>
              </View>
              <View style={{ gap: GAP.related }}>
                <View style={row}>
                  <Tabs accessibilityLabel={tr("接入方式")} style={{ ...row, gap: 0, padding: SPACE.xs, borderRadius: RADIUS.control, backgroundColor: p.ash }}
                    indicatorStyle={{ top: SPACE.xs, bottom: SPACE.xs, backgroundColor: p.paper, boxShadow: p.shadowSegment, borderRadius: RADIUS.xs }}>
                    {[{ title: "pi MCP", isMcp: true }, { title: "REST · Node.js", isMcp: false }].map(method => (
                      <Tab selected={mcp() === method.isMcp} accessibilityLabel={method.title}
                        onPress={() => { mcp.set(method.isMcp); copied.set(""); }}
                        style={{ height: CONTROL.sm, paddingHorizontal: SPACE.md, justifyContent: "center" }}>
                        <Text style={{ ...label, color: mcp() === method.isMcp ? p.inkStrong : p.graphite }}>{method.title}</Text>
                      </Tab>
                    ))}
                  </Tabs>
                  <View style={{ flex: 1 }} />
                  <Btn p={p} small disabled={busy() || !example()} label={copied() === "example" ? "已复制" : mcp() ? "复制配置" : "复制示例"}
                    accessibilityLabel={tr(mcp() ? "复制配置" : "复制示例")} onPress={() => void copy("example", example())} />
                </View>
                <Text style={hint}>{tr("请先将此授权的令牌保存为客户端环境变量 PIDECK_TOKEN，不含 Bearer 前缀。复制内容不含令牌。")}</Text>
                <Text style={hint}>{tr(mcp() ? "将 pideck 条目合并到 ~/.pi/agent/mcp.json 的 mcpServers 下，保留其他配置。重启 pi 并列出工具。" : "保存为 check.mjs，用 Node.js 20+ 运行 node check.mjs。只查询并打印可见项目总数。")}</Text>
                <View style={{ padding: SPACE.md, backgroundColor: p.codeSurface, borderRadius: RADIUS.control }}>
                  <Text style={{ ...hint, fontFamily: FONT_MONO, color: p.codeInk, numberOfLines: 0 }}>{example()}</Text>
                </View>
                <Text style={hint}>{tr("没有响应？核对客户端环境变量和端口。重启服务后，请重新授权并更新地址。")}</Text>
              </View>
            </View>
          </Scroll>
        </View>
      </If>
      <If when={!details() && !setup()}>
      <Scroll testID="agent-api-settings" style={{ flex: 1, minHeight: 0 }}>
      <View style={{ gap: GAP.group, paddingRight: SPACE.sm }}>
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
            <If when={status()?.grants.some(g => g.delegateTasks)}>
              <Btn p={p} label="刷新" accessibilityLabel={tr("刷新授权列表")} disabled={busy()} onPress={() => void run({ op: "status" })} />
            </If>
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
              <View style={{ ...row, columnGap: GAP.group, flexWrap: "wrap" }}>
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
                <View style={row}>
                  <Toggle p={p} label="委派任务" checked={delegateTasks()} disabled={busy()} onChange={next => delegateTasks.set(next)} />
                  <Text style={label}>{tr("委派任务")}</Text>
                </View>
              </View>
              <View style={row}>
                <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                  <View style={{ ...row, flexWrap: "wrap" }}>
                    <Text style={label}>{readAccessLabel(readHistory(), includeToolOutput())}</Text>
                    <Text style={label}>{writeAccessLabel(sendMessages(), delegateTasks())}</Text>
                  </View>
                  <View>
                    <If when={sendMessages()}>
                      <Text style={hint}>{tr("可新建 pi 纯文本会话，但只能在本令牌创建的会话中发送消息并获取本轮回复。")}</Text>
                      <Text style={{ ...hint, color: p.warning }}>{tr("使用桌面端配置的模型，可能产生费用。撤销授权不保证取消已发出的请求。")}</Text>
                    </If>
                    <If when={delegateTasks()}>
                      <Text style={hint}>{tr("请在调用记录中逐条审批。未经桌面批准，委派任务不会运行。")}</Text>
                      <Text style={{ ...hint, color: p.warning }}>{tr(delegationWarning)}</Text>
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
                      readHistory: readHistory(), includeToolOutput: includeToolOutput(), sendMessages: sendMessages(), delegateTasks: delegateTasks(),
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
                  <Text style={{ ...hint, color: p.slate }}>{writeAccessLabel(item().sendMessages, item().delegateTasks)}</Text>
                </View>
                <If when={item().sendMessages || item().delegateTasks}>
                  <View style={{ alignItems: "flex-end", gap: GAP.tight }}>
                    <If when={item().delegateTasks}>
                      <Text style={{ ...hint, color: item().pendingCount ? p.warning : p.graphite }}>{pending(item())}</Text>
                    </If>
                    <If when={item().sendMessages}>
                      <Text style={{ ...hint, color: item().messageCount === item().messageLimit ? p.warning : p.graphite }}>{usage(item())}</Text>
                    </If>
                    <Btn p={p} small label="调用记录" accessibilityLabel={tr("查看调用记录 %{name}", { name: item().name })}
                      disabled={busy()} onPress={() => void run({ op: "activity", id: item().id })} />
                  </View>
                </If>
                <Btn p={p} label="接入" accessibilityLabel={tr("接入 %{name}", { name: item().name })} disabled={busy()}
                  onPress={() => { copied.set(""); error.set(null); mcp.set(true); setupId.set(item().id); }} />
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
