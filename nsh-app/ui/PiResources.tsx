import { computed, Scroll, signal, Text, View } from "nsh";
import { Input, Tab, Tabs } from "nsh/base";
import { FileDialog } from "nsh/desktop";
import { FolderOpen, PackageCheck, Plus, RefreshCw } from "nsh-icon-lucide";
import { tr } from './i18n';
import { resourceErrors } from './i18n/resources';
import { PiMarket } from "./PiPackageCatalog";
import { McpCatalog } from "./McpCatalog";
import { AgentApiSettings } from "./AgentApiSettings";
import type { PackageChange, PideckApi, PiResource, PiResourceAction, PiResourceKind, SkillHubResult } from "./api";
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

// Only localize the status fields emitted by pi_resources; keep paths and package versions verbatim.
function isSkillHubResult(value: unknown): value is SkillHubResult {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return typeof item.id === "string" && typeof item.source === "string" && typeof item.skillId === "string"
    && typeof item.name === "string" && typeof item.installs === "number";
}

function installableSkill({ source, skillId }: SkillHubResult) {
  return /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9][a-z0-9._-]{0,99}$/i.test(source)
    && !source.includes("..") && !/\.git$/i.test(source)
    && /^[a-z0-9][a-z0-9._-]{0,127}$/i.test(skillId) && !skillId.includes("..");
}

function resourceDetail(item: PiResource, kind: PiResourceKind) {
  const { detail } = item;
  if (kind === "mcp" && detail === "配置异常") return tr("配置异常");
  if (item.reference && detail === "本地引用 · settings.json") return tr("本地引用 · settings.json");
  if (item.skillOrigin) return `${tr(item.skillOrigin === "shared" ? "通用 Agent 技能" : "软链接技能")} · ${detail}`;
  if (!item.package) return detail;
  const filter = " · 自定义筛选（pi config）";
  const filtered = item.enabled == null && detail.endsWith(filter);
  const status = filtered ? detail.slice(0, -filter.length) : detail;
  const text = status.replace(/^Pi 包 · (已配置 · 未检测到本机副本|已配置|已安装)(?= · v|$)/, key => tr(key));
  return filtered ? `${text} · ${tr("自定义筛选（pi config）")}` : text;
}

function resourceError(message: string) {
  if (Object.hasOwn(resourceErrors, message)) return tr(message);
  const json = /^JSON 格式错误（第 (\d+) 行，第 (\d+) 列）$/.exec(message);
  if (json) return tr("JSON 格式错误（第 %{line} 行，第 %{column} 列）", { line: json[1], column: json[2] });
  const file = /^(mcp\.json|settings\.json) 不是有效的 JSON 对象，请先修复原文件$/.exec(message);
  if (file) return tr("%{file} 不是有效的 JSON 对象，请先修复原文件", { file: file[1] });
  const array = /^settings\.json 中的 (extensions|skills|prompts|packages) 必须是数组$/.exec(message);
  if (array) return tr("settings.json 中的 %{key} 必须是数组", { key: array[1] });
  const pairs = /^(env|headers) 必须是字符串键值对$/.exec(message);
  return pairs ? tr("%{key} 必须是字符串键值对", { key: pairs[1] }) : message;
}

