import { Scroll, signal, Text, View } from "nsh";
import { Input, Popover } from "nsh/base";
import { Check, ChevronDown, ChevronRight, Pencil, Plus } from "nsh-icon-lucide";
import type { ModelConfigProvider } from "./api";
import { tr } from "./i18n";
import { Icon } from "./icon";
import { providerDisplayName, TOKEN_DANCE } from "./modelPresets";
import { CONTROL, FONT_SANS, GAP, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import { tip } from "./widgets";

export function canGroup(provider: ModelConfigProvider) {
  return (provider.source === "models" || provider.source === "both") && !!provider.baseUrl.trim()
    && provider.id.toLowerCase() !== TOKEN_DANCE.id && provider.apiKeySource !== "oauth" && provider.authType !== "oauth";
}

export function groupName(provider: ModelConfigProvider) {
  return provider.group?.name || tr("默认分组");
}

export function newGroupId(existing: Set<string>) {
  let id: string;
  do {
    id = "pd-" + Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  } while (existing.has(id));
  return id;
}

type Page = "groups" | "merge" | "import" | "rename";
const row = { flexDirection: "row", alignItems: "center", gap: GAP.related } as const;
const text = { flex: 1, minWidth: 0, numberOfLines: 1, textOverflow: "ellipsis", fontSize: TYPE.caption } as const;

export function ProviderGroupMenu(props: {
  p: Palette;
  title: string;
  id: string;
  members: ModelConfigProvider[];
  candidates: ModelConfigProvider[];
  onSwitch: (provider: ModelConfigProvider) => void;
  onCreate: (copy: boolean) => void;
  onMerge: (provider: ModelConfigProvider) => void;
  onImport: (provider: ModelConfigProvider) => void;
  onRename: (provider: ModelConfigProvider, name: string) => Promise<string | null>;
}) {
  const { p } = props;
  const open = signal(false);
  const page = signal<Page>("groups");
  const renameTarget = signal<ModelConfigProvider | null>(null);
  const renameText = signal("");
  const renameError = signal("");
  const renaming = signal(false);
  const imports = () => props.members.filter(item => item.id !== props.id && item.models.length);
  const actions = [
    { label: "添加分组", run: () => props.onCreate(false) },
    { label: "复制分组", run: () => props.onCreate(true) },
    { label: "从其他分组导入模型", page: "import", visible: () => imports().length > 0 },
    { label: "合并已有供应商", page: "merge", visible: () => props.candidates.length > 0 },
  ] as const;
  const items = () => page() === "merge" ? props.candidates : page() === "import" ? imports() : props.members;
  const action = () => tr(page() === "merge" ? "合并供应商" : page() === "import" ? "导入模型自" : "切换分组");
  const name = (item: ModelConfigProvider) => page() === "merge" ? providerDisplayName(item.id) : groupName(item);
  const button = { ...row, height: CONTROL.md, paddingHorizontal: SPACE.sm, borderRadius: RADIUS.xs } as const;
  function choose(item: ModelConfigProvider) {
    const handler = page() === "merge" ? props.onMerge : page() === "import" ? props.onImport : props.onSwitch;
    open.set(false);
    handler(item);
  }
  function startRename(item: ModelConfigProvider) {
    renameTarget.set(item);
    renameText.set(groupName(item));
    renameError.set("");
    page.set("rename");
  }
  async function submitRename() {
    const target = renameTarget();
    if (!target || renaming()) return;
    const next = renameText().trim();
    if (!next) return renameError.set(tr("请填写分组名称"));
    if (next.length > 64) return renameError.set(tr("分组名需为 1–64 个字符"));
    if (next === groupName(target)) {
      page.set("groups");
      return;
    }
    renaming.set(true);
    renameError.set("");
    try {
      const error = await props.onRename(target, next);
      if (error) return renameError.set(error);
      open.set(false);
      page.set("groups");
    } finally {
      renaming.set(false);
    }
  }
  return (
    <Popover open={open()} placement="bottom" align="end" offset={SPACE.xs} margin={SPACE.md} closeOnEscape closeOnPressOutside
      onOpenChange={({ open: next }) => { if (next) { page.set("groups"); renameTarget.set(null); } open.set(next); }}
      popupStyle={{ width: CONTROL.md * 9, padding: SPACE.xs, backgroundColor: p.paper, borderWidth: 1,
        borderColor: p.hairlineStrong, borderRadius: RADIUS.control, boxShadow: p.shadowPopover }}
      trigger={
        <View role="button" accessible focusable accessibilityLabel={tr("密钥分组")} tooltip={tip(p, props.title)}
          style={{ ...button, height: CONTROL.sm, maxWidth: CONTROL.md * 5, borderRadius: RADIUS.control,
            borderWidth: 1, borderColor: p.hairlineStrong, backgroundColor: open() ? p.ash : p.paper }}
          hoverStyle={{ backgroundColor: p.ashHover }}>
          <Text style={{ ...text, flex: undefined, flexShrink: 1, color: p.charcoal }}>{props.title}</Text>
          <Icon icon={ChevronDown} size={TYPE.caption} style={{ color: p.graphite }} />
        </View>
      }>
      <If when={open()}>
        {() => (
          <View>
            <If when={page() !== "groups"}>
              <View role="button" accessible focusable accessibilityLabel={tr("返回密钥分组")} onPress={() => page.set("groups")}
                style={button} hoverStyle={{ backgroundColor: p.ashHover }}>
                <Text style={{ ...text, color: p.charcoal }}>{tr("返回密钥分组")}</Text>
              </View>
              <Text style={{ padding: SPACE.sm, color: p.graphite, fontSize: TYPE.caption }}>
                {page() === "rename"
                  ? tr("只修改分组显示名称，不影响接口与密钥。")
                  : page() === "merge"
                    ? tr("选择要合并的供应商，保留原标识、密钥和配置。保存后生效。")
                    : tr("选择来源分组，只导入本组缺少的模型。")}
              </Text>
            </If>
            <If when={page() !== "rename"}>
              <Scroll style={{ maxHeight: CONTROL.md * 5 }}>
                <Each of={items()} key={item => item.id}>
                  {item => (
                    <View style={row}>
                      <View role="button" accessible focusable accessibilityLabel={`${action()} ${name(item())}`}
                        tooltip={tip(p, `${name(item())} · ${item().id}`)} onPress={() => choose(item())}
                        style={{ ...button, flex: 1, minWidth: 0 }} hoverStyle={{ backgroundColor: p.ashHover }}>
                        <Text style={{ ...text, color: p.ink }}>{name(item())}</Text>
                        <Text style={{ color: item().group?.disabled ? p.warning : p.graphite, fontSize: TYPE.micro }}>
                          {item().group?.disabled ? tr("已停用") : tr("%{count} 模型", { count: item().models.length })}
                        </Text>
                        <If when={item().id === props.id}><Icon icon={Check} size={TYPE.control} style={{ color: p.ink }} /></If>
                      </View>
                      <If when={page() === "groups"}>
                        <View role="button" accessible focusable
                          accessibilityLabel={tr("重命名分组 %{name}", { name: groupName(item()) })}
                          tooltip={tip(p, tr("重命名分组"))} onPress={() => startRename(item())}
                          style={{ width: CONTROL.sm, height: CONTROL.sm, flexShrink: 0, alignItems: "center", justifyContent: "center", borderRadius: RADIUS.xs }}
                          hoverStyle={{ backgroundColor: p.ashHover }}>
                          <Icon icon={Pencil} size={TYPE.caption} style={{ color: p.graphite }} />
                        </View>
                      </If>
                    </View>
                  )}
                </Each>
              </Scroll>
            </If>
            <If when={page() === "rename"}>
              <View style={{ padding: SPACE.sm, gap: GAP.group }}>
                <Input accessibilityLabel={tr("重命名分组名称输入")} autoFocus value={renameText()}
                  placeholder={tr("分组名称")} maxLength={64} submitBehavior="submit"
                  onChange={({ value }) => { renameText.set(value); renameError.set(""); }}
                  onSubmit={() => void submitRename()}
                  style={{ height: CONTROL.md, paddingHorizontal: SPACE.sm, backgroundColor: p.canvas,
                    color: p.ink, fontSize: TYPE.control, fontFamily: FONT_SANS, placeholderColor: p.mist,
                    borderWidth: 1, borderColor: p.hairlineStrong, borderRadius: RADIUS.xs }} />
                <If when={!!renameError()}>
                  <Text style={{ fontSize: TYPE.caption, color: p.danger }}>{renameError()}</Text>
                </If>
                <View role="button" accessible focusable accessibilityLabel={tr("确认重命名分组")}
                  onPress={() => void submitRename()}
                  style={{ ...row, justifyContent: "center", height: CONTROL.md, borderRadius: RADIUS.xs,
                    backgroundColor: renaming() ? p.ashActive : p.brand }}
                  hoverStyle={{ backgroundColor: p.brandHover }}>
                  <Text style={{ fontSize: TYPE.caption, fontWeight: 500, color: p.onBrand }}>
                    {renaming() ? tr("保存中…") : tr("保存")}
                  </Text>
                </View>
              </View>
            </If>
            <If when={page() === "groups"}>
              <View style={{ borderTopWidth: 1, borderTopColor: p.hairline, paddingTop: SPACE.xs }}>
                {actions.map(action => (
                  <If when={!("visible" in action) || action.visible()}>
                    <View role="button" accessible focusable accessibilityLabel={tr(action.label)} style={button}
                      hoverStyle={{ backgroundColor: p.ashHover }} onPress={() => {
                        if ("page" in action) return page.set(action.page);
                        open.set(false);
                        action.run();
                      }}>
                      <Text style={{ ...text, color: p.charcoal }}>{tr(action.label)}</Text>
                      <Icon icon={"page" in action ? ChevronRight : Plus} size={TYPE.caption} style={{ color: p.graphite }} />
                    </View>
                  </If>
                ))}
              </View>
            </If>
          </View>
        )}
      </If>
    </Popover>
  );
}
