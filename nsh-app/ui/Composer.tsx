import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "./icon";
import {
  ArrowUp,
  ChevronDown,
  CircleAlert,
  Folder,
  Lightbulb,
  Sparkles,
  Square,
  X,
} from "nsh-icon-lucide";
import type { Palette } from "./theme";
import { EASE_OUT, FONT_SANS, SPRING_SOFT, tailPath } from "./theme";
import type { Workbench } from "./workbench";
import { IconButton, Spinner, onAccent, tip } from "./widgets";

function shortModelName(name: string): string {
  if (!name) return "默认模型";
  const tail = name.split("/").filter(Boolean).pop() ?? name;
  return tail.length > 26 ? `${tail.slice(0, 25)}…` : tail;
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
          <Input
            multiline
            autoFocus
            readonly={!!props.disabled}
            submitBehavior="submit"
            value={wb.draft()}
            onFocus={() => focused.set(true)}
            onBlur={() => focused.set(false)}
            onChange={({ value }) => wb.draft.set(value)}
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
                  ? "给 pi 发指令…（Enter 发送，Shift+Enter 换行）"
                  : project()
                    ? `在 ${project()?.name} 里给 pi 发指令…（Enter 发送）`
                    : "给 pi 发指令…"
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