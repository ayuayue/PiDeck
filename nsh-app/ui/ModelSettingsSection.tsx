import { tr } from './i18n';
import { cleanup, computed, List, Scroll, signal, Text, View, type InputRef } from "nsh";
import { Input, Popover } from "nsh/base";
import { Icon } from "./icon";
import {
  ArrowLeft,
  Brain,
  Cat,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  SquareCheck,
  Star,
  Trash2,
  X,
} from "nsh-icon-lucide";
import type {
  ModelConfigItem,
  ModelConfigProvider,
  ModelConfigResponse,
  ModelInfo,
  ProviderGroup,
  SaveProviderInput,
  TestModelResponse,
} from "./api";
import { ProviderBadge, StarFilled, THINKING_LEVELS } from "./ComposerPickers";
import {
  API_PROTOCOLS,
  PROVIDER_CATEGORIES,
  PROVIDER_PRESETS,
  TOKEN_DANCE,
  apiProtocolShort,
  fetchProviderRemoteModels,
  findProviderPreset,
  formatTokensCompact,
  completeModel,
  mergeFetchedModels,
  providerDisplayName,
  suggestedSpecToModel,
  type ProviderCategory,
  type ProviderPreset,
} from "./modelPresets";
import { PiAuthPanel } from "./PiAuthPanel";
import { TokenDancePanel } from "./Commerce";
import { DiscountLabel, DiscountStatus, tokenDanceDiscounts } from "./TokenDanceDiscount";
import { ProviderNetwork } from "./NetworkSettings";
import { canGroup, groupName, newGroupId, ProviderGroupMenu } from "./ProviderGroupMenu";
import { ModelCapabilityEditor, serializeModel, type ModelDraft } from "./ModelCapabilityEditor";
import { clampLevel, supportedLevels } from "./modelThinking";
import { coreApi } from "./api";
import { RoutingGatewayPanel } from "./RoutingGatewayPanel";
import { routingGatewayApi } from "./routingGatewayApi";
import type { Palette } from "./theme";
import { CONTROL, GAP, SPACE, EASE_OUT, FONT_MONO, FONT_SANS, RADIUS, TYPE } from "./theme";
import type { Workbench } from "./workbench";
import { Spinner, tip } from "./widgets";

interface HeaderDraftRow {
  uid: number;
  key: string;
  value: string;
}

interface ProviderDraft {
  group?: ProviderGroup | null;
  isNew: boolean;
  originalId: string;
  id: string;
  baseUrl: string;
  api: string;
  apiKey: string;
  apiKeyMode: "key" | "env";
  apiKeySource: string;
  authType: string;
  authHeader: boolean | null;
  headers: HeaderDraftRow[];
  models: ModelDraft[];
  discoveredModels: ModelInfo[];
  localPlaceholderKey: string;
}

type TestState =
  | { status: "running" }
  | { status: "ok"; latencyMs: number; snippet?: string | null }
  | { status: "error"; latencyMs: number; error: string };

let nextHeaderUid = 1;

function errText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error ?? "").replace(/^Error:\s*/i, "");
}

function inputStyle(p: Palette, mono = false, height = 31) {
  return {
    height,
    paddingHorizontal: SPACE.sm,
    backgroundColor: p.canvas,
    color: p.charcoal,
    fontSize: mono ? 12 : 12.5,
    lineHeight: 17,
    fontFamily: mono ? FONT_MONO : FONT_SANS,
    placeholderColor: p.mist,
    caretColor: p.ink,
    borderWidth: 1,
    borderColor: p.hairlineStrong,
    borderRadius: 7,
  };
}

function Btn(props: {
  p: Palette;
  label: string;
  onPress: () => void;
  icon?: any;
  tone?: "primary" | "outline" | "ghost" | "danger";
  disabled?: boolean;
  small?: boolean;
  accessibilityLabel?: string;
}) {
  const p = props.p;
  const tone = props.tone ?? "outline";
  const solid = tone === "primary";
  const bg =
    tone === "primary"
      ? p.brand
      : tone === "danger"
        ? p.dangerBg
        : tone === "ghost"
          ? "transparent"
          : p.paper;
  const fg =
    tone === "primary"
      ? p.onBrand
      : tone === "danger"
        ? p.danger
        : tone === "ghost"
          ? p.graphite
          : p.charcoal;
  return (
    <View
      role="button"
      focusable
      accessible
      accessibilityLabel={tr(props.accessibilityLabel ?? props.label)}
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      hoverStyle={{
        backgroundColor: props.disabled
          ? bg
          : tone === "primary"
            ? p.brandHover
            : tone === "danger"
              ? p.dangerBg
              : p.ashHover,
      }}
      activeStyle={{ backgroundColor: tone === "primary" ? p.brandHover : p.ashActive }}
      style={{
        height: props.small ? 26 : 30,
        paddingHorizontal: props.small ? SPACE.sm : SPACE.md,
        borderRadius: props.small ? 6 : 8,
        borderCurve: "continuous",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: GAP.tight,
        backgroundColor: bg,
        borderWidth: solid || tone === "ghost" || tone === "danger" ? 0 : 1,
        borderColor: p.hairlineStrong,
        opacity: props.disabled ? 0.45 : 1,
        flexShrink: 0,
        ...EASE_OUT,
      }}
    >
      {props.icon ? <Icon icon={props.icon} size={props.small ? 11.5 : 13} style={{ color: fg }} /> : null}
      <Text
        style={{
          fontSize: props.small ? 11.5 : 12,
          lineHeight: props.small ? 15 : 16,
          fontWeight: 500,
          color: fg,
          fontFamily: FONT_SANS,
        }}
      >
        {tr(props.label)}
      </Text>
    </View>
  );
}

function providerToDraft(prov: ModelConfigProvider): ProviderDraft {
  const preset = findProviderPreset(prov.id);
  const headers: HeaderDraftRow[] = Object.entries(prov.group?.inheritHeaders ? {} : prov.headers ?? {}).map(([key, value]) => ({
    uid: nextHeaderUid++,
    key,
    value,
  }));
  return {
    isNew: false,
    group: prov.group,
    originalId: prov.id,
    id: prov.id,
    baseUrl: prov.baseUrl ?? "",
    api: prov.api ?? "",
    apiKey: prov.apiKey ?? "",
    apiKeyMode: prov.apiKeyMode === "env" ? "env" : "key",
    apiKeySource: prov.apiKeySource ?? "none",
    authType: prov.authType ?? "",
    authHeader: prov.authHeader ?? null,
    headers,
    models: (prov.models ?? []).map((m) => ({
      ...m,
      input: Array.isArray(m.input) ? [...m.input] : ["text"],
      cost: m.cost ? { ...m.cost } : null,
    })),
    discoveredModels: prov.discoveredModels ?? [],
    localPlaceholderKey: preset?.localPlaceholderKey ?? "",
  };
}

function presetToNewDraft(preset: ProviderPreset, existingIds: Set<string>): ProviderDraft {
  let id = preset.id;
  if (id === "custom" || existingIds.has(id.toLowerCase())) {
    const base = id === "custom" ? "custom" : id;
    let idx = id === "custom" ? 1 : 2;
    let candidate = id === "custom" ? base : `${base}-${idx}`;
    while (existingIds.has(candidate.toLowerCase())) {
      idx += 1;
      candidate = `${base}-${idx}`;
    }
    id = candidate;
  }
  const suggested = (preset.suggestedModels ?? []).map(suggestedSpecToModel);
  return {
    isNew: true,
    originalId: "",
    id,
    baseUrl: preset.builtinVendor ? "" : preset.baseUrl,
    api: preset.builtinVendor ? "" : preset.api,
    apiKey: "",
    apiKeyMode: "key",
    apiKeySource: "none",
    authType: "",
    authHeader: null,
    headers: [],
    models: preset.builtinVendor ? [] : suggested,
    discoveredModels: [],
    localPlaceholderKey: preset.localPlaceholderKey ?? "",
  };
}

function headersToRecord(rows: HeaderDraftRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of rows) {
    const k = row.key.trim();
    const v = row.value.trim();
    if (k && v) out[k] = v;
  }
  return out;
}

function draftFingerprint(d: ProviderDraft | null): string {
  if (!d) return "";
  return JSON.stringify({
    group: d.group,
    id: d.id.trim(),
    baseUrl: d.baseUrl.trim(),
    api: d.api.trim(),
    apiKey: d.apiKey.trim(),
    apiKeyMode: d.apiKeyMode,
    authHeader: d.authHeader,
    headers: d.headers.map(({ key, value }) => [key, value]),
    models: d.models,
  });
}

function providerStatusMeta(prov: ModelConfigProvider, p: Palette): { label: string; color: string; bg: string } {
  const preset = findProviderPreset(prov.id);
  if (prov.apiKeySource === "oauth") {
    return { label: "OAuth", color: p.success, bg: p.successBg };
  }
  if (prov.apiKeyMode === "env" && prov.apiKey) {
    return { label: "环境变量", color: p.info, bg: "rgba(29,78,216,0.09)" };
  }
  if (prov.apiKey || prov.apiKeySource === "auth" || (prov.id === TOKEN_DANCE.id && prov.apiKeySource !== "none")) {
    return { label: "已配置", color: p.success, bg: p.successBg };
  }
  if (preset?.localNoKey) {
    return { label: "本地", color: p.info, bg: "rgba(29,78,216,0.09)" };
  }
  return { label: "未填密钥", color: p.warning, bg: p.warningBg };
}

function parseOptionalInt(text: string): number | null {
  const clean = text.trim().replace(/[_,]/g, "");
  if (!clean) return null;
  if (/^\d+k$/i.test(clean)) return Math.round(Number(clean.slice(0, -1)) * 1000);
  if (/^\d+(\.\d+)?m$/i.test(clean)) return Math.round(Number(clean.slice(0, -1)) * 1_000_000);
  const n = Number(clean);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

// 大目录只节流列表计算，输入框始终跟手。清空或切换供应商时立即取消尾次更新。
function modelSearch() {
  const text = signal("");
  const query = signal("");
  let timer: number | undefined;
  function flush() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    query.set(text().trim().toLowerCase());
  }
  cleanup(() => { if (timer !== undefined) clearTimeout(timer); });
  return {
    text, query,
    pending: () => query() !== text().trim().toLowerCase(),
    set(value: string, count = 0) {
      text.set(value);
      if (!value.trim() || count < 100) flush();
      else if (timer === undefined) timer = setTimeout(flush, 100);
    },
  };
}

export function ModelSettingsSection(props: {
  wb: Workbench;
  p: Palette;
  onNotice: (text: string, tone?: "success" | "danger" | "info") => void;
}) {
  const wb = props.wb;
  const p = props.p;
  const api = wb.api;

  const loading = signal(true);
  const routingGatewayOpen = signal(false);
  const config = signal<ModelConfigResponse | null>(null);
  const selectedId = signal<string>("");
  const addingMode = signal(false);
  const authOpen = signal(false);
  const galleryOrigin = signal<{ draft: ProviderDraft | null; fingerprint: string; advanced: boolean } | null>(null);
  const providerQuery = signal("");
  const presetQuery = signal("");
  const presetCategory = signal<"all" | ProviderCategory>("all");

  const draft = signal<ProviderDraft | null>(null);
  const savedFingerprint = signal("");
  const showApiKey = signal(false);
  const advancedOpen = signal(false);
  const saving = signal(false);
  const confirmDelete = signal(false);

  const modelFilter = modelSearch();
  const selectedModels = signal<Set<string> | null>(null);
  const confirmRemoval = signal<"all" | "selected" | null>(null);
  const selectingModels = () => selectedModels() !== null;
  const selectedCount = () => selectedModels()?.size ?? 0;
  const addingModel = signal(false);
  const newModelId = signal("");
  const newModelName = signal("");
  const editingModelId = signal<string | null>(null);

  const fetchOpen = signal(false);
  const fetchBusy = signal(false);
  const fetchError = signal("");
  const fetchedModels = signal<ModelConfigItem[]>([]);
  const fetchEndpoint = signal("");
  const fetchSuggestedBaseUrl = signal<string | undefined>(undefined);
  const fetchFilter = modelSearch();
  const fetchSelected = signal<Record<string, boolean>>({});

  const testStates = signal<Record<string, TestState>>({});
  let fetchRequest = 0;

  const defaultModelPopoverOpen = signal(false);
  const defaultModelSearch = signal("");
  const defaultThinkingPopoverOpen = signal(false);

  let apiKeyInputRef: InputRef | null = null;
  let newModelInputRef: InputRef | null = null;

  const providers = computed(() => config()?.providers ?? []);
  const references = computed(() => {
    const known = [...(config()?.capabilityReferences ?? [])];
    for (const prov of providers()) {
      for (const item of prov.models) {
        if (item.type !== "chat") continue;
        known.push({ provider: prov.id, id: item.id, name: item.name, reasoning: item.reasoning ?? undefined,
          supportsImages: item.input.length ? item.input.includes("image") : null,
          thinkingLevelMap: item.thinkingLevelMap, contextWindow: item.contextWindow, maxTokens: item.maxTokens });
      }
    }
    return known;
  });
  const tokenDance = () => !!api.commerce && (draft()?.originalId || draft()?.id) === TOKEN_DANCE.id;
  const isDirty = computed(() => {
    const cur = draft();
    if (!cur) return false;
    if (cur.isNew) return !tokenDance();
    return draftFingerprint(cur) !== savedFingerprint();
  });

  const existingProviderIds = computed(() => {
    const set = new Set<string>();
    for (const prov of providers()) set.add(prov.id.toLowerCase());
    return set;
  });

  const byId = computed(() => new Map(providers().map(item => [item.id, item])));
  const families = computed(() => {
    const groups = new Map<string, ModelConfigProvider[]>();
    for (const item of providers()) {
      const parent = byId().get(item.group?.parentId ?? "");
      if (!parent || !canGroup(parent) || !canGroup(item) || parent.id === item.id) continue;
      if (!groups.has(parent.id)) groups.set(parent.id, [parent]);
      groups.get(parent.id)!.push(item);
    }
    return groups;
  });
  const rootId = (id: string) => {
    const parent = byId().get(id)?.group?.parentId;
    return parent && families().get(parent)?.some(item => item.id === id) ? parent : id;
  };
  const groupLabel = (id: string) => {
    const item = byId().get(id);
    const isChildGroup = !!item?.group && item.group.parentId !== id;
    return item && (isChildGroup || families().has(id)) ? groupName(item) : "";
  };
  const providerLabel = (id: string) => [providerDisplayName(rootId(id)), groupLabel(id)].filter(Boolean).join(" · ");
  const root = computed(() => byId().get(draft()?.group?.parentId ?? rootId(selectedId())));
  const members = computed(() => {
    const parent = root();
    return parent ? families().get(parent.id) ?? [parent] : [];
  });
  const child = () => !!draft()?.group && draft()?.id !== root()?.id;
  const grouped = () => members().length > 1 || child();
  const candidates = computed(() => providers().filter(item => item.id !== root()?.id && !item.group && !families().has(item.id) && canGroup(item)));
  const filteredProviders = computed(() => {
    const q = providerQuery().trim().toLowerCase();
    return providers().filter(prov => rootId(prov.id) === prov.id && (!q ||
      (families().get(prov.id) ?? [prov]).some(item => `${item.id} ${providerLabel(item.id)}`.toLowerCase().includes(q))));
  });

  const filteredPresets = computed(() => {
    const cat = presetCategory();
    const q = presetQuery().trim().toLowerCase();
    return PROVIDER_PRESETS.filter((preset) => {
      if (cat !== "all" && preset.category !== cat) return false;
      if (!q) return true;
      return `${tr(preset.name)} ${preset.id} ${tr(preset.description)} ${preset.baseUrl}`.toLowerCase().includes(q);
    });
  });

  const activePreset = computed(() => {
    const cur = draft();
    if (!cur) return undefined;
    return findProviderPreset(cur.id);
  });

  const draftModelIds = computed(() => new Set(draft()?.models.map((model) => model.id)));
  const filteredDraftModels = computed(() => {
    const cur = draft();
    if (!cur) return [];
    const q = modelFilter.query();
    if (!q) return cur.models;
    return cur.models.filter((m) => `${m.name} ${m.id}`.toLowerCase().includes(q));
  });

  const allMatchesSelected = computed(() => {
    const ids = selectedModels();
    return !!ids && filteredDraftModels().length > 0 && filteredDraftModels().every(m => ids.has(m.id));
  });

  const allSelectableDefaultModels = computed(() => {
    const out: ModelInfo[] = [];
    const seen = new Set<string>();
    for (const prov of providers()) {
      if (prov.group?.disabled) continue;
      for (const m of prov.models ?? []) {
        const key = `${prov.id}/${m.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ provider: prov.id, id: m.id, name: m.name || m.id, reasoning: Boolean(m.reasoning), thinkingLevelMap: m.thinkingLevelMap });
      }
      for (const m of prov.discoveredModels ?? []) {
        const key = `${prov.id}/${m.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(m);
      }
    }
    for (const m of wb.chat.models()) {
      if (byId().get(m.provider)?.group?.disabled) continue;
      const key = `${m.provider}/${m.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(m);
    }
    return out;
  });

  const discounts = tokenDanceDiscounts(api.commerce, () =>
    (tokenDance() && !draft()?.isNew) ||
    (defaultModelPopoverOpen() && allSelectableDefaultModels().some(m => m.provider === TOKEN_DANCE.id)),
  );

  const filteredDefaultModels = computed(() => {
    const q = defaultModelSearch().trim().toLowerCase();
    const list = allSelectableDefaultModels();
    if (!q) return list;
    return list.filter((m) => `${m.provider} ${providerLabel(m.provider)} ${m.name} ${m.id}`.toLowerCase().includes(q));
  });

  const missingPresetModels = computed(() => {
    const preset = activePreset();
    const cur = draft();
    if (!preset?.suggestedModels?.length || !cur) return [];
    const existing = new Set(cur.models.map((m) => m.id));
    return preset.suggestedModels.filter((s) => !existing.has(s.id));
  });

  function resetRequests() {
    fetchRequest++;
    fetchBusy.set(false);
    fetchEndpoint.set("");
    fetchOpen.set(false);
    fetchError.set("");
    fetchedModels.set([]);
    fetchSelected.set({});
    fetchFilter.set("");
    fetchSuggestedBaseUrl.set(undefined);
    testStates.set({});
  }

  function resetEditorTransient() {
    resetRequests();
    showApiKey.set(false);
    confirmDelete.set(false);
    addingModel.set(false);
    newModelId.set("");
    newModelName.set("");
    editingModelId.set(null);
    resetModelSelection();
    modelFilter.set("");
  }

  function canLeaveDraft() {
    if (saving()) return false;
    if (!isDirty() && !(addingModel() && (newModelId().trim() || newModelName().trim()))) return true;
    props.onNotice(tr("请先保存或撤销当前修改"), "info");
    return false;
  }

  function switchProvider(item: ModelConfigProvider) {
    if (canLeaveDraft()) loadProviderIntoDraft(item);
  }

  function changeGroup(patch: Partial<ProviderGroup>) {
    const parent = root();
    if (!parent) return;
    updateDraft(prev => ({ ...prev, group: { parentId: parent.id, name: groupName(parent), ...prev.group, ...patch } }));
  }

  function createGroup(copy: boolean) {
    const parent = root();
    const source = draft();
    if (!parent || !source || !canLeaveDraft()) return;
    const names = new Set(members().map(groupName));
    let n = names.size + 1;
    while (names.has(tr("分组 %{n}", { n }))) n++;
    const next: ProviderDraft = {
      isNew: true, originalId: "", id: newGroupId(existingProviderIds()),
      group: { parentId: parent.id, name: tr("分组 %{n}", { n }),
        inheritBaseUrl: !copy || !child() || !!source.group?.inheritBaseUrl,
        inheritApi: !copy || !child() || !!source.group?.inheritApi, inheritHeaders: false },
      baseUrl: copy ? source.baseUrl : parent.baseUrl, api: copy ? source.api : parent.api,
      authHeader: copy ? source.authHeader : null, headers: [], apiKey: "", apiKeyMode: "key",
      apiKeySource: "none", authType: "", localPlaceholderKey: "", discoveredModels: [],
      models: copy ? source.models.map(serializeModel) : [],
    };
    galleryOrigin.set(null);
    selectedId.set(parent.id);
    draft.set(next);
    savedFingerprint.set("");
    advancedOpen.set(false);
    resetEditorTransient();
  }

  async function renameGroup(item: ModelConfigProvider, name: string): Promise<string | null> {
    if (!api.modelConfigSaveProvider) return tr("当前环境不支持保存供应商配置");
    if (saving()) return tr("正在保存，请稍候");
    if (!canLeaveDraft()) return tr("请先保存或撤销当前修改");
    const trimmed = name.trim();
    if (!trimmed) return tr("请填写分组名称");
    if (trimmed.length > 64) return tr("分组名需为 1–64 个字符");
    const parentId = item.group?.parentId ?? item.id;
    const parent = byId().get(parentId) ?? item;
    const siblings = families().get(parent.id) ?? [parent];
    if (siblings.some(s => s.id !== item.id && groupName(s).trim().toLowerCase() === trimmed.toLowerCase())) {
      return tr("同一供应商下的分组名不能重复");
    }
    const isChildGroup = !!item.group && item.group.parentId !== item.id;
    const group: ProviderGroup = {
      parentId: isChildGroup ? item.group!.parentId : item.id,
      name: trimmed,
      disabled: !!item.group?.disabled,
      inheritBaseUrl: isChildGroup && !!item.group?.inheritBaseUrl,
      inheritApi: isChildGroup && !!item.group?.inheritApi,
      inheritHeaders: isChildGroup && !!item.group?.inheritHeaders,
    };
    saving.set(true);
    try {
      const res = await api.modelConfigSaveProvider(buildSavePayload(providerToDraft({ ...item, group })));
      config.set(res.config);
      wb.applyModelCatalog(res.catalog);
      const currentId = draft()?.id;
      const refreshed = currentId ? res.config.providers.find(p => p.id === currentId) : undefined;
      if (refreshed) loadProviderIntoDraft(refreshed);
      props.onNotice(tr("已重命名分组「%{name}」", { name: trimmed }), "success");
      return null;
    } catch (e) {
      return errText(e);
    } finally {
      saving.set(false);
    }
  }

  function mergeProvider(item: ModelConfigProvider) {
    const parent = root();
    if (!parent || !canLeaveDraft()) return;
    loadProviderIntoDraft(item);
    updateDraft(prev => ({ ...prev, group: { parentId: parent.id, name: providerDisplayName(item.id),
      inheritApi: false, inheritBaseUrl: false, inheritHeaders: false } }));
  }

  function importModels(item: ModelConfigProvider) {
    const missing = item.models.filter(model => !draftModelIds().has(model.id));
    if (!missing.length) return props.onNotice(tr("本组已包含这些模型"), "info");
    updateDraft(prev => ({ ...prev, models: [...prev.models, ...missing.map(serializeModel)] }));
    props.onNotice(tr("已导入 %{count} 个模型到列表（点击「保存」生效）", { count: missing.length }), "success");
  }

  // 保留本组的覆盖草稿。继承时仅在展示和发起请求时读取父配置。
  function effective(cur: ProviderDraft) {
    const parent = root();
    if (!parent || !cur.group || cur.id === parent.id) return cur;
    const baseUrl = cur.group.inheritBaseUrl ? parent.baseUrl : cur.baseUrl;
    return { ...cur, baseUrl,
      api: cur.group.inheritApi ? parent.api : cur.api,
      headers: cur.group.inheritHeaders && baseUrl.trim() === parent.baseUrl.trim()
        ? Object.entries(parent.headers).map(([key, value], uid) => ({ uid: -1 - uid, key, value })) : cur.headers,
    };
  }

  function loadProviderIntoDraft(prov: ModelConfigProvider, fromGallery = false) {
    authOpen.set(false);
    if (!fromGallery) galleryOrigin.set(null);
    const next = providerToDraft(prov);
    selectedId.set(prov.id);
    addingMode.set(false);
    draft.set(next);
    savedFingerprint.set(draftFingerprint(next));
    advancedOpen.set(next.headers.length > 0);
    resetEditorTransient();
  }

  function startAddPreset(preset: ProviderPreset) {
    if (!canLeaveDraft()) return;
    authOpen.set(false);
    const existing = providers().find((item) => item.id.toLowerCase() === preset.id.toLowerCase());
    if (!addingMode() && !galleryOrigin()) openAddGallery();
    if (!galleryOrigin()) {
      galleryOrigin.set({ draft: draft(), fingerprint: savedFingerprint(), advanced: advancedOpen() });
    }
    if (existing && preset.id !== "custom") {
      loadProviderIntoDraft(existing, true);
      props.onNotice(tr("已打开已配置的供应商「%{name}」", { name: providerDisplayName(existing.id) }), "info");
      return;
    }
    const next = presetToNewDraft(preset, existingProviderIds());
    next.models = next.models.map((m) => completeModel(m, next.id, references()));
    selectedId.set("");
    addingMode.set(false);
    draft.set(next);
    savedFingerprint.set("");
    advancedOpen.set(preset.id === "custom");
    resetEditorTransient();
    if (!tokenDance()) setTimeout(() => apiKeyInputRef?.focus(), 20);
  }

  function backToGallery() {
    const origin = galleryOrigin();
    if (!origin || saving() || (!draft()?.isNew && !canLeaveDraft())) return;
    addingMode.set(true);
    draft.set(origin.draft);
    selectedId.set(origin.draft?.originalId ?? "");
    savedFingerprint.set(origin.fingerprint);
    advancedOpen.set(origin.advanced);
    resetEditorTransient();
    galleryOrigin.set(null);
  }

  function openAddGallery() {
    if (!canLeaveDraft()) return;
    authOpen.set(false);
    if (galleryOrigin()) return backToGallery();
    addingMode.set(true);
    presetQuery.set("");
    presetCategory.set("all");
    confirmDelete.set(false);
  }

  function updateDraft(updater: (prev: ProviderDraft) => ProviderDraft) {
    const prev = draft();
    if (!prev || saving()) return;
    const next = updater(prev);
    if (next.models !== prev.models || next.id !== prev.id) resetModelSelection();
    if (next.group?.inheritHeaders && !next.group.inheritBaseUrl && next.baseUrl.trim() !== root()?.baseUrl.trim()) {
      next.group = { ...next.group, inheritHeaders: false };
      props.onNotice(tr("接口地址不同，已取消共享请求头"), "info");
    }
    if (next.id !== prev.id || next.baseUrl !== prev.baseUrl || next.api !== prev.api || next.apiKey !== prev.apiKey ||
        next.apiKeyMode !== prev.apiKeyMode || next.headers !== prev.headers || next.group !== prev.group) resetRequests();
    confirmDelete.set(false);
    draft.set(next);
  }

  async function loadConfig(preferProviderId?: string) {
    if (!api.modelConfigGet) {
      loading.set(false);
      return;
    }
    loading.set(true);
    try {
      const res = await api.modelConfigGet();
      config.set(res);
      const targetId = preferProviderId ?? selectedId();
      const matched =
        (targetId ? res.providers.find((item) => item.id === targetId) : null) ??
        (res.defaultProvider ? res.providers.find((item) => item.id === res.defaultProvider) : null) ??
        res.providers[0] ??
        null;
      if (matched) {
        loadProviderIntoDraft(matched);
      } else {
        selectedId.set("");
        draft.set(null);
        addingMode.set(true);
      }
    } catch (e) {
      props.onNotice(tr("读取模型配置失败：%{error}", { error: errText(e) }), "danger");
    } finally {
      loading.set(false);
    }
  }

  function buildSavePayload(cur: ProviderDraft): SaveProviderInput {
    const preset = findProviderPreset(cur.id);
    const headers = headersToRecord(cur.headers);
    return {
      id: cur.id.trim(),
      ...(cur.isNew ? {} : { originalId: cur.originalId }),
      ...(cur.group === undefined ? {} : { group: cur.group && { ...cur.group, name: cur.group.name.trim() } }),
      baseUrl: cur.baseUrl.trim(),
      api: cur.api.trim(),
      apiKey: cur.apiKey.trim(),
      apiKeyMode: cur.apiKeyMode,
      localPlaceholderKey: cur.localPlaceholderKey || preset?.localPlaceholderKey || "",
      syncAuthOnly: Boolean(preset?.builtinVendor && !cur.baseUrl.trim() && cur.models.length === 0 && cur.apiKeyMode !== "env"),
      authHeader: cur.authHeader,
      headers,
      models: cur.models.map(serializeModel),
    };
  }

  async function saveCurrentProvider(silent = false): Promise<string | null> {
    const cur = draft();
    if (!cur || saving() || !api.modelConfigSaveProvider) return null;
    if (cur.group && !cur.group.name.trim()) {
      props.onNotice(tr("请填写分组名称"), "danger");
      return null;
    }
    if (grouped() && !effective(cur).baseUrl.trim()) {
      props.onNotice(tr("分组需要填写接口地址"), "danger");
      return null;
    }
    const trimmedId = cur.id.trim();
    if (!trimmedId) {
      props.onNotice(tr("请填写供应商标识（如 deepseek、my-relay）"), "danger");
      return null;
    }
    saving.set(true);
    try {
      const res = await api.modelConfigSaveProvider(buildSavePayload(effective(cur)));
      config.set(res.config);
      wb.applyModelCatalog(res.catalog);
      const savedId = res.providerId || trimmedId;
      const updated = res.config.providers.find((item) => item.id === savedId);
      if (updated) {
        const next = providerToDraft(updated);
        if (cur.group !== undefined || grouped()) resetRequests();
        showApiKey.set(false);
        galleryOrigin.set(null);
        selectedId.set(updated.id);
        resetModelSelection();
        draft.set(next);
        savedFingerprint.set(draftFingerprint(next));
      }
      if (!silent) {
        props.onNotice(tr("已保存供应商「%{name}」", { name: providerLabel(savedId) }), "success");
      }
      return savedId;
    } catch (e) {
      props.onNotice(tr("保存失败：%{error}", { error: errText(e) }), "danger");
      return null;
    } finally {
      saving.set(false);
    }
  }

  async function deleteCurrentProvider() {
    const cur = draft();
    if (!cur || cur.isNew || !api.modelConfigDeleteProvider || families().has(cur.id) || !canLeaveDraft()) return;
    saving.set(true);
    try {
      const deletedName = providerLabel(cur.originalId);
      const res = await api.modelConfigDeleteProvider(cur.originalId);
      config.set(res.config);
      wb.applyModelCatalog(res.catalog);
      confirmDelete.set(false);
      galleryOrigin.set(null);
      const nextProv = res.config.providers.find(item => item.id === cur.group?.parentId) ?? res.config.providers[0];
      if (nextProv) {
        loadProviderIntoDraft(nextProv);
      } else {
        selectedId.set("");
        draft.set(null);
        addingMode.set(true);
      }
      props.onNotice(tr("已删除供应商「%{name}」", { name: deletedName }), "success");
    } catch (e) {
      props.onNotice(tr("删除失败：%{error}", { error: errText(e) }), "danger");
    } finally {
      saving.set(false);
    }
  }

  async function setDefaultModel(providerId: string, modelId: string) {
    if (!api.modelConfigSetDefaults) return;
    const cur = draft();
    let effectiveProvider = providerId;
    if (saving() || byId().get(providerId)?.group?.disabled || (cur?.id === providerId && cur.group?.disabled)) return;
    if (cur?.id.trim() === providerId && isDirty() && (grouped() || cur.group === null)) {
      props.onNotice(tr("请先保存分组再设置默认模型"), "info");
      return;
    }
    if (cur && cur.id.trim() === providerId && isDirty()) {
      const savedId = await saveCurrentProvider(true);
      if (!savedId) return;
      effectiveProvider = savedId;
    }
    try {
      const res = await api.modelConfigSetDefaults({
        defaultProvider: effectiveProvider,
        defaultModel: modelId,
      });
      config.set(res.config);
      wb.applyModelCatalog(res.catalog);
      defaultModelPopoverOpen.set(false);
      props.onNotice(tr("已将默认模型设为 %{provider} / %{model}", { provider: providerLabel(effectiveProvider), model: modelId }), "success");
    } catch (e) {
      props.onNotice(tr("设置默认模型失败：%{error}", { error: errText(e) }), "danger");
    }
  }

  async function setDefaultThinking(level: string) {
    if (!api.modelConfigSetDefaults) return;
    try {
      const res = await api.modelConfigSetDefaults({ defaultThinkingLevel: level });
      config.set(res.config);
      wb.applyModelCatalog(res.catalog);
      defaultThinkingPopoverOpen.set(false);
      const label = THINKING_LEVELS.find((item) => item.level === level)?.label ?? level;
      props.onNotice(tr("默认思考强度已设为「%{label}」", { label: tr(label) }), "success");
    } catch (e) {
      props.onNotice(tr("设置默认思考强度失败：%{error}", { error: errText(e) }), "danger");
    }
  }

  function addManualModel() {
    const id = newModelId().trim();
    if (!id) return;
    const cur = draft();
    if (!cur) return;
    if (cur.models.some((m) => m.id === id)) {
      props.onNotice(tr("模型「%{id}」已在列表中", { id }), "info");
      return;
    }
    const nextModel = completeModel({
      id, name: newModelName().trim(), type: "chat", api: "", input: [],
    }, cur.id, references());
    editingModelId.set(null);
    updateDraft((prev) => ({ ...prev, models: [...prev.models, nextModel] }));
    newModelId.set("");
    newModelName.set("");
    addingModel.set(false);
  }

  function addSuggestedModels() {
    const missing = missingPresetModels();
    if (missing.length === 0) return;
    const toAdd = missing.map((spec) => completeModel(suggestedSpecToModel(spec), draft()?.id ?? "", references()));
    updateDraft((prev) => ({ ...prev, models: mergeFetchedModels(prev.models, toAdd) }));
    props.onNotice(tr("已添加 %{count} 个推荐模型（记得保存）", { count: toAdd.length }), "info");
  }

  function updateModel(modelId: string, updater: (item: ModelDraft) => ModelDraft) {
    updateDraft((prev) => ({
      ...prev,
      models: prev.models.map((item) => (item.id === modelId ? updater(item) : item)),
    }));
  }

  function resetModelSelection() {
    selectedModels.set(null);
    confirmRemoval.set(null);
  }

  function toggleModels(ids: string[], checked: boolean) {
    if (!selectingModels() || confirmRemoval() || saving()) return;
    const next = new Set(selectedModels() ?? []);
    for (const id of ids) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    selectedModels.set(next);
  }

  function removeModels(ids: ReadonlySet<string>) {
    if (saving() || !ids.size) return;
    const editing = editingModelId();
    if (editing && ids.has(editing)) editingModelId.set(null);
    if (confirmRemoval() || ids.size === draftModelIds().size) modelFilter.set("");
    updateDraft(prev => ({ ...prev, models: prev.models.filter(m => !ids.has(m.id)) }));
  }

  function confirmModelRemoval() {
    const ids = confirmRemoval() === "all" ? draftModelIds() : selectedModels();
    if (confirmRemoval() && ids) removeModels(ids);
  }

  function promoteDiscoveredModel(model: ModelInfo) {
    const cur = draft();
    if (!cur) return;
    if (cur.models.some((m) => m.id === model.id)) {
      editingModelId.set(model.id);
      return;
    }
    const item = completeModel({
      id: model.id, name: model.name !== model.id ? model.name : "", type: "chat", api: "",
      reasoning: model.reasoning, thinkingLevelMap: model.thinkingLevelMap,
      input: model.supportsImages == null ? [] : model.supportsImages ? ["text", "image"] : ["text"],
      contextWindow: model.contextWindow, maxTokens: model.maxTokens, cost: model.cost,
      defaultThinkingLevel: model.defaultThinkingLevel,
    }, cur.id, references());
    updateDraft((prev) => ({ ...prev, models: [...prev.models, item] }));
    editingModelId.set(model.id);
  }

  async function fetchRemoteModels() {
    if (!draft()) return;
    const cur = effective(draft()!);
    const preset = findProviderPreset(cur.id);
    const effectiveBaseUrl = cur.baseUrl.trim() || preset?.baseUrl || "";
    const effectiveApi = cur.api.trim() || preset?.api || "openai-completions";
    if (!effectiveBaseUrl) {
      props.onNotice(tr("请先填写接口地址（Base URL）再拉取模型"), "danger");
      return;
    }
    const request = ++fetchRequest;
    fetchEndpoint.set("");
    fetchOpen.set(true);
    fetchBusy.set(true);
    fetchError.set("");
    fetchedModels.set([]);
    fetchSelected.set({});
    fetchFilter.set("");
    fetchSuggestedBaseUrl.set(undefined);
    try {
      const result = await fetchProviderRemoteModels({
        provider: cur.id,
        references: references(),
        baseUrl: effectiveBaseUrl,
        api: effectiveApi,
        apiKey: cur.apiKey,
        apiKeyMode: cur.apiKeyMode,
        headers: headersToRecord(cur.headers),
      }, api.network.models);
      if (request !== fetchRequest) return;
      fetchedModels.set(result.models);
      fetchEndpoint.set(result.endpoint);
      fetchSuggestedBaseUrl.set(result.suggestedBaseUrl);
      const existing = new Set(cur.models.map((m) => m.id));
      const initialSel: Record<string, boolean> = {};
      if (result.models.length <= 20) {
        for (const m of result.models) {
          if (!existing.has(m.id)) initialSel[m.id] = true;
        }
      }
      fetchSelected.set(initialSel);
    } catch (e) {
      if (request === fetchRequest) fetchError.set(errText(e));
    } finally {
      if (request === fetchRequest) fetchBusy.set(false);
    }
  }

  function importSelectedRemoteModels() {
    const sel = fetchSelected();
    const chosen = fetchedModels().filter((m) => sel[m.id]);
    if (chosen.length === 0) {
      props.onNotice(tr("请先勾选要导入的模型"), "info");
      return;
    }
    const suggestedUrl = !draft()?.group?.inheritBaseUrl && fetchSuggestedBaseUrl();
    updateDraft((prev) => ({
      ...prev,
      baseUrl: suggestedUrl && !prev.baseUrl.trim().endsWith("/v1") && !prev.baseUrl.trim().endsWith("/v1beta") ? suggestedUrl : prev.baseUrl,
      models: mergeFetchedModels(prev.models, chosen),
    }));
    fetchOpen.set(false);
    props.onNotice(tr("已导入 %{count} 个模型到列表（点击「保存」生效）", { count: chosen.length }), "success");
  }

  async function runModelTest(modelId: string, modelItem?: ModelConfigItem) {
    if (!draft() || !api.modelConfigTestModel || saving()) return;
    const cur = effective(draft()!);
    const providerId = cur.id.trim();
    if (!providerId) {
      props.onNotice(tr("请先填写供应商标识"), "danger");
      return;
    }
    const key = `${providerId}/${modelId}`;
    const running = { status: "running" } as const;
    testStates.set({ ...testStates(), [key]: running });
    try {
      const preset = findProviderPreset(providerId);
      const res: TestModelResponse = await api.modelConfigTestModel({
        providerId,
        modelId,
        baseUrl: cur.baseUrl.trim(),
        api: cur.api.trim(),
        apiKey: cur.apiKey.trim(),
        apiKeyMode: cur.apiKeyMode,
        localPlaceholderKey: cur.localPlaceholderKey || preset?.localPlaceholderKey || "",
        headers: headersToRecord(cur.headers),
        ...(modelItem ? { model: serializeModel(modelItem) } : {}),
      });
      if (testStates()[key] !== running) return;
      if (res.success) {
        testStates.set({
          ...testStates(),
          [key]: { status: "ok", latencyMs: res.latencyMs, snippet: res.snippet },
        });
      } else {
        testStates.set({
          ...testStates(),
          [key]: { status: "error", latencyMs: res.latencyMs, error: res.error || tr("连接失败") },
        });
      }
    } catch (e) {
      if (testStates()[key] !== running) return;
      testStates.set({
        ...testStates(),
        [key]: { status: "error", latencyMs: 0, error: errText(e) },
      });
    }
  }

  function Inheritance(props: { field: "inheritApi" | "inheritBaseUrl" | "inheritHeaders"; label: string }) {
    const inherited = () => !!draft()?.group?.[props.field];
    return (
      <If when={child()}>
        <View style={{ flexDirection: "row", gap: GAP.related, alignItems: "center", flexShrink: 1, minWidth: 0 }}>
          <Text style={{ color: p.graphite, fontSize: TYPE.caption, flexShrink: 1, minWidth: 0, numberOfLines: 1, textOverflow: "ellipsis" }}>
            {inherited() ? tr("继承自 %{name}", { name: root() ? groupName(root()!) : "" }) : tr("本组覆盖")}
          </Text>
          <Btn p={p} small label={inherited() ? "改为覆盖" : props.field === "inheritHeaders" ? "共享父组请求头" : "改为继承"}
            accessibilityLabel={`${tr(inherited() ? "覆盖" : "继承")}${tr(props.label)}`}
            onPress={() => changeGroup({ [props.field]: !inherited() })} />
        </View>
      </If>
    );
  }

  void loadConfig();

  const defaultProviderId = () => config()?.defaultProvider || "";
  const defaultModelId = () => config()?.defaultModel || "";
  const defaultLevels = computed(() => supportedLevels(allSelectableDefaultModels().find((item) =>
    item.provider === defaultProviderId() && item.id === defaultModelId())));
  const defaultThinking = () => clampLevel(config()?.defaultThinkingLevel || "high", defaultLevels());
  const defaultThinkingLabel = () => THINKING_LEVELS.find((t) => t.level === defaultThinking())?.label ?? defaultThinking();

  const filteredFetchedModels = computed(() => {
    const q = fetchFilter.query();
    const list = fetchedModels();
    if (!q) return list;
    return list.filter((m) => `${m.id} ${m.name}`.toLowerCase().includes(q));
  });

  const selectedFetchCount = computed(() =>
    Object.values(fetchSelected()).filter(Boolean).length,
  );

  return (
    <If when={routingGatewayOpen()} else={
    <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
      {/* 顶部默认模型与思考强度速览条 */}
      <View
        style={{
          flexShrink: 0,
          flexDirection: "row",
          alignItems: "center",
          gap: GAP.group,
          paddingHorizontal: SPACE.xl,
          paddingVertical: SPACE.md,
          backgroundColor: p.paper,
          borderBottomWidth: 1,
          borderBottomColor: p.hairline,
        }}
      >
        <Popover
          open={defaultModelPopoverOpen()}
          placement="bottom"
          align="start"
          offset={SPACE.sm}
          margin={SPACE.md}
          closeOnEscape
          closeOnPressOutside
          onOpenChange={({ open }) => {
            defaultModelPopoverOpen.set(open);
            if (!open) defaultModelSearch.set("");
          }}
          popupStyle={{
            width: 340,
            backgroundColor: p.paper,
            borderWidth: 1,
            borderColor: p.hairlineStrong,
            borderRadius: 12,
            borderCurve: "continuous",
            boxShadow: p.shadowPopover,
            overflow: "hidden",
          }}
          trigger={
            <View
              role="button"
              focusable
              accessible
              accessibilityLabel={tr("选择默认模型")}
              tooltip={tip(p, tr("新建 pi 会话时默认选用的模型"))}
              style={{
                height: 30,
                paddingHorizontal: SPACE.sm,
                borderRadius: 8,
                borderCurve: "continuous",
                borderWidth: 1,
                borderColor: defaultModelPopoverOpen() ? p.accentBorder : p.hairlineStrong,
                backgroundColor: defaultModelPopoverOpen() ? p.accentSoft : p.canvas,
                flexDirection: "row",
                alignItems: "center",
                gap: GAP.tight,
                maxWidth: 310,
                ...EASE_OUT,
              }}
              hoverStyle={{ borderColor: p.hairlineBold }}
            >
              <Text style={{ fontSize: 11, lineHeight: 14, color: p.graphite, flexShrink: 0 }}>{tr("默认模型")}</Text>
              <If when={!!defaultProviderId()}>
                <ProviderBadge provider={rootId(defaultProviderId())} size={15} />
              </If>
              <Text
                style={{
                  fontSize: 12,
                  lineHeight: 16,
                  fontWeight: 500,
                  color: defaultModelId() ? p.inkStrong : p.mist,
                  fontFamily: FONT_SANS,
                  flexShrink: 1,
                  minWidth: 0,
                  numberOfLines: 1,
                  textOverflow: "ellipsis",
                }}
              >
                {defaultModelId() ? [defaultModelId(), groupLabel(defaultProviderId())].filter(Boolean).join(" · ") : tr("未设置")}
              </Text>
              <Icon icon={ChevronDown} size={11} style={{ color: p.mist, flexShrink: 0 }} />
            </View>
          }
        >
          <If when={defaultModelPopoverOpen()}>
            {() => (
              <View style={{ flexDirection: "column" }}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: GAP.related,
                    paddingHorizontal: SPACE.sm,
                    paddingVertical: SPACE.sm,
                    borderBottomWidth: 1,
                    borderBottomColor: p.hairline,
                  }}
                >
                  <Icon icon={Search} size={13} style={{ color: p.mist }} />
                  <Input
                    autoFocus
                    accessibilityLabel={tr("搜索默认模型")}
                    value={defaultModelSearch()}
                    placeholder={tr("搜索模型或供应商…")}
                    onChange={({ value }) => defaultModelSearch.set(value)}
                    style={{
                      flex: 1,
                      height: 24,
                      backgroundColor: "transparent",
                      color: p.inkStrong,
                      fontSize: 12,
                      lineHeight: 16,
                      placeholderColor: p.mist,
                      caretColor: p.brand,
                    }}
                  />
                </View>
                <Scroll style={{ maxHeight: 260 }}>
                  <View style={{ padding: SPACE.xs }}>
                    <If
                      when={filteredDefaultModels().length > 0}
                      else={
                        <View style={{ paddingVertical: SPACE.lg, alignItems: "center" }}>
                          <Text style={{ fontSize: 12, lineHeight: 16, color: p.mist }}>{tr("暂无可选模型")}</Text>
                        </View>
                      }
                    >
                      <List viewport="parent" estimatedItemSize={42} each={filteredDefaultModels()} keyExtractor={(m) => `${m.provider}/${m.id}`}>
                        {(item) => {
                          const isActive = () =>
                            defaultProviderId() === item().provider && defaultModelId() === item().id;
                          return (
                            <View
                              role="button"
                              focusable
                              accessible
                              accessibilityLabel={tr("设默认模型 %{model}", { model: `${item().provider}/${item().id}` })}
                              onPress={() => void setDefaultModel(item().provider, item().id)}
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: GAP.related,
                                paddingHorizontal: SPACE.sm,
                                paddingVertical: SPACE.xs,
                                borderRadius: 7,
                                backgroundColor: isActive() ? p.accentSoft : "transparent",
                              }}
                              hoverStyle={{ backgroundColor: isActive() ? p.accentSoft : p.ashHover }}
                            >
                              <ProviderBadge provider={rootId(item().provider)} size={16} />
                              <View style={{ flex: 1, minWidth: 0, overflow: "hidden", gap: GAP.tight }}>
                                <Text
                                  style={{
                                    fontSize: 12,
                                    lineHeight: 16,
                                    fontWeight: isActive() ? 600 : 500,
                                    color: p.inkStrong,
                                    minWidth: 0,
                                    numberOfLines: 1,
                                    textOverflow: "ellipsis",
                                  }}
                                >
                                  {item().name}
                                </Text>
                                <Text
                                  style={{
                                    fontSize: 10.5,
                                    lineHeight: 14,
                                    color: p.graphite,
                                    fontFamily: FONT_MONO,
                                    minWidth: 0,
                                    numberOfLines: 1,
                                    textOverflow: "ellipsis",
                                  }}
                                >
                                  {providerLabel(item().provider)} · {item().id}
                                </Text>
                              </View>
                              <DiscountLabel p={p} percent={() => item().provider === TOKEN_DANCE.id ? discounts().prices[item().id] : undefined} />
                              <If when={isActive()}>
                                <Icon icon={Check} size={13} style={{ color: p.brand, flexShrink: 0 }} />
                              </If>
                            </View>
                          );
                        }}
                      </List>
                    </If>
                  </View>
                </Scroll>
              </View>
            )}
          </If>
        </Popover>

        <Popover
          open={defaultThinkingPopoverOpen()}
          placement="bottom"
          align="start"
          offset={SPACE.sm}
          margin={SPACE.md}
          closeOnEscape
          closeOnPressOutside
          onOpenChange={({ open }) => defaultThinkingPopoverOpen.set(open)}
          popupStyle={{
            width: 210,
            backgroundColor: p.paper,
            borderWidth: 1,
            borderColor: p.hairlineStrong,
            borderRadius: 10,
            borderCurve: "continuous",
            boxShadow: p.shadowPopover,
            overflow: "hidden",
          }}
          trigger={
            <View
              role="button"
              focusable
              accessible
              accessibilityLabel={tr("选择默认思考强度")}
              tooltip={tip(p, tr("默认推理预算档位"))}
              style={{
                height: 30,
                paddingHorizontal: SPACE.sm,
                borderRadius: 8,
                borderCurve: "continuous",
                borderWidth: 1,
                borderColor: defaultThinkingPopoverOpen() ? p.accentBorder : p.hairlineStrong,
                backgroundColor: defaultThinkingPopoverOpen() ? p.accentSoft : p.canvas,
                flexDirection: "row",
                alignItems: "center",
                gap: GAP.tight,
                ...EASE_OUT,
              }}
              hoverStyle={{ borderColor: p.hairlineBold }}
            >
              <Icon icon={Brain} size={12.5} style={{ color: p.graphite }} />
              <Text style={{ fontSize: 11, lineHeight: 14, color: p.graphite }}>{tr("思考")}</Text>
              <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 500, color: p.inkStrong }}>
                {tr(defaultThinkingLabel())}
              </Text>
              <Icon icon={ChevronDown} size={11} style={{ color: p.mist }} />
            </View>
          }
        >
          <If when={defaultThinkingPopoverOpen()}>
            {() => (
              <View style={{ padding: SPACE.xs }}>
                {THINKING_LEVELS.filter((lvl) => defaultLevels().includes(lvl.level)).map((lvl) => {
                  const active = () => defaultThinking() === lvl.level;
                  return (
                    <View
                      role="button"
                      focusable
                      accessible
                      accessibilityLabel={tr("默认思考强度 %{label}", { label: tr(lvl.label) })}
                      onPress={() => void setDefaultThinking(lvl.level)}
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        gap: GAP.related,
                        paddingHorizontal: SPACE.sm,
                        paddingVertical: SPACE.xs,
                        borderRadius: 6,
                        backgroundColor: active() ? p.accentSoft : "transparent",
                      }}
                      hoverStyle={{ backgroundColor: active() ? p.accentSoft : p.ashHover }}
                    >
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: active() ? 600 : 500, color: p.inkStrong }}>
                          {tr(lvl.label)}
                        </Text>
                        <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.graphite }}>{tr(lvl.hint)}</Text>
                      </View>
                      <If when={active()}>
                        <Icon icon={Check} size={13} style={{ color: p.brand }} />
                      </If>
                    </View>
                  );
                })}
              </View>
            )}
          </If>
        </Popover>

        <View style={{ flex: 1 }} />

        <Btn p={p} small label="路由组" onPress={() => { if (canLeaveDraft()) routingGatewayOpen.set(true); }} />
        <Btn
          p={p}
          small
          tone="ghost"
          icon={RefreshCw}
          label={wb.catalogSyncing() ? tr("同步中…") : tr("同步目录")}
          disabled={wb.catalogSyncing()}
          accessibilityLabel={tr("同步模型目录")}
          onPress={() => {
            void (async () => {
              if (!canLeaveDraft()) return;
              await wb.syncModelCatalog();
              if (canLeaveDraft()) await loadConfig(selectedId() || undefined);
            })();
          }}
        />
      </View>

      {/* 配置诊断提示（如有损坏 JSON） */}
      <If when={(config()?.diagnostics.length ?? 0) > 0}>
        {() => (
          <View
            style={{
              flexShrink: 0,
              paddingHorizontal: SPACE.xl,
              paddingVertical: SPACE.md,
              backgroundColor: p.warningBg,
              borderBottomWidth: 1,
              borderBottomColor: p.hairline,
              flexDirection: "row",
              alignItems: "center",
              gap: GAP.related,
            }}
          >
            <Icon icon={CircleAlert} size={13} style={{ color: p.warning, flexShrink: 0 }} />
            <Text style={{ flex: 1, fontSize: 11.5, lineHeight: 16, color: p.warning }}>
              {(config()?.diagnostics ?? []).map((d) => `${d.file}: ${d.message}`).join("；")}
            </Text>
          </View>
        )}
      </If>

      {/* 主体：左供应商栏 + 右详情/画廊 */}
      <If
        when={!loading()}
        else={
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: GAP.related }}>
            <Spinner p={p} size={16} />
            <Text style={{ fontSize: 12, lineHeight: 16, color: p.graphite }}>{tr("正在读取模型与供应商配置…")}</Text>
          </View>
        }
      >
        <View style={{ flex: 1, minHeight: 0, flexDirection: "row" }}>
          {/* 左列：供应商列表 */}
          <View
            style={{
              width: 204,
              flexShrink: 0,
              borderRightWidth: 1,
              borderRightColor: p.hairline,
              backgroundColor: p.paper,
              flexDirection: "column",
            }}
          >
            <View style={{ padding: SPACE.lg, gap: GAP.group, borderBottomWidth: 1, borderBottomColor: p.hairline }}>
              <View
                role="button"
                focusable
                accessible
                accessibilityLabel={tr("添加模型供应商")}
                onPress={openAddGallery}
                style={{
                  height: 30,
                  paddingHorizontal: SPACE.sm,
                  borderRadius: 8,
                  borderCurve: "continuous",
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: GAP.tight,
                  backgroundColor: addingMode() && !authOpen() ? p.brand : p.canvas,
                  borderWidth: addingMode() && !authOpen() ? 0 : 1,
                  borderColor: p.hairlineStrong,
                  ...EASE_OUT,
                }}
                hoverStyle={{ backgroundColor: addingMode() && !authOpen() ? p.brandHover : p.ashHover }}
              >
                <Icon icon={Plus} size={13} style={{ color: addingMode() && !authOpen() ? p.onBrand : p.inkStrong }} />
                <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 500, color: addingMode() && !authOpen() ? p.onBrand : p.inkStrong }}>
                  {tr("添加供应商")}
                </Text>
              </View>
              <If when={!!api.piAuth}>
                <Btn p={p} small label="pi Auth · OAuth" tone={authOpen() ? "primary" : "outline"} disabled={saving()}
                  onPress={() => {
                    if (!canLeaveDraft()) return;
                    authOpen.set(true);
                  }} />
              </If>
              <If when={!!api.commerce && !existingProviderIds().has(TOKEN_DANCE.id)}>
                <Btn p={p} small tone="ghost" label="接入 TokenDance" onPress={() => startAddPreset(TOKEN_DANCE)} />
              </If>
              <If when={providers().length >= 5}>
                <View
                  style={{
                    height: 28,
                    paddingHorizontal: SPACE.sm,
                    borderRadius: 7,
                    borderWidth: 1,
                    borderColor: p.hairline,
                    backgroundColor: p.canvas,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: GAP.tight,
                  }}
                >
                  <Icon icon={Search} size={12} style={{ color: p.mist }} />
                  <Input
                    accessibilityLabel={tr("筛选供应商")}
                    value={providerQuery()}
                    placeholder={tr("筛选供应商…")}
                    onChange={({ value }) => providerQuery.set(value)}
                    style={{
                      flex: 1,
                      height: 22,
                      backgroundColor: "transparent",
                      color: p.charcoal,
                      fontSize: 11.5,
                      lineHeight: 15,
                      placeholderColor: p.mist,
                      caretColor: p.ink,
                    }}
                  />
                </View>
              </If>
            </View>

            <Scroll style={{ flex: 1, minHeight: 0 }}>
              <View style={{ padding: SPACE.sm }}>
                <If
                  when={filteredProviders().length > 0}
                  else={
                    <View style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.lg, gap: GAP.tight, alignItems: "center" }}>
                      <Text style={{ fontSize: 12, lineHeight: 16, color: p.mist, textAlign: "center" }}>
                        {providers().length === 0 ? tr("尚未配置任何供应商") : tr("没有匹配的供应商")}
                      </Text>
                    </View>
                  }
                >
                  <List viewport="parent" estimatedItemSize={52} each={filteredProviders()} keyExtractor={(prov) => prov.id}>
                    {(prov) => {
                      const active = () => !authOpen() && !addingMode() && root()?.id === prov().id;
                      const isDef = () => rootId(defaultProviderId()) === prov().id;
                      const family = () => families().get(prov().id);
                      const status = () => providerStatusMeta(prov(), p);
                      const count = () => prov().models.length || prov().discoveredModels.length;
                      return (
                        <View
                          role="button"
                          focusable
                          accessible
                          accessibilityLabel={tr("供应商 %{name}", { name: providerDisplayName(prov().id) })}
                          onPress={() => switchProvider(prov())}
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: GAP.related,
                            paddingHorizontal: SPACE.sm,
                            paddingVertical: SPACE.sm,
                            borderRadius: 8,
                            borderCurve: "continuous",
                            backgroundColor: active() ? p.accentSoft : "transparent",
                            borderWidth: 1,
                            borderColor: active() ? p.accentBorder : "transparent",
                            ...EASE_OUT,
                          }}
                          hoverStyle={{ backgroundColor: active() ? p.accentSoft : p.ashHover }}
                        >
                          <ProviderBadge provider={prov().id} size={22} />
                          <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                              <Text
                                style={{
                                  flex: 1,
                                  fontSize: 12.5,
                                  lineHeight: 16,
                                  fontWeight: active() ? 600 : 500,
                                  color: active() ? p.inkStrong : p.charcoal,
                                  numberOfLines: 1,
                                }}
                              >
                                {providerDisplayName(prov().id)}
                              </Text>
                              <If when={isDef()}>
                                <Icon icon={StarFilled} size={10} style={{ color: p.brand, flexShrink: 0 }} />
                              </If>
                            </View>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                              <View
                                style={{
                                  width: 6,
                                  height: 6,
                                  borderRadius: 999,
                                  backgroundColor: status().color,
                                  flexShrink: 0,
                                }}
                              />
                              <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.graphite, numberOfLines: 1 }}>
                                {family() ? tr("%{count} 个分组", { count: family()!.length }) : prov().group?.disabled ? tr("已停用") :
                                  count() > 0 ? tr(count() === 1 ? "1 模型" : "%{count} 模型", { count: count() }) : tr(status().label)}
                              </Text>
                            </View>
                          </View>
                        </View>
                      );
                    }}
                  </List>
                </If>
              </View>
            </Scroll>
          </View>

          <If when={authOpen()}>
            {() => <PiAuthPanel p={p} api={api.piAuth!} onBack={() => authOpen.set(false)}
              authType={id => providers().find(item => item.id === id)?.authType}
              onCopy={code => void wb.copyText(code, tr("已复制设备码"))}
              onOpen={url => void wb.openFileLink(url)} onSaved={id => {
                authOpen.set(false);
                props.onNotice(tr("已保存 %{provider} 的 pi 凭据", { provider: id }), "success");
                void loadConfig(id);
                void wb.syncModelCatalog({ silent: true });
              }} />}
          </If>
          <If when={!authOpen()}>
          {/* 右列：预设画廊 或 供应商详情编辑器 */}
          <View style={{ flex: 1, minWidth: 0, flexDirection: "column", backgroundColor: p.canvas }}>
            <If
              when={!addingMode() && draft() !== null}
              else={
                /* 预设画廊 */
                <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
                  <View
                    style={{
                      paddingHorizontal: SPACE.xl,
                      paddingVertical: SPACE.lg,
                      gap: GAP.group,
                      borderBottomWidth: 1,
                      borderBottomColor: p.hairline,
                      backgroundColor: p.paper,
                    }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: GAP.group }}>
                      <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                        <Text style={{ fontSize: 14, lineHeight: 19, fontWeight: 600, color: p.inkStrong }}>
                          {tr("选择模型供应商")}
                        </Text>
                        <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>
                          {tr("选好预设后自动填入地址与协议，粘贴 API Key 即可使用")}
                        </Text>
                      </View>
                      <If when={draft() !== null}>
                        <Btn
                          p={p}
                          small
                          tone="ghost"
                          label={tr("返回")}
                          accessibilityLabel={tr("返回供应商详情")}
                          onPress={() => addingMode.set(false)}
                        />
                      </If>
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                      <View
                        style={{
                          flex: 1,
                          height: 30,
                          paddingHorizontal: SPACE.sm,
                          borderRadius: 7,
                          borderWidth: 1,
                          borderColor: p.hairlineStrong,
                          backgroundColor: p.canvas,
                          flexDirection: "row",
                          alignItems: "center",
                          gap: GAP.tight,
                        }}
                      >
                        <Icon icon={Search} size={13} style={{ color: p.mist }} />
                        <Input
                          accessibilityLabel={tr("搜索供应商预设")}
                          value={presetQuery()}
                          placeholder={tr("搜索 OpenAI、DeepSeek、OpenRouter、Ollama…")}
                          onChange={({ value }) => presetQuery.set(value)}
                          style={{
                            flex: 1,
                            height: 24,
                            backgroundColor: "transparent",
                            color: p.inkStrong,
                            fontSize: 12,
                            lineHeight: 16,
                            placeholderColor: p.mist,
                            caretColor: p.ink,
                          }}
                        />
                      </View>
                    </View>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, flexWrap: "wrap" }}>
                      {[
                        { id: "all" as const, label: "全部" },
                        ...PROVIDER_CATEGORIES.map((c) => ({ id: c.id, label: c.label })),
                      ].map((tab) => {
                        const active = () => presetCategory() === tab.id;
                        return (
                          <View
                            role="button"
                            focusable
                            accessible
                            accessibilityLabel={tr("预设分类 %{label}", { label: tr(tab.label) })}
                            onPress={() => presetCategory.set(tab.id)}
                            style={{
                              height: 25,
                              paddingHorizontal: SPACE.sm,
                              borderRadius: 999,
                              alignItems: "center",
                              justifyContent: "center",
                              backgroundColor: active() ? p.ink : p.ash,
                              ...EASE_OUT,
                            }}
                            hoverStyle={{ backgroundColor: active() ? p.ink : p.ashHover }}
                          >
                            <Text
                              style={{
                                fontSize: 11.5,
                                lineHeight: 15,
                                fontWeight: active() ? 600 : 500,
                                color: active() ? p.paper : p.charcoal,
                              }}
                            >
                              {tr(tab.label)}
                            </Text>
                          </View>
                        );
                      })}
                    </View>
                  </View>

                  <Scroll style={{ flex: 1, minHeight: 0 }}>
                    <View style={{ padding: SPACE.xl, flexDirection: "row", flexWrap: "wrap", gap: GAP.group }}>
                      <Each of={filteredPresets()} key={(preset) => preset.id}>
                        {(preset) => {
                          const configured = () =>
                            preset().id !== "custom" && existingProviderIds().has(preset().id.toLowerCase());
                          const site = preset().recommendedSite;
                          if (site) return (
                            <View style={{ width: "100%", flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: GAP.group,
                              padding: SPACE.md, borderRadius: RADIUS.panel, borderWidth: 1, borderColor: p.brandBorder, backgroundColor: p.brandSoft }}>
                              <Icon icon={Cat} size={TYPE.heading} style={{ color: p.brand }} />
                              <View style={{ flex: 1, minWidth: 176, gap: GAP.tight }}>
                                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                                  <Text style={{ fontSize: TYPE.body, fontWeight: 600, color: p.inkStrong }}>{tr(preset().name)}</Text>
                                  <Text style={{ fontSize: TYPE.micro, fontWeight: 600, color: p.brand }}>{tr("中转站推荐")}</Text>
                                </View>
                                <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{tr(preset().description)}</Text>
                              </View>
                              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                                <Btn p={p} small icon={ExternalLink} label="官网" accessibilityLabel={tr("访问 %{name} 官网", { name: tr(preset().name) })}
                                  onPress={() => void wb.openFileLink(site)} />
                                <Btn p={p} small label={configured() ? "查看配置" : "开始配置"} accessibilityLabel={tr("预设 %{name}", { name: tr(preset().name) })}
                                  onPress={() => startAddPreset(preset())} />
                              </View>
                            </View>
                          );
                          return (
                            <View
                              role="button"
                              focusable
                              accessible
                              accessibilityLabel={tr("预设 %{name}", { name: tr(preset().name) })}
                              onPress={() => startAddPreset(preset())}
                              style={{
                                width: 242,
                                padding: SPACE.md,
                                borderRadius: 11,
                                borderCurve: "continuous",
                                borderWidth: 1,
                                borderColor: configured() ? p.accentBorder : p.hairline,
                                backgroundColor: p.paper,
                                gap: GAP.tight,
                                ...EASE_OUT,
                              }}
                              hoverStyle={{ borderColor: p.hairlineBold, backgroundColor: p.ashHover }}
                            >
                              <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                                <ProviderBadge provider={preset().id} size={22} />
                                <Text
                                  style={{
                                    flex: 1,
                                    fontSize: 13,
                                    lineHeight: 17,
                                    fontWeight: 600,
                                    color: p.inkStrong,
                                    numberOfLines: 1,
                                  }}
                                >
                                  {tr(preset().name)}
                                </Text>
                                <If when={configured()}>
                                  <View
                                    style={{
                                      paddingHorizontal: SPACE.xs,
                                      borderRadius: 999,
                                      backgroundColor: p.successBg,
                                    }}
                                  >
                                    <Text style={{ fontSize: 10, lineHeight: 13, fontWeight: 500, color: p.success }}>
                                      {tr("已添加")}
                                    </Text>
                                  </View>
                                </If>
                              </View>
                              <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite, numberOfLines: 1 }}>
                                {tr(preset().description)}
                              </Text>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </Scroll>
                </View>
              }
            >
              {() => {
                const cur = () => draft()!;
                const resolved = computed(() => effective(cur()));
                const titleId = () => grouped() ? root()?.id ?? cur().id : cur().id;
                const groupTitle = () => cur().group?.name || tr("默认分组");
                const lockedId = () => grouped() || cur().group === null;
                const preset = () => activePreset();
                const isLocal = () => Boolean(preset()?.localNoKey);
                const isBuiltin = () => Boolean(preset()?.builtinVendor);

                return (
                  <View style={{ flex: 1, minHeight: 0, flexDirection: "column" }}>
                    {/* 供应商详情顶部操作栏 */}
                    <View
                      style={{
                        flexShrink: 0,
                        paddingHorizontal: SPACE.xl,
                        paddingVertical: SPACE.md,
                        borderBottomWidth: 1,
                        borderBottomColor: p.hairline,
                        backgroundColor: p.paper,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: GAP.group,
                      }}
                    >
                      <If when={galleryOrigin() !== null}>
                        <Btn p={p} small tone="ghost" icon={ArrowLeft} label="返回"
                          accessibilityLabel={tr("返回供应商选择")} disabled={saving()} onPress={backToGallery} />
                      </If>
                      <ProviderBadge provider={titleId() || "custom"} size={28} />
                      <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                          <Text
                            style={{
                              flexShrink: 1,
                              fontSize: 14.5,
                              lineHeight: 19,
                              fontWeight: 600,
                              color: p.inkStrong,
                              numberOfLines: 1,
                            }}
                          >
                            {titleId() ? providerDisplayName(titleId()) : tr("自定义供应商")}
                          </Text>
                          <If when={isDirty()}>
                            <View
                              style={{
                                paddingHorizontal: SPACE.xs,
                                borderRadius: 999,
                                backgroundColor: p.brandSoft,
                              }}
                            >
                              <Text style={{ fontSize: 10, lineHeight: 13, fontWeight: 600, color: p.brand }}>
                                {cur().isNew ? tr("待保存") : tr("未保存")}
                              </Text>
                            </View>
                          </If>
                        </View>
                        <Text style={{ fontSize: 11, lineHeight: 15, color: p.graphite, fontFamily: FONT_MONO, numberOfLines: 1 }}>
                          {cur().id || tr("未命名")} · {apiProtocolShort(resolved().api || preset()?.api || "")}
                        </Text>
                      </View>

                      <If when={!!root() && canGroup(root()!) && !confirmDelete()}>
                        {() => <ProviderGroupMenu p={p} title={grouped() ? groupTitle() : tr("密钥分组")} id={cur().id}
                          members={members()} candidates={candidates()} onSwitch={switchProvider} onCreate={createGroup}
                          onMerge={mergeProvider} onImport={importModels} onRename={renameGroup} />}
                      </If>
                      <If when={(!cur().isNew || child()) && isDirty()}>
                        <View
                          role="button"
                          focusable
                          accessible
                          accessibilityLabel={tr("还原未保存修改")}
                          tooltip={tip(p, tr("放弃未保存修改"))}
                          onPress={() => {
                            if (saving()) return;
                            const orig = cur().isNew ? root() : byId().get(cur().originalId);
                            if (orig) loadProviderIntoDraft(orig, !!galleryOrigin());
                          }}
                          style={{
                            width: 28,
                            height: 28,
                            borderRadius: 7,
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                          hoverStyle={{ backgroundColor: p.ashHover }}
                        >
                          <Icon icon={RotateCcw} size={13} style={{ color: p.graphite }} />
                        </View>
                      </If>

                      <If when={!cur().isNew && !families().has(cur().originalId) && !isDirty()}>
                        <If
                          when={confirmDelete()}
                          else={
                            <View
                              role="button"
                              focusable
                              accessible
                              accessibilityLabel={tr(child() ? "删除分组" : "删除供应商")}
                              tooltip={tip(p, tr(child() ? "删除该分组和独立供应商配置" : "删除该供应商配置"))}
                              onPress={() => confirmDelete.set(true)}
                              style={{
                                width: 28,
                                height: 28,
                                borderRadius: 7,
                                alignItems: "center",
                                justifyContent: "center",
                              }}
                              hoverStyle={{ backgroundColor: p.dangerBg }}
                            >
                              <Icon icon={Trash2} size={13.5} style={{ color: p.graphite }} />
                            </View>
                          }
                        >
                          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                            <Btn
                              p={p}
                              small
                              tone="danger"
                              label={tr("确认删除")}
                              disabled={saving()}
                              onPress={() => void deleteCurrentProvider()}
                            />
                            <Btn
                              p={p}
                              small
                              tone="ghost"
                              label="取消"
                              onPress={() => confirmDelete.set(false)}
                            />
                          </View>
                        </If>
                      </If>

                      <If when={!tokenDance() || !cur().isNew}>
                      <Btn
                        p={p}
                        small
                        tone={isDirty() || cur().isNew ? "primary" : "outline"}
                        icon={Check}
                        label={saving() ? tr("保存中…") : isDirty() || cur().isNew ? tr("保存") : tr("已保存")}
                        disabled={saving() || (!isDirty() && !cur().isNew)}
                        accessibilityLabel={tr("保存供应商配置")}
                        onPress={() => void saveCurrentProvider()}
                      />
                      </If>
                    </View>

                    {/* 滚动编辑区 */}
                    <Scroll style={{ flex: 1, minHeight: 0 }}>
                      <View style={{ paddingHorizontal: SPACE.xl, paddingVertical: SPACE.md, gap: GAP.block }}>
                        <If when={grouped() && cur().group !== null}>
                          <View style={{ gap: GAP.related }}>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                              <Text style={{ color: p.inkStrong, fontSize: TYPE.control }}>{tr("分组名称")}</Text>
                              <Input accessibilityLabel={tr("分组名称输入")} value={cur().group?.name ?? tr("默认分组")}
                                placeholder={tr("分组名称")} onChange={({ value }) => changeGroup({ name: value })}
                                style={{ ...inputStyle(p), flex: 1, minWidth: 0 }} />
                              <Btn p={p} small label={cur().group?.disabled ? "启用分组" : "停用分组"}
                                onPress={() => changeGroup({ disabled: !cur().group?.disabled })} />
                              <If when={child() && !!byId().get(cur().originalId)?.group}>
                                <Btn p={p} small label="解除关联" onPress={() => {
                                  if (canLeaveDraft()) updateDraft(prev => ({ ...effective(prev), group: null }));
                                }} />
                              </If>
                            </View>
                            <If when={cur().group?.disabled || cur().isNew || (child() && !byId().get(cur().originalId)?.group)}>
                              <Text style={{ fontSize: TYPE.caption, color: cur().group?.disabled ? p.warning : p.graphite }}>
                                {cur().group?.disabled ? tr("分组已停用，不参与模型选择。") : cur().isNew
                                  ? tr("请单独配置密钥。默认不共享请求头。") : tr("保存后合并为分组，原供应商标识和配置不变。")}
                              </Text>
                            </If>
                          </View>
                        </If>
                        <If when={cur().group === null}>
                          <Text style={{ fontSize: TYPE.caption, color: p.warning }}>{tr("保存后将恢复为独立供应商，保留当前生效的配置。")}</Text>
                        </If>
                        <If when={tokenDance()}>
                          {() => <TokenDancePanel p={p} api={api.commerce!} connected={cur().apiKeySource !== "none"} dirty={isDirty()}
                            onInstalled={(count) => {
                              props.onNotice(tr("已同步 TokenDance · %{count} 个模型", { count }));
                              void wb.syncModelCatalog({ silent: true });
                              void loadConfig(TOKEN_DANCE.id);
                            }} />}
                        </If>
                        <If when={!cur().isNew && cur().originalId === cur().id && !child() && cur().group !== null}>
                          {() => <ProviderNetwork wb={wb} p={p} provider={cur().originalId} />}
                        </If>
                        {/* 1. 连接与凭据 */}
                        <If when={!tokenDance()}>
                        <View
                          style={{
                            backgroundColor: p.paper,
                            borderWidth: 1,
                            borderColor: p.hairline,
                            borderRadius: 12,
                            borderCurve: "continuous",
                            paddingHorizontal: SPACE.lg,
                            paddingVertical: SPACE.md,
                            gap: GAP.group,
                          }}
                        >
                          {/* API Key 行 */}
                          <View style={{ gap: GAP.related }}>
                            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                              <Text style={{ fontSize: 12.5, lineHeight: 17, fontWeight: 600, color: p.inkStrong }}>
                                {cur().apiKeyMode === "env" ? tr("环境变量名") : tr("API 密钥")}
                              </Text>
                              <View
                                style={{
                                  flexDirection: "row",
                                  padding: SPACE.xs,
                                  borderRadius: 6,
                                  backgroundColor: p.ash,
                                  gap: GAP.tight,
                                }}
                              >
                                {[
                                  { id: "key" as const, label: "直接填写" },
                                  { id: "env" as const, label: "环境变量" },
                                ].map((mode) => {
                                  const active = () => cur().apiKeyMode === mode.id;
                                  return (
                                    <View
                                      role="button"
                                      focusable
                                      accessible
                                      accessibilityLabel={tr("密钥模式 %{label}", { label: tr(mode.label) })}
                                      onPress={() =>
                                        updateDraft((prev) => ({
                                          ...prev,
                                          apiKeyMode: mode.id,
                                          apiKey:
                                            mode.id === "env" && !prev.apiKey && preset()?.envVarHint
                                              ? preset()!.envVarHint!
                                              : prev.apiKey,
                                        }))
                                      }
                                      style={{
                                        paddingHorizontal: SPACE.sm,
                                        paddingVertical: SPACE.xs,
                                        borderRadius: 4,
                                        backgroundColor: active() ? p.paper : "transparent",
                                      }}
                                    >
                                      <Text
                                        style={{
                                          fontSize: 10.5,
                                          lineHeight: 14,
                                          fontWeight: active() ? 600 : 500,
                                          color: active() ? p.inkStrong : p.graphite,
                                        }}
                                      >
                                        {tr(mode.label)}
                                      </Text>
                                    </View>
                                  );
                                })}
                              </View>
                            </View>

                            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                              <Input
                                ref={(el) => {
                                  apiKeyInputRef = el;
                                }}
                                accessibilityLabel={tr("API 密钥输入")}
                                value={cur().apiKey}
                                masked={cur().apiKeyMode === "key" && !showApiKey()}
                                placeholder={
                                  cur().apiKeyMode === "env"
                                    ? tr(preset()?.envVarHint ?? "例如 OPENAI_API_KEY")
                                    : isLocal()
                                      ? tr("本地服务可留空")
                                      : preset()?.apiKeyPlaceholder ?? "sk-..."
                                }
                                onChange={({ value }) =>
                                  updateDraft((prev) => ({ ...prev, apiKey: value }))
                                }
                                style={{ ...inputStyle(p, true), flex: 1 }}
                              />
                              <If when={cur().apiKeyMode === "key"}>
                                <View
                                  role="button"
                                  focusable
                                  accessible
                                  accessibilityLabel={showApiKey() ? tr("隐藏密钥") : tr("显示密钥")}
                                  tooltip={tip(p, showApiKey() ? tr("隐藏密钥") : tr("显示密钥"))}
                                  onPress={() => showApiKey.set(!showApiKey())}
                                  style={{
                                    width: 31,
                                    height: 31,
                                    borderRadius: 7,
                                    borderWidth: 1,
                                    borderColor: p.hairlineStrong,
                                    backgroundColor: p.canvas,
                                    alignItems: "center",
                                    justifyContent: "center",
                                    flexShrink: 0,
                                  }}
                                  hoverStyle={{ backgroundColor: p.ashHover }}
                                >
                                  <Icon icon={showApiKey() ? EyeOff : Eye} size={13.5} style={{ color: p.graphite }} />
                                </View>
                              </If>
                            </View>

                            <If when={cur().apiKeySource === "oauth"}>
                              <Text style={{ fontSize: 11, lineHeight: 15, color: p.success }}>
                                {tr("当前已通过 OAuth 登录认证；留空保存将保留 OAuth，填写密钥则会改为 API Key。")}
                              </Text>
                            </If>
                            <If when={isLocal() && cur().apiKeySource !== "oauth"}>
                              <Text style={{ fontSize: 11, lineHeight: 15, color: p.graphite }}>
                                {tr("本地引擎默认无需 API Key，保存时会自动写入兼容占位符。")}
                              </Text>
                            </If>
                          </View>

                          {/* Base URL */}
                          <View style={{ gap: GAP.related }}>
                            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                              <Text style={{ fontSize: TYPE.control, fontWeight: 600, color: p.inkStrong }}>{tr("接口地址（Base URL）")}</Text>
                              <Inheritance field="inheritBaseUrl" label="接口地址" />
                            </View>
                            <If when={child() && cur().group?.inheritBaseUrl} else={
                            <Input
                              accessibilityLabel={tr("接口地址输入")}
                              value={cur().baseUrl}
                              placeholder={
                                isBuiltin()
                                  ? tr("默认官方地址（%{url}），自定义代理时填写", { url: preset()?.baseUrl ?? "" })
                                  : preset()?.baseUrl ?? "https://api.example.com/v1"
                              }
                              onChange={({ value }) => updateDraft((prev) => ({ ...prev, baseUrl: value }))}
                              style={inputStyle(p, true)}
                            />
                            }>
                              <Text style={{ fontFamily: FONT_MONO, fontSize: TYPE.caption, color: p.charcoal }}>{resolved().baseUrl}</Text>
                            </If>
                          </View>

                          {/* 协议选择 */}
                          <View style={{ gap: GAP.related }}>
                            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                              <Text style={{ fontSize: TYPE.control, fontWeight: 600, color: p.inkStrong }}>{tr("接口协议")}</Text>
                              <Inheritance field="inheritApi" label="接口协议" />
                            </View>
                            <If when={child() && cur().group?.inheritApi} else={
                            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.related }}>
                              <If when={isBuiltin()}>
                                <View
                                  role="button"
                                  focusable
                                  accessible
                                  accessibilityLabel={tr("协议 跟随内置")}
                                  onPress={() => updateDraft((prev) => ({ ...prev, api: "" }))}
                                  style={{
                                    paddingHorizontal: SPACE.sm,
                                    paddingVertical: SPACE.xs,
                                    borderRadius: 7,
                                    borderWidth: 1,
                                    borderColor: !cur().api ? p.accentBorder : p.hairline,
                                    backgroundColor: !cur().api ? p.accentSoft : p.canvas,
                                  }}
                                  hoverStyle={{ borderColor: p.hairlineBold }}
                                >
                                  <Text
                                    style={{
                                      fontSize: 11.5,
                                      lineHeight: 15,
                                      fontWeight: !cur().api ? 600 : 500,
                                      color: !cur().api ? p.inkStrong : p.charcoal,
                                    }}
                                  >
                                    {tr("跟随内置")}
                                  </Text>
                                </View>
                              </If>
                              {API_PROTOCOLS.map((proto) => {
                                const active = () => cur().api === proto.id;
                                return (
                                  <View
                                    role="button"
                                    focusable
                                    accessible
                                    accessibilityLabel={tr("协议 %{label}", { label: tr(proto.short) })}
                                    tooltip={tip(p, tr(proto.hint))}
                                    onPress={() => updateDraft((prev) => ({ ...prev, api: proto.id }))}
                                    style={{
                                      paddingHorizontal: SPACE.sm,
                                      paddingVertical: SPACE.xs,
                                      borderRadius: 7,
                                      borderWidth: 1,
                                      borderColor: active() ? p.accentBorder : p.hairline,
                                      backgroundColor: active() ? p.accentSoft : p.canvas,
                                    }}
                                    hoverStyle={{ borderColor: p.hairlineBold }}
                                  >
                                    <Text
                                      style={{
                                        fontSize: 11.5,
                                        lineHeight: 15,
                                        fontWeight: active() ? 600 : 500,
                                        color: active() ? p.inkStrong : p.charcoal,
                                      }}
                                    >
                                      {tr(proto.short)}
                                    </Text>
                                  </View>
                                );
                              })}
                            </View>
                            }>
                              <Text style={{ fontSize: TYPE.caption, color: p.charcoal }}>{apiProtocolShort(resolved().api) || tr("跟随内置")}</Text>
                            </If>
                          </View>
                          <If when={child()}>
                            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                              <Text style={{ fontSize: TYPE.control, fontWeight: 600, color: p.inkStrong }}>{tr("自定义请求头")}</Text>
                              <Inheritance field="inheritHeaders" label="请求头" />
                            </View>
                          </If>

                          {/* 高级选项折叠 */}
                          <View style={{ borderTopWidth: 1, borderTopColor: p.hairline, paddingTop: SPACE.md, gap: GAP.group }}>
                            <View
                              role="button"
                              focusable
                              accessible
                              accessibilityLabel={tr("切换高级选项")}
                              onPress={() => advancedOpen.set(!advancedOpen())}
                              style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}
                            >
                              <Icon
                                icon={advancedOpen() ? ChevronDown : ChevronRight}
                                size={13}
                                style={{ color: p.graphite }}
                              />
                              <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: 500, color: p.graphite }}>
                                {tr("高级选项（供应商标识与自定义请求头）")}
                              </Text>
                              <If when={resolved().headers.length > 0}>
                                <View
                                  style={{
                                    paddingHorizontal: SPACE.sm,
                                    borderRadius: 999,
                                    backgroundColor: p.ash,
                                  }}
                                >
                                  <Text style={{ fontSize: 10, lineHeight: 13, color: p.graphite }}>
                                    {tr("%{count} 请求头", { count: resolved().headers.length })}
                                  </Text>
                                </View>
                              </If>
                            </View>

                            <If when={advancedOpen()}>
                              <View style={{ gap: GAP.related }}>
                                <View style={{ gap: GAP.tight }}>
                                  <Text style={{ fontSize: 11.5, lineHeight: 16, fontWeight: 500, color: p.charcoal }}>
                                    {tr("供应商标识（写入 models.json / auth.json 的键名）")}
                                  </Text>
                                  <If when={lockedId()} else={
                                  <Input
                                    accessibilityLabel={tr("供应商标识输入")}
                                    value={cur().id}
                                    placeholder={tr("例如 deepseek、my-relay")}
                                    onChange={({ value }) => updateDraft((prev) => ({ ...prev, id: value }))}
                                    style={inputStyle(p, true, 29)}
                                  />
                                  }>
                                    <Text style={{ fontSize: TYPE.caption, fontFamily: FONT_MONO, color: p.graphite }}>{cur().id}</Text>
                                  </If>
                                </View>

                                <If when={!cur().group?.inheritHeaders}>
                                <View style={{ gap: GAP.tight }}>
                                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                                    <Text style={{ fontSize: 11.5, lineHeight: 16, fontWeight: 500, color: p.charcoal }}>
                                      {tr("自定义 HTTP 请求头")}
                                    </Text>
                                    <Btn
                                      p={p}
                                      small
                                      tone="ghost"
                                      icon={Plus}
                                      label="添加请求头"
                                      onPress={() =>
                                        updateDraft((prev) => ({
                                          ...prev,
                                          headers: [...prev.headers, { uid: nextHeaderUid++, key: "", value: "" }],
                                        }))
                                      }
                                    />
                                  </View>
                                  <Each of={cur().headers} key={(row) => String(row.uid)}>
                                    {(row) => (
                                      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                                        <Input
                                          accessibilityLabel={tr("请求头名称")}
                                          value={row().key}
                                          placeholder={tr("Header 名（如 User-Agent）")}
                                          onChange={({ value }) =>
                                            updateDraft((prev) => ({
                                              ...prev,
                                              headers: prev.headers.map((h) =>
                                                h.uid === row().uid ? { ...h, key: value } : h,
                                              ),
                                            }))
                                          }
                                          style={{ ...inputStyle(p, true, 28), width: 156 }}
                                        />
                                        <Input
                                          accessibilityLabel={tr("请求头值")}
                                          value={row().value}
                                          placeholder={tr("值")}
                                          onChange={({ value }) =>
                                            updateDraft((prev) => ({
                                              ...prev,
                                              headers: prev.headers.map((h) =>
                                                h.uid === row().uid ? { ...h, value } : h,
                                              ),
                                            }))
                                          }
                                          style={{ ...inputStyle(p, true, 28), flex: 1 }}
                                        />
                                        <View
                                          role="button"
                                          focusable
                                          accessible
                                          accessibilityLabel={tr("删除请求头")}
                                          onPress={() =>
                                            updateDraft((prev) => ({
                                              ...prev,
                                              headers: prev.headers.filter((h) => h.uid !== row().uid),
                                            }))
                                          }
                                          style={{
                                            width: 26,
                                            height: 26,
                                            borderRadius: 6,
                                            alignItems: "center",
                                            justifyContent: "center",
                                          }}
                                          hoverStyle={{ backgroundColor: p.ashHover }}
                                        >
                                          <Icon icon={X} size={12} style={{ color: p.graphite }} />
                                        </View>
                                      </View>
                                    )}
                                  </Each>
                                </View>
                                </If>
                              </View>
                            </If>
                          </View>
                        </View>

                        </If>
                        {/* 2. 模型列表管理 */}
                        <If when={!tokenDance() || !cur().isNew}>
                        <View style={{ gap: GAP.block }}>
                          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: GAP.group }}>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                              <Text style={{ fontSize: 13, lineHeight: 18, fontWeight: 600, color: p.inkStrong }}>
                                {tr("模型列表")}
                              </Text>
                              <View
                                style={{
                                  paddingHorizontal: SPACE.sm,
                                  borderRadius: 999,
                                  backgroundColor: p.ash,
                                }}
                              >
                                <Text
                                  style={{
                                    fontSize: 10.5,
                                    lineHeight: 14,
                                    color: p.graphite,
                                    fontVariant: ["tabular-nums"],
                                  }}
                                >
                                  {cur().models.length}
                                </Text>
                              </View>
                              <If when={tokenDance()}>
                                <DiscountStatus p={p} issue={() => discounts().issue} />
                              </If>
                            </View>

                            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                              <If when={!tokenDance()}>
                              <Btn
                                p={p}
                                small
                                icon={Download}
                                label={fetchBusy() ? "拉取中…" : "拉取模型"}
                                disabled={fetchBusy()}
                                accessibilityLabel="从接口拉取模型列表"
                                onPress={() => void fetchRemoteModels()}
                              />
                              </If>
                              <If when={missingPresetModels().length > 0}>
                                <Btn
                                  p={p}
                                  small
                                  icon={Sparkles}
                                  label="载入推荐"
                                  accessibilityLabel="载入推荐模型"
                                  onPress={addSuggestedModels}
                                />
                              </If>
                              <Btn
                                p={p}
                                small
                                icon={Plus}
                                label="手动添加"
                                accessibilityLabel="手动添加模型"
                                onPress={() => {
                                  addingModel.set(!addingModel());
                                  if (addingModel()) setTimeout(() => newModelInputRef?.focus(), 20);
                                }}
                              />
                            </View>
                          </View>

                          {/* 远端拉取面板 */}
                          <If when={fetchOpen()}>
                            <View
                              style={{
                                backgroundColor: p.paper,
                                borderWidth: 1,
                                borderColor: p.accentBorder,
                                borderRadius: 12,
                                borderCurve: "continuous",
                                padding: SPACE.md,
                                gap: GAP.group,
                              }}
                            >
                              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: GAP.related }}>
                                <View style={{ flex: 1, minWidth: 0, overflow: "hidden", gap: GAP.tight }}>
                                  <Text style={{ fontSize: 12.5, lineHeight: 17, fontWeight: 600, color: p.inkStrong }}>
                                    {tr("远端可用模型")}
                                  </Text>
                                  <If when={!!fetchEndpoint()}>
                                    <Text
                                      tooltip={tip(p, fetchEndpoint())}
                                      style={{
                                        fontSize: 10.5,
                                        lineHeight: 14,
                                        color: p.graphite,
                                        fontFamily: FONT_MONO,
                                        minWidth: 0,
                                        numberOfLines: 1,
                                        textOverflow: "ellipsis",
                                      }}
                                    >
                                      {fetchEndpoint()}
                                    </Text>
                                  </If>
                                </View>
                                <View
                                  role="button"
                                  focusable
                                  accessible
                                  accessibilityLabel={tr("关闭拉取面板")}
                                  onPress={() => { fetchRequest++; fetchBusy.set(false); fetchOpen.set(false); }}
                                  style={{ width: 24, height: 24, borderRadius: 6, alignItems: "center", justifyContent: "center" }}
                                  hoverStyle={{ backgroundColor: p.ashHover }}
                                >
                                  <Icon icon={X} size={13} style={{ color: p.graphite }} />
                                </View>
                              </View>

                              <If when={fetchBusy()}>
                                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, paddingVertical: SPACE.md }}>
                                  <Spinner p={p} size={14} />
                                  <Text style={{ fontSize: 12, lineHeight: 16, color: p.graphite }}>{tr("正在请求 /models 接口…")}</Text>
                                </View>
                              </If>

                              <If when={!fetchBusy() && !!fetchError()}>
                                <View
                                  style={{
                                    padding: SPACE.sm,
                                    borderRadius: 8,
                                    backgroundColor: p.dangerBg,
                                    flexDirection: "row",
                                    alignItems: "center",
                                    gap: GAP.related,
                                  }}
                                >
                                  <Icon icon={CircleAlert} size={13} style={{ color: p.danger, flexShrink: 0 }} />
                                  <Text style={{ flex: 1, fontSize: 11.5, lineHeight: 16, color: p.danger }}>{fetchError()}</Text>
                                </View>
                              </If>

                              <If when={!fetchBusy() && fetchedModels().length > 0}>
                                <View style={{ gap: GAP.related }}>
                                  <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                                    <Input
                                      accessibilityLabel={tr("过滤远端模型")}
                                      value={fetchFilter.text()}
                                      placeholder={tr("在 %{count} 个远端模型中筛选…", { count: fetchedModels().length })}
                                      onChange={({ value }) => fetchFilter.set(value, fetchedModels().length)}
                                      style={{ ...inputStyle(p, false, 28), flex: 1 }}
                                    />
                                    <Btn
                                      p={p}
                                      small
                                      tone="ghost"
                                      label="全选新模型" disabled={fetchFilter.pending()}
                                      onPress={() => {
                                        const existing = new Set(cur().models.map((m) => m.id));
                                        const next: Record<string, boolean> = { ...fetchSelected() };
                                        for (const m of filteredFetchedModels()) {
                                          if (!existing.has(m.id)) next[m.id] = true;
                                        }
                                        fetchSelected.set(next);
                                      }}
                                    />
                                    <Btn
                                      p={p}
                                      small
                                      tone="ghost"
                                      label="清空"
                                      onPress={() => fetchSelected.set({})}
                                    />
                                  </View>

                                  <Scroll style={{ maxHeight: 240 }}>
                                    <View style={{ gap: GAP.tight }}>
                                      <List viewport="parent" estimatedItemSize={29} contentStyle={{ gap: GAP.tight }} each={filteredFetchedModels()} keyExtractor={(m) => m.id}>
                                        {(m) => {
                                          const checked = () => Boolean(fetchSelected()[m().id]);
                                          const already = () => draftModelIds().has(m().id);
                                          return (
                                            <View
                                              role="button"
                                              focusable
                                              accessible
                                              accessibilityLabel={tr("选择远端模型 %{id}", { id: m().id })}
                                              onPress={() =>
                                                fetchSelected.set({
                                                  ...fetchSelected(),
                                                  [m().id]: !checked(),
                                                })
                                              }
                                              style={{
                                                flexDirection: "row",
                                                alignItems: "center",
                                                gap: GAP.related,
                                                paddingHorizontal: SPACE.sm,
                                                paddingVertical: SPACE.xs,
                                                borderRadius: 6,
                                                backgroundColor: checked() ? p.accentSoft : "transparent",
                                              }}
                                              hoverStyle={{ backgroundColor: checked() ? p.accentSoft : p.ashHover }}
                                            >
                                              <View
                                                style={{
                                                  width: 15,
                                                  height: 15,
                                                  borderRadius: 4,
                                                  borderWidth: 1,
                                                  borderColor: checked() ? p.brand : p.hairlineBold,
                                                  backgroundColor: checked() ? p.brand : "transparent",
                                                  alignItems: "center",
                                                  justifyContent: "center",
                                                  flexShrink: 0,
                                                }}
                                              >
                                                <If when={checked()}>
                                                  <Icon icon={Check} size={10} style={{ color: p.onBrand }} />
                                                </If>
                                              </View>
                                              <View style={{ flex: 1, minWidth: 0, overflow: "hidden" }}>
                                                <Text
                                                  tooltip={tip(p, m().id)}
                                                  style={{
                                                    fontSize: 12,
                                                    lineHeight: 16,
                                                    fontWeight: 500,
                                                    color: p.inkStrong,
                                                    fontFamily: FONT_MONO,
                                                    flexShrink: 1,
                                                    minWidth: 0,
                                                    numberOfLines: 1,
                                                    textOverflow: "ellipsis",
                                                  }}
                                                >
                                                  {m().id}
                                                </Text>
                                              </View>
                                              <If when={m().reasoning}>
                                                <Text style={{ fontSize: 10, lineHeight: 13, color: p.info, flexShrink: 0 }}>{tr("推理")}</Text>
                                              </If>
                                              <If when={m().input.includes("image")}>
                                                <Text style={{ fontSize: 10, lineHeight: 13, color: p.success, flexShrink: 0 }}>{tr("视觉")}</Text>
                                              </If>
                                              <If when={already()}>
                                                <Text style={{ fontSize: 10, lineHeight: 13, color: p.mist, flexShrink: 0 }}>{tr("已有")}</Text>
                                              </If>
                                            </View>
                                          );
                                        }}
                                      </List>
                                    </View>
                                  </Scroll>

                                  <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                                    <Text style={{ fontSize: 11, lineHeight: 15, color: p.graphite }}>
                                      {tr("已选 %{count} 个（已有模型的自定义名称与能力会被保留）", { count: selectedFetchCount() })}
                                    </Text>
                                    <Btn
                                      p={p}
                                      small
                                      tone="primary"
                                      label={tr("导入所选 (%{count})", { count: selectedFetchCount() })}
                                      disabled={selectedFetchCount() === 0}
                                      onPress={importSelectedRemoteModels}
                                    />
                                  </View>
                                </View>
                              </If>
                            </View>
                          </If>

                          {/* 内联手动添加模型栏 */}
                          <If when={addingModel()}>
                            <View
                              style={{
                                backgroundColor: p.paper,
                                borderWidth: 1,
                                borderColor: p.hairlineStrong,
                                borderRadius: 10,
                                padding: SPACE.md,
                                flexDirection: "row",
                                alignItems: "center",
                                gap: GAP.related,
                              }}
                            >
                              <Input
                                ref={(el) => {
                                  newModelInputRef = el;
                                }}
                                accessibilityLabel={tr("新模型 ID")}
                                value={newModelId()}
                                placeholder={tr("模型 ID（如 deepseek-reasoner）")}
                                submitBehavior="submit"
                                onSubmit={addManualModel}
                                onChange={({ value }) => newModelId.set(value)}
                                style={{ ...inputStyle(p, true, 28), flex: 1 }}
                              />
                              <Input
                                accessibilityLabel={tr("新模型显示名称")}
                                value={newModelName()}
                                placeholder={tr("显示名（可选）")}
                                submitBehavior="submit"
                                onSubmit={addManualModel}
                                onChange={({ value }) => newModelName.set(value)}
                                style={{ ...inputStyle(p, false, 28), width: 130 }}
                              />
                              <Btn
                                p={p}
                                small
                                tone="primary"
                                label="添加"
                                disabled={!newModelId().trim()}
                                onPress={addManualModel}
                              />
                              <Btn
                                p={p}
                                small
                                tone="ghost"
                                label="取消"
                                onPress={() => { addingModel.set(false); newModelId.set(""); newModelName.set(""); }}
                              />
                            </View>
                          </If>

                          <If when={cur().models.length > 0}>
                            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, flexWrap: "wrap" }}>
                              <If when={!confirmRemoval()}>
                                <View style={{ flex: 1, minWidth: CONTROL.md * 4, height: CONTROL.sm, paddingHorizontal: SPACE.sm,
                                  borderRadius: RADIUS.control, borderWidth: 1, borderColor: p.hairlineStrong, backgroundColor: p.paper,
                                  flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                                  <Icon icon={Search} size={TYPE.control} style={{ color: p.graphite }} />
                                  <Input
                                    accessibilityLabel={tr("筛选当前供应商模型")}
                                    value={modelFilter.text()}
                                    placeholder={tr("按名称或 ID 筛选模型…")}
                                    onChange={({ value }) => modelFilter.set(value, cur().models.length)}
                                    style={{ flex: 1, minWidth: 0, height: CONTROL.sm - GAP.tight, backgroundColor: "transparent",
                                      color: p.charcoal, fontSize: TYPE.caption, placeholderColor: p.mist, caretColor: p.ink }}
                                  />
                                </View>
                                <If when={!selectingModels()}>
                                  <Btn p={p} small label="批量删除" icon={SquareCheck} disabled={saving()}
                                    onPress={() => { editingModelId.set(null); selectedModels.set(new Set()); }} />
                                  <Btn p={p} small tone="ghost" label="清空模型" icon={Trash2} disabled={saving()}
                                    onPress={() => confirmRemoval.set("all")} />
                                </If>
                                <If when={selectingModels()}>
                                  <Btn p={p} small tone="ghost" disabled={modelFilter.pending() || !filteredDraftModels().length || saving()}
                                    label={allMatchesSelected() ? "取消全选" : modelFilter.query() ? "全选匹配项" : "全选"}
                                    onPress={() => toggleModels(filteredDraftModels().map(m => m.id), !allMatchesSelected())} />
                                  <Btn p={p} small tone="danger" label={tr("删除所选 (%{count})", { count: selectedCount() })}
                                    disabled={!selectedCount() || saving()} onPress={() => confirmRemoval.set("selected")} />
                                  <Btn p={p} small label="取消" accessibilityLabel="取消批量删除" onPress={resetModelSelection} />
                                </If>
                              </If>
                              <If when={!!confirmRemoval()}>
                                <Text style={{ flex: 1, minWidth: CONTROL.md * 4, fontSize: TYPE.caption, color: p.charcoal }}>
                                  {confirmRemoval() === "all"
                                    ? tr("清空当前列表的全部 %{count} 个模型？保存后生效。", { count: cur().models.length })
                                    : tr("删除选中的 %{count} 个模型？保存后生效。", { count: selectedCount() })}
                                </Text>
                                <Btn p={p} small label="取消" accessibilityLabel="取消移除模型" onPress={() => confirmRemoval.set(null)} />
                                <Btn p={p} small tone="danger" label={confirmRemoval() === "all" ? "确认清空" : "确认删除"}
                                  disabled={saving()} onPress={confirmModelRemoval} />
                              </If>
                            </View>
                          </If>

                          {/* 自定义模型卡片列表 */}
                          <If
                            when={filteredDraftModels().length > 0}
                            else={
                              <If
                                when={cur().models.length === 0 && cur().discoveredModels.length > 0}
                                else={
                                  <View
                                    style={{
                                      backgroundColor: p.paper,
                                      borderWidth: 1,
                                      borderColor: p.hairline,
                                      borderRadius: 12,
                                      paddingVertical: SPACE.xl,
                                      paddingHorizontal: SPACE.lg,
                                      alignItems: "center",
                                      gap: GAP.related,
                                    }}
                                  >
                                    <Text style={{ fontSize: 12.5, lineHeight: 17, color: p.graphite }}>
                                      {cur().models.length === 0 ? tr("还没有配置模型") : tr("没有匹配的模型")}
                                    </Text>
                                    <If when={cur().models.length === 0}>
                                      <View style={{ flexDirection: "row", gap: GAP.related }}>
                                        <Btn
                                          p={p}
                                          small
                                          icon={Download}
                                          label="拉取远端模型"
                                          onPress={() => void fetchRemoteModels()}
                                        />
                                        <Btn
                                          p={p}
                                          small
                                          icon={Plus}
                                          label="手动添加"
                                          onPress={() => {
                                            addingModel.set(true);
                                            setTimeout(() => newModelInputRef?.focus(), 20);
                                          }}
                                        />
                                      </View>
                                    </If>
                                  </View>
                                }
                              >
                                <View
                                  style={{
                                    backgroundColor: p.paper,
                                    borderWidth: 1,
                                    borderColor: p.hairline,
                                    borderRadius: 12,
                                    overflow: "hidden",
                                  }}
                                >
                                  <View
                                    style={{
                                      paddingHorizontal: SPACE.md,
                                      paddingVertical: SPACE.sm,
                                      borderBottomWidth: 1,
                                      borderBottomColor: p.hairline,
                                      backgroundColor: p.canvas,
                                    }}
                                  >
                                    <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite }}>
                                      {tr("使用 pi 内置模型目录（%{count} 个），可直接设为默认、测速，或点「自定义」覆写名称与参数", { count: cur().discoveredModels.length })}
                                    </Text>
                                  </View>
                                  <Each of={cur().discoveredModels.slice(0, 24)} key={(m) => m.id}>
                                    {(m, idx) => {
                                      const isDef = () => defaultProviderId() === cur().id && defaultModelId() === m().id;
                                      const tKey = () => `${cur().id}/${m().id}`;
                                      const tState = () => testStates()[tKey()];
                                      return (
                                        <View
                                          style={{
                                            paddingHorizontal: SPACE.md,
                                            paddingVertical: SPACE.sm,
                                            borderTopWidth: idx() === 0 ? 0 : 1,
                                            borderTopColor: p.hairline,
                                            flexDirection: "row",
                                            alignItems: "center",
                                            gap: GAP.related,
                                          }}
                                        >
                                          <View style={{ flex: 1, minWidth: 0, overflow: "hidden", gap: GAP.tight }}>
                                            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, minWidth: 0, overflow: "hidden" }}>
                                              <Text
                                                tooltip={tip(p, m().name || m().id)}
                                                style={{
                                                  fontSize: 12.5,
                                                  lineHeight: 17,
                                                  fontWeight: 500,
                                                  color: p.inkStrong,
                                                  flexShrink: 1,
                                                  minWidth: 0,
                                                  numberOfLines: 1,
                                                  textOverflow: "ellipsis",
                                                }}
                                              >
                                                {m().name || m().id}
                                              </Text>
                                              <If when={isDef()}>
                                                <View style={{ paddingHorizontal: SPACE.xs, borderRadius: 4, backgroundColor: p.brandSoft, flexShrink: 0 }}>
                                                  <Text style={{ fontSize: 10, lineHeight: 13, fontWeight: 600, color: p.brand }}>{tr("默认")}</Text>
                                                </View>
                                              </If>
                                              <If when={tState()?.status === "ok"}>
                                                <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.success, fontVariant: ["tabular-nums"], flexShrink: 0 }}>
                                                  ✓ {(tState() as { latencyMs: number }).latencyMs}ms
                                                </Text>
                                              </If>
                                              <If when={tState()?.status === "error"}>
                                                <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.danger, numberOfLines: 1, flexShrink: 0 }}>
                                                  {tr("× 失败")}
                                                </Text>
                                              </If>
                                            </View>
                                            <Text
                                              tooltip={tip(p, m().id)}
                                              style={{
                                                fontSize: 11,
                                                lineHeight: 14,
                                                color: p.graphite,
                                                fontFamily: FONT_MONO,
                                                minWidth: 0,
                                                numberOfLines: 1,
                                                textOverflow: "ellipsis",
                                              }}
                                            >
                                              {m().id}
                                            </Text>
                                          </View>
                                          <Btn
                                            p={p}
                                            small
                                            tone="ghost"
                                            icon={Play}
                                            label={tState()?.status === "running" ? "测试中" : "测试"}
                                            disabled={tState()?.status === "running"}
                                            onPress={() => void runModelTest(m().id)}
                                          />
                                          <Btn
                                            p={p}
                                            small
                                            tone="ghost"
                                            label={isDef() ? "已默认" : "设为默认"}
                                            disabled={isDef() || cur().group?.disabled}
                                            onPress={() => void setDefaultModel(cur().id, m().id)}
                                          />
                                          <Btn
                                            p={p}
                                            small
                                            tone="outline"
                                            label="自定义"
                                            onPress={() => promoteDiscoveredModel(m())}
                                          />
                                        </View>
                                      );
                                    }}
                                  </Each>
                                </View>
                              </If>
                            }
                          >
                            <View
                              style={{
                                backgroundColor: p.paper,
                                borderWidth: 1,
                                borderColor: p.hairline,
                                borderRadius: 12,
                                borderCurve: "continuous",
                                overflow: "hidden",
                              }}
                            >
                              <List viewport="parent" estimatedItemSize={52} each={filteredDraftModels()} keyExtractor={(m) => m.id}>
                                {(m, idx) => {
                                  const isDef = () => defaultProviderId() === cur().id && defaultModelId() === m().id;
                                  const isEditing = () => editingModelId() === m().id;
                                  const checked = () => selectedModels()?.has(m().id) ?? false;
                                  const hasVision = () => m().input.includes("image");
                                  const tKey = () => `${cur().id.trim()}/${m().id}`;
                                  const tState = () => testStates()[tKey()];
                                  const capacityText = () => {
                                    const parts: string[] = [];
                                    const cw = formatTokensCompact(m().contextWindow);
                                    const mt = formatTokensCompact(m().maxTokens);
                                    if (cw) parts.push(tr("%{tokens} 上下文", { tokens: cw }));
                                    if (mt) parts.push(tr("%{tokens} 输出", { tokens: mt }));
                                    return parts.join(" · ");
                                  };

                                  return (
                                    <View
                                      style={{
                                        borderTopWidth: idx() === 0 ? 0 : 1,
                                        borderTopColor: p.hairline,
                                      }}
                                    >
                                      <View
                                        role={selectingModels() ? "checkbox" : undefined}
                                        focusable={selectingModels() || undefined}
                                        accessible={selectingModels() || undefined}
                                        accessibilityLabel={selectingModels() ? tr("选择模型 %{id}", { id: m().id }) : undefined}
                                        onPress={selectingModels() ? () => toggleModels([m().id], !checked()) : undefined}
                                        style={{
                                          backgroundColor: checked() ? p.accentSoft : "transparent",
                                          paddingHorizontal: SPACE.md,
                                          paddingVertical: SPACE.sm,
                                          flexDirection: "row",
                                          alignItems: "center",
                                          gap: GAP.group,
                                        }}
                                      >
                                        <If when={selectingModels()}>
                                          <Icon icon={checked() ? SquareCheck : Square} size={SPACE.lg} style={{ color: checked() ? p.brand : p.graphite }} />
                                        </If>
                                        <View style={{ flex: 1, minWidth: 0, overflow: "hidden", gap: GAP.tight }}>
                                          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, minWidth: 0, overflow: "hidden" }}>
                                            <Text
                                              tooltip={tip(p, m().name || m().id)}
                                              style={{
                                                fontSize: 12.5,
                                                lineHeight: 17,
                                                fontWeight: 500,
                                                color: p.inkStrong,
                                                flexShrink: 1,
                                                minWidth: 0,
                                                numberOfLines: 1,
                                                textOverflow: "ellipsis",
                                              }}
                                            >
                                              {m().name || m().id}
                                            </Text>
                                            <DiscountLabel p={p} percent={() => tokenDance() ? discounts().prices[m().id] : undefined} />
                                            <If when={isDef()}>
                                              <View
                                                style={{
                                                  paddingHorizontal: SPACE.xs,
                                                  borderRadius: 4,
                                                  backgroundColor: p.brandSoft,
                                                  flexShrink: 0,
                                                }}
                                              >
                                                <Text style={{ fontSize: 10, lineHeight: 13, fontWeight: 600, color: p.brand }}>
                                                  {tr("默认")}
                                                </Text>
                                              </View>
                                            </If>
                                            <If when={tState()?.status === "ok"}>
                                              <Text
                                                style={{
                                                  fontSize: 10.5,
                                                  lineHeight: 14,
                                                  fontWeight: 500,
                                                  color: p.success,
                                                  fontVariant: ["tabular-nums"],
                                                  flexShrink: 0,
                                                }}
                                              >
                                                ✓ {(tState() as { latencyMs: number }).latencyMs}ms
                                              </Text>
                                            </If>
                                          </View>
                                          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, minWidth: 0, overflow: "hidden" }}>
                                            <If when={Boolean(m().name && m().name !== m().id)}>
                                              <Text
                                                tooltip={tip(p, m().id)}
                                                style={{
                                                  fontSize: 11,
                                                  lineHeight: 14,
                                                  color: p.graphite,
                                                  fontFamily: FONT_MONO,
                                                  flexShrink: 1,
                                                  minWidth: 0,
                                                  numberOfLines: 1,
                                                  textOverflow: "ellipsis",
                                                }}
                                              >
                                                {m().id}
                                              </Text>
                                            </If>
                                            <If when={!!capacityText()}>
                                              <Text
                                                style={{
                                                  fontSize: 10.5,
                                                  lineHeight: 14,
                                                  color: p.mist,
                                                  fontVariant: ["tabular-nums"],
                                                  flexShrink: 0,
                                                  numberOfLines: 1,
                                                }}
                                              >
                                                {capacityText()}
                                              </Text>
                                            </If>
                                          </View>
                                        </View>

                                        <If when={!selectingModels()}>
                                        {/* 一键切换能力胶囊 */}
                                        <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related, flexShrink: 0 }}>
                                          <View
                                            role="button"
                                            focusable
                                            accessible
                                            accessibilityLabel={tr("切换推理能力 %{id}", { id: m().id })}
                                            tooltip={tip(p, m().reasoning ? tr("支持思考推理（点击关闭）") : tr("不支持推理（点击开启）"))}
                                            onPress={() =>
                                              updateModel(m().id, (prev) => ({ ...prev, reasoning: !prev.reasoning,
                                                defaultThinkingLevel: prev.reasoning && prev.defaultThinkingLevel ? null : prev.defaultThinkingLevel }))
                                            }
                                            style={{
                                              height: 22,
                                              paddingHorizontal: SPACE.sm,
                                              borderRadius: 5,
                                              flexDirection: "row",
                                              alignItems: "center",
                                              gap: GAP.tight,
                                              borderWidth: 1,
                                              borderColor: m().reasoning ? "rgba(29,78,216,0.28)" : p.hairline,
                                              backgroundColor: m().reasoning ? "rgba(29,78,216,0.09)" : "transparent",
                                            }}
                                            hoverStyle={{ borderColor: p.hairlineBold }}
                                          >
                                            <Icon icon={Brain} size={11} style={{ color: m().reasoning ? p.info : p.mist }} />
                                            <Text style={{ fontSize: 10.5, lineHeight: 14, color: m().reasoning ? p.info : p.mist }}>
                                              {tr("推理")}
                                            </Text>
                                          </View>
                                          <View
                                            role="button"
                                            focusable
                                            accessible
                                            accessibilityLabel={tr("切换视觉能力 %{id}", { id: m().id })}
                                            tooltip={tip(p, hasVision() ? tr("支持图片输入（点击关闭）") : tr("纯文本模型（点击开启图片输入）"))}
                                            onPress={() =>
                                              updateModel(m().id, (prev) => ({
                                                ...prev,
                                                input: prev.input.includes("image") ? ["text"] : ["text", "image"],
                                              }))
                                            }
                                            style={{
                                              height: 22,
                                              paddingHorizontal: SPACE.sm,
                                              borderRadius: 5,
                                              flexDirection: "row",
                                              alignItems: "center",
                                              gap: GAP.tight,
                                              borderWidth: 1,
                                              borderColor: hasVision() ? "rgba(21,128,61,0.28)" : p.hairline,
                                              backgroundColor: hasVision() ? p.successBg : "transparent",
                                            }}
                                            hoverStyle={{ borderColor: p.hairlineBold }}
                                          >
                                            <Icon icon={ImageIcon} size={11} style={{ color: hasVision() ? p.success : p.mist }} />
                                            <Text style={{ fontSize: 10.5, lineHeight: 14, color: hasVision() ? p.success : p.mist }}>
                                              {tr("视觉")}
                                            </Text>
                                          </View>
                                        </View>

                                        {/* 行操作图标组 */}
                                        <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight, flexShrink: 0 }}>
                                          <View
                                            role="button"
                                            focusable
                                            accessible
                                            accessibilityLabel={tr("测试模型 %{id}", { id: m().id })}
                                            tooltip={tip(p, tr("发送真实探针测试该模型连通性"))}
                                            onPress={() => {
                                              if (tState()?.status !== "running") void runModelTest(m().id, m());
                                            }}
                                            style={{
                                              width: 26,
                                              height: 26,
                                              borderRadius: 6,
                                              alignItems: "center",
                                              justifyContent: "center",
                                            }}
                                            hoverStyle={{ backgroundColor: p.ashHover }}
                                          >
                                            <If when={tState()?.status === "running"} else={<Icon icon={Play} size={12} style={{ color: p.graphite }} />}>
                                              <Spinner p={p} size={12} />
                                            </If>
                                          </View>
                                          <View
                                            role="button"
                                            focusable
                                            accessible
                                            accessibilityLabel={tr("设为默认模型 %{id}", { id: m().id })}
                                            disabled={!!cur().group?.disabled}
                                            tooltip={tip(p, cur().group?.disabled ? tr("分组已停用") : isDef() ? tr("已是默认模型") : tr("设为默认模型"))}
                                            onPress={() => {
                                              if (!isDef()) void setDefaultModel(cur().id.trim(), m().id);
                                            }}
                                            style={{
                                              width: 26,
                                              height: 26,
                                              borderRadius: 6,
                                              alignItems: "center",
                                              justifyContent: "center",
                                            }}
                                            hoverStyle={{ backgroundColor: p.ashHover }}
                                          >
                                            <Icon
                                              icon={isDef() ? StarFilled : Star}
                                              size={12.5}
                                              style={{ color: cur().group?.disabled ? p.mist : isDef() ? p.brand : p.graphite }}
                                            />
                                          </View>
                                          <View
                                            role="button"
                                            focusable
                                            accessible
                                            accessibilityLabel={tr("编辑模型 %{id}", { id: m().id })}
                                            tooltip={tip(p, tr("编辑显示名、容量与费率"))}
                                            onPress={() => editingModelId.set(isEditing() ? null : m().id)}
                                            style={{
                                              width: 26,
                                              height: 26,
                                              borderRadius: 6,
                                              alignItems: "center",
                                              justifyContent: "center",
                                              backgroundColor: isEditing() ? p.accentSoft : "transparent",
                                            }}
                                            hoverStyle={{ backgroundColor: isEditing() ? p.accentSoft : p.ashHover }}
                                          >
                                            <Icon icon={Pencil} size={12} style={{ color: isEditing() ? p.inkStrong : p.graphite }} />
                                          </View>
                                          <View
                                            role="button"
                                            focusable
                                            accessible
                                            accessibilityLabel={tr("删除模型 %{id}", { id: m().id })}
                                            tooltip={tip(p, tr("从列表移除"))}
                                            onPress={() => removeModels(new Set([m().id]))}
                                            style={{
                                              width: 26,
                                              height: 26,
                                              borderRadius: 6,
                                              alignItems: "center",
                                              justifyContent: "center",
                                            }}
                                            hoverStyle={{ backgroundColor: p.dangerBg }}
                                          >
                                            <Icon icon={Trash2} size={12} style={{ color: p.graphite }} />
                                          </View>
                                        </View>
                                        </If>
                                      </View>

                                      {/* 探针失败明细 */}
                                      <If when={tState()?.status === "error"}>
                                        <View
                                          style={{
                                            marginHorizontal: SPACE.md,
                                            marginBottom: SPACE.sm,
                                            paddingHorizontal: SPACE.sm,
                                            paddingVertical: SPACE.xs,
                                            borderRadius: 7,
                                            backgroundColor: p.dangerBg,
                                            flexDirection: "row",
                                            alignItems: "center",
                                            gap: GAP.tight,
                                          }}
                                        >
                                          <Icon icon={CircleAlert} size={12} style={{ color: p.danger, flexShrink: 0 }} />
                                          <Text style={{ flex: 1, fontSize: 11, lineHeight: 15, color: p.danger }}>
                                            {(tState() as { error: string }).error}
                                          </Text>
                                        </View>
                                      </If>

                                      {/* 展开的模型详情编辑器 */}
                                      <If when={isEditing()}>
                                        <View
                                          style={{
                                            paddingHorizontal: SPACE.md,
                                            paddingVertical: SPACE.md,
                                            backgroundColor: p.canvas,
                                            borderTopWidth: 1,
                                            borderTopColor: p.hairline,
                                            gap: GAP.group,
                                          }}
                                        >
                                          <View style={{ flexDirection: "row", gap: GAP.related }}>
                                            <View style={{ flex: 1, gap: GAP.tight }}>
                                              <Text style={{ fontSize: 11, lineHeight: 14, color: p.graphite }}>{tr("显示名称")}</Text>
                                              <Input
                                                accessibilityLabel={tr("模型显示名称")}
                                                value={m().name}
                                                placeholder={tr("留空则显示模型 ID")}
                                                onChange={({ value }) =>
                                                  updateModel(m().id, (prev) => ({ ...prev, name: value }))
                                                }
                                                style={inputStyle(p, false, 28)}
                                              />
                                            </View>
                                            <View style={{ flex: 1, gap: GAP.tight }}>
                                              <Text style={{ fontSize: 11, lineHeight: 14, color: p.graphite }}>{tr("上下文窗口")}</Text>
                                              <Input
                                                accessibilityLabel={tr("上下文窗口")}
                                                value={m().contextWindow ? String(m().contextWindow) : ""}
                                                placeholder={tr("如 128000 或 200k")}
                                                onChange={({ value }) =>
                                                  updateModel(m().id, (prev) => ({
                                                    ...prev,
                                                    contextWindow: parseOptionalInt(value),
                                                  }))
                                                }
                                                style={inputStyle(p, true, 28)}
                                              />
                                            </View>
                                            <View style={{ flex: 1, gap: GAP.tight }}>
                                              <Text style={{ fontSize: 11, lineHeight: 14, color: p.graphite }}>{tr("最大输出")}</Text>
                                              <Input
                                                accessibilityLabel={tr("最大输出")}
                                                value={m().maxTokens ? String(m().maxTokens) : ""}
                                                placeholder={tr("如 16384 或 64k")}
                                                onChange={({ value }) =>
                                                  updateModel(m().id, (prev) => ({
                                                    ...prev,
                                                    maxTokens: parseOptionalInt(value),
                                                  }))
                                                }
                                                style={inputStyle(p, true, 28)}
                                              />
                                            </View>
                                          </View>

                                          <ModelCapabilityEditor
                                            p={p} model={m} provider={() => cur().id}
                                            references={references}
                                            update={(change) => updateModel(m().id, change)}
                                          />

                                          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                                            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
                                              <Text style={{ fontSize: 11, lineHeight: 14, color: p.graphite }}>{tr("协议覆盖：")}</Text>
                                              {[
                                                { id: "", label: "跟随供应商" },
                                                ...API_PROTOCOLS.map((x) => ({ id: x.id, label: x.short })),
                                              ].map((opt) => {
                                                const active = () => (m().api || "") === opt.id;
                                                return (
                                                  <View
                                                    role="button"
                                                    focusable
                                                    accessible
                                                    accessibilityLabel={tr("模型协议 %{label}", { label: tr(opt.label) })}
                                                    onPress={() => updateModel(m().id, (prev) => ({ ...prev, api: opt.id }))}
                                                    style={{
                                                      paddingHorizontal: SPACE.sm,
                                                      paddingVertical: SPACE.xs,
                                                      borderRadius: 5,
                                                      borderWidth: 1,
                                                      borderColor: active() ? p.accentBorder : p.hairline,
                                                      backgroundColor: active() ? p.accentSoft : p.paper,
                                                    }}
                                                  >
                                                    <Text style={{ fontSize: 10.5, lineHeight: 14, color: active() ? p.inkStrong : p.graphite }}>
                                                      {tr(opt.label)}
                                                    </Text>
                                                  </View>
                                                );
                                              })}
                                            </View>
                                            <Btn
                                              p={p}
                                              small
                                              tone="ghost"
                                              label="收起"
                                              onPress={() => editingModelId.set(null)}
                                            />
                                          </View>
                                        </View>
                                      </If>
                                    </View>
                                  );
                                }}
                              </List>
                            </View>
                          </If>
                        </View>
                        </If>
                      </View>
                    </Scroll>
                  </View>
                );
              }}
            </If>
          </View>
          </If>
        </View>
      </If>
    </View>
    }>
      {() => <RoutingGatewayPanel p={p} wb={wb} providers={providers()} api={api === coreApi ? routingGatewayApi : undefined} onBack={() => routingGatewayOpen.set(false)} />}
    </If>
  );
}
