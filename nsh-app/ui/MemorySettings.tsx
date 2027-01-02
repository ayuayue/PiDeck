import { tr } from './i18n';
import { cleanup, computed, Scroll, signal, Text, View, type ScrollRef } from "nsh";
import { Input } from "nsh/base";
import { Check, ChevronDown, ChevronLeft, ChevronRight, Folder, Globe, Pencil, Plus, RefreshCw, Trash2 } from "nsh-icon-lucide";
import type { LegacyMemoryPreview, MemoryAction, MemoryItem, MemoryReview, MemoryState, ModelInfo } from "./api";
import { providerLabel } from "./ComposerPickers";
import { Icon } from "./icon";
import { IconButton } from "./widgets";
import { stamp } from "./schedules";
import { Btn, Card, inputStyle, multilineInputStyle, Row } from "./SettingsControls";
import { Toggle } from "./SettingsToggle";
import { CONTROL, FONT_SANS, GAP, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import type { Workbench } from "./workbench";

const row = { flexDirection: "row", alignItems: "center", gap: GAP.related } as const;

type MemoryHost = { api: Pick<Workbench["api"], "modelCatalog" | "memory">; projects: () => { id: string; name: string }[]; selectedProjectId: () => string | null };

function ReviewEditor(props: {
  p: Palette; wb: MemoryHost; review: MemoryReview; busy: boolean;
  save: (time: string, model: ModelInfo) => void; cancel: () => void;
}) {
  const { p, wb } = props;
  const time = signal(props.review.time);
  const valid = () => /^([01]\d|2[0-3]):[0-5]\d$/.test(time());
  const selected = signal(props.review.model);
  const models = signal<ModelInfo[]>([]);
  const model = () => models().find(m => m.provider === selected()?.provider && m.id === selected()?.id);
  const label = (m: ModelInfo) => `${providerLabel(m)}/${m.id}`;
  const picker = signal(false);
  const filter = signal("");
  const options = computed(() => models().filter(m => `${label(m)} ${m.name}`.toLowerCase().includes(filter().trim().toLowerCase())));
  const loading = signal(false);
  const failed = signal(false);
  let alive = true;
  cleanup(() => { alive = false; });
  async function load() {
    if (loading()) return;
    loading.set(true);
    failed.set(false);
    try {
      const catalog = await wb.api.modelCatalog?.();
      if (alive) models.set((catalog?.models ?? []).filter(m => m.provider && m.id && !m.groupDisabled && !catalog?.unavailableProviders?.includes(m.provider)));
    } catch {
      if (alive) failed.set(true);
    } finally {
      if (alive) loading.set(false);
    }
  }
  void load();
  const hint = { fontFamily: FONT_SANS, fontSize: TYPE.caption, color: p.graphite };
  const field = { ...inputStyle(p), placeholderColor: p.graphite };
  const save = () => {
    const m = model();
    if (valid() && m && !props.busy) props.save(time(), m);
  };
  return (
    <View style={{ gap: GAP.related }}>
      <View style={row}>
        <Text style={hint}>{tr("每天（本地时间）")}</Text>
        <Input accessibilityLabel={tr("每日回顾时间")} value={time()} placeholder="HH:mm" readonly={props.busy}
          style={{ ...field, width: 88, borderColor: valid() ? p.hairlineStrong : p.danger }} onChange={({ value }) => time.set(value)} />
        <View accessible focusable role="button" accessibilityLabel={tr("选择回顾模型")}
          style={{ ...row, flex: 1, minWidth: 0, height: CONTROL.md, borderWidth: 1, borderColor: p.hairlineStrong,
            paddingHorizontal: SPACE.sm, borderRadius: RADIUS.control, backgroundColor: p.canvas }} hoverStyle={{ backgroundColor: p.ashHover }}
          onPress={() => { if (!props.busy) { filter.set(""); picker.set(!picker()); } }}>
          <Text style={{ ...hint, flex: 1, color: p.charcoal, numberOfLines: 1 }}>{loading() ? tr("加载中…") : model() ? label(model()!) : tr("选择 Pi 提供商和模型")}</Text>
          <Icon icon={ChevronDown} size={14} style={{ color: p.graphite }} />
        </View>
      </View>
      <If when={!valid()}><Text style={{ ...hint, color: p.danger }}>{tr("请输入 00:00 至 23:59 之间的时间。")}</Text></If>
      <If when={!loading() && !models().length}>
        <View style={row}>
          <Text style={{ ...hint, flex: 1 }}>{failed() ? tr("无法读取模型目录。") : tr("请先在模型设置中配置可用的 Pi 模型。")}</Text>
          <Btn p={p} small label={tr("重试")} onPress={() => void load()} />
        </View>
      </If>
      <If when={picker() && !!models().length}>
        {() => <View style={{ gap: GAP.tight }}>
          <Input accessibilityLabel={tr("搜索回顾模型")} placeholder={tr("搜索提供商或模型")} value={filter()} style={field} onChange={({ value }) => filter.set(value)} />
          <Scroll style={{ maxHeight: CONTROL.md * 4 }}>
            <If when={!options().length}><Text style={hint}>{tr("没有匹配的模型")}</Text></If>
            <Each of={options()} key={m => JSON.stringify([m.provider, m.id])}>{get => (
              <View accessible focusable role="button" accessibilityLabel={tr("回顾模型 %{model}", { model: label(get()) })}
                style={{ ...row, minHeight: CONTROL.md, paddingHorizontal: SPACE.sm, borderRadius: RADIUS.control }} hoverStyle={{ backgroundColor: p.ashHover }}
                onPress={() => { selected.set(get()); picker.set(false); }}>
                <Text style={{ ...hint, flex: 1, color: p.charcoal }}>{label(get())}</Text>
                <If when={model() === get()}><Icon icon={Check} size={14} style={{ color: p.brand }} /></If>
              </View>
            )}</Each>
          </Scroll>
        </View>}
      </If>
      <View style={{ ...row, justifyContent: "flex-end" }}>
        <Btn p={p} label={tr("取消")} disabled={props.busy} onPress={props.cancel} />
        <Btn p={p} accessibilityLabel={tr("保存回顾设置")} label={props.review.enabled ? tr("保存回顾设置") : tr("保存并启用回顾")} tone="primary"
          disabled={props.busy || !model() || !valid() || picker()} onPress={save} />
      </View>
    </View>
  );
}

function LegacyPreview(props: {
  p: Palette; data: LegacyMemoryPreview; busy: boolean; project: (id: string) => string;
  cancel: () => void; save: (ids: string[]) => void;
}) {
  const { p, data } = props;
  const selected = signal<string[]>([]);
  const page = signal(0);
  const size = 8;
  const hint = { fontFamily: FONT_SANS, fontSize: TYPE.caption, color: p.graphite, lineHeight: 18 };
  return <View style={{ gap: GAP.group }}>
    <Text style={{ ...hint, color: p.inkStrong, fontSize: TYPE.title }}>{tr("导入旧版记忆")}</Text>
    <Text style={hint}>{tr("只读预览，不改动旧文件。仅导入选中的条目，不覆盖已有记忆。全局记忆可用于所有项目，请先检查敏感信息。")}</Text>
    <Text style={hint}>{tr("可导入 %{count} 条 · 重复 %{duplicates} 条 · 不兼容 %{invalid} 项 · 未匹配项目 %{unmatched} 个",
      { count: data.entries.length, duplicates: data.duplicates, invalid: data.invalid, unmatched: data.unmatched })}</Text>
    <View style={row}>
      <If when={data.entries.length > 0}>
        <Btn p={p} small label={selected().length === data.entries.length ? tr("取消全选") : tr("全选")} disabled={props.busy}
          onPress={() => selected.set(selected().length === data.entries.length ? [] : data.entries.map(e => e.id))} />
      </If>
      <If when={data.entries.length > size}>
        <Btn p={p} small label={tr("上一组")} disabled={!page()} onPress={() => page.set(page() - 1)} />
        <Text style={hint}>{page() + 1} / {Math.ceil(data.entries.length / size)}</Text>
        <Btn p={p} small label={tr("下一组")} disabled={(page() + 1) * size >= data.entries.length} onPress={() => page.set(page() + 1)} />
      </If>
      <View style={{ flex: 1 }} />
      <Btn p={p} label={tr("取消")} disabled={props.busy} onPress={props.cancel} />
      <Btn p={p} label={tr("确认导入 %{count} 条", { count: selected().length })} disabled={props.busy || !selected().length}
        tone="primary" onPress={() => props.save(selected())} />
    </View>
    <If when={!data.entries.length}><Text style={hint}>{tr("没有可导入的旧版记忆。")}</Text></If>
    <Each of={data.entries.slice(page() * size, (page() + 1) * size)} key={e => e.id}>{(entry, index) => (
      <View style={{ ...row, paddingVertical: SPACE.sm, borderTopWidth: 1, borderTopColor: p.hairline }}>
        <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
          <Text style={{ ...hint, fontSize: TYPE.control, color: p.charcoal }}>{entry().content}</Text>
          <Text style={hint}>{props.project(entry().project)} · {entry().file}</Text>
        </View>
        <Toggle p={p} label={tr("选择旧版记忆 %{number}", { number: page() * size + index() + 1 })}
          disabled={props.busy} checked={selected().includes(entry().id)}
          onChange={on => selected.set(on ? [...selected(), entry().id] : selected().filter(id => id !== entry().id))} />
      </View>
    )}</Each>
  </View>;
}

function reviewError(code: string | null) {
  switch (code) {
    case "invalid": return tr("模型返回的记忆格式无效，待回顾输入已保留。");
    case "interrupted": return tr("上次回顾中断，待回顾输入已保留。");
    case "storage": return tr("本地记忆库读写失败，请稍后重试。");
    case "timeout": return tr("回顾超时，请稍后重试。");
    case "unavailable": return tr("无法启动回顾模型，请检查 Pi 配置。");
    default: return tr("上次回顾失败，请检查模型配置和网络后重试。");
  }
}

function reviewStatus(review: MemoryReview, active: boolean) {
  const parts = [tr("待回顾 %{count}", { count: review.pending })];
  if (review.running) parts.unshift(tr("正在回顾…"));
  if (active && review.nextAt) parts.push(tr("下次 %{time}", { time: stamp(review.nextAt) }));
  if (review.lastAt) parts.push(tr("上次 %{time}", { time: stamp(review.lastAt) }));
  if (review.lastResult === "learned") parts.push(tr("新增 %{count} 条记忆", { count: review.added }));
  if (review.lastResult === "empty") parts.push(tr("没有新增记忆"));
  if (review.enabled && !review.lastAt && !review.running) parts.push(tr("尚未回顾"));
  return parts.join(" · ");
}

function Pager(props: { p: Palette; page: number; pages: number; disabled: boolean; go: (page: number) => void }) {
  const { p } = props;
  return <View style={{ ...row, gap: GAP.tight }}>
    <IconButton p={p} icon={ChevronLeft} tooltip={tr("上一页记忆")} disabled={props.disabled || props.page <= 0}
      onPress={() => props.go(props.page - 1)} />
    <Text style={{ fontFamily: FONT_SANS, fontSize: TYPE.caption, color: p.graphite }}>{`${props.page + 1} / ${props.pages}`}</Text>
    <IconButton p={p} icon={ChevronRight} tooltip={tr("下一页记忆")} disabled={props.disabled || props.page + 1 >= props.pages}
      onPress={() => props.go(props.page + 1)} />
  </View>;
}

export function MemorySettings(props: { p: Palette; wb: MemoryHost }) {
  const { p, wb } = props;
  const state = signal<MemoryState | null>(null);
  const busy = signal(false);
  const error = signal("");
  const refreshing = signal(false);
  const loadError = signal(false);
  const configuring = signal(false);
  const legacy = signal<LegacyMemoryPreview | null>(null);
  const imported = signal("");
  const review = () => state()!.review;
  const canRun = () => !!state()?.enabled && review().enabled && !!review().model && !review().running && !configuring();
  const reviewMode = () => !review().enabled ? tr("已关闭") : state()?.enabled ? tr("已开启") : tr("记忆关闭，回顾已暂停");
  const query = signal("");
  const editing = signal<number | null>(null);
  const confirm = signal<number | null>(null);
  const content = signal("");
  const scope = signal("");
  const global = signal(false);
  const pinned = signal(false);
  const temporary = signal(false);
  const hint = { fontFamily: FONT_SANS, fontSize: TYPE.caption, lineHeight: 18, color: p.graphite };
  const title = { fontFamily: FONT_SANS, fontSize: TYPE.body, fontWeight: 600, color: p.inkStrong } as const;
  const option = { ...row, flex: 1, minWidth: CONTROL.md * 5, minHeight: CONTROL.md, justifyContent: "space-between" } as const;
  const optionLabel = { ...hint, fontSize: TYPE.control, color: p.charcoal, flex: 1 } as const;
  const names = computed(() => new Map(wb.projects().map(item => [item.id, item.name])));
  const project = (id: string) => id ? names().get(id) ?? id : tr("全局");
  const page = () => state()?.page?.index ?? 0;
  const pages = () => state()?.page?.pages ?? 1;
  const total = () => state()?.page?.total ?? 0;
  const matches = () => state()?.items ?? [];
  let scroll: ScrollRef | undefined;
  let toolbarY = 0;
  function describe(item: MemoryItem) {
    const source = item.source === "manual" ? tr("手动") : item.source === "pi" ? "Pi"
      : item.source.startsWith("legacy:") ? tr("旧版记忆 · %{file}", { file: item.source.slice(7) })
      : item.source === "review" ? tr("模型回顾") : `ACP · ${item.source.slice(4)}`;
    const expiry = item.expires ? tr(" · %{date} 到期 (UTC)", { date: new Date(item.expires).toISOString().slice(0, 10) }) : "";
    return `${project(item.project)} · ${source} · ${item.pinned ? tr("优先带入") : tr("相关时带入")}${expiry}`;
  }
  // Reads never lock the editor. A mutation supersedes any in-flight snapshot.
  let version = 0;
  let timer: ReturnType<typeof setTimeout>;
  let searchTimer: ReturnType<typeof setTimeout>;
  const searching = signal(false);
  function search(value: string) {
    if (busy()) return;
    // Discard older reads immediately, including during the debounce window.
    version++;
    refreshing.set(false);
    query.set(value);
    confirm.set(null);
    clearTimeout(searchTimer);
    searching.set(true);
    searchTimer = setTimeout(() => {
      searching.set(false);
      void run({ action: "list" }, 0);
    }, value ? 200 : 0);
  }
  function go(index: number) {
    if (index < 0 || index >= pages() || busy() || refreshing() || searching()) return;
    confirm.set(null);
    scroll?.scrollTo({ y: Math.max(0, toolbarY - SPACE.md), animated: false });
    void run({ action: "list" }, index);
  }
  function schedulePoll() {
    timer = setTimeout(() => {
      if (editing() !== null || confirm() !== null || configuring() || legacy() || searching()) schedulePoll();
      else refresh();
    }, 5000);
  }
  async function run(action: MemoryAction, index = page()) {
    const list = action.action === "list";
    if (busy() || (action.action === "runReview" && !canRun())) return;
    const reset = action.action === "save" || action.action === "importLegacy";
    const term = reset ? "" : query().trim().toLowerCase();
    const projects = term ? [...names()].filter(([, name]) => name.toLowerCase().includes(term)).map(([id]) => id) : [];
    if (term && tr("全局").toLowerCase().includes(term)) projects.push("");
    if (searching()) {
      clearTimeout(searchTimer);
      searching.set(false);
      index = 0;
    }
    clearTimeout(timer);
    const id = ++version;
    refreshing.set(list);
    if (!list) { busy.set(true); error.set(""); imported.set(""); }
    try {
      const snapshot = await wb.api.memory({ ...action, page: { index: reset ? 0 : index, term, projects } });
      if (id !== version) return;
      if (action.action === "previewLegacy") { confirm.set(null); legacy.set(snapshot.legacy ?? null); }
      if (action.action === "importLegacy" && snapshot.legacy) {
        legacy.set(null);
        imported.set(tr("已导入 %{count} 条旧版记忆。", { count: snapshot.legacy.imported }));
        query.set("");
      }
      state.set({ ...snapshot, legacy: undefined });
      loadError.set(false);
      if (action.action === "save") { editing.set(null); query.set(""); }
      if (action.action === "configureReview" || !snapshot.enabled) configuring.set(false);
      if (confirm() !== null && !snapshot.items.some(item => item.id === confirm())) confirm.set(null);
    } catch (e) {
      if (id !== version) return;
      if (list) loadError.set(true);
      else if (action.action === "previewLegacy") error.set(tr("无法读取旧版记忆，请检查旧版数据目录。"));
      else if (action.action === "importLegacy") { legacy.set(null); error.set(tr("导入失败，请重新预览并确认条目。")); }
      else if (action.action === "save" && e instanceof Error && e.message === "此范围已有相同记忆") error.set(tr("此范围已有相同记忆"));
      else error.set(tr("记忆操作失败，请检查设置后重试。"));
    } finally {
      if (id === version) {
        busy.set(false);
        refreshing.set(false);
        schedulePoll();
      }
    }
  }
  const refresh = () => void run({ action: "list" });
  function edit(item?: MemoryItem) {
    confirm.set(null);
    error.set("");
    content.set(item?.content ?? "");
    scope.set(item?.project || wb.selectedProjectId() || "");
    global.set(item ? !item.project : !scope());
    pinned.set(item?.pinned ?? false);
    temporary.set(!!item?.expires);
    editing.set(item?.id ?? 0);
  }
  const invalid = () => !content().trim() || Array.from(content().trim()).length > 400;
  refresh();
  cleanup(() => { version++; clearTimeout(timer); clearTimeout(searchTimer); });
  return (
    <Scroll ref={ref => { scroll = ref; }} style={{ flex: 1, minHeight: 0 }}>
      <View style={{ padding: SPACE.xl, gap: GAP.section }}>
        <If when={editing() === null && !legacy()}>{() => <Card p={p}>
          <Row p={p} last title={tr("启用记忆")} desc={tr("聊天时向当前后端发送相关记忆，最多 5 条。关闭后保留本地记录。")}>
            <Toggle p={p} label={tr("启用记忆")} checked={!!state()?.enabled} disabled={!state() || busy()}
              onChange={enabled => void run({ action: "configure", enabled, learn: !!state()?.learn })} />
          </Row>
          <Row p={p} title={tr("自动记住项目偏好")} desc={tr("成功回复后，从“记住…”“我偏好…”等短句中提取。请勿输入密钥或隐私信息。")}>
            <Toggle p={p} label={tr("自动记住项目偏好")} checked={!!state()?.learn} disabled={!state()?.enabled || busy()}
              onChange={learn => void run({ action: "configure", enabled: !!state()?.enabled, learn })} />
          </Row>
          <If when={!!state()}>
            {() => <View style={{ paddingHorizontal: SPACE.lg, paddingVertical: SPACE.md, gap: GAP.related, borderTopWidth: 1, borderTopColor: p.hairline }}>
              <View style={row}>
                <Text style={{ ...title, flex: 1 }}>{`${tr("每日模型回顾")} · ${reviewMode()}`}</Text>
                <If when={!configuring()}>
                  <If when={review().enabled}>
                    <Btn p={p} small tone="ghost" label={tr("关闭回顾")} disabled={busy()}
                      onPress={() => void run({ action: "configureReview", enabled: false, time: review().time, model: review().model })} />
                  </If>
                  <Btn p={p} small label={tr("设置回顾")} disabled={busy() || !state()?.enabled || review().running}
                    onPress={() => { confirm.set(null); configuring.set(true); }} />
                  <If when={canRun()}>
                    <Btn p={p} small label={tr("立即回顾")} disabled={busy()} onPress={() => void run({ action: "runReview" })} />
                  </If>
                </If>
              </View>
              <Text style={hint}>{tr("桌面端运行时，按项目将开启后成功对话中的短输入发给所选 Pi 模型，可能产生费用。不含助手回复、工具输出和附件，不扫描旧会话。关闭后保留待回顾输入，重启回顾时使用届时所选模型。请勿输入敏感信息。")}</Text>
              <If when={configuring()}>
                {() => <ReviewEditor p={p} wb={wb} review={review()} busy={busy()} cancel={() => { configuring.set(false); error.set(""); }}
                  save={(time, { provider, id }) => void run({ action: "configureReview", enabled: true, time, model: { provider, id } })} />}
              </If>
              <If when={!configuring() && !!review().model}>
                <Text style={{ ...hint, color: p.charcoal }}>{`${tr("每天 %{time}", { time: review().time })} · ${review().model?.provider}/${review().model?.id}`}</Text>
              </If>
              <Text style={hint}>{reviewStatus(review(), !!state()?.enabled)}</Text>
              <If when={review().pending >= 500}><Text style={{ ...hint, color: p.warning }}>{tr("待回顾输入已满（500 条），请先运行回顾。")}</Text></If>
              <If when={review().lastResult === "failed" || !!review().error}>
                <Text style={{ ...hint, color: p.danger }}>{reviewError(review().error)}</Text>
              </If>
            </View>}
          </If>
        </Card>}</If>
        <If when={!state() && !loadError()}><Text style={hint}>{tr("正在加载记忆…")}</Text></If>
        <If when={loadError()}>
          <View style={row}>
            <Text style={{ ...hint, color: p.danger, flex: 1 }}>{state() ? tr("刷新失败，当前显示上次加载的记忆。") : tr("无法加载记忆，请重试。")}</Text>
            <Btn p={p} label={tr("重试")} disabled={refreshing() || busy()} onPress={refresh} />
          </View>
        </If>
        <If when={!!error()}><Text style={{ ...hint, color: p.danger }}>{error()}</Text></If>
        <If when={!!imported()}><Text style={hint}>{imported()}</Text></If>
        <If when={!!legacy()}>{() => <LegacyPreview p={p} data={legacy()!} busy={busy()} project={project}
          cancel={() => legacy.set(null)} save={ids => void run({ action: "importLegacy", ids })} />}</If>
        <If when={!!state() && !legacy()}>
          <View style={row} onLayout={({ bounds }) => { toolbarY = bounds.origin.y; }}>
            <Text style={title}>{tr("已保存 · %{count}", { count: total() })}</Text>
            <Input accessibilityLabel={tr("搜索记忆")} value={query()} placeholder={tr("搜索内容或项目")} style={{ ...inputStyle(p), flex: 1, minWidth: 0 }}
              readonly={busy()} onChange={({ value }) => search(value)} />
            <IconButton p={p} icon={RefreshCw} tooltip={tr("刷新记忆")} size={CONTROL.md} disabled={busy() || refreshing()} onPress={refresh} />
            <If when={editing() === null}>
              <Btn p={p} label={tr("导入旧版记忆")} disabled={busy() || configuring()} onPress={() => void run({ action: "previewLegacy" })} />
              <Btn p={p} icon={Plus} label={tr("新增记忆")} tone="primary" disabled={busy() || configuring()} onPress={() => edit()} />
            </If>
          </View>
        </If>
        <If when={editing() !== null}>
          <View style={{ gap: GAP.group }}>
            <View style={row}>
              <Text style={{ ...title, flex: 1 }}>{editing() ? tr("编辑记忆") : tr("新增记忆")}</Text>
              <Text style={{ ...hint, color: invalid() && content() ? p.danger : p.graphite }}>{Array.from(content().trim()).length} / 400</Text>
            </View>
            <Input multiline accessibilityLabel={tr("记忆内容")} value={content()} placeholder={tr("例如：这个项目用 pnpm 运行测试")} readonly={busy()}
              style={multilineInputStyle(p, 5)} onChange={({ value }) => content.set(value)} />
            <View style={{ ...row, flexWrap: "wrap", columnGap: GAP.region }}>
              <View style={option}>
                <Text style={optionLabel}>{tr("全局共享")}</Text>
                <Toggle p={p} label={tr("全局共享")} checked={global()} disabled={!scope() || busy()} onChange={next => global.set(next)} />
              </View>
              <View style={option}>
                <Text style={optionLabel}>{tr("优先带入")}</Text>
                <Toggle p={p} label={tr("优先带入")} checked={pinned()} disabled={busy()} onChange={next => pinned.set(next)} />
              </View>
              <View style={option}>
                <Text style={optionLabel}>{tr("7 天后过期")}</Text>
                <Toggle p={p} label={tr("7 天后过期")} checked={temporary()} disabled={busy()} onChange={next => temporary.set(next)} />
              </View>
            </View>
            <View style={{ ...row, paddingTop: SPACE.md, borderTopWidth: 1, borderTopColor: p.hairline }}>
              <Text style={{ ...hint, flex: 1 }}>{global() ? tr("所有项目可用") : tr("仅限 %{project}", { project: project(scope()) })} · {pinned() ? tr("不要求关键词匹配") : tr("按关键词匹配")}</Text>
              <Btn p={p} label={tr("取消")} disabled={busy()} onPress={() => { editing.set(null); error.set(""); }} />
              <Btn p={p} label={tr("保存记忆")} tone="primary" disabled={busy() || invalid()} onPress={() => void run({
                action: "save", id: editing() || undefined, project: global() ? "" : scope(), content: content(), pinned: pinned(), temporary: temporary(),
              })} />
            </View>
          </View>
        </If>
        <If when={editing() === null && !!state() && !legacy()}>
          <View style={{ gap: GAP.group }}>
            <If when={pages() > 1 || !!query().trim()}>
              <View style={row}>
                <Text style={{ ...hint, flex: 1 }}>{query().trim() ? tr("匹配 %{count} 条记忆", { count: state()?.page?.matched ?? 0 }) : tr("按最近更新排序")}</Text>
                <If when={pages() > 1}><Pager p={p} page={page()} pages={pages()} disabled={busy() || refreshing() || searching()} go={go} /></If>
              </View>
            </If>
            <If when={!matches().length && !loadError() && !searching()}>
              <Text style={hint}>{total() ? tr("没有匹配的记忆") : !state()?.enabled ? tr("还没有记忆。启用记忆后才能在聊天中学习和使用记忆。") : tr("还没有记忆。可以手动添加，或开启自动记忆后在聊天中说“记住：这个项目用 pnpm”。")}</Text>
            </If>
            <If when={matches().length > 0}>
              <Card p={p}>
                <Each of={matches()} key={item => `${item.id}:${item.updated}`}>
                  {(item, index) => (
                    <View style={{ ...row, gap: GAP.block, paddingHorizontal: SPACE.lg, paddingVertical: SPACE.md,
                      borderTopWidth: index() ? 1 : 0, borderTopColor: p.hairline, backgroundColor: confirm() === item().id ? p.dangerBg : p.paper }}
                      hoverStyle={{ backgroundColor: confirm() === item().id ? p.dangerBg : p.ash }}>
                      <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                        <Text style={{ ...title, fontWeight: 500, lineHeight: 21 }}>{item().content}</Text>
                        <View style={{ ...row, gap: GAP.tight }}>
                          <Icon icon={item().project ? Folder : Globe} size={13} style={{ color: item().pinned ? p.brand : p.graphite }} />
                          <Text style={{ ...hint, flex: 1 }}>{describe(item())}</Text>
                        </View>
                      </View>
                      <If when={confirm() !== item().id}>
                        <Text style={hint}>{stamp(item().updated).slice(0, 10)}</Text>
                        <View style={{ ...row, gap: GAP.tight }}>
                          <IconButton p={p} icon={Pencil} tooltip={tr("编辑")} disabled={busy() || configuring()} onPress={() => edit(item())} />
                          <IconButton p={p} icon={Trash2} tooltip={tr("删除")} disabled={busy() || configuring()} onPress={() => confirm.set(item().id)} />
                        </View>
                      </If>
                      <If when={confirm() === item().id}>
                        <Btn p={p} small label={tr("取消")} disabled={busy()} onPress={() => confirm.set(null)} />
                        <Btn p={p} small label={tr("确认删除")} tone="danger" disabled={busy()} onPress={() => void run({ action: "delete", id: item().id })} />
                      </If>
                    </View>
                  )}
                </Each>
              </Card>
            </If>
            <If when={pages() > 1 && matches().length > 5}>
              <View style={{ ...row, justifyContent: "flex-end" }}>
                <Pager p={p} page={page()} pages={pages()} disabled={busy() || refreshing() || searching()} go={go} />
              </View>
            </If>
          </View>
        </If>
      </View>
    </Scroll>
  );
}
