import promptLibrary from "../../examples/ui-plugins/prompts.json";
import projectNotes from "../../examples/ui-plugins/project-notes.json";
import workOverview from "../../examples/ui-plugins/work-overview.json";
import { tr } from "../i18n";
import { cleanup, reduceMotion, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { ArrowLeft, BookOpen, Check, ChevronRight, Copy, LayoutTemplate, PackageCheck, RefreshCw, Settings, Sparkles } from "nsh-icon-lucide";
import { Icon } from "../icon";
import { Toggle } from "../SettingsToggle";
import { CONTROL, EASE_OUT, FONT_MONO, FONT_SANS, GAP, RADIUS, SPACE, TYPE, type Palette } from "../theme";
import { inputStyle } from "../SettingsControls";
import type { Workbench } from "../workbench";
import { AppearancePluginCard } from "./AppearancePluginCard";
import { APPEARANCE_PLUGIN, preference, type Plugin } from "./registry";
import { AI_PLUGIN_IDS, type AiPluginId, type AiPluginPreference } from "./aiWorkflows";
import { ProfileSettings } from "./ProfileSettings";
import { shortcutLabel } from "./actions";
import { type PluginSetting } from "./contributions";
import type { FieldValues } from "./pluginValues";

const pluginTemplate = () => `{
  "apiVersion": 1,
  "id": "custom.ocean",
  "name": ${JSON.stringify(tr("深海主题"))},
  "description": ${JSON.stringify(tr("使用蓝色强调色，可选开发标记或静态标签。"))},
  "choices": [
    {
      "id": "ocean", "label": ${JSON.stringify(tr("深海蓝"))},
      "colors": { "brand": "#2563EB", "onBrand": "#FFFFFF" },
      "titleBadge": "DEV"
    },
    {
      "id": "calm", "label": ${JSON.stringify(tr("静态标签"))},
      "colors": { "brand": "#2563EB" },
      "motion": { "tab": "off" }
    }
  ]
}`;

const CAPABILITIES = [
  {
    key: "colors", title: "主题配色",
    desc: "用 #RRGGBB 格式指定颜色，例如 #2563EB。未填写的颜色沿用当前配色。",
    items: ["brand 强调色", "brandHover 悬停色", "onBrand 强调色上的文字", "brandSoft 浅色底", "brandBorder 边框", "rail 侧栏", "canvas 工作区", "paper 面板"],
  },
  {
    key: "motion", title: "界面动效",
    desc: "每项可选 off（关闭）、normal（一般）或 ultimate（极致）。请将「外观」中的「界面动效」设为一般或极致。系统开启「减少动态效果」时不播放动画。",
    items: ["typing 输入与光标", "window 窗口与弹窗", "tab 标签与抽屉切换"],
  },
  {
    key: "titleBadge", title: "标题栏徽标",
    desc: "在主窗口标题栏显示一行文字，最多 16 个字符，可用来区分工作环境。",
    items: ["DEV", "WORK"],
  },
] as const;

const DEV_STEPS = [
  "复制模板，在上方插件目录中保存为 ocean.json，使用 UTF-8 编码。每个文件只放一个插件。",
  "修改 id 和名称，再编辑 choices 中的选项。用 brand 设置强调色，用 titleBadge 将 DEV 换成自己的标记。",
  "点击「重新扫描」，返回插件列表，打开新插件并启用，选择所需效果。修改或移除文件后再次扫描，无需重启。",
];

const DEV_RULES = [
  "保留模板中的 5 个顶层字段，apiVersion 固定为 1。每个插件提供 1–8 个选项，每项都要有 id、label 和至少一种开放能力。",
  "插件 id 不能重复，同一插件内的选项 id 也不能重复。id 以小写字母开头，限小写字母、数字、点和短横线，最长 64 个字符。不能使用 constructor 或 prototype，插件 id 也不能以 pideck. 开头。",
  "name、description 和 label 分别最多 32、120 和 24 个字符。未知字段或无效值会使整个文件被跳过，请根据目录下方的提示修改。",
  "先应用内置插件，再按文件名升序应用本地插件。多个插件修改同一项时，最后应用的值生效。",
  "只读取目录顶层的普通 JSON 文件，跳过链接。目录最多 256 项，最多扫描 64 个文件，单个文件不超过 64 KiB，合计不超过 1 MiB。",
];

export const pluginCopy = {
  category: {
    get label() { return tr("插件系统"); },
    get title() { return tr("插件系统"); },
    get hint() { return tr("调整外观、字体与布局，管理本地插件"); },
    get subtitle() { return tr("管理内置与本地插件，选择插件查看说明和设置"); },
  },
  installed: "已安装插件",
  local: "本地插件目录",
  localDesc: "把 JSON 文件放入此目录，再点击「重新扫描」。如果目录不存在，请先创建。",
  capabilities: "开放能力",
  capabilitiesDesc: "每个选项可组合以下三类设置。本地插件不能执行脚本、加载动态库或调用宿主命令。",
  guide: "如何开发自定义插件",
  guideDesc: "从「深海主题」示例开始，创建自己的第一个插件。",
  builtin: "内置",
  enabled: "已启用",
  disabled: "已停用",
  reload: "重新扫描",
  copyPath: "复制路径",
  copyTemplate: "复制模板",
  copied: "已复制",
  exampleTitle: "清单示例（ocean.json）",
  rulesTitle: "字段规范与安全边界",
  reduced: "系统已开启减少动态效果，动效暂不播放。",
  get template() { return pluginTemplate(); },
  directory: (path?: string) => (path ? path + (path.includes("\\") ? "\\" : "/") + "ui-plugins" : ""),
  toggle: (name: string) => tr("启用%{name}", { name }),
};

function SectionHeader(props: { p: Palette; title: string; desc: string; right?: ReturnType<typeof ActionButton> }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", gap: GAP.group }}>
      <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
        <Text style={{ fontFamily: FONT_SANS, fontSize: TYPE.control, lineHeight: 18, fontWeight: 600, color: props.p.inkStrong }}>
          {tr(props.title)}
        </Text>
        <Text style={{ fontFamily: FONT_SANS, fontSize: TYPE.caption, lineHeight: 17, color: props.p.graphite }}>
          {tr(props.desc)}
        </Text>
      </View>
      {props.right ?? null}
    </View>
  );
}

