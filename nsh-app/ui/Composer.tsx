import { computed, effect, keymap, linkedSignal, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "./icon";
import {
  ArrowUp,
  ChevronDown,
  CircleAlert,
  FileText,
  Folder,
  Lightbulb,
  Sparkles,
  Square,
  Terminal,
  X,
} from "nsh-icon-lucide";
import type { FileEntry } from "./api";
import type { Palette } from "./theme";
import { EASE_OUT, FONT_SANS, FONT_MONO, SPRING_SOFT, tailPath } from "./theme";
import type { Workbench } from "./workbench";
import { IconButton, Spinner, onAccent, tip } from "./widgets";

function shortModelName(name: string): string {
  if (!name) return "默认模型";
  const tail = name.split("/").filter(Boolean).pop() ?? name;
  return tail.length > 26 ? `${tail.slice(0, 25)}…` : tail;
}

type Trigger =
  | { kind: "slash"; query: string; start: number; end: number }
  | { kind: "file"; query: string; start: number; end: number };

interface MenuRow {
  key: string;
  kind: "slash" | "file";
  name: string;
  path: string;
  label: string;
  subText: string;
  badge: string;
}

/** 根据当前文本与光标识别 `/` 命令或 `@` 文件引用片段。 */
function detectTrigger(text: string, rawCaret: number): Trigger | null {
  const caret = Math.max(0, Math.min(rawCaret, text.length));
  const before = text.slice(0, caret);
  const after = text.slice(caret);
  const fileMatch = before.match(/(^|[\s(])@([^\s@]*)$/);
  if (fileMatch && after.match(/^[^\s@]*$/)) {
    const query = fileMatch[2] ?? "";
    const tail = after.match(/^[^\s@]*/)?.[0] ?? "";
    return {
      kind: "file",
      query: query + tail,
      start: caret - query.length - 1,
      end: caret + tail.length,
    };
  }
  const slashMatch = before.match(/^\/([^\s]*)$/);
  if (slashMatch && after.match(/^\S*$/)) {
    const query = slashMatch[1] ?? "";
    const tail = after.match(/^\S*/)?.[0] ?? "";
    return { kind: "slash", query: query + tail, start: 0, end: caret + tail.length };
  }
  return null;
}

function commandSourceLabel(source: string): string {
  switch (source) {
    case "builtin":
      return "内置";
    case "prompt":
      return "提示词";
    case "skill":
      return "技能";
    case "extension":
    case "command":
      return "扩展";
    default:
      return source || "命令";
  }
}

function slashSourceLabel(command: { source?: string }): string {
  return commandSourceLabel(command.source ?? "extension");
}

export function Composer(props: {
  wb: Workbench;
  p: Palette;
  scheme: "light" | "dark";
  disabled?: boolean;
}) {
  const wb = props.wb;
  const p = props.p;
  const scheme = props.scheme;
  const contentHeight = signal(24);
  const focused = signal(false);
  const height = () => Math.min(168, Math.max(42, contentHeight() + 18));
  const ready = () => wb.draft().trim().length > 0;
  const active = () => wb.chat.streaming() || wb.chat.sending() || wb.chat.stopping();
  const preparing = () => wb.chat.preparing() && !active();
  const modelName = () => wb.chat.model()?.name ?? "";
  const project = wb.selectedProject;

  // ---------- `/` 命令与 `@` 文件引用建议 ----------
  let inputRef: any = null;
  const caret = signal(wb.draft().length);
  const dismissed = linkedSignal(() => {
    void wb.draft();
    void caret();
    return false;
  });
  const activeIndex = linkedSignal(() => {
    void wb.draft();
    void caret();
    return 0;
  });
  const fileItems = signal<FileEntry[]>([]);
  const fileLoading = signal(false);
  let fileSearchSeq = 0;

  const trigger = computed(() => detectTrigger(wb.draft(), caret()));
  const projectReady = () => {
    const current = project();
    return !!current && (current.exists !== false || current.kind === "chat");
  };
  const slashItems = computed(() => {
    const current = trigger();
    if (!current || current.kind !== "slash" || props.disabled) return [];
    const query = current.query.trim().toLowerCase();
    const seen = new Set<string>();
    const all = [
      { name: "new", description: "新建会话，回到空白输入", source: "builtin" },
      { name: "compact", description: "压缩当前会话上下文，可附带重点说明", source: "builtin" },
      ...wb.chat.commands().map((command) => ({
        name: command.name,
        description: command.description || "",
        source: command.source || "extension",
      })),
    ].filter((command) => {
      const key = command.name.toLowerCase();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const matched = query
      ? all.filter(
          (command) =>
            command.name.toLowerCase().includes(query) || command.description.toLowerCase().includes(query),
        )
      : all;
    matched.sort((a, b) => {
      const aBuiltin = a.source === "builtin";
      const bBuiltin = b.source === "builtin";
      if (aBuiltin !== bBuiltin) return aBuiltin ? -1 : 1;
      if (aBuiltin) return (a.name === "new" ? 0 : 1) - (b.name === "new" ? 0 : 1);
      const aPrefix = a.name.toLowerCase().startsWith(query) ? 0 : 1;
      const bPrefix = b.name.toLowerCase().startsWith(query) ? 0 : 1;
      return aPrefix - bPrefix || a.name.localeCompare(b.name);
    });
    return matched.slice(0, 6);
  });
  const slashOpen = computed(() => !props.disabled && trigger()?.kind === "slash");
  const fileOpen = computed(() => !props.disabled && trigger()?.kind === "file" && projectReady());
  const menuOpen = computed(() => !dismissed() && (slashOpen() || fileOpen()));
  const entryCount = computed(() => (slashOpen() ? slashItems().length : fileOpen() ? fileItems().length : 0));
  const selectedIndex = computed(() => Math.min(activeIndex(), Math.max(0, entryCount() - 1)));
  const rows = computed<MenuRow[]>(() =>
    slashOpen()
      ? slashItems().map((command) => ({
          key: `slash:${command.name.toLowerCase()}`,
          kind: "slash" as const,
          name: command.name,
          path: "",
          label: `/${command.name}`,
          subText: command.description || "直接发送斜杠命令",
          badge: slashSourceLabel(command),
        }))
      : fileItems().map((file) => ({
          key: `file:${file.path}`,
          kind: "file" as const,
          name: file.name,
          path: file.path,
          label: file.name,
          subText: file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : "项目根目录",
          badge: "文件",
        })),
  );

  // 文件引用：按当前 @ 片段做短延迟搜索，避免快速输入时频繁扫描项目。
  effect(() => {
    const current = trigger();
    const activeProject = project();
    const seq = ++fileSearchSeq;
    let cancelled = false;
    const invalid =
      !current ||
      current.kind !== "file" ||
      props.disabled ||
      !activeProject ||
      (activeProject.exists === false && activeProject.kind !== "chat");
    if (invalid) {
      const clearTimer = setTimeout(() => {
        if (cancelled || seq !== fileSearchSeq) return;
        fileItems.set([]);
        fileLoading.set(false);
      }, 0);
      return () => {
        cancelled = true;
        clearTimeout(clearTimer);
      };
    }
    const timer = setTimeout(() => {
      if (cancelled || seq !== fileSearchSeq || !current || current.kind !== "file" || !activeProject) return;
      fileLoading.set(true);
      wb.api
        .fileSearch(activeProject.id, current.query, 6)
        .then((res) => {
          if (cancelled || seq !== fileSearchSeq) return;
          fileItems.set(res.items);
          fileLoading.set(false);
        })
        .catch(() => {
          if (cancelled || seq !== fileSearchSeq) return;
          fileItems.set([]);
          fileLoading.set(false);
        });
    }, 80);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  });

  const focusAt = (position: number) => {
    setTimeout(() => {
      inputRef?.focus?.();
      inputRef?.setSelection?.(position, position);
    }, 0);
  };

  const applySlash = (name: string) => {
    const next = `/${name} `;
    wb.draft.set(next);
    caret.set(next.length);
    focusAt(next.length);
  };

  const applyFile = (path: string) => {
    const current = trigger();
    if (!current || current.kind !== "file") return;
    const text = wb.draft();
    const next = `${text.slice(0, current.start)}@${path} ${text.slice(current.end)}`;
    const position = current.start + path.length + 2;
    wb.draft.set(next);
    caret.set(position);
    focusAt(position);
  };

  const closeMenu = () => dismissed.set(true);
  const chooseEntry = (index: number) => {
    if (slashOpen()) {
      const command = slashItems()[index];
      if (command) applySlash(command.name);
      return;
    }
    if (fileOpen()) {
      const file = fileItems()[index];
      if (file) applyFile(file.path);
    }
  };

  // 菜单打开期间临时接管方向键 / Enter / Tab / Esc；关闭后立即释放，不影响输入框原有按键。
  effect(() => {
    if (!menuOpen() || entryCount() === 0) return;
    const count = entryCount();
    const clamp = () => Math.min(activeIndex(), count - 1);
    const offs = [
      keymap.bind("down", () => activeIndex.set((clamp() + 1) % count), {
        when: "always",
        overFocused: true,
        repeat: true,
      }),
      keymap.bind("up", () => activeIndex.set((clamp() - 1 + count) % count), {
        when: "always",
        overFocused: true,
        repeat: true,
      }),
      keymap.bind("enter", () => chooseEntry(clamp()), { when: "always", overFocused: true }),
      keymap.bind("tab", () => chooseEntry(clamp()), { when: "always", overFocused: true }),
      keymap.bind("escape", () => closeMenu(), { when: "always", overFocused: true }),
    ];
    return () => {
      for (const off of offs) off?.();
    };
  });

  return (
    <View style={{ paddingHorizontal: 24, paddingTop: 8, paddingBottom: 16 }}>
      <View style={{ width: "100%", maxWidth: 780, alignSelf: "center", gap: 8 }}>
        <If when={!!wb.chat.error()}>
          {() => (
            <View
              style={{
                flexDirection: "row",
                alignItems: "flex-start",
                gap: 8,
                backgroundColor: p.dangerBg,
                borderWidth: 1,
                borderColor: "rgba(180,35,24,0.22)",
                borderRadius: 8,
                paddingHorizontal: 10,
                paddingVertical: 8,
              }}
            >
              <Icon icon={CircleAlert} size={14} style={{ color: p.danger, marginTop: 2 }} />
              <Text style={{ flex: 1, fontSize: 12, lineHeight: 18, color: p.danger }}>
                {wb.chat.error()}
              </Text>
              <IconButton
                p={p}
                icon={X}
                size={22}
                iconSize={12}
                tooltip="关闭"
                onPress={() => wb.chat.error.set("")}
              />
            </View>
          )}
        </If>

        {/* 输入卡片：界面里唯一持续浮起的元素 */}
        <View
          style={{
            backgroundColor: p.paper,
            borderWidth: 1,
            borderColor: focused() || ready() || wb.chat.streaming() ? p.brandBorder : p.hairlineStrong,
            borderRadius: 14,
            boxShadow: focused()
              ? `0 0 0 3px ${p.brandSoft}, ${p.shadowComposerLift}`
              : ready() || wb.chat.streaming()
                ? p.shadowComposerLift
                : p.shadowComposer,
            opacity: props.disabled ? 0.6 : 1,
            transitionProperty: "border-color, box-shadow, background-color",
            transitionDuration: 180,
            transitionTimingFunction: "ease-out",
          }}
        >
          <If when={menuOpen()}>
            {() => (
              <View>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 6,
                    paddingHorizontal: 12,
                    paddingVertical: 7,
                    borderBottomWidth: 1,
                    borderBottomColor: p.hairline,
                    backgroundColor: p.canvasRaised,
                    borderTopLeftRadius: 13,
                    borderTopRightRadius: 13,
                  }}
                >
                  <Text style={{ fontSize: 11, lineHeight: 14, fontWeight: 600, letterSpacing: 0.3, color: p.graphite }}>
                    {slashOpen() ? "斜杠命令" : "引用文件"}
                  </Text>
                  <If when={!slashOpen() && !!project()}>
                    {() => (
                      <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, numberOfLines: 1 }}>
                        · {project()?.name}
                      </Text>
                    )}
                  </If>
                  <View style={{ flex: 1 }} />
                  <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, numberOfLines: 1 }}>
                    {!slashOpen() && fileLoading() && entryCount() === 0
                      ? "正在搜索…"
                      : `${entryCount()} 项 · ↑↓ 选择 · Enter 确认 · Esc 关闭`}
                  </Text>
                </View>

                <If when={entryCount() === 0}>
                  {() => (
                    <View style={{ paddingVertical: 18, alignItems: "center" }}>
                      <Text style={{ fontSize: 12, lineHeight: 18, color: p.mist }}>
                        {slashOpen()
                          ? "没有匹配的命令，直接发送会作为普通消息"
                          : fileLoading()
                            ? "正在搜索项目文件…"
                            : "没有匹配的文件"}
                      </Text>
                    </View>
                  )}
                </If>

                <If when={entryCount() > 0}>
                  {() => (
                    <View style={{ padding: 4, gap: 1 }}>
                      <Each of={rows()} key={(row) => row.key}>
                        {(getRow) => {
                          const row = getRow();
                          const index = rows().findIndex((item) => item.key === row.key);
                          const isActive = () => selectedIndex() === index;
                          return (
                            <View
                              role="button"
                              accessible
                              accessibilityLabel={
                                row.kind === "slash" ? `使用命令 ${row.name}` : `引用文件 ${row.path}`
                              }
                              onPress={() => {
                                if (row.kind === "slash") applySlash(row.name);
                                else applyFile(row.path);
                              }}
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 9,
                                paddingHorizontal: 8,
                                paddingVertical: 6,
                                borderRadius: 8,
                                backgroundColor: isActive() ? p.brandSoft : "transparent",
                                ...EASE_OUT,
                              }}
                              hoverStyle={{ backgroundColor: isActive() ? p.brandSoft : p.ashHover }}
                              activeStyle={{ backgroundColor: p.ashActive }}
                            >
                              <View
                                style={{
                                  width: 24,
                                  height: 24,
                                  borderRadius: 6,
                                  alignItems: "center",
                                  justifyContent: "center",
                                  backgroundColor: isActive() ? p.brand : p.ash,
                                  flexShrink: 0,
                                  ...EASE_OUT,
                                }}
                              >
                                <Icon
                                  icon={row.kind === "slash" ? Terminal : FileText}
                                  size={12}
                                  style={{ color: isActive() ? p.onBrand : p.graphite }}
                                />
                              </View>
                              <View style={{ flex: 1, minWidth: 0 }}>
                                <Text
                                  style={{
                                    fontSize: 12.5,
                                    lineHeight: 17,
                                    fontWeight: row.kind === "slash" ? 600 : 500,
                                    color: p.charcoal,
                                    fontFamily: row.kind === "slash" ? FONT_MONO : FONT_SANS,
                                    numberOfLines: 1,
                                  }}
                                >
                                  {row.label}
                                </Text>
                                <Text
                                  style={{
                                    fontSize: 11,
                                    lineHeight: 14,
                                    color: p.mist,
                                    fontFamily: row.kind === "file" ? FONT_MONO : FONT_SANS,
                                    numberOfLines: 1,
                                  }}
                                >
                                  {row.subText}
                                </Text>
                              </View>
                              <Text
                                style={{
                                  fontSize: 10,
                                  lineHeight: 13,
                                  color: p.graphite,
                                  backgroundColor: p.ash,
                                  borderRadius: 5,
                                  paddingHorizontal: 6,
                                  paddingVertical: 2,
                                  overflow: "hidden",
                                }}
                              >
                                {row.badge}
                              </Text>
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  )}
                </If>
              </View>
            )}
          </If>

          <Input
            ref={(ref) => {
              inputRef = ref;
            }}
            multiline
            autoFocus
            readonly={!!props.disabled}
            submitBehavior="submit"
            value={wb.draft()}
            onFocus={() => focused.set(true)}
            onBlur={() => focused.set(false)}
            onChange={({ value }) => wb.draft.set(value)}
            onSelectionChange={({ end }) => caret.set(end)}
            onSubmit={() => {
              if (!props.disabled && !wb.busy()) void wb.send();
            }}
            onContentSizeChange={({ size }) => {
              const next = Math.round(size.height);
              if (next !== contentHeight()) contentHeight.set(next);
            }}
            placeholder={
              props.disabled
                ? "该会话不可续聊，请在当前项目新建会话"
                : wb.view() === "session"
                  ? "给 pi 发指令…（/ 命令 · @ 引用文件 · Enter 发送）"
                  : project()
                    ? `在 ${project()?.name} 里给 pi 发指令…（/ 命令 · @ 引用文件）`
                    : "给 pi 发指令…（/ 命令 · @ 引用文件）"
            }
            style={{
              height: height(),
              maxHeight: 168,
              paddingHorizontal: 15,
              paddingTop: 11,
              paddingBottom: 9,
              backgroundColor: "transparent",
              color: p.charcoal,
              fontSize: 14,
              lineHeight: 22,
              fontFamily: FONT_SANS,
              placeholderColor: p.mist,
              caretColor: p.ink,
            }}
          />

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingLeft: 8,
              paddingRight: 8,
              paddingBottom: 8,
              paddingTop: 6,
              borderTopWidth: 1,
              borderTopColor: p.hairline,
            }}
          >
            {/* 模型 */}
            <View
              role="button"
              accessible
              accessibilityLabel="切换模型"
              tooltip={tip(p, "切换模型")}
              onPress={() => {
                if (wb.chat.models().length > 0 || wb.view() === "session") {
                  if (wb.chat.models().length > 0) wb.picker.set("model");
                  else wb.showToast("模型列表尚未就绪，请稍后再试或检查 pi 配置", "info");
                  return;
                }
                void (async () => {
                  const ok = await wb.startNewSession();
                  if (!ok) return;
                  if (wb.chat.models().length > 0) wb.picker.set("model");
                  else wb.showToast("模型列表为空，请检查 pi 的模型配置", "info");
                })();
              }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 7,
                paddingVertical: 4,
                borderRadius: 6,
                maxWidth: 220,
                ...EASE_OUT,
              }}
              hoverStyle={{ backgroundColor: p.brandSoft }}
              activeStyle={{ backgroundColor: p.ashActive }}
            >
              <Icon icon={Sparkles} size={12} style={{ color: p.graphite }} />
              <Text style={{ fontSize: 11.5, lineHeight: 15, color: p.slate, numberOfLines: 1 }}>
                {shortModelName(modelName() || wb.selectedSession()?.model || "")}
              </Text>
              <Icon icon={ChevronDown} size={11} style={{ color: p.mist }} />
            </View>

            {/* 思考强度 */}
            <View
              role="button"
              accessible
              accessibilityLabel="切换思考强度"
              tooltip={tip(p, "思考强度")}
              onPress={() => {
                if (wb.view() === "home") {
                  void (async () => {
                    const ok = await wb.startNewSession();
                    if (ok) wb.picker.set("thinking");
                  })();
                } else {
                  wb.picker.set("thinking");
                }
              }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 5,
                paddingHorizontal: 7,
                paddingVertical: 4,
                borderRadius: 6,
                ...EASE_OUT,
              }}
              hoverStyle={{ backgroundColor: p.brandSoft }}
              activeStyle={{ backgroundColor: p.ashActive }}
            >
              <Icon icon={Lightbulb} size={12} style={{ color: p.thinking }} />
              <Text style={{ fontSize: 11.5, lineHeight: 15, color: p.slate }}>
                {wb.chat.thinkingLevel() || "high"}
              </Text>
              <Icon icon={ChevronDown} size={11} style={{ color: p.mist }} />
            </View>

            <View style={{ flex: 1, minWidth: 8 }} />

            <If when={!!project()}>
              {() => (
                <View
                  style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingRight: 6, maxWidth: 170 }}
                  tooltip={tip(p, project()?.path ?? "")}
                >
                  <Icon icon={Folder} size={12} style={{ color: p.mist }} />
                  <Text
                    style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, numberOfLines: 1 }}
                  >
                    {tailPath(project()?.path ?? "", 1)}
                  </Text>
                </View>
              )}
            </If>

            {/* 发送 / 停止 */}
            <If
              when={active() || preparing()}
              else={
                <View
                  role="button"
                  accessible
                  accessibilityLabel={ready() ? "发送消息" : "输入消息后可发送"}
                  tooltip={tip(p, "发送（Enter）")}
                  onPress={() => {
                    if (!props.disabled && ready() && !wb.busy()) void wb.send();
                  }}
                  style={{
                    width: 30,
                    height: 30,
                    borderRadius: 9,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: ready() && !props.disabled ? p.brand : p.ash,
                    boxShadow: ready() && !props.disabled ? "0 2px 9px rgba(79,70,229,0.30)" : undefined,
                    transform: "scale(1)",
                    ...SPRING_SOFT,
                  }}
                  hoverStyle={{
                    backgroundColor: ready() && !props.disabled ? p.brandHover : p.ashHover,
                    transform: ready() && !props.disabled ? "scale(1.04)" : "scale(1)",
                  }}
                  activeStyle={{
                    backgroundColor: ready() && !props.disabled ? p.brandHover : p.ashActive,
                    transform: "scale(0.96)",
                  }}
                >
                  <Icon
                    icon={ArrowUp}
                    size={15}
                    style={{ color: ready() && !props.disabled ? p.onBrand : p.mist }}
                  />
                </View>
              }
            >
              {() => (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <If when={preparing()}>
                    {() => (
                      <Text style={{ fontSize: 11, lineHeight: 15, color: p.graphite }}>启动 pi…</Text>
                    )}
                  </If>
                  <If when={preparing()}>
                    {() => <Spinner p={p} size={14} />}
                  </If>
                  <If when={!preparing()}>
                    {() => (
                      <View
                        role="button"
                        accessible
                        accessibilityLabel="停止生成"
                        tooltip={tip(p, "停止生成")}
                        onPress={() => void wb.stop()}
                        style={{
                          width: 30,
                          height: 30,
                          borderRadius: 8,
                          alignItems: "center",
                          justifyContent: "center",
                          backgroundColor: wb.chat.stopping() ? p.ash : p.ink,
                          opacity: wb.chat.stopping() ? 0.65 : 1,
                          ...SPRING_SOFT,
                        }}
                        hoverStyle={{ backgroundColor: wb.chat.stopping() ? p.ash : p.slate }}
                        activeStyle={{ backgroundColor: p.charcoal }}
                      >
                        <If
                          when={wb.chat.stopping()}
                          else={
                            <Icon icon={Square} size={13} style={{ color: onAccent(p, scheme) }} />
                          }
                        >
                          {() => <Spinner p={p} color={p.slate} size={13} />}
                        </If>
                      </View>
                    )}
                  </If>
                </View>
              )}
            </If>
          </View>
        </View>
      </View>
    </View>
  );
}