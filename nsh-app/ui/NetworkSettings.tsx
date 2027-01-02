import { tr } from "./i18n";
import { computed, Scroll, signal, Text, View } from "nsh";
import { Input, Popover, Tab, Tabs } from "nsh/base";
import { Check, ChevronDown, ChevronRight, Plus } from "nsh-icon-lucide";
import { Icon } from "./icon";
import { findProviderPreset } from "./modelPresets";
import { networkDiagnostic, networkRoute, type NetworkConfig, type NetworkProfile, type NetworkReport, type NetworkState } from "./network";
import { Btn, Card, inputStyle, multilineInputStyle } from "./SettingsControls";
import { Toggle } from "./SettingsToggle";
import { CONTROL, FONT_SANS, GAP, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import { tip } from "./widgets";
import type { Workbench } from "./workbench";
import { publicReleaseOrigin, PUBLIC_RELEASE_SOURCES, UPDATE_SOURCE_NAMES } from "./updateSources";

const row = { flexDirection: "row", alignItems: "center", gap: GAP.related } as const;
const fill = { flex: 1, minWidth: 0 } as const;
const modes = [{ id: "auto", name: "自动" }, { id: "direct", name: "直连" }, { id: "manual", name: "手动" }] as const;
const profileFields = [
  { key: "name", label: "代理配置名称", placeholder: "配置名称" },
  { key: "url", label: "代理地址", placeholder: "http://127.0.0.1:7890" },
] as const;
const optionalFields = [
  { key: "usernameEnv", label: "用户名环境变量", placeholder: "PIDECK_PROXY_USER" },
  { key: "passwordEnv", label: "密码环境变量", placeholder: "PIDECK_PROXY_PASS" },
  { key: "wslHost", label: "WSL 主机", placeholder: "可选，仅主机，不带端口" },
] as const;
const scopes = [
  { id: "pi", name: "pi Agent" }, { id: "acp", name: "ACP 工具" }, { id: "models", name: "模型请求" },
  { id: "packages", name: "包管理" }, { id: "git", name: "Git" }, { id: "app", name: "PiDeck" },
];
const presets = [
  { id: "npm", name: "npm", url: "https://registry.npmjs.org/", scope: "packages" },
  ...PUBLIC_RELEASE_SOURCES.map(id => ({ id, name: UPDATE_SOURCE_NAMES[id], url: publicReleaseOrigin(id) + "/", scope: "git" })),
  { id: "custom", name: "自定义 URL", url: "", scope: "app" },
];
type Option = { id: string; name: string };

function Picker(props: {
  p: Palette; label: string; items: Option[]; value: string; disabled: boolean;
  onChange: (id: string) => void; onOpen?: () => void;
}) {
  const { p } = props;
  const open = signal(false);
  const text = { ...fill, fontFamily: FONT_SANS, fontSize: TYPE.caption, numberOfLines: 1, color: p.charcoal } as const;
  const choice = () => props.items.find(item => item.id === props.value)?.name ?? props.value;
  return (
    <Popover open={open()} placement="bottom" align="end" offset={SPACE.xs} margin={SPACE.md} closeOnEscape closeOnPressOutside
      onOpenChange={({ open: next }) => {
        if (next && props.disabled) return;
        if (next) props.onOpen?.();
        open.set(next);
      }}
      popupStyle={{ width: CONTROL.md * 8, padding: SPACE.xs, backgroundColor: p.paper, borderWidth: 1,
        borderColor: p.hairlineStrong, borderRadius: RADIUS.control, boxShadow: p.shadowPopover }}
      trigger={
        <View role="button" accessible focusable accessibilityLabel={props.label} tooltip={tip(p, `${props.label} · ${choice()}`)}
          style={{ ...row, width: CONTROL.md * 5, height: CONTROL.md, paddingHorizontal: SPACE.sm, borderWidth: 1,
            borderColor: open() ? p.accentBorder : p.hairlineStrong, backgroundColor: p.canvas, borderRadius: RADIUS.control,
            opacity: props.disabled ? 0.45 : 1 }} hoverStyle={{ borderColor: p.hairlineBold }} focusVisibleStyle={{ borderColor: p.ink }}>
          <Text style={text}>{choice()}</Text>
          <Icon icon={ChevronDown} size={TYPE.caption} style={{ color: p.graphite }} />
        </View>
      }>
      <If when={open()}>
        {() => (
          <Scroll style={{ maxHeight: CONTROL.md * 7 }}>
            <Each of={props.items} key={item => item.id}>
              {item => (
                <View role="button" accessible focusable accessibilityLabel={`${props.label} ${item().name}`} tooltip={tip(p, item().name)}
                  onPress={() => { const id = item().id; open.set(false); if (!props.disabled) props.onChange(id); }}
                  style={{ ...row, height: CONTROL.md, paddingHorizontal: SPACE.sm, borderRadius: RADIUS.xs }}
                  hoverStyle={{ backgroundColor: p.ashHover }} focusVisibleStyle={{ backgroundColor: p.ashActive }} activeStyle={{ backgroundColor: p.ashActive }}>
                  <Text style={text}>{item().name}</Text>
                  <If when={props.value === item().id}><Icon icon={Check} size={TYPE.body} style={{ color: p.ink }} /></If>
                </View>
              )}
            </Each>
          </Scroll>
        )}
      </If>
    </Popover>
  );
}

// 只保留 HTTP(S) 源，供应商路径、查询参数和认证信息不进入测试菜单或请求。
function providerOrigin(baseUrl: string) {
  const match = /^(https?):\/\/([^/?#\\\s]+)(?=[/?#]|$)/i.exec(baseUrl.trim());
  if (!match) return "";
  const host = match[2].slice(match[2].lastIndexOf("@") + 1);
  return /^(?:[\w.-]+|\[[\da-f:]+\])(?::\d+)?$/i.test(host) ? `${match[1]}://${host}` : "";
}

function configError(config: NetworkConfig) {
  for (const profile of config.profiles) {
    const { name, url, usernameEnv, passwordEnv, wslHost } = profile;
    if (!name.trim()) return tr("请填写代理配置名称");
    const address = /^(?:https?|socks5):\/\/(?:[\w.-]+|\[[\da-f:]+\]):(\d{1,5})\/?$/i.exec(url);
    if (!address || +address[1] < 1 || +address[1] > 65535) return tr("%{name}：请填写协议、主机和端口，地址中不能包含凭据", { name });
    const ref = /^PIDECK_PROXY_[A-Za-z0-9_]+$/;
    if ((usernameEnv || passwordEnv) && (!ref.test(usernameEnv) || !ref.test(passwordEnv))) {
      return tr("%{name}：请成对填写以 PIDECK_PROXY_ 开头的环境变量名", { name });
    }
    if (wslHost && !/^(?:[\w.-]+|\[[\da-f:]+\])$/i.test(wslHost)) return tr("%{name}：WSL 仅填写主机，不带协议和端口", { name });
  }
  if ((config.mode === "manual" || Object.values(config.rules).includes("manual")) && !config.profiles.some(item => item.id === config.active)) {
    return tr("请先新增或选择代理配置");
  }
  return "";
}

function routeOptions(profiles: Option[]) {
  return [
    { id: "", name: tr("继承") }, { id: "direct", name: tr("直连") },
    ...(profiles.length ? [{ id: "manual", name: tr("当前代理") }] : []), ...profiles,
  ];
}

function withRule(config: NetworkConfig, key: string, value: string) {
  const rules = { ...config.rules };
  if (value) rules[key] = value;
  else delete rules[key];
  return { ...config, rules };
}

export function ProviderNetwork(props: { wb: Workbench; p: Palette; provider: string }) {
  const { p, wb } = props;
  const api = wb.api.network;
  const config = signal<NetworkConfig | null>(null);
  const saving = signal(false);
  const error = signal("");
  const scope = () => `provider:${props.provider}`;
  async function sync(choice?: string) {
    if (saving()) return;
    const key = scope();
    saving.set(true);
    error.set("");
    try {
      const current = await api.get();
      const next = choice === undefined ? current : await api.save(withRule(current.config, key, choice));
      config.set(next.config);
      if (choice !== undefined) wb.showToast(next.stale ? tr("网络策略已保存，受影响的 Agent 需重启") : tr("网络策略已保存"), "success");
    } catch (e) {
      error.set(e instanceof Error ? e.message : String(e));
    } finally { saving.set(false); }
  }
  void sync();
  return (
    <View style={row}>
      <Text style={{ fontFamily: FONT_SANS, fontSize: TYPE.control, fontWeight: 500, color: p.inkStrong }}>{tr("网络策略")}</Text>
      <Text style={{ ...fill, fontFamily: FONT_SANS, fontSize: TYPE.caption, lineHeight: 18, color: error() ? p.danger : p.graphite }}>
        {tr(error()) || tr("选择后单独保存，代理配置在「网络」中管理")}
      </Text>
      <If when={!!config()} else={<Btn p={p} small label={saving() ? tr("读取中…") : tr("重新读取")} disabled={saving()} onPress={() => void sync()} />}>
        <Picker p={p} label={tr("供应商网络策略")} value={config()?.rules[scope()] ?? ""}
          items={routeOptions(config()?.profiles ?? [])} disabled={saving()} onChange={value => void sync(value)} />
      </If>
    </View>
  );
}

export function NetworkSettings(props: { wb: Workbench; p: Palette }) {
  const { wb, p } = props;
  const api = wb.api.network;
  const state = signal<NetworkState | null>(null);
  const draft = signal<NetworkConfig>({ mode: "auto", active: "", profiles: [], bypass: "", local: true, rules: {} });
  const pending = signal<"load" | "save" | "test" | "">("");
  const busy = () => !!pending();
  const error = signal("");
  const message = signal("");
  const removing = signal(false);
  const expanded = signal(false);
  const profile = computed(() => draft().profiles.find(item => item.id === draft().active));
  const profiles = computed(() => draft().profiles.map(({ id, name }, i) => ({ id, name: name.trim() || tr("配置 %{index}", { index: i + 1 }) })));
  const routes = computed(() => routeOptions(profiles()));
  const providers = signal<{ id: string; url: string }[]>([]);
  const providerError = signal(false);
  let providersLoaded = false;
  async function loadProviders() {
    if (providersLoaded || !wb.api.modelConfigGet) return;
    providersLoaded = true;
    providerError.set(false);
    try {
      const result = await wb.api.modelConfigGet();
      providers.set(result.providers.map(({ id, baseUrl }) => ({ id: `provider:${id}`, url: providerOrigin(baseUrl || findProviderPreset(id)?.baseUrl || "") })));
    } catch {
      providersLoaded = false;
      providerError.set(true);
    }
  }
  const allScopes = computed(() => {
    const items = [
      ...scopes.map(item => ({ ...item, name: tr(item.name) })),
      ...providers().map(({ id }) => ({ id, name: tr("供应商 · %{name}", { name: id.slice(9) }) })),
      ...(wb.settings()?.acp.tools ?? []).map(tool => ({ id: `acp:${tool.id}`, name: `ACP · ${tool.name}` })),
    ];
    for (const id of Object.keys(draft().rules)) {
      if (!items.some(item => item.id === id)) items.push({ id, name: id });
    }
    return items;
  });
  const targets = computed(() => [
    ...presets.map(item => ({ ...item, name: tr(item.name) })),
    ...providers().filter(item => item.url).map(({ id, url }) => ({ id, name: id.slice(9), url, scope: id })),
  ]);
  const target = signal("npm");
  const scope = signal("packages");
  const custom = signal("");
  const url = () => target() === "custom" ? custom().trim() : targets().find(item => item.id === target())?.url ?? "";
  const compare = signal(false);
  const reports = signal<NetworkReport[]>([]);
  function resetResults() {
    reports.set([]);
    error.set("");
  }
  function change(patch: Partial<NetworkConfig>) {
    if (busy()) return;
    draft.set({ ...draft(), ...patch });
    removing.set(false);
    message.set("有未保存的更改");
    resetResults();
  }
  function edit(patch: Partial<NetworkProfile>) {
    change({ profiles: draft().profiles.map(item => item.id === draft().active ? { ...item, ...patch } : item) });
  }
  function add() {
    const id = `p-${Date.now().toString(36)}-${draft().profiles.length}`;
    const item = { id, name: "", url: "", usernameEnv: "", passwordEnv: "", wslHost: "" };
    change({ profiles: [...draft().profiles, item], active: id });
  }
  function remove() {
    const { active, rules, mode } = draft();
    const remaining = draft().profiles.filter(item => item.id !== active);
    const next = { ...rules };
    for (const key of Object.keys(next)) {
      if (next[key] === active || (!remaining.length && next[key] === "manual")) delete next[key];
    }
    change({ profiles: remaining, active: remaining[0]?.id ?? "", rules: next, mode: !remaining.length && mode === "manual" ? "auto" : mode });
    message.set("已移除配置并清理关联规则，保存后生效");
  }
  function setRule(key: string, value: string) {
    change(withRule(draft(), key, value));
  }
  // 编辑时允许分行，保存和连接测试都使用原来的逗号列表。
  function requestConfig(): NetworkConfig {
    const config = draft();
    const bypass = config.bypass.split(/[,\r\n]+/).map(rule => rule.trim()).filter(Boolean).join(",");
    return { ...config, bypass };
  }
  async function sync(action: "load" | "save") {
    if (busy() || removing()) return;
    const config = requestConfig();
    error.set(action === "save" ? configError(config) : "");
    if (error()) return;
    pending.set(action);
    try {
      const result = action === "save" ? await api.save(config) : await api.get();
      draft.set(result.config);
      state.set(result);
      message.set(action === "save" ? "网络设置已保存" : "");
      reports.set([]);
    } catch (e) {
      error.set(e instanceof Error ? e.message : String(e));
    } finally { pending.set(""); }
  }
  async function test() {
    if (busy() || removing()) return;
    const config = requestConfig();
    const endpoint = url();
    resetResults();
    error.set(configError(config));
    if (error()) return;
    if (!/^https?:\/\/[^/?#@\\\s]+(?:[/?#][^\\\s]*)?$/i.test(endpoint)) {
      error.set(tr("请输入不含认证信息的 HTTP 或 HTTPS 测试地址"));
      return;
    }
    pending.set("test");
    try {
      const results = await Promise.all((compare() ? [false, true] : [false]).map(async direct => {
        try { return await api.test(config, endpoint, scope(), direct); }
        catch (e) { return { ok: false, route: "", ms: 0, message: e instanceof Error ? e.message : String(e), steps: [] }; }
      }));
      reports.set(results);
    } finally { pending.set(""); }
  }

  const hint = { fontFamily: FONT_SANS, fontSize: TYPE.caption, lineHeight: 18, color: p.graphite } as const;
  const label = { ...hint, fontSize: TYPE.control, fontWeight: 500, color: p.charcoal } as const;
  const inset = { paddingHorizontal: SPACE.lg, paddingVertical: SPACE.md } as const;
  const line = { borderTopWidth: 1, borderTopColor: p.hairline } as const;
  const input = { ...inputStyle(p), ...fill };
  const editor = () => draft().mode === "manual";
  void sync("load");
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <If when={!state()}>
        <View style={{ ...row, padding: SPACE.xl }}>
          <Text style={{ ...hint, ...fill, color: error() ? p.danger : p.graphite }}>{tr(error()) || tr("正在读取网络设置…")}</Text>
          <If when={!!error()}><Btn p={p} label={tr("重新读取")} onPress={() => void sync("load")} /></If>
        </View>
      </If>
      <If when={!!state()}>
        <Scroll testID="network-settings" style={{ flex: 1, minHeight: 0 }}>
          <View style={{ padding: SPACE.xl, gap: GAP.block }}>
            <Card p={p}>
              <View style={{ ...row, ...inset }}>
                <View style={{ ...fill, gap: GAP.tight }}>
                  <Text style={label}>{tr("代理模式")}</Text>
                  <Text style={{ ...hint, numberOfLines: 1 }}>{draft().mode === "auto" ? networkDiagnostic(state()?.source ?? "") : !editor() ? tr("默认不使用代理") : profile() ? tr("使用下方选中的代理配置") : tr("新增配置后即可使用手动代理")}</Text>
                </View>
                <Tabs accessibilityLabel={tr("代理模式")} style={{ ...row, gap: 0, padding: SPACE.xs, borderRadius: RADIUS.control, backgroundColor: p.ash }}
                  indicatorStyle={{ top: SPACE.xs, bottom: SPACE.xs, backgroundColor: p.paper, boxShadow: p.shadowSegment, borderRadius: RADIUS.xs }}>
                  {modes.map(mode => (
                    <Tab selected={draft().mode === mode.id} accessibilityLabel={tr("代理模式") + " " + tr(mode.name)}
                      onPress={() => { if (draft().mode !== mode.id) change({ mode: mode.id }); }}
                      style={{ height: CONTROL.sm, paddingHorizontal: SPACE.lg, justifyContent: "center", opacity: busy() ? 0.5 : 1 }}>
                      <Text style={{ ...label, color: draft().mode === mode.id ? p.inkStrong : p.graphite }}>{tr(mode.name)}</Text>
                    </Tab>
                  ))}
                </Tabs>
              </View>
              <If when={editor()}>
                <View style={{ ...line, ...inset, gap: GAP.related }}>
                  <View style={row}>
                    <Text style={label}>{tr("当前代理")}</Text>
                    <If when={!!profiles().length}>
                      <Picker p={p} label={tr("切换代理配置")} value={draft().active} items={profiles()} disabled={busy()} onChange={active => change({ active })} />
                    </If>
                    <View style={fill} />
                    <If when={!!profile() && !removing()}>
                      <Btn p={p} small label={tr("移除")} accessibilityLabel={tr("移除代理配置")} tone="ghost" disabled={busy()} onPress={() => removing.set(true)} />
                    </If>
                    <Btn p={p} small icon={Plus} label={tr("新增配置")} accessibilityLabel={tr("新增代理配置")} disabled={busy() || removing()} onPress={add} />
                  </View>
                  <If when={removing()}>
                    <View style={row}>
                      <Text style={{ ...hint, ...fill }}>{profiles().length === 1 ? tr("移除后将清理关联规则并改为自动模式，保存后生效。") : tr("移除后将清理关联规则并切换到其他配置，保存后生效。")}</Text>
                      <Btn p={p} small label={tr("取消")} onPress={() => removing.set(false)} />
                      <Btn p={p} small label={tr("确认移除")} tone="danger" onPress={remove} />
                    </View>
                  </If>
                  <If when={!!profile() && !removing()}>
                    {[profileFields, optionalFields].map(fields => (
                      <View style={row}>
                        {fields.map(field => (
                          <View style={{ flex: field.key === "url" ? 2 : 1, minWidth: 0, gap: GAP.tight }}>
                            <Text style={hint}>{tr(field.label)}</Text>
                            <Input accessibilityLabel={tr(field.label)} placeholder={tr(field.placeholder)} value={profile()?.[field.key] ?? ""} readonly={busy()}
                              style={inputStyle(p)} onChange={({ value }) => edit({ [field.key]: value })} />
                          </View>
                        ))}
                      </View>
                    ))}
                    <Text style={hint}>{tr("支持 HTTP、HTTPS 和 SOCKS5，地址不含凭据。认证可选，须成对填写 PIDECK_PROXY_ 开头的变量名。")}</Text>
                  </If>
                </View>
              </If>
              <View style={{ ...row, ...inset, ...line, paddingVertical: SPACE.sm, gap: GAP.group }}>
                <Text style={label}>{tr("绕过代理")}</Text>
                <Input multiline accessibilityLabel={tr("绕过代理")} placeholder={tr("每行一条，或用逗号分隔，例如 localhost, .example.com")} value={draft().bypass} readonly={busy()}
                  style={{ ...multilineInputStyle(p), ...fill }} onChange={({ value }) => change({ bypass: value })} />
                <Text style={label}>{tr("本地直连")}</Text>
                <Toggle p={p} label={tr("本地直连")} checked={draft().local} disabled={busy()} onChange={local => change({ local })} />
              </View>
              <View role="button" focusable accessible accessibilityLabel={tr("按范围设置")} style={{ ...row, ...line, ...inset, paddingVertical: SPACE.sm }}
                hoverStyle={{ backgroundColor: p.ashHover }} focusVisibleStyle={{ backgroundColor: p.ashActive }} activeStyle={{ backgroundColor: p.ashActive }}
                onPress={() => { expanded.set(!expanded()); if (expanded()) void loadProviders(); }}>
                <Icon icon={expanded() ? ChevronDown : ChevronRight} size={TYPE.body} style={{ color: p.graphite }} />
                <Text style={{ ...label, ...fill }}>{tr("按范围设置")}</Text>
                <Text style={hint}>{Object.keys(draft().rules).length ? tr("%{count} 条规则", { count: Object.keys(draft().rules).length }) : tr("全部继承")}</Text>
              </View>
              <If when={expanded()}>
                {() => (
                  <View style={{ paddingHorizontal: SPACE.lg, paddingBottom: SPACE.md, gap: GAP.tight }}>
                    <Each of={allScopes()} key={item => item.id}>
                      {item => (
                        <View style={row}>
                          <Text style={{ ...label, ...fill, numberOfLines: 1 }}>{item().name}</Text>
                          <Picker p={p} label={tr("路由 %{id}", { id: item().id })} value={draft().rules[item().id] ?? ""} items={routes()} disabled={busy()}
                            onChange={value => setRule(item().id, value)} />
                        </View>
                      )}
                    </Each>
                    <If when={!profile()}><Text style={hint}>{tr("在手动模式下新增配置，即可为各范围指定代理。")}</Text></If>
                  </View>
                )}
              </If>
            </Card>
            <Card p={p} style={{ ...inset, gap: GAP.group }}>
              <View style={row}>
                <Text style={{ ...label, ...fill }}>{tr("连接测试")}</Text>
                <Text style={hint}>{tr("目的地")}</Text>
                <Picker p={p} label={tr("测试目标")} value={target()} items={targets()} disabled={busy()} onOpen={loadProviders}
                  onChange={id => { target.set(id); scope.set(targets().find(item => item.id === id)?.scope ?? "app"); resetResults(); }} />
                <Text style={hint}>{tr("范围")}</Text>
                <Picker p={p} label={tr("测试范围")} value={scope()} items={allScopes()} disabled={busy()} onOpen={loadProviders}
                  onChange={id => { scope.set(id); resetResults(); }} />
              </View>
              <View style={row}>
                <If when={target() === "custom"} else={<Text style={{ ...hint, ...fill, numberOfLines: 1 }}>{url()}</Text>}>
                  <Input accessibilityLabel={tr("自定义测试地址")} placeholder="https://example.com" value={custom()} readonly={busy()}
                    style={input} onChange={({ value }) => { custom.set(value); resetResults(); }} />
                </If>
                <Text style={hint}>{tr("额外直连对照")}</Text>
                <Toggle p={p} label={tr("额外直连对照")} checked={compare()} disabled={busy()} onChange={value => { compare.set(value); resetResults(); }} />
                <Btn p={p} label={pending() === "test" ? "测试中…" : "测试连接"} accessibilityLabel={tr("测试连接")} disabled={busy() || removing()} onPress={() => void test()} />
              </View>
              <Each of={reports()} key={(_, index) => index}>
                {(report, index) => (
                  <View style={{ ...line, paddingTop: SPACE.sm, gap: GAP.tight }}>
                    <View style={row}>
                      <Text style={label}>{index() ? tr("直连对照") : tr("当前设置")}</Text>
                      <Text style={{ ...hint, ...fill, color: report().ok ? p.success : p.danger }}>{networkDiagnostic(report().message)}</Text>
                      <Text style={hint}>{report().route ? `${networkRoute(report().route)} · ${report().ms} ms` : tr("请求失败")}</Text>
                    </View>
                    <If when={!!report().steps.length}><Text style={hint}>{report().steps.map(networkDiagnostic).join(" · ")}</Text></If>
                  </View>
                )}
              </Each>
            </Card>
            <If when={providerError()}><Text style={{ ...hint, color: p.danger }}>{tr("未能读取供应商，请重新打开测试目标列表。")}</Text></If>
            <Text style={hint}>{tr("测试使用当前设置，仅在点击时发起请求。NSH 原生更新不受此处设置控制。")}</Text>
          </View>
        </Scroll>
        <View style={{ ...row, ...line, flexShrink: 0, paddingHorizontal: SPACE.xl, paddingVertical: SPACE.sm, backgroundColor: p.paper }}>
          <View style={{ ...fill, gap: GAP.tight }}>
            <If when={!!error() || !!message()}><Text style={{ ...hint, color: error() ? p.danger : p.graphite }}>{tr(error() || message())}</Text></If>
            <Text style={hint}>{state()?.stale ? tr("%{count} 个 Agent 需重启。右键会话选择「重启 Agent」，当前任务不会自动中断。", { count: state()?.stale ?? 0 }) : tr("保存不会中断运行中的 Agent。")}</Text>
          </View>
          <Btn p={p} label={pending() === "save" ? "保存中…" : "保存"} accessibilityLabel={tr("保存网络设置")} tone="primary" disabled={busy() || removing()} onPress={() => void sync("save")} />
        </View>
      </If>
    </View>
  );
}