function ActionButton(props: {
  p: Palette;
  label: string;
  accessibilityLabel?: string;
  icon: typeof Copy;
  disabled?: boolean;
  onPress: () => void;
}) {
  const { p } = props;
  return (
    <View
      accessible
      focusable={!props.disabled}
      accessibilityState={{ disabled: !!props.disabled }}
      role="button"
      accessibilityLabel={props.accessibilityLabel ?? tr(props.label)}
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      style={{
        height: CONTROL.sm,
        paddingHorizontal: SPACE.md,
        borderRadius: RADIUS.control,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: p.hairlineStrong,
        backgroundColor: p.paper,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: GAP.tight,
        flexShrink: 0,
        opacity: props.disabled ? 0.45 : 1,
        ...EASE_OUT,
      }}
      hoverStyle={{ backgroundColor: props.disabled ? p.paper : p.ashHover }}
      activeStyle={{ backgroundColor: props.disabled ? p.paper : p.ashActive }}
    >
      <Icon icon={props.icon} size={13} style={{ color: p.graphite }} />
      <Text style={{ fontFamily: FONT_SANS, fontSize: TYPE.caption, fontWeight: 500, color: p.charcoal }}>
        {tr(props.label)}
      </Text>
    </View>
  );
}

function AiPluginEditor(props: { wb: Workbench; p: Palette; id: AiPluginId }) {
  const { wb, p, id } = props;
  const ai = wb.plugins.ai;
  const pref = () => ai.pref(id);
  const provider = signal(pref().model?.provider ?? "");
  const modelId = signal(pref().model?.id ?? "");
  const prompt = signal(pref().prompt || ai.defaultPrompt(id));
  const models = () => ai.models(wb.aiModelOptions());
  const options = () => models().map(m => `${m.provider}/${m.id}`).slice(0, 12).join(" · ");
  const save = (patch: Partial<AiPluginPreference>) => {
    const next = { ...pref(), ...patch };
    void ai.save(id, next);
  };
  return (
    <View style={{ gap: GAP.related, paddingTop: SPACE.sm }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
        <Text style={{ flex: 1, fontSize: TYPE.caption, color: p.graphite }}>{tr("选择模型；留空使用 Pi 默认模型")}</Text>
        <View role="button" accessible focusable accessibilityLabel={tr("保存 AI 插件设置")} onPress={() => save({ model: provider().trim() && modelId().trim() ? { provider: provider().trim(), id: modelId().trim() } : null, prompt: prompt() })}
          style={{ paddingHorizontal: SPACE.md, height: CONTROL.sm, justifyContent: "center", borderRadius: RADIUS.control, backgroundColor: p.brand }}>
          <Text style={{ color: p.onBrand, fontSize: TYPE.caption }}>{tr("保存设置")}</Text>
        </View>
      </View>
      <Text style={{ fontSize: TYPE.micro, color: p.mist }}>{options()}</Text>
      <View style={{ flexDirection: "row", gap: GAP.related }}>
        <Input value={provider()} onChange={({ value }) => provider.set(value)} placeholder={tr("供应商 ID")} style={{ ...inputStyle(p), flex: 1 }} />
        <Input value={modelId()} onChange={({ value }) => modelId.set(value)} placeholder={tr("模型 ID")} style={{ ...inputStyle(p), flex: 2 }} />
      </View>
      <Input multiline value={prompt()} onChange={({ value }) => prompt.set(value)} placeholder={tr("提示词")} accessibilityLabel={tr("提示词")} style={{ ...inputStyle(p), height: 88, paddingVertical: SPACE.sm }} />
      <View role="button" accessible focusable accessibilityLabel={tr("恢复内置提示词")} onPress={() => prompt.set(ai.defaultPrompt(id))}>
        <Text style={{ fontSize: TYPE.caption, color: p.brand }}>{tr("恢复内置提示词")}</Text>
      </View>
    </View>
  );
}

function PluginValuesEditor(props: { wb: Workbench; p: Palette; plugin: Plugin }) {
  const { wb, p, plugin } = props;
  const fields = plugin.contributes?.settings ?? [];
  const values = signal<FieldValues>(wb.plugins.values.get(plugin));
  const update = (id: string, value: string | boolean) => values.set({ ...values(), [id]: typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, "").slice(0, 256) : value });
  const save = () => void wb.plugins.values.save(plugin, values());
  const reset = async () => {
    if (await wb.plugins.values.save(plugin, {})) values.set(wb.plugins.values.get(plugin));
  };
  return <View style={{ paddingTop: SPACE.sm, gap: GAP.related }}>
    <Text style={{ fontSize: TYPE.control, fontWeight: 600, color: p.inkStrong }}>{tr("插件自定义设置")}</Text>
    <Each of={fields} key={field => field.id}>{field => {
      const item: PluginSetting = field();
      const value = () => values()[item.id] ?? item.default;
      if (item.type === "toggle") return <View style={{ minHeight: CONTROL.md, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: GAP.related }}>
        <Text style={{ flex: 1, fontSize: TYPE.caption, color: p.ink }}>{item.label}</Text>
        <Toggle p={p} checked={value() === true} label={item.label}
          onChange={checked => update(item.id, checked)} disabled={wb.plugins.values.busy(plugin.id)} />
      </View>;
      if (item.type === "select") return <View style={{ gap: GAP.tight }}>
        <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{item.label}</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.tight }}>{(item.options ?? []).map(option => <View role="button" accessible focusable accessibilityLabel={tr("%{field}：%{value}", { field: item.label, value: option })}
          accessibilityState={{ selected: value() === option }} onPress={() => update(item.id, option)}
          style={{ height: CONTROL.md, paddingHorizontal: SPACE.md, justifyContent: "center", borderRadius: RADIUS.control, borderWidth: 1,
            borderColor: value() === option ? p.brandBorder : p.hairlineStrong, backgroundColor: value() === option ? p.brandSoft : p.paper }}>
          <Text style={{ color: p.ink, fontSize: TYPE.caption }}>{option}</Text>
        </View>)}</View>
      </View>;
      return <View style={{ gap: GAP.tight }}><Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{item.label}</Text>
        <Input value={typeof value() === "string" ? value() as string : ""} onChange={({ value: next }) => update(item.id, next)}
          accessibilityLabel={item.label} style={inputStyle(p)} />
      </View>;
    }}</Each>
    <View role="button" accessible focusable accessibilityLabel={tr("恢复插件设置默认值")} onPress={() => void reset()}
      style={{ height: CONTROL.md, alignSelf: "flex-start", paddingHorizontal: SPACE.md, justifyContent: "center", borderRadius: RADIUS.control, backgroundColor: p.ash }}>
      <Text style={{ color: p.ink, fontSize: TYPE.caption }}>{tr("恢复默认")}</Text>
    </View>
    <View role="button" accessible focusable accessibilityLabel={tr("保存插件设置")} onPress={save}
      style={{ height: CONTROL.md, alignSelf: "flex-start", paddingHorizontal: SPACE.md, justifyContent: "center", borderRadius: RADIUS.control, backgroundColor: p.brand }}>
      <Text style={{ color: p.onBrand, fontSize: TYPE.caption }}>{tr("保存设置")}</Text>
    </View>
  </View>;
}

