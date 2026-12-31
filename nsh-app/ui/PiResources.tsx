import { computed, Scroll, signal, Text, View } from "nsh";
import { Input, Tab, Tabs } from "nsh/base";
import { FileDialog } from "nsh/desktop";
import { FolderOpen, PackageCheck, Plus, RefreshCw } from "nsh-icon-lucide";
import { PiMarket } from "./PiPackageCatalog";
import { McpCatalog } from "./McpCatalog";
import type { PackageChange, PideckApi, PiResource, PiResourceAction, PiResourceKind } from "./api";
import { Btn, Card, inputStyle } from "./SettingsControls";
import { Toggle } from "./SettingsToggle";
import { CONTROL, FONT_MONO, FONT_SANS, GAP, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import { tip } from "./widgets";

const sections = [
  { kind: "mcp", title: "MCP 服务", add: "添加服务", field: "服务名称", example: "例如 docs", hint: "mcp.json · 开关控制下次启动时是否连接，不代表当前连接状态。" },
  { kind: "extensions", title: "Pi 扩展", add: "添加扩展", field: "npm 包或本地文件", example: "npm:@scope/package 或本地扩展的完整路径", hint: "extensions 目录与 settings.json 中的扩展来源。移除来源不会删除本地文件。" },
  { kind: "skills", title: "技能", add: "新建技能", field: "技能名称", example: "例如 code-review", hint: "skills 目录 · 用 /skill:名称 调用技能。编辑时可一并修改文件头。" },
  { kind: "prompts", title: "提示词", add: "新建提示词", field: "命令名称", example: "例如 review，不含 / 和 .md", hint: "prompts 目录 · 输入 /名称 展开模板。可用 $1、$2 或 $ARGUMENTS 引用参数。" },
] as const;
const row = { flexDirection: "row", alignItems: "center", gap: GAP.related } as const;
const example = '{\n  "url": "https://example.com/mcp"\n}';

export function PiResources(props: { p: Palette; api: PideckApi }) {
  const { p, api } = props;
  const kind = signal<PiResourceKind>("mcp");
  const section = () => sections.find(s => s.kind === kind()) ?? sections[0];
  const items = signal<PiResource[]>([]);
  const query = signal("");
  const catalog = signal(false);
  const updating = signal(false);
  const busy = signal(false);
  const error = signal("");
  const version = signal("");
  const editing = signal<"add" | "edit" | null>(null);
  const removing = signal<string | null>(null);
  const name = signal("");
  const description = signal("");
  const content = signal("");
  let revision: string | undefined;
  const hint = { fontFamily: FONT_SANS, fontSize: TYPE.caption, lineHeight: 18, color: p.graphite };
  const label = { ...hint, fontWeight: 500, fontSize: TYPE.control, color: p.charcoal } as const;
  const matches = computed(() => {
    const q = query().trim().toLowerCase();
    return items().filter(item => `${item.name} ${item.detail}`.toLowerCase().includes(q));
  });
  function clear() {
    editing.set(null);
    removing.set(null);
    updating.set(false);
    error.set("");
    content.set("");
    description.set("");
    name.set("");
    revision = undefined;
  }
  async function run(input: Omit<PiResourceAction, "kind" | "version">) {
    if (busy()) return false;
    busy.set(true);
    error.set("");
    try {
      const reply = await api.piResources({ ...input, kind: kind(), version: version() });
      clear();
      if ("content" in reply) {
        name.set(input.id ?? "");
        content.set(reply.content);
        revision = reply.revision;
        editing.set("edit");
      } else {
        version.set(reply.version);
        items.set(reply.items);
        if (input.action === "add") query.set("");
      }
      return true;
    } catch (e) {
      error.set(e instanceof Error ? e.message : String(e));
      return false;
    } finally { busy.set(false); }
  }
  async function changePackage(action: PackageChange["action"], source: string) {
    if (busy()) return false;
    busy.set(true);
    error.set("");
    try {
      const reply = await api.piPackage({ action, source, version: version() });
      clear();
      version.set(reply.version);
      items.set(reply.items);
      return true;
    } catch (e) {
      error.set(e instanceof Error ? e.message : String(e));
      return false;
    } finally { busy.set(false); }
  }
  function select(next: PiResourceKind) {
    if (busy() || editing() || next === kind()) return;
    clear();
    catalog.set(false);
    kind.set(next);
    version.set("");
    query.set("");
    items.set([]);
    void run({ action: "list" });
  }
  async function pick() {
    try {
      const picked = await FileDialog.openFile({ title: "选择 Pi 扩展", filters: [{ name: "Pi 扩展", extensions: ["ts", "js"] }] });
      if (picked) name.set(picked);
    } catch (e) { error.set(String(e)); }
  }
  const submit = () => void run({ action: editing() === "edit" ? "edit" : "add", id: name().trim(), content: content(), description: description(), revision });
  const toggle = (id: string, enabled: boolean) => void run({ action: "toggle", id, enabled });
  const isSource = (item: PiResource) => !!(item.package || item.reference);
  void run({ action: "list" });
  return (
    <View style={{ flex: 1, minHeight: 0, padding: SPACE.xl, gap: GAP.block }}>
      <View style={row}>
        <Tabs accessibilityLabel="Pi 资源分类" style={{ ...row, gap: 0, padding: SPACE.xs, borderRadius: RADIUS.control, backgroundColor: p.ash }}
          indicatorStyle={{ top: SPACE.xs, bottom: SPACE.xs, backgroundColor: p.paper, boxShadow: p.shadowSegment, borderRadius: RADIUS.xs }}>
          {sections.map(s => (
            <Tab selected={kind() === s.kind} accessibilityLabel={s.title} onPress={() => select(s.kind)}
              style={{ height: CONTROL.sm, paddingHorizontal: SPACE.lg, justifyContent: "center", opacity: editing() && kind() !== s.kind ? 0.5 : 1 }}>
              <Text style={{ ...label, color: kind() === s.kind ? p.inkStrong : p.graphite }}>{s.title}</Text>
            </Tab>
          ))}
        </Tabs>
        <View style={{ flex: 1 }} />
        <If when={!editing()}>
          <Btn p={p} icon={RefreshCw} label="刷新" accessibilityLabel="刷新 Pi 资源" tone="ghost" disabled={busy()} onPress={() => void run({ action: "list" })} />
          <Btn p={p} icon={FolderOpen} label="配置目录" tone="ghost" disabled={!api.openAppDir} onPress={() => void api.openAppDir?.("piAgent").catch(e => error.set(String(e)))} />
        </If>
      </View>
      <If when={!!error()}><Text style={{ ...hint, color: p.danger }}>{error()}</Text></If>
      <If when={!!editing()}>
        {() => (
          <Scroll style={{ flex: 1, minHeight: 0 }}>
            <Card p={p} style={{ padding: SPACE.lg, gap: GAP.group }}>
              <View style={row}>
                <Text style={{ ...label, flex: 1, fontSize: TYPE.body, fontWeight: 600 }}>{editing() === "add" ? section().add : `编辑 ${name()}`}</Text>
                <Btn p={p} label="取消" disabled={busy()} onPress={clear} />
                <Btn p={p} label="保存" tone="primary" disabled={busy() || !name().trim() || (kind() !== "extensions" && !content().trim())} onPress={submit} />
              </View>
              <If when={editing() === "add"}>
                <View style={{ gap: GAP.tight }}>
                  <Text style={label}>{section().field}</Text>
                  <View style={row}>
                    <Input autoFocus accessibilityLabel={section().field} placeholder={section().example} value={name()} readonly={busy()}
                      style={{ ...inputStyle(p), flex: 1, minWidth: 0 }} onChange={({ value }) => name.set(value)} />
                    <If when={kind() === "extensions"}><Btn p={p} label="选择文件" disabled={busy()} onPress={() => void pick()} /></If>
                  </View>
                </View>
                <If when={kind() === "skills"}>
                  <Input accessibilityLabel="技能说明" placeholder="技能说明：什么时候使用这个技能？" value={description()} readonly={busy()} style={inputStyle(p)} onChange={({ value }) => description.set(value)} />
                </If>
              </If>
              <If when={kind() !== "extensions"}>
                <View style={{ gap: GAP.related }}>
                  <Text style={label}>{kind() === "mcp" ? "单个服务的 JSON 配置" : "Markdown 内容"}</Text>
                  <Input multiline accessibilityLabel="资源内容" placeholder={kind() === "mcp" ? example : "输入 Markdown 内容"} readonly={busy()} value={content()}
                    style={{ ...inputStyle(p), height: CONTROL.lg * 4, paddingVertical: SPACE.sm, fontFamily: FONT_MONO, lineHeight: TYPE.heading }} onChange={({ value }) => content.set(value)} />
                </View>
              </If>
              <Text style={hint}>{kind() === "mcp" ? '远程服务填写 url，本地服务填写 command 和 args。只添加可信配置，凭证建议使用环境变量。' : kind() === "extensions" ? "只添加可信来源。Pi 会在启动时加载代码，npm 包可能需要联网安装。" : section().hint}</Text>
            </Card>
          </Scroll>
        )}
      </If>
      <If when={catalog() && kind() === "extensions"}>
        {() => <PiMarket p={p} api={api} items={items()} busy={busy() || !version()}
          onBack={() => { clear(); query.set(""); catalog.set(false); }}
          onInstall={source => changePackage("install", source)} />}
      </If>
      <If when={catalog() && kind() === "mcp"}>
        {() => <McpCatalog p={p} items={items()} busy={busy() || !version()}
          onBack={() => { clear(); catalog.set(false); }}
          onAdd={(id, content) => run({ action: "add", id, content })} />}
      </If>
      <If when={!editing() && !catalog()}>
        <View style={row}>
          <Input accessibilityLabel="搜索 Pi 资源" placeholder="搜索名称或来源" value={query()} style={{ ...inputStyle(p), flex: 1, minWidth: 0 }}
            onChange={({ value }) => { query.set(value); removing.set(null); }} />
          <If when={kind() === "mcp"}>
            <Btn p={p} icon={PackageCheck} label="内置服务" disabled={busy() || !version()} onPress={() => { clear(); catalog.set(true); }} />
          </If>
          <If when={kind() === "extensions"}>
            <Btn p={p} icon={PackageCheck} label="发现 Pi 包" tone="primary" disabled={busy() || !version()} onPress={() => { clear(); catalog.set(true); }} />
          </If>
          <Btn p={p} label={section().add} icon={Plus} tone={kind() === "extensions" ? "outline" : "primary"} disabled={busy() || !version()} onPress={() => { clear(); editing.set("add"); }} />
        </View>
        <View style={row}>
          <Text style={{ ...hint, flex: 1 }}>{section().hint}</Text>
          <Text style={hint}>{busy() ? "处理中…" : `${matches().length} 项`}</Text>
        </View>
        <Scroll style={{ flex: 1, minHeight: 0 }}>
          <If when={!!version()}>
            <Card p={p}>
              <If when={!matches().length}>
                <Text style={{ ...hint, padding: SPACE.xl }}>{query().trim() ? "没有匹配项，请换个关键词。" : kind() === "mcp" ? "还没有 MCP 服务。可从「内置服务」一键添加，或点击「添加服务」自定义配置。" : `暂无${section().title}，点击「${section().add}」开始。`}</Text>
              </If>
              <Each of={matches()} key={item => item.id}>
                {(item, index) => (
                  <View style={{ ...row, paddingHorizontal: SPACE.lg, paddingVertical: SPACE.md, borderTopWidth: index() ? 1 : 0, borderTopColor: p.hairline }}>
                    <View tooltip={tip(p, `${item().name} · ${item().detail}`)} style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                      <Text style={{ ...label, numberOfLines: 1 }}>{kind() === "prompts" ? `/${item().name}` : item().name}</Text>
                      <Text style={{ ...hint, numberOfLines: 1 }}>{removing() === item().id ? (updating() ? "更新可能执行第三方代码，请确认信任此包。" : item().installed ? "将卸载此包并移除资源筛选设置" : item().package ? "将移除整个包及其资源筛选设置" : "确认从用户配置中移除？") : item().detail}</Text>
                    </View>
                    <If when={removing() === item().id}>
                      <Btn p={p} small label="取消" disabled={busy()} onPress={() => removing.set(null)} />
                      <Btn p={p} small label={busy() ? "处理中…" : updating() ? "确认更新" : item().installed ? "确认卸载" : "确认移除"} tone={updating() ? "primary" : "danger"} disabled={busy()}
                        onPress={() => item().installed ? void changePackage(updating() ? "update" : "remove", item().name) : void run({ action: "remove", id: item().id })} />
                    </If>
                    <If when={removing() !== item().id}>
                      <If when={kind() !== "extensions"}>
                        <Btn p={p} small label="编辑" accessibilityLabel={`编辑 ${item().name}`} disabled={busy()} onPress={() => void run({ action: "read", id: item().id })} />
                      </If>
                      <If when={!!item().updatable}>
                        <Btn p={p} small label="更新" accessibilityLabel={`更新 ${item().name}`} disabled={busy()} onPress={() => { updating.set(true); removing.set(item().id); }} />
                      </If>
                      <If when={kind() === "mcp" || isSource(item())}>
                        <Btn p={p} small label={item().installed ? "卸载" : "移除"} tone="ghost" accessibilityLabel={`${item().installed ? "卸载" : "移除"} ${item().name}`} disabled={busy()} onPress={() => { updating.set(false); removing.set(item().id); }} />
                      </If>
                      <If when={!isSource(item()) && item().enabled == null}>
                        <Text style={hint}>按规则加载</Text>
                        <Btn p={p} small label="启用" disabled={busy()} onPress={() => toggle(item().id, true)} />
                        <Btn p={p} small label="禁用" disabled={busy()} onPress={() => toggle(item().id, false)} />
                      </If>
                      <If when={item().enabled != null}>
                        <Text style={hint}>{item().enabled ? "已启用" : "已禁用"}</Text>
                        <Toggle p={p} checked={!!item().enabled} disabled={busy()} label={`切换 ${item().name}`} onChange={enabled => toggle(item().id, enabled)} />
                      </If>
                    </If>
                  </View>
                )}
              </Each>
            </Card>
          </If>
        </Scroll>
      </If>
    </View>
  );
}
