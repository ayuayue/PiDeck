import { Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { ModelConfigProvider } from "./api";
import type { Palette } from "./theme";
import { CONTROL, GAP, SPACE, RADIUS, TYPE, FONT_MONO } from "./theme";
import type { Workbench } from "./workbench";
import { Btn, inputStyle } from "./SettingsControls";
import { Toggle } from "./SettingsToggle";
import { eligibleRoutingModels, routeBaseUrl, type GatewayKey, type GatewayRoute, type GatewaySnapshot, type RoutingGatewayApi, type RoutingStrategy } from "./routingGatewayApi";

export function RoutingGatewayPanel(props: { p: Palette; wb: Workbench; providers: ModelConfigProvider[]; onBack: () => void; api?: RoutingGatewayApi }) {
  const p = props.p;
  const models = eligibleRoutingModels(props.providers);
  const options = [...new Map(models.map(model => [`${model.modelId}\u0000${model.protocol}`, model])).values()];
  const snapshot = signal<GatewaySnapshot | null>(null);
  const busy = signal(false);
  const error = signal("");
  const keyName = signal("");
  const routeName = signal("");
  const modelKey = signal(options[0] ? `${options[0].modelId}\u0000${options[0].protocol}` : "");
  const selected = signal<string[]>([]);
  const draftEnabled = signal<Record<string, boolean>>({});
  const strategy = signal<RoutingStrategy>("priority");
  const editingId = signal("");
  const lastKey = signal("");
  const confirmKey = signal("");
  const confirmRoute = signal("");
  const model = () => options.find(item => `${item.modelId}\u0000${item.protocol}` === modelKey());
  const members = () => models.filter(item => item.modelId === model()?.modelId && item.protocol === model()?.protocol);
  const memberIds = () => selected();
  const input = { ...inputStyle(p), flex: 1, minWidth: 180 };
  const row = { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: GAP.related } as const;

  async function refresh() {
    if (!props.api || busy()) return;
    busy.set(true); error.set("");
    try {
      const [status, routes] = await Promise.all([props.api.status(), props.api.routeList()]);
      snapshot.set({ ...status, routes: routes.routes });
    } catch (e) { error.set(e instanceof Error ? e.message : String(e)); }
    finally { busy.set(false); }
  }
  void refresh();
  async function run(action: () => Promise<unknown>) {
    if (!props.api || busy()) return;
    busy.set(true); error.set("");
    try {
      await action();
      const [status, routes] = await Promise.all([props.api.status(), props.api.routeList()]);
      snapshot.set({ ...status, routes: routes.routes });
    } catch (e) { error.set(e instanceof Error ? e.message : String(e)); }
    finally { busy.set(false); }
  }
  function edit(route: GatewayRoute) {
    editingId.set(route.id ?? ""); routeName.set(route.name); strategy.set(route.strategy);
    const chosen = options.find(item => item.modelId === route.modelId && item.protocol === route.protocol);
    if (chosen) modelKey.set(`${chosen.modelId}\u0000${chosen.protocol}`);
    selected.set(route.members.map(member => member.providerId));
    draftEnabled.set(Object.fromEntries(route.members.map(member => [member.providerId, member.enabled])));
  }
  function cancelEdit() { editingId.set(""); routeName.set(""); selected.set([]); draftEnabled.set({}); strategy.set("priority"); }
  async function saveRoute() {
    const chosen = model();
    const ids = memberIds();
    if (!props.api || !chosen || !routeName().trim() || !ids.length) { error.set("请填写路由名称，并至少选择一个成员"); return; }
    const route: GatewayRoute = { ...(editingId() ? { id: editingId() } : {}), name: routeName().trim(), protocol: chosen.protocol, modelId: chosen.modelId, strategy: strategy(), members: ids.map(providerId => ({ providerId, enabled: draftEnabled()[providerId] ?? true })) };
    await run(() => editingId() ? props.api!.routeUpdate(route) : props.api!.routeCreate(route));
    if (!error()) cancelEdit();
  }
  function move(id: string, delta: number) {
    const list = [...selected()]; const at = list.indexOf(id); const next = at + delta;
    if (at < 0 || next < 0 || next >= list.length) return;
    [list[at], list[next]] = [list[next], list[at]]; selected.set(list);
  }
  function toggleMember(id: string) {
    const has = selected().includes(id);
    selected.set(has ? selected().filter(item => item !== id) : [...selected(), id]);
    draftEnabled.set({ ...draftEnabled(), [id]: has ? false : true });
  }
  function toggleRouteMember(route: GatewayRoute, providerId: string, enabled: boolean) {
    const next = route.members.map(member => member.providerId === providerId ? { ...member, enabled } : member);
    void run(() => props.api!.routeUpdate({ ...route, members: next }));
  }

  return <View style={{ flex: 1, minHeight: 0, gap: GAP.related, padding: SPACE.lg }}>
    <View style={row}>
      <Btn p={p} label="返回模型设置" disabled={busy()} onPress={props.onBack} />
      <Text style={{ color: p.ink, fontSize: TYPE.heading, fontWeight: 600 }}>路由网关</Text>
      <View style={{ flex: 1, minWidth: 8 }} />
      <Text style={{ color: snapshot()?.running ? p.success : p.graphite, fontSize: TYPE.caption }}>{snapshot()?.running ? `运行中 · ${snapshot()?.address ?? ""}` : "已停止"}</Text>
      <Btn p={p} label={snapshot()?.running ? "停止网关" : "启动网关"} disabled={busy() || !snapshot()} tone={snapshot()?.running ? "danger" : "primary"} onPress={() => void run(() => snapshot()?.running ? props.api!.stop() : props.api!.start())} />
      <Btn p={p} label="刷新" disabled={busy()} onPress={() => void refresh()} />
    </View>
    <If when={!!error()}><Text style={{ color: p.danger, fontSize: TYPE.caption }}>{error()}</Text></If>
    <Scroll testID="routing-gateway-scroll" style={{ flex: 1, minHeight: 0 }}>
      <View style={{ gap: GAP.block, paddingBottom: SPACE.lg }}>
        <View style={{ gap: GAP.related, padding: SPACE.md, borderWidth: 1, borderColor: p.hairline, borderRadius: RADIUS.panel }}>
          <Text style={{ color: p.ink, fontSize: TYPE.title, fontWeight: 600 }}>访问密钥</Text>
          <Text style={{ color: p.graphite, fontSize: TYPE.caption }}>密钥仅在创建成功后显示一次；关闭后无法再次查看。</Text>
          <View style={row}>
            <Input accessibilityLabel="密钥名称" placeholder="例如：本地开发" value={keyName()} readonly={busy()} style={input} onChange={({ value }) => keyName.set(value)} />
            <Btn p={p} label="创建密钥" tone="primary" disabled={busy() || !keyName().trim()} onPress={() => void run(async () => { const issued = await props.api!.keyCreate({ name: keyName().trim() }); lastKey.set(issued.key ?? ""); keyName.set(""); })} />
          </View>
          <If when={!!lastKey()}>
            <View style={{ gap: GAP.related, padding: SPACE.md, borderRadius: RADIUS.control, backgroundColor: p.brandSoft }}>
              <Text style={{ color: p.charcoal, fontSize: TYPE.caption }}>新密钥（仅显示本次）</Text>
              <Text style={{ color: p.ink, fontFamily: FONT_MONO, fontSize: TYPE.control }}>{lastKey()}</Text>
              <View style={row}><Btn p={p} label="复制密钥" onPress={() => void props.wb.copyText(lastKey(), "已复制密钥")} /><Btn p={p} label="关闭密钥" onPress={() => lastKey.set("")} /></View>
            </View>
          </If>
          <If when={!(snapshot()?.keys.length)}><Text style={{ color: p.graphite, fontSize: TYPE.caption }}>暂无访问密钥。</Text></If>
          <If when={!!snapshot()?.keys.length}>
            <View style={{ gap: GAP.tight }}>
              {(snapshot()?.keys ?? []).map((key: GatewayKey) => <View style={{ ...row, paddingVertical: SPACE.xs, borderTopWidth: 1, borderColor: p.hairline }}>
                <Text style={{ flex: 1, minWidth: 100, color: p.charcoal, fontSize: TYPE.control }}>{key.name}</Text>
                <If when={confirmKey() === key.id}><Text style={{ color: p.warning, fontSize: TYPE.caption }}>确认撤销？</Text><Btn p={p} label="确认撤销" tone="danger" disabled={busy()} onPress={() => { confirmKey.set(""); void run(() => props.api!.keyRevoke({ id: key.id })); }} /><Btn p={p} label="取消" onPress={() => confirmKey.set("")} /></If>
                <If when={confirmKey() !== key.id}><Btn p={p} label="撤销" tone="danger" disabled={busy()} onPress={() => confirmKey.set(key.id)} /></If>
              </View>)}
            </View>
          </If>
        </View>

        <View style={{ gap: GAP.related, padding: SPACE.md, borderWidth: 1, borderColor: p.hairline, borderRadius: RADIUS.panel }}>
          <Text style={{ color: p.ink, fontSize: TYPE.title, fontWeight: 600 }}>{editingId() ? "编辑路由" : "新建路由"}</Text>
          <Input accessibilityLabel="路由名称" placeholder="输入路由名称" value={routeName()} readonly={busy()} style={input} onChange={({ value }) => routeName.set(value)} />
          <Text style={{ color: p.graphite, fontSize: TYPE.caption }}>模型与协议组合唯一；相同组合下选择可用的账户成员。</Text>
          <View style={{ gap: GAP.tight }}>
            {options.map(option => { const key = `${option.modelId}\u0000${option.protocol}`; const active = modelKey() === key; return <View role="button" focusable accessible accessibilityLabel={`模型 ${option.modelId}，${option.protocol}`} onPress={() => { modelKey.set(key); selected.set([]); }} style={{ padding: SPACE.sm, borderWidth: 1, borderColor: active ? p.brand : p.hairline, borderRadius: RADIUS.control, backgroundColor: active ? p.brandSoft : "transparent" }}><Text style={{ color: p.charcoal, fontSize: TYPE.control }}>{option.modelName} · {option.modelId} · {option.protocol}</Text></View>; })}
            <If when={!options.length}><Text style={{ color: p.graphite, fontSize: TYPE.caption }}>没有符合条件的模型。请先在模型设置中配置可用账户和协议。</Text></If>
          </View>
          <View style={row}><Btn p={p} label="优先" tone={strategy() === "priority" ? "primary" : "outline"} onPress={() => strategy.set("priority")} /><Btn p={p} label="轮询" tone={strategy() === "roundRobin" ? "primary" : "outline"} onPress={() => strategy.set("roundRobin")} /><Text style={{ color: p.graphite, fontSize: TYPE.caption }}>成员按下方顺序尝试</Text></View>
          <View style={{ gap: GAP.tight }}>
            {members().map(item => { const active = selected().includes(item.providerId); return <View style={{ ...row, paddingVertical: SPACE.xs, borderTopWidth: 1, borderColor: p.hairline }}>
              <View role="button" focusable accessible accessibilityLabel={`选择成员 ${item.providerName}`} onPress={() => toggleMember(item.providerId)} style={{ flex: 1, minWidth: 120 }}><Text style={{ color: active ? p.brand : p.charcoal, fontSize: TYPE.control }}>{active ? "☑" : "□"}　{item.providerName}</Text></View>
              <If when={active}><Btn p={p} label="上移" accessibilityLabel={`上移 ${item.providerName}`} onPress={() => move(item.providerId, -1)} /><Btn p={p} label="下移" accessibilityLabel={`下移 ${item.providerName}`} onPress={() => move(item.providerId, 1)} /></If>
            </View>; })}
            <If when={!members().length && !!model()}><Text style={{ color: p.graphite, fontSize: TYPE.caption }}>当前模型协议没有可用账户。</Text></If>
          </View>
          <View style={row}><Btn p={p} label={editingId() ? "保存路由" : "创建路由"} tone="primary" disabled={busy() || !model() || !routeName().trim() || !selected().length} onPress={() => void saveRoute()} /><If when={!!editingId()}><Btn p={p} label="取消编辑" disabled={busy()} onPress={cancelEdit} /></If></View>
        </View>

        <View style={{ gap: GAP.related }}>
          <Text style={{ color: p.ink, fontSize: TYPE.title, fontWeight: 600 }}>已配置路由</Text>
          <If when={!snapshot()?.routes.length}><Text style={{ color: p.graphite, fontSize: TYPE.caption }}>暂无路由。创建后可在此管理成员和复制 Base URL。</Text></If>
          {(snapshot()?.routes ?? []).map((route: GatewayRoute) => <View style={{ gap: GAP.related, padding: SPACE.md, borderTopWidth: 1, borderColor: p.hairline }}>
            <View style={row}><Text style={{ flex: 1, minWidth: 100, color: p.ink, fontSize: TYPE.body, fontWeight: 600 }}>{route.name} · {route.modelId}</Text><Btn p={p} label="编辑" disabled={busy()} onPress={() => edit(route)} />
              <If when={confirmRoute() === route.id}><Text style={{ color: p.warning, fontSize: TYPE.caption }}>确认删除？</Text><Btn p={p} label="确认删除" tone="danger" disabled={busy()} onPress={() => { confirmRoute.set(""); void run(() => props.api!.routeDelete({ id: route.id! })); }} /><Btn p={p} label="取消" onPress={() => confirmRoute.set("")} /></If>
              <If when={confirmRoute() !== route.id}><Btn p={p} label="删除" tone="danger" disabled={busy()} onPress={() => confirmRoute.set(route.id ?? "")} /></If>
            </View>
            <Text style={{ color: p.graphite, fontSize: TYPE.caption }}>{route.protocol} · {route.strategy}</Text>
            {(route.members ?? []).map(member => <View style={{ ...row, paddingVertical: SPACE.xs }}>
              <Text style={{ flex: 1, minWidth: 100, color: p.charcoal, fontSize: TYPE.control }}>{member.providerId}</Text>
              <Toggle p={p} label={`启用成员 ${member.providerId}`} checked={member.enabled} disabled={busy()} onChange={next => toggleRouteMember(route, member.providerId, next)} />
              <Btn p={p} label="移除成员" tone="danger" disabled={busy()} onPress={() => void run(() => props.api!.routeUpdate({ ...route, members: route.members.filter(item => item.providerId !== member.providerId) }))} />
            </View>)}
            <If when={!!snapshot()?.address && !!route.id}><View style={row}><Text style={{ flex: 1, minWidth: 150, color: p.charcoal, fontFamily: FONT_MONO, fontSize: TYPE.caption }}>{routeBaseUrl(snapshot()!.address!, route.id!, route.protocol)}</Text><Btn p={p} label="复制 Base URL" disabled={busy()} onPress={() => void props.wb.copyText(routeBaseUrl(snapshot()!.address!, route.id!, route.protocol), "已复制 Base URL")} /></View></If>
          </View>)}
        </View>
      </View>
    </Scroll>
  </View>;
}