function pluginName(plugin: Plugin) {
  return plugin.builtin ? tr(plugin.name) : plugin.name;
}

function pluginState(wb: Workbench, plugin: Plugin) {
  const host = wb.plugins;
  const aiId = AI_PLUGIN_IDS.find(id => id === plugin.id);
  const enabled = () => aiId ? host.ai.pref(aiId).enabled : plugin.builtin || preference(plugin, host.prefs()).enabled;
  return { aiId, enabled };
}

function PluginRow(props: { wb: Workbench; p: Palette; plugin: Plugin; onOpen: () => void }) {
  const { p, plugin } = props;
  const { enabled } = pluginState(props.wb, plugin);
  return (
    <View role="button" accessible focusable class="cursor-pointer"
      accessibilityLabel={tr("插件详情：%{name}", { name: pluginName(plugin) })} onPress={props.onOpen}
      style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: SPACE.md, paddingVertical: SPACE.md,
        gap: GAP.group, borderRadius: RADIUS.control, ...EASE_OUT }}
      hoverStyle={{ backgroundColor: p.ashHover }} activeStyle={{ backgroundColor: p.ashActive }}
      focusVisibleStyle={{ backgroundColor: p.ashHover }}>
      <Icon icon={plugin.id === APPEARANCE_PLUGIN ? Settings : plugin.builtin ? Sparkles : PackageCheck} size={TYPE.title} style={{ color: p.graphite }} />
      <Text style={{ flex: 1, minWidth: 0, fontSize: TYPE.control, fontWeight: 500, color: p.inkStrong, numberOfLines: 1, textOverflow: "ellipsis" }}>{pluginName(plugin)}</Text>
      <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{plugin.builtin ? tr(pluginCopy.builtin) : tr("本地")}</Text>
      <Text style={{ fontSize: TYPE.caption, color: enabled() ? p.success : p.graphite }}>{tr(enabled() ? pluginCopy.enabled : pluginCopy.disabled)}</Text>
      <Icon icon={ChevronRight} size={TYPE.body} style={{ color: p.graphite }} />
    </View>
  );
}