export function PiResources(props: { p: Palette; api: PideckApi; takeReviewGrant?: () => string | undefined }) {
  const { p, api } = props;
  const kind = signal<PiResourceKind>("mcp");
  const section = () => sections.find(s => s.kind === kind()) ?? sections[0];
  const items = signal<PiResource[]>([]);
  const query = signal("");
  const catalog = signal(false);
  const hubQuery = signal("");
  const hubItems = signal<SkillHubResult[]>([]);
  const hubError = signal("");
  const hubBusy = signal<"search" | "install" | null>(null);
  const hubSearched = signal(false);
  const hubInstalled = signal("");
  const hubConfirm = signal<string | null>(null);
  const reviewGrant = props.takeReviewGrant?.();
  const agentApi = signal(!!reviewGrant);
  let initialGrantId = reviewGrant;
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
    return items().filter(item => `${item.name} ${item.detail}`.toLowerCase().includes(q) ||
      resourceDetail(item, kind()).toLowerCase().includes(q));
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
  async function searchHub() {
    const text = hubQuery().trim();
    if (!text || hubBusy()) return;
    hubBusy.set("search");
    hubError.set("");
    hubItems.set([]);
    hubConfirm.set(null);
    hubSearched.set(true);
    try {
      const reply = await api.searchSkills(text);
      if (reply.status < 200 || reply.status >= 300) throw new Error();
      const parsed = JSON.parse(reply.text) as { skills?: unknown };
      if (!Array.isArray(parsed?.skills)) throw new Error();
      const unique = new Map<string, SkillHubResult>();
      for (const item of parsed.skills) if (isSkillHubResult(item)) unique.set(item.id, item);
      hubItems.set([...unique.values()]);
    } catch { hubError.set("技能仓库搜索失败，请检查网络或代理设置"); }
    finally { hubBusy.set(null); }
  }
  async function installHub(item: SkillHubResult) {
    if (hubBusy() || !installableSkill(item)) return;
    hubBusy.set("install");
    hubError.set("");
    try {
      const reply = await api.piResources({ action: "installHub", kind: "skills", version: version(), source: item.source, skillId: item.skillId });
      if ("content" in reply) throw new Error("未能确认技能已安装，请刷新后检查");
      version.set(reply.version);
      items.set(reply.items);
      hubInstalled.set(item.name);
      catalog.set(false);
    } catch (e) { hubError.set(e instanceof Error ? e.message : String(e)); }
    finally { hubBusy.set(null); }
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
    if (busy() || hubBusy() || editing() || next === kind()) return;
    clear();
    hubInstalled.set("");
    catalog.set(false);
    initialGrantId = undefined;
    agentApi.set(false);
    kind.set(next);
    version.set("");
    query.set("");
    items.set([]);
    void run({ action: "list" });
  }
  async function pick() {
    try {
      const picked = await FileDialog.openFile({ title: tr("选择 Pi 扩展"), filters: [{ name: tr("Pi 扩展"), extensions: ["ts", "js"] }] });
      if (picked) name.set(picked);
    } catch (e) { error.set(String(e)); }
  }
  const submit = () => void run({ action: editing() === "edit" ? "edit" : "add", id: name().trim(), content: content(), description: description(), revision });
  const toggle = (id: string, enabled: boolean) => void run({ action: "toggle", id, enabled });
  const isSource = (item: PiResource) => !!(item.package || kind() === "extensions" && item.reference);
  if (!reviewGrant) void run({ action: "list" });
  function backToResources() {
    agentApi.set(false);
    if (initialGrantId) {
      initialGrantId = undefined;
      void run({ action: "list" });
    }
  }
  return (
    <View style={{ flex: 1, minHeight: 0, padding: SPACE.xl, gap: GAP.block }}>
      <View style={row}>
        <Tabs accessibilityLabel={tr("Pi 资源分类")} style={{ ...row, gap: 0, padding: SPACE.xs, borderRadius: RADIUS.control, backgroundColor: p.ash }}
          indicatorStyle={{ top: SPACE.xs, bottom: SPACE.xs, backgroundColor: p.paper, boxShadow: p.shadowSegment, borderRadius: RADIUS.xs }}>
          {sections.map(s => (
            <Tab selected={kind() === s.kind} accessibilityLabel={tr(s.title)} onPress={() => select(s.kind)}
              style={{ height: CONTROL.sm, paddingHorizontal: SPACE.lg, justifyContent: "center", opacity: editing() && kind() !== s.kind ? 0.5 : 1 }}>
              <Text style={{ ...label, color: kind() === s.kind ? p.inkStrong : p.graphite }}>{tr(s.title)}</Text>
            </Tab>
          ))}
        </Tabs>
        <View style={{ flex: 1 }} />
        <If when={agentApi()}>
          <Btn p={p} label="返回已配置" onPress={backToResources} />
        </If>
        <If when={!editing() && !agentApi()}>
          <Btn p={p} icon={RefreshCw} label="刷新" accessibilityLabel="刷新 Pi 资源" tone="ghost" disabled={busy() || !!hubBusy()} onPress={() => void run({ action: "list" })} />
          <Btn p={p} icon={FolderOpen} label="配置目录" tone="ghost" disabled={!api.openAppDir} onPress={() => void api.openAppDir?.("piAgent").catch(e => error.set(String(e)))} />
        </If>
      </View>
      <If when={!!error()}><Text style={{ ...hint, color: p.danger }}>{resourceError(error())}</Text></If>
      <If when={kind() === "skills" && !catalog() && !!hubInstalled()}>
        <Text style={hint}>{tr("已安装 %{name}，重启 Agent 后生效。", { name: hubInstalled() })}</Text>
      </If>
      <If when={!!editing()}>
        {() => (
          <Scroll style={{ flex: 1, minHeight: 0 }}>
            <Card p={p} style={{ padding: SPACE.lg, gap: GAP.group }}>
              <View style={row}>
                <Text style={{ ...label, flex: 1, fontSize: TYPE.body, fontWeight: 600 }}>{editing() === "add" ? tr(section().add) : tr("编辑 %{name}", { name: name() })}</Text>
                <Btn p={p} label="取消" disabled={busy()} onPress={clear} />
                <Btn p={p} label="保存" tone="primary" disabled={busy() || !name().trim() || (kind() !== "extensions" && !content().trim())} onPress={submit} />
              </View>
              <If when={editing() === "add"}>
                <View style={{ gap: GAP.tight }}>
                  <Text style={label}>{tr(section().field)}</Text>
                  <View style={row}>
                    <Input autoFocus accessibilityLabel={tr(section().field)} placeholder={tr(section().example)} value={name()} readonly={busy()}
                      style={{ ...inputStyle(p), flex: 1, minWidth: 0 }} onChange={({ value }) => name.set(value)} />
                    <If when={kind() === "extensions"}><Btn p={p} label="选择文件" disabled={busy()} onPress={() => void pick()} /></If>
                  </View>
                </View>
                <If when={kind() === "skills"}>
                  <Input accessibilityLabel={tr("技能说明")} placeholder={tr("技能说明：什么时候使用这个技能？")} value={description()} readonly={busy()} style={inputStyle(p)} onChange={({ value }) => description.set(value)} />
                </If>
              </If>
              <If when={kind() !== "extensions"}>
                <View style={{ gap: GAP.related }}>
                  <Text style={label}>{tr(kind() === "mcp" ? "单个服务的 JSON 配置" : "Markdown 内容")}</Text>
                  <Input multiline accessibilityLabel={tr("资源内容")} placeholder={kind() === "mcp" ? example : tr("输入 Markdown 内容")} readonly={busy()} value={content()}
                    style={{ ...inputStyle(p), height: CONTROL.lg * 4, paddingVertical: SPACE.sm, fontFamily: FONT_MONO, lineHeight: TYPE.heading }} onChange={({ value }) => content.set(value)} />
                </View>
              </If>
              <Text style={hint}>{tr(kind() === "mcp" ? '远程服务填写 url，本地服务填写 command 和 args。只添加可信配置，凭证建议使用环境变量。' : kind() === "extensions" ? "只添加可信来源。Pi 会在启动时加载代码，npm 包可能需要联网安装。" : section().hint)}</Text>
            </Card>
          </Scroll>
        )}
      </If>
      <If when={catalog() && kind() === "extensions"}>
        {() => <PiMarket p={p} api={api} items={items()} busy={busy() || !version()}
          onBack={() => { clear(); query.set(""); catalog.set(false); }}
          onInstall={source => changePackage("install", source)} />}
      </If>
      <If when={catalog() && kind() === "skills"}>
        {() => (
          <View style={{ flex: 1, minHeight: 0, gap: GAP.group }}>
            <View style={row}>
              <Btn p={p} label="返回已配置" disabled={!!hubBusy()} onPress={() => { catalog.set(false); hubConfirm.set(null); hubError.set(""); }} />
              <Input accessibilityLabel={tr("搜索 skills.sh 技能")} placeholder={tr("搜索 skills.sh 技能")} value={hubQuery()} readonly={!!hubBusy()} style={{ ...inputStyle(p), flex: 1, minWidth: 0 }}
                onChange={({ value }) => { if (!hubBusy()) { hubQuery.set(value); hubError.set(""); hubSearched.set(false); hubItems.set([]); hubConfirm.set(null); } }} />
              <Btn p={p} label={hubBusy() === "search" ? "搜索中…" : "搜索"} tone="primary" disabled={!!hubBusy() || !hubQuery().trim()} onPress={() => void searchHub()} />
            </View>
            <Text style={hint}>{tr("来自 skills.sh 的第三方技能。仅安装到本机 Pi，需要 Node.js、npx 与 Git。")}</Text>
            <If when={!!hubError()}><Text style={{ ...hint, color: p.danger }}>{resourceError(hubError())}</Text></If>
            <Scroll style={{ flex: 1, minHeight: 0 }}>
              <Card p={p}>
                <If when={hubItems().length === 0 && !hubError()}>
                  <Text style={{ ...hint, padding: SPACE.xl }}>{tr(hubBusy() === "search" ? "正在搜索 skills.sh…" : hubSearched() ? "未找到匹配的技能，试试其他关键词。" : "输入关键词搜索技能。")}</Text>
                </If>
                <Each of={hubItems()} key={item => item.id}>{item => (
                  <View style={{ ...row, padding: SPACE.lg, borderTopWidth: 1, borderTopColor: p.hairline }}>
                    <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                      <Text style={{ ...label, numberOfLines: 1 }}>{item().name}</Text>
                      <Text style={{ ...hint, numberOfLines: 1 }}>{item().source} · {tr("%{count} 次安装", { count: item().installs.toLocaleString() })}</Text>
                      <If when={hubConfirm() === item().id}>
                        <Text style={{ ...hint, color: p.warning }}>{tr("仅安装此技能。请确认你信任该来源。")}</Text>
                      </If>
                    </View>
                    <If when={!installableSkill(item())}><Text style={hint}>{tr("不支持直接安装")}</Text></If>
                    <If when={installableSkill(item()) && hubConfirm() !== item().id}>
                      <Btn p={p} small label="安装" accessibilityLabel={tr("安装 %{name}", { name: item().name })} disabled={!!hubBusy()} onPress={() => hubConfirm.set(item().id)} />
                    </If>
                    <If when={hubConfirm() === item().id}>
                      <Btn p={p} small label="取消" disabled={!!hubBusy()} onPress={() => hubConfirm.set(null)} />
                      <Btn p={p} small label={hubBusy() === "install" ? "安装中…" : "确认安装"} tone="primary" disabled={!!hubBusy()} onPress={() => void installHub(item())} />
                    </If>
                  </View>
                )}</Each>
              </Card>
            </Scroll>
          </View>
        )}
      </If>
      <If when={catalog() && kind() === "mcp"}>
        {() => <McpCatalog p={p} items={items()} busy={busy() || !version()}
          onBack={() => { clear(); catalog.set(false); }}
          onAdd={(id, content) => run({ action: "add", id, content })} />}
      </If>
      <If when={agentApi()}>
        {() => <AgentApiSettings p={p} request={api.agentApi} initialGrantId={initialGrantId} />}
      </If>
      <If when={!editing() && !catalog() && !agentApi()}>
        <View style={row}>
          <Input accessibilityLabel={tr("搜索 Pi 资源")} placeholder={tr("搜索名称或来源")} value={query()} style={{ ...inputStyle(p), flex: 1, minWidth: 0 }}
            onChange={({ value }) => { query.set(value); removing.set(null); }} />
          <If when={kind() === "mcp"}>
            <Btn p={p} label="本机 Agent API / MCP" disabled={busy()} onPress={() => { clear(); agentApi.set(true); }} />
            <Btn p={p} icon={PackageCheck} label="内置服务" disabled={busy() || !version()} onPress={() => { clear(); catalog.set(true); }} />
          </If>
          <If when={kind() === "skills"}>
            <Btn p={p} icon={PackageCheck} label="搜索 skills.sh" tone="outline" disabled={busy() || !version()} onPress={() => { clear(); hubInstalled.set(""); hubQuery.set(""); hubItems.set([]); hubSearched.set(false); hubError.set(""); hubConfirm.set(null); catalog.set(true); }} />
          </If>
          <If when={kind() === "extensions"}>
            <Btn p={p} icon={PackageCheck} label="发现 Pi 包" tone="primary" disabled={busy() || !version()} onPress={() => { clear(); catalog.set(true); }} />
          </If>
          <Btn p={p} label={section().add} icon={Plus} tone={kind() === "extensions" ? "outline" : "primary"} disabled={busy() || !version()} onPress={() => { clear(); editing.set("add"); }} />
        </View>
        <View style={row}>
          <Text style={{ ...hint, flex: 1 }}>{tr(section().hint)}</Text>
          <Text style={hint}>{busy() ? tr("处理中…") : tr("%{count} 项", { count: matches().length })}</Text>
        </View>
        <Scroll style={{ flex: 1, minHeight: 0 }}>
          <If when={!!version()}>
            <Card p={p}>
              <If when={!matches().length}>
                <Text style={{ ...hint, padding: SPACE.xl }}>{query().trim() ? tr("没有匹配项，请换个关键词。") : kind() === "mcp" ? tr("还没有 MCP 服务。可从「内置服务」一键添加，或点击「添加服务」自定义配置。") : tr("暂无%{title}，点击「%{add}」开始。", { title: tr(section().title), add: tr(section().add) })}</Text>
              </If>
              <Each of={matches()} key={item => item.id}>
                {(item, index) => (
                  <View style={{ ...row, paddingHorizontal: SPACE.lg, paddingVertical: SPACE.sm, borderTopWidth: index() ? 1 : 0, borderTopColor: p.hairline,
                    backgroundColor: removing() === item().id ? (updating() ? p.warningBg : p.dangerBg) : "transparent" }}>
                    <View tooltip={tip(p, `${item().name} · ${resourceDetail(item(), kind())}`)} style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                      <Text style={{ ...label, color: p.inkStrong, fontWeight: 600, numberOfLines: 1 }}>{kind() === "prompts" ? `/${item().name}` : item().name}</Text>
                      <If when={removing() === item().id} else={<Text style={{ ...hint, numberOfLines: 1 }}>{resourceDetail(item(), kind())}</Text>}>
                        <Text style={{ ...hint, color: p.charcoal }}>{tr(updating() ? "更新可能执行第三方代码，请确认信任此包。" : item().installed ? "将卸载此包并移除资源筛选设置" : item().package ? "将移除整个包及其资源筛选设置" : kind() === "skills" || kind() === "prompts" ? "将永久删除此文件，无法撤销。" : "确认从用户配置中移除？")}</Text>
                      </If>
                    </View>
                    <If when={removing() === item().id}>
                      <Btn p={p} small label="取消" disabled={busy()} onPress={() => removing.set(null)} />
                      <Btn p={p} small label={busy() ? "处理中…" : updating() ? "确认更新" : kind() === "skills" || kind() === "prompts" ? "确认删除" : item().installed ? "确认卸载" : "确认移除"} tone={updating() ? "primary" : "danger"} disabled={busy()}
                        onPress={() => item().installed ? void changePackage(updating() ? "update" : "remove", item().name) : void run({ action: "remove", id: item().id })} />
                    </If>
                    <If when={removing() !== item().id}>
                      <If when={kind() !== "extensions" && !item().reference}>
                        <Btn p={p} small label="编辑" tone="ghost" accessibilityLabel={tr("编辑 %{name}", { name: item().name })} disabled={busy()} onPress={() => void run({ action: "read", id: item().id })} />
                      </If>
                      <If when={(kind() === "skills" || kind() === "prompts") && !item().reference}>
                        <Btn p={p} small label="删除" tone="ghost" accessibilityLabel={tr("删除 %{name}", { name: item().name })} disabled={busy()} onPress={() => { updating.set(false); removing.set(item().id); }} />
                      </If>
                      <If when={!!item().updatable}>
                        <Btn p={p} small label="更新" accessibilityLabel={tr("更新 %{name}", { name: item().name })} disabled={busy()} onPress={() => { updating.set(true); removing.set(item().id); }} />
                      </If>
                      <If when={kind() === "mcp" || isSource(item())}>
                        <Btn p={p} small label={item().installed ? "卸载" : "移除"} tone="ghost" accessibilityLabel={tr(item().installed ? "卸载 %{name}" : "移除 %{name}", { name: item().name })} disabled={busy()} onPress={() => { updating.set(false); removing.set(item().id); }} />
                      </If>
                      <If when={!item().reference && !isSource(item()) && item().enabled == null}>
                        <Text style={hint}>{tr("按规则加载")}</Text>
                        <Btn p={p} small label="启用" disabled={busy()} onPress={() => toggle(item().id, true)} />
                        <Btn p={p} small label="禁用" disabled={busy()} onPress={() => toggle(item().id, false)} />
                      </If>
                      <If when={item().enabled != null}>
                        <Text style={{ ...hint, marginLeft: SPACE.sm, color: item().enabled ? p.charcoal : p.graphite }}>{tr(item().enabled ? "已启用" : "已禁用")}</Text>
                        <Toggle p={p} checked={!!item().enabled} disabled={busy()} label={tr("切换 %{name}", { name: item().name })} onChange={enabled => toggle(item().id, enabled)} />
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