function PluginDetail(props: { wb: Workbench; p: Palette; plugin: Plugin }) {
  const { wb, p, plugin } = props;
  if (plugin.id === APPEARANCE_PLUGIN) return <AppearancePluginCard wb={wb} p={p} description={plugin.description} />;
  const host = wb.plugins;
  const { aiId, enabled } = pluginState(wb, plugin);
  const fields = new Set(plugin.contributes?.pages.flatMap(page => page.content.flatMap(block => block.type === "context" ? block.fields : [])));
  return (
    <View style={{ gap: GAP.group, padding: SPACE.lg, borderWidth: 1, borderRadius: RADIUS.panel, borderColor: p.hairline, backgroundColor: p.paper }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.group }}>
        <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
            <Text style={{ fontSize: TYPE.body, fontWeight: 600, color: p.ink, flexShrink: 1 }}>{pluginName(plugin)}</Text>
            <Text style={{ fontSize: TYPE.caption, color: p.graphite, flexShrink: 1, minWidth: 0, numberOfLines: 1, textOverflow: "ellipsis" }}>{plugin.builtin ? tr(pluginCopy.builtin) : plugin.id}</Text>
          </View>
          <Text style={{ fontSize: TYPE.control, lineHeight: 20, color: p.graphite }}>{plugin.builtin ? tr(plugin.description) : plugin.description}</Text>
        </View>
        <Text style={{ fontSize: TYPE.caption, color: p.graphite }}>{tr(enabled() ? pluginCopy.enabled : pluginCopy.disabled)}</Text>
        <Toggle p={p} checked={enabled()} label={pluginCopy.toggle(pluginName(plugin))}
          onChange={(checked) => aiId ? void host.ai.save(aiId, { ...host.ai.pref(aiId), enabled: checked }) : host.configure(plugin.id, checked)}
          disabled={!!aiId && host.ai.busy(aiId)} />
      </View>
      <If when={!!plugin.contributes}>
        {() => <Text style={{ fontSize: TYPE.caption, color: p.slate }}>
          {plugin.contributes?.commands.some(c => c.action.type === "composer.insert")
            ? tr("工作台插件 · 可追加草稿，不会自动发送") : tr("工作台插件 · 页面与面板")}
        </Text>}
      </If>
      <If when={!!plugin.contributes?.pages.some(page => page.content.some(block => block.type === "records"))}>
        <Text style={{ fontSize: TYPE.caption, color: p.slate }}>{tr("本地存储 · 记录按项目隔离，停用插件后保留。")}</Text>
      </If>
      <If when={fields.size > 0}>
        <Text style={{ fontSize: TYPE.caption, color: p.slate }}>{tr("仅在你允许后显示：%{fields}", {
          fields: [...fields].map(field => tr(field === "project.name" ? "项目名称" : "会话标题")).join(" · "),
        })}</Text>
      </If>
      <Each of={(plugin.contributes?.commands ?? []).filter(c => !!c.shortcut)} key={c => c.id}>
        {command => {
          const key = command().shortcut!;
          const conflict = () => host.extensions.shortcuts().get(key) === null;
          const active = () => host.extensions.shortcuts().get(key) === `${plugin.id}:${command().id}`;
          return <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
            <Text style={{ flex: 1, fontSize: TYPE.caption, color: p.slate }}>{command().title}</Text>
            <Text style={{ fontFamily: FONT_MONO, fontSize: TYPE.caption, color: p.ink }}>{shortcutLabel(key)}</Text>
            <If when={!active()}>
              <Text style={{ fontSize: TYPE.caption, color: conflict() ? p.warning : p.graphite }}>{tr(conflict() ? "快捷键冲突" : "未生效")}</Text>
            </If>
          </View>;
        }}
      </Each>
      <If when={enabled() && !!plugin.contributes?.settings?.length}>
        {() => <PluginValuesEditor wb={wb} p={p} plugin={plugin} />}
      </If>
      <If when={enabled() && (!plugin.contributes || !!plugin.choices[0]?.commands)}>
        {() => aiId ? <AiPluginEditor wb={wb} p={p} id={aiId} /> : (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.related }}>
            {plugin.choices.map((item) => {
              const selected = () => preference(plugin, host.prefs()).choice.id === item.id;
              return (
                <View role="button" accessible focusable accessibilityLabel={tr("%{plugin}：%{choice}", {
                    plugin: pluginName(plugin), choice: plugin.builtin ? tr(item.label) : item.label,
                  })}
                  accessibilityState={{ selected: selected() }} onPress={() => host.configure(plugin.id, true, item.id)}
                  style={{ height: CONTROL.md, minWidth: 88, paddingHorizontal: SPACE.md, flexDirection: "row", gap: GAP.tight,
                    alignItems: "center", justifyContent: "center", borderRadius: RADIUS.control, borderWidth: 1,
                    borderColor: selected() ? p.brandBorder : p.hairlineStrong, backgroundColor: selected() ? p.brandSoft : p.paper }}
                  hoverStyle={{ borderColor: p.brand }}>
                  <If when={selected()}><Icon icon={Check} size={TYPE.control} style={{ color: p.brand }} /></If>
                  <Text style={{ fontSize: TYPE.control, fontWeight: selected() ? 600 : 500, color: p.charcoal }}>{plugin.builtin ? tr(item.label) : item.label}</Text>
                </View>
              );
            })}
          </View>
        )}
      </If>
    </View>
  );
}

export function PluginSettings(props: { wb: Workbench; p: Palette }) {
  const { wb, p } = props;
  const host = wb.plugins;
  const panel = { borderWidth: 1, borderRadius: RADIUS.panel, borderColor: p.hairline, backgroundColor: p.paper } as const;
  const heading = { fontSize: TYPE.control, fontWeight: 600, color: p.inkStrong } as const;
  const detail = { fontSize: TYPE.caption, lineHeight: 18 } as const;
  const page = host.settingsPage;
  cleanup(() => {
    if (!wb.settingsOpen() || wb.settingsCategory() !== "plugins") page.set("list");
  });
  return (
    <View style={{ flex: 1, minHeight: 0, gap: GAP.group, paddingHorizontal: SPACE.xl, paddingTop: SPACE.lg }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
        <If when={page() === "list"} else={
          <ActionButton p={p} icon={ArrowLeft} label="返回插件列表" onPress={() => page.set("list")} />
        }>
          <Text style={{ ...heading, flex: 1 }}>{tr(pluginCopy.installed)} · {host.catalog().plugins.length}</Text>
          <ActionButton p={p} icon={RefreshCw} label={pluginCopy.reload} onPress={() => void wb.reloadSettings()} />
          <ActionButton p={p} icon={BookOpen} label="开发指南" onPress={() => page.set("guide")} />
        </If>
      </View>
      <If when={page() === "list"}>
        {() => <ActionButton p={p} icon={LayoutTemplate} label="工作区预设" onPress={() => page.set("profiles")} />}
      </If>
      <If when={!!host.error()}><Text style={{ ...detail, color: p.danger }}>{host.error()}</Text></If>
      <If when={page() === "list"}>
        {() => (
          <Scroll testID="plugin-settings-scroll" style={{ flex: 1, minHeight: 0 }}>
            <View style={{ gap: GAP.related, paddingBottom: SPACE.xl }}>
              <View style={{ ...panel, padding: SPACE.xs, gap: 0 }}>
                <Each of={host.catalog().plugins} key={(plugin) => JSON.stringify(plugin)}>
                  {(plugin) => <PluginRow wb={wb} p={p} plugin={plugin()} onOpen={() => page.set(plugin())} />}
                </Each>
              </View>
              <Each of={host.catalog().errors} key={(message) => message}>
                {(message) => <Text style={{ ...detail, color: p.danger }}>{message()}</Text>}
              </Each>
            </View>
          </Scroll>
        )}
      </If>
      <If when={typeof page() === "object"}>
        {() => {
          const plugin = page();
          if (typeof plugin === "string") return null;
          return (
            <Scroll testID="plugin-settings-scroll" style={{ flex: 1, minHeight: 0 }}>
              <View style={{ gap: GAP.group, paddingBottom: SPACE.xl }}>
                <If when={plugin.id === APPEARANCE_PLUGIN && reduceMotion()}>
                  <Text style={{ ...detail, color: p.warning }}>{tr(pluginCopy.reduced)}</Text>
                </If>
                <PluginDetail wb={wb} p={p} plugin={plugin} />
              </View>
            </Scroll>
          );
        }}
      </If>
      <If when={page() === "profiles"}>{() => <ProfileSettings wb={wb} p={p} />}</If>
      <If when={page() === "guide"}>{() => <PluginGuide wb={wb} p={p} />}</If>
    </View>
  );
}

function PluginGuide(props: { wb: Workbench; p: Palette }) {
  const { wb, p } = props;
  const host = wb.plugins;
  const examples = [
    { manifest: promptLibrary, label: "复制提示词库示例", hint: "复制示例，保存为 prompts.json。修改 commands 中的提示词和入口，重新扫描后启用「提示词库」。仅支持预设动作，不执行脚本。" },
    { manifest: projectNotes, label: "复制项目笔记示例", hint: "保存为 project-notes.json，重新扫描并启用「项目笔记」，即可按项目管理本地记录。" },
    { manifest: workOverview, label: "复制工作概览示例", hint: "保存为 work-overview.json，重新扫描并启用「工作概览」。在页面中逐项允许显示项目名称和会话标题。" },
  ];
  const copiedKey = signal("");
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  cleanup(() => {
    disposed = true;
    if (copiedTimer !== undefined) clearTimeout(copiedTimer);
  });

  const pluginDir = () => pluginCopy.directory(wb.settings()?.paths.stateDir);

  async function handleCopy(kind: string, text: string, toast: string) {
    if (!text) return;
    const ok = await wb.copyText(text, toast);
    if (!ok || disposed) return;
    copiedKey.set(kind);
    if (copiedTimer !== undefined) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      if (!disposed) copiedKey.set("");
    }, 1800);
  }

  const panel = { padding: SPACE.lg, gap: GAP.group, borderWidth: 1, borderRadius: RADIUS.panel, borderColor: p.hairline, backgroundColor: p.paper } as const;
  const heading = { fontSize: TYPE.control, fontWeight: 600, color: p.inkStrong } as const;
  const detail = { fontSize: TYPE.caption, lineHeight: 18, color: p.slate } as const;
  const code = { fontFamily: FONT_MONO, fontSize: TYPE.caption, lineHeight: 18, color: p.codeInk } as const;
  const surface = { padding: SPACE.md, borderRadius: RADIUS.control, borderWidth: 1, borderColor: p.hairline, backgroundColor: p.codeSurface } as const;
  return (
    <Scroll testID="plugin-settings-scroll" style={{ flex: 1, minHeight: 0 }}>
      <View style={{ paddingBottom: SPACE.xl, gap: GAP.region }}>
        <View style={{ gap: GAP.group }}>
          <SectionHeader p={p} title={pluginCopy.local} desc={pluginCopy.localDesc}
            right={<ActionButton p={p} icon={RefreshCw} label={pluginCopy.reload} onPress={() => void wb.reloadSettings()} />} />
          <View style={{ ...panel, flexDirection: "row", alignItems: "center" }}>
            <Text style={{ ...code, flex: 1, minWidth: 0 }}>{pluginDir() || "—"}</Text>
            <ActionButton p={p} icon={copiedKey() === "path" ? Check : Copy}
              label={copiedKey() === "path" ? pluginCopy.copied : pluginCopy.copyPath} accessibilityLabel={tr("复制插件目录路径")}
              disabled={!pluginDir()} onPress={() => void handleCopy("path", pluginDir(), tr("已复制插件目录路径"))} />
          </View>
          <Each of={host.catalog().errors} key={(message) => message}>
            {(message) => <Text style={{ ...detail, color: p.danger }}>{message()}</Text>}
          </Each>
        </View>
        <View style={{ gap: GAP.group }}>
          <SectionHeader p={p} title="工作台插件 · v2" desc="注册侧栏、命令面板、输入框和消息操作，打开原生页面或右侧面板。" />
          <View style={panel}>
            {examples.map(({ manifest, label, hint }) => (
              <View style={{ gap: GAP.related }}>
                <Text style={detail}>{tr(hint)}</Text>
                <ActionButton p={p} icon={copiedKey() === manifest.id ? Check : Copy}
                  label={copiedKey() === manifest.id ? pluginCopy.copied : label} accessibilityLabel={tr(label)}
                  onPress={() => void handleCopy(manifest.id, JSON.stringify(manifest, null, 2), tr("已复制插件清单模板"))} />
              </View>
            ))}
          </View>
          <SectionHeader p={p} title="外观插件 · v1" desc={pluginCopy.capabilitiesDesc} />
          <View style={{ ...panel, padding: 0, gap: 0 }}>
            {CAPABILITIES.map((cap, index) => (
              <View style={{ padding: SPACE.lg, gap: GAP.related, borderTopWidth: index ? 1 : 0, borderTopColor: p.hairline }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
                  <Text style={heading}>{tr(cap.title)}</Text>
                  <Text style={{ ...code, color: p.brand }}>{cap.key}</Text>
                </View>
                <Text style={detail}>{tr(cap.desc)}</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP.tight }}>
                  {cap.items.map((item) => (
                    <View style={{ paddingHorizontal: SPACE.sm, paddingVertical: SPACE.xs, borderRadius: RADIUS.xs, backgroundColor: p.ash }}>
                      <Text style={{ ...code, fontSize: TYPE.micro, lineHeight: 15, color: p.charcoal }}>{tr(item)}</Text>
                    </View>
                  ))}
                </View>
              </View>
            ))}
          </View>
        </View>
        <View style={{ gap: GAP.group }}>
          <SectionHeader p={p} title={pluginCopy.guide} desc={pluginCopy.guideDesc} />
          <View style={panel}>
            {DEV_STEPS.map((step, index) => (
              <View style={{ flexDirection: "row", gap: GAP.related }}>
                <Text style={code}>{index + 1}.</Text>
                <Text style={{ ...detail, flex: 1, color: p.charcoal }}>{tr(step)}</Text>
              </View>
            ))}
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: GAP.group }}>
              <Text style={heading}>{tr(pluginCopy.exampleTitle)}</Text>
              <ActionButton p={p} icon={copiedKey() === "template" ? Check : Copy}
                label={copiedKey() === "template" ? pluginCopy.copied : pluginCopy.copyTemplate} accessibilityLabel={tr("复制插件清单模板")}
                onPress={() => void handleCopy("template", pluginCopy.template, tr("已复制插件清单模板"))} />
            </View>
            <View style={surface}><Text style={code}>{pluginCopy.template}</Text></View>
            <Text style={heading}>{tr(pluginCopy.rulesTitle)}</Text>
            <View style={{ gap: GAP.tight }}>
              {DEV_RULES.map((rule) => <Text style={detail}>• {tr(rule)}</Text>)}
            </View>
          </View>
        </View>
      </View>
    </Scroll>
  );
}
