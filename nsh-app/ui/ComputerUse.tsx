import { computed, effect, Image, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Check, CircleAlert, Image as ImageIcon, Monitor, PanelRight, Square } from "nsh-icon-lucide";
import { tr } from "./i18n";
import { Icon } from "./icon";
import { ClickImage } from "./ClickImage";
import { Btn, Card, inputStyle, Row } from "./SettingsControls";
import { Toggle } from "./SettingsToggle";
import type { ComputerDriver, ComputerPolicy, ComputerPreference, ComputerState } from "./api";
import { CONTROL, FONT_SANS, GAP, RADIUS, SPACE, TYPE, type Palette } from "./theme";
import { IconButton, Spinner } from "./widgets";
import type { Workbench } from "./workbench";

function scrollStep(step: string) {
  if (step === "上下小步滚动") return tr(step);
  const match = /^向([上下])滚动 (\d+) 逻辑点$/.exec(step);
  return match ? tr(match[1] === "下" ? "向下滚动 %{points} 逻辑点" : "向上滚动 %{points} 逻辑点", { points: match[2] }) : step;
}

function approvalDetail({ title, detail }: { title: string; detail: string }) {
  // 审批详情还包含窗口标题和待输入的原文，只翻译后端固定的披露语。
  if (detail === "结果将发送给模型并保留在对话中。") return tr(detail);
  const notice = "截图将发送给模型并保留在对话中。";
  if (title === "截取窗口并发送给模型" && detail.endsWith(`\n${notice}`)) {
    return detail.slice(0, -notice.length) + tr(notice);
  }
  return detail;
}

function clickPoint(point: ComputerState["point"]) {
  return point ? tr("点击位置 (%{x}, %{y}) · 相对窗口左上角", point) : "";
}

function computerProgress(progress: string) {
  const download = /^正在下载驱动 · (\d+) KB$/.exec(progress);
  if (download) return tr("正在下载驱动 · %{size} KB", { size: download[1] });
  const retry = /^正在重试下载驱动 · (\d+\/\d+)$/.exec(progress);
  return retry ? tr("正在重试下载驱动 · %{attempt}", { attempt: retry[1] }) : tr(progress);
}

const emergencyKey = "Ctrl + Alt + Shift + F10";

const driverStates: Record<ComputerDriver["state"], string> = {
  missing: "未安装，可从 GitHub 下载",
  installed: "已安装，校验通过",
  ready: "驱动可用",
  invalid: "文件校验失败，请替换为官方版本后重新检查。",
  unreadable: "无法读取驱动，请检查文件权限和占用。",
  installFailed: "安装失败，请检查网络代理和目录写入权限。",
  startFailed: "启动检测失败，请检查执行权限和安全软件。",
};

const driverReasons: Record<NonNullable<ComputerDriver["reason"]>, string> = {
  osVersion: "系统版本过低，请升级后重试。",
  dependencies: "缺少系统依赖，请安装后重试。",
  session: "无法连接桌面会话，请在 X11 或 Wayland 桌面中重试。",
  locked: "屏幕已锁定，请解锁后重试。",
  accessibility: "尚未授权辅助功能，授权后请重新检测。",
  recording: "未授权屏幕录制，仅截图不可用，其他操作可用。",
};

function DriverSettings(props: { wb: Workbench; p: Palette; platform: NonNullable<ComputerPreference["platform"]> }) {
  const { wb, p } = props;
  const info = signal<ComputerDriver | null>(null);
  const busy = signal<string>("");
  const action = () => {
    if (props.platform === "linux") return info() ? "test" : "status";
    switch (info()?.state) {
      case "missing": case "installFailed": return "install";
      case "installed": case "ready": case "startFailed": return "test";
      default: return "status";
    }
  };
  const description = () => {
    const driver = info();
    const hint = props.platform === "macos" ? "需 macOS 14 或更高版本。请在「系统设置 → 隐私与安全性」中手动授予辅助功能和屏幕录制权限。"
      : props.platform === "linux" ? "内置 AT-SPI，无需安装驱动。需要系统 Python 3、PyGObject 和 Atspi 2.0。X11 和 Wayland 下仅支持读取控件、按下控件和替换文字。" : "";
    const status = busy() || (!driver ? "无法获取驱动状态" : driver.reason ? driverReasons[driver.reason]
      : props.platform === "linux" && driver.state === "installed" ? "已内置" : driverStates[driver.state]);
    return (driver?.version ? driver.version + " · " : "") + tr(status) + (hint ? "\n" + tr(hint) : "");
  };
  async function run() {
    if (busy()) return;
    const request = action();
    busy.set(request === "install" ? "安装中…" : "正在检测…");
    try {
      info.set(await wb.api.computerDriver(request));
    } catch {
      info.set(null);
    } finally {
      busy.set("");
    }
  }
  void run();
  return (
    <Row p={p} title="电脑操作驱动" desc={description()}>
      <Btn p={p} small disabled={!!busy()} label={action() === "install" ? "下载并安装" : action() === "test" ? "检测驱动" : "重新检查"}
        onPress={() => void run()} />
    </Row>
  );
}

export function ComputerSettings(props: { wb: Workbench; p: Palette }) {
  const { wb, p } = props;
  const pref = signal<ComputerPreference | null>(null);
  const draft = signal<ComputerPolicy | null>(null);
  const enabling = signal(false);
  const exceptions = signal(false);
  const picking = signal(false);
  const appName = signal("");
  const saving = signal(false);
  const error = signal("");
  const note = { fontFamily: FONT_SANS, fontSize: TYPE.control, lineHeight: 20, color: p.charcoal } as const;
  const row = { flexDirection: "row", alignItems: "center", gap: GAP.related } as const;
  const rules = computed(() => Object.entries(draft()?.rules ?? {}));
  const platform = () => pref()?.platform ?? "windows";
  const windows = () => platform() === "windows";
  const mode = () => !windows() ? "逐次批准" : pref()?.policy.autoRead ? "自动浏览" : "先询问";
  const count = () => Object.keys(pref()?.policy.rules ?? {}).length;
  function editPolicy(edit: boolean, enable = false) {
    enabling.set(enable);
    appName.set("");
    error.set("");
    exceptions.set(false);
    picking.set(false);
    draft.set(edit ? pref()?.policy ?? null : null);
  }
  function setRule(name: string, rule?: "ask" | "block" | "allow") {
    const policy = draft();
    if (!policy) return;
    const key = windows() ? name.trim().toLowerCase() : name.trim();
    if (rule) {
      const invalid = !key || key.length > 255 || /[\\/*?:"<>|\x00-\x1f\x7f-\x9f]/.test(key);
      if (windows() && (invalid || !key.endsWith(".exe") || key.length <= 4)) {
        return error.set("请输入进程文件名，例如 msedge.exe，不含路径或通配符。");
      }
      if (platform() === "macos" && (invalid || !/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(key))) {
        return error.set("请输入区分大小写的 Bundle ID，例如 com.apple.TextEdit。");
      }
      if (platform() === "linux" && (invalid || key === "." || key === "..")) {
        return error.set("请输入可执行文件名，例如 gedit，不含路径或通配符。");
      }
    }
    const next = rule ? { ...policy.rules, [key]: rule } : { ...policy.rules };
    if (!rule) delete next[key];
    draft.set({ ...policy, rules: next });
    picking.set(false);
    appName.set("");
    error.set("");
  }
  function RunningApps() {
    // Keep the snapshot inside this opening of the picker, independent of settings polling.
    const apps = signal<string[] | null>(null);
    const failed = signal(false);
    void wb.api.computerApps().then(names => apps.set(names), () => failed.set(true));
    const matches = computed(() => {
      const query = appName().trim().toLowerCase();
      return apps()?.filter(name => name.includes(query)) ?? [];
    });
    return (
      <View style={{ backgroundColor: p.canvas, borderRadius: RADIUS.control, padding: SPACE.xs, borderWidth: 1, borderColor: p.hairline }}>
        <If when={!matches().length}>
          {() => <Text style={{ ...note, padding: SPACE.sm, color: failed() ? p.warning : p.graphite }}>
            {tr(failed() ? "无法读取运行中应用，请手动输入进程名或重新展开。" : !apps() ? "正在读取运行中应用…" : "没有匹配的运行中应用，可手动输入进程名。")}
          </Text>}
        </If>
        <Scroll style={{ maxHeight: CONTROL.sm * 5 }}>
          <Each of={matches()} key={(name) => name}>
            {(name) => <View role="button" accessible focusable accessibilityLabel={tr("选择 %{app}", { app: name() })}
              hoverStyle={{ backgroundColor: p.ashHover }} activeStyle={{ backgroundColor: p.ashActive }}
              style={{ ...row, paddingHorizontal: SPACE.sm, minHeight: CONTROL.sm, borderRadius: RADIUS.xs }}
              onPress={() => { appName.set(name()); picking.set(false); error.set(""); }}>
              <Text style={{ ...note, flex: 1, minWidth: 0 }}>{name()}</Text>
            </View>}
          </Each>
        </Scroll>
      </View>
    );
  }
  let revision = 0;
  async function sync(enabled?: boolean, policy?: ComputerPolicy) {
    const request = ++revision;
    const write = enabled !== undefined || !!policy;
    if (write) saving.set(true);
    try {
      if (policy && !windows()) policy = { ...policy, autoRead: false };
      const next = await wb.api.computerSettings({ enabled, policy, palette: {
        paper: p.paper, ink: p.ink, danger: p.danger, info: p.info, running: p.statusRunning, line: p.inkSoft,
      } });
      if (request !== revision) return;
      const stopped = !next.enabled && (enabled === false || pref()?.enabled);
      if (stopped || (policy && pref()?.enabled && JSON.stringify(pref()?.policy) !== JSON.stringify(next.policy))) wb.resetComputer();
      pref.set(next);
      if (write || stopped) editPolicy(false);
      else if (!draft()) error.set("");
    } catch {
      if (request === revision) error.set("无法同步电脑操作设置，请重试。");
    } finally {
      if (request === revision) saving.set(false);
    }
  }
  void sync();
  // The native emergency hotkey can turn this off while the settings dialog is open.
  effect(() => {
    if (!windows() || !pref()?.enabled || !wb.settingsOpen()) return;
    const timer = setInterval(() => { if (!saving()) void sync(); }, 1000);
    return () => clearInterval(timer);
  });
  return (
    <If when={!!pref()?.supported || !!error()}>
      {() => (
        <Card p={p}>
          <Row p={p} last title="电脑操作" desc={windows() ? "适用于所有本机原生 pi 会话。默认逐次确认，可按当前会话或单个应用免确认。"
            : "适用于所有本机原生 pi 会话。每次操作都需批准，不支持全局快捷键。"}>
            <If when={!!pref() && !pref()?.policyError}>
              {() => <View style={row}>
                <If when={!draft()}>
                  {() => <Btn p={p} small rawLabel label={count() ? tr("%{mode} · %{count} 项例外", { mode: tr(mode()), count: count() }) : tr("%{mode} · 权限设置", { mode: tr(mode()) })}
                    accessibilityLabel="管理电脑操作权限" disabled={saving()} onPress={() => editPolicy(true)} />}
                </If>
                <If when={!draft() || !!pref()?.enabled}>
                  {() => <Toggle p={p} label={pref()?.enabled ? "关闭全局电脑操作" : "开启全局电脑操作"}
                    checked={!!pref()?.enabled} disabled={saving()}
                    onChange={(next) => next ? editPolicy(true, true) : void sync(false)} />}
                </If>
              </View>}
            </If>
          </Row>
          <If when={!!draft()}>
            {() => (
              <View style={{ paddingHorizontal: SPACE.lg, paddingBottom: SPACE.md, gap: GAP.related }}>
                <If when={windows()}>
                  {() => <View style={{ gap: GAP.related }}>
                    <View style={row}>
                      <Text style={{ ...note, flex: 1, fontWeight: 600 }}>{tr("自动浏览")}</Text>
                      <Toggle p={p} label={draft()?.autoRead ? "关闭自动浏览" : "开启自动浏览"} checked={!!draft()?.autoRead}
                        disabled={saving()} onChange={(autoRead) => draft.set({ ...draft()!, autoRead })} />
                    </View>
                    <Text style={note}>{tr(draft()?.autoRead
                      ? "允许自动读取应用列表、窗口标题和控件文本，每轮共可小步滚动 3 次。"
                      : "读取和滚动前先询问。可按窗口授予本轮读取或有限滚动权限。")}</Text>
                  </View>}
                </If>
                <Text style={{ ...note, color: p.graphite }}>{tr(pref()?.enabled
                  ? "修改权限会停止所有会话的电脑操作。新权限从下一条本地消息起生效。"
                  : windows() ? "重启后仍有效。若未安装，首次使用时会下载驱动。窗口内容会发送给模型，并保存在会话中。"
                  : "重启后仍有效。读取的内容会发送给模型，并保存在会话中。")}</Text>
                <View style={row}>
                  <Btn p={p} small rawLabel label={tr("应用例外（%{count}）", { count: rules().length })} accessibilityLabel="编辑应用例外"
                    onPress={() => { exceptions.set(!exceptions()); picking.set(false); appName.set(""); error.set(""); }} />
                  <View style={{ flex: 1 }} />
                  <Btn p={p} label="取消" tone="ghost" disabled={saving()} onPress={() => editPolicy(false)} />
                  <Btn p={p} label={enabling() ? "确认开启" : "保存权限"} tone="primary" disabled={saving() || !!appName().trim()}
                    onPress={() => void sync(enabling() ? true : undefined, draft()!)} />
                </View>
                <If when={exceptions()}>
                  {() => <View style={{ gap: GAP.related, paddingTop: SPACE.xs }}>
                    <Text style={{ ...note, color: p.graphite }}>{tr(platform() === "macos" ? "按 Bundle ID 禁止访问，区分大小写。"
                      : platform() === "linux" ? "按可执行文件名禁止访问，同名应用共用规则。"
                      : "按进程名匹配，同名应用共用规则。「每次询问」隐藏窗口标题，「禁止访问」隐藏整个应用。")}</Text>
                    <View style={row}>
                      <Input testID="computer-app-name" value={appName()} onChange={({ value }) => appName.set(value)}
                        placeholder={tr(platform() === "macos" ? "Bundle ID，如 com.apple.TextEdit" : platform() === "linux" ? "可执行文件名，如 gedit"
                          : picking() ? "筛选或输入进程名" : "进程名，如 msedge.exe")} style={{ ...inputStyle(p), flex: 1, minWidth: 0 }} />
                      <If when={windows()}>
                        {() => <Btn p={p} label={picking() ? "收起应用" : "运行中应用"} disabled={saving()} onPress={() => picking.set(!picking())} />}
                      </If>
                      <If when={windows()}>
                        {() => <Btn p={p} label="每次询问" disabled={saving()} onPress={() => setRule(appName(), "ask")} />}
                      </If>
                      <Btn p={p} label="禁止访问" tone="danger" disabled={saving()} onPress={() => setRule(appName(), "block")} />
                    </View>
                    <If when={windows() && picking()}>{() => <RunningApps />}</If>
                    <Each of={rules()} key={(item) => item[0]}>
                      {(item) => <View style={row}>
                        <Text style={{ ...note, flex: 1, minWidth: 0 }}>{item()[0]}</Text>
                        <Text style={{ ...note, color: item()[1] === "block" ? p.danger : item()[1] === "allow" ? p.success : p.graphite }}>{tr(item()[1] === "block" ? "禁止访问" : item()[1] === "allow" ? "永久允许" : "每次询问")}</Text>
                        <Btn p={p} small label="移除" accessibilityLabel={tr("移除例外 %{app}", { app: item()[0] })} tone="ghost" disabled={saving()} onPress={() => setRule(item()[0])} />
                      </View>}
                    </Each>
                  </View>}
                </If>
              </View>
            )}
          </If>
          <If when={!!pref()?.policyError}>
            {() => <Text style={{ ...note, color: p.danger, paddingHorizontal: SPACE.lg, paddingBottom: SPACE.md }}>{tr("无法读取 computer-use-policy.json，电脑操作已停用。请修复权限文件后重启。")}</Text>}
          </If>
          <If when={windows() && !!pref()?.enabled}>
            {() => <Text style={{ ...note, paddingHorizontal: SPACE.lg, paddingBottom: SPACE.md, color: pref()?.hotkey ? p.graphite : p.warning }}>
              {pref()?.hotkey ? tr("%{key} 紧急停止所有会话并关闭此开关", { key: emergencyKey }) : tr("紧急快捷键不可用，仅支持逐次批准。关闭此开关可停止所有会话。")}
            </Text>}
          </If>
          <If when={!!error() || !!pref()?.saveFailed}>
            {() => <Row p={p} title={error() || "已停止，但未能保存关闭状态。请在重启前重试。"}>
              <If when={!draft()}>{() => <Btn p={p} small label="重试" onPress={() => void sync(pref()?.saveFailed ? false : undefined)} />}</If>
            </Row>}
          </If>
          <If when={!!pref()?.supported}>{() => <DriverSettings wb={wb} p={p} platform={platform()} />}</If>
        </Card>
      )}
    </If>
  );
}

export function computerOutcomeColor(outcome: string | undefined, p: Palette) {
  if (outcome === "失败") return p.danger;
  if (outcome === "待核对" || outcome === "读回不同") return p.warning;
  return p.graphite;
}

export function computerActive(wb: Workbench) {
  const state = wb.chat.computer();
  return !!(state?.paused || state?.running || state?.pending || state?.grant || state?.scroll || state?.sessionAuto ||
    (state?.recent?.length && (wb.chat.streaming() || wb.chat.sending() || wb.chat.compacting())));
}

export function ComputerPanel(props: { wb: Workbench; p: Palette; docked?: boolean; history: () => boolean; close: () => void }) {
  const { wb, p, docked } = props;
  const state = wb.chat.computer;
  const busy = wb.chat.computerBusy;
  const caption = { fontFamily: FONT_SANS, fontSize: TYPE.caption, lineHeight: 18, color: p.graphite } as const;
  const row = { flexDirection: "row", alignItems: "center", gap: GAP.related } as const;
  const heading = { fontFamily: FONT_SANS, fontSize: TYPE.body, lineHeight: 20, fontWeight: 600, color: p.inkStrong } as const;
  const body = { fontFamily: FONT_SANS, fontSize: TYPE.control, lineHeight: 20, color: p.charcoal } as const;
  const panel = { padding: SPACE.md, gap: GAP.related, backgroundColor: p.paper, borderWidth: 1,
    borderColor: p.hairlineStrong, borderRadius: RADIUS.panel } as const;
  const preview = () => {
    const id = state()?.previewId;
    if (id) void wb.controlComputer({ action: "preview", id });
  };
  const recent = computed(() => state()?.recent ?? []);
  const granted = computed(() => state()?.grantedWindows ?? []);
  const requests = computed(() => {
    const req = state()?.enabled && !state()?.paused ? state()?.pending : null;
    return req ? [req] : [];
  });

  const pauseKeys = computed(() => {
    const id = state()?.pauseId;
    return id ? [id] : [];
  });

  function StopOrClose() {
    return (
      <If when={props.history()} else={
        <View style={row}>
          <Each of={pauseKeys()} key={(id) => id}>
            {(key) => {
              const id = key();
              return (
                <If when={!!state()?.paused} else={
                  <Btn p={p} label="暂停" accessibilityLabel="暂停电脑操作" small disabled={!!busy()}
                    onPress={() => void wb.controlComputer({ action: "pause", id })} />
                }>
                  {() => <Btn p={p} label="继续" accessibilityLabel="继续电脑操作" small disabled={!!busy()}
                    onPress={() => void wb.controlComputer({ action: "resume", id })} />}
                </If>
              );
            }}
          </Each>
          <Btn p={p} label="停止本轮" small icon={Square} tone="danger" disabled={busy() === "disable"}
            onPress={() => void wb.controlComputer({ action: "disable" })} />
        </View>
      }>
        {() => <Btn p={p} label="收起记录" small onPress={props.close} />}
      </If>
    );
  }

  function EmergencyHint() {
    return (
      <If when={!props.history() && state()?.hotkey !== undefined}>
        {() => <Text style={{ ...caption, color: state()?.hotkey ? p.graphite : p.warning }}>
          {state()?.hotkey ? tr("%{key} 停止所有会话并关闭全局开关", { key: emergencyKey }) : tr("快捷键不可用，请使用「停止本轮」或关闭全局开关")}
        </Text>}
      </If>
    );
  }

  function Details() {
    return (
      <View style={{ gap: docked ? GAP.group : GAP.related }}>
        {!docked ? <EmergencyHint /> : null}
        <If when={!props.history() && state()?.overlay === false}>
          {() => <Text style={{ ...caption, color: p.warning }}>{tr("悬浮条不可用，请在这里停止电脑操作。")}</Text>}
        </If>
        <If when={!!state()?.paused}>
          {() => (
            <View style={{ gap: GAP.tight }}>
              <Text style={{ ...body, color: p.warning }}>{tr(state()?.finishing ? "已发出的动作仍可能完成，后续操作已暂停。"
                : state()?.pending ? "继续后仍需批准，90 秒审批时限不变。" : "暂停期间不执行新动作，单步等待最多 90 秒。")}</Text>
              <If when={!!(state()?.pending || state()?.operation)}>
                {() => <Text style={heading}>{tr(state()?.pending?.title ?? state()?.operation ?? "")}</Text>}
              </If>
            </View>
          )}
        </If>
        <If when={!!state()?.operationTarget || (!!state()?.paused && !!state()?.pending?.target)}>
          {() => <Text style={{ ...body, numberOfLines: docked ? undefined : 2 }}>{state()?.operationTarget ?? state()?.pending?.target}</Text>}
        </If>
        <If when={!!state()?.point && (!state()?.pending || !!state()?.paused)}>
          {() => <Text style={caption}>{clickPoint(state()?.point)}</Text>}
        </If>
        <If when={!state()?.paused && !!state()?.progress}>
          {() => <Text style={body}>{computerProgress(state()?.progress ?? "")}</Text>}
        </If>
        <If when={!!state()?.scroll}>
          {() => (
            <View style={row}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={body}>{tr(docked ? "%{step} · 剩余 %{count} 次" : "%{step} · 还可自动执行 %{count} 次", {
                  step: scrollStep(state()?.scroll?.step ?? ""), count: state()?.scroll?.remaining ?? "",
                })}</Text>
                <Text style={{ ...caption, numberOfLines: docked ? undefined : 1 }}>#{state()?.scroll?.window} · {state()?.scroll?.target}</Text>
              </View>
              <Btn p={p} label="撤销滚动" small disabled={!!busy()} onPress={() => void wb.controlComputer({ action: "revokeScroll" })} />
            </View>
          )}
        </If>
        <If when={!!state()?.grant}>
          {() => (
            <View style={{ gap: GAP.tight }}>
              <View style={row}>
                <Text style={{ ...body, flex: 1, numberOfLines: docked ? undefined : 1 }}>
                  {granted().length > 1 ? tr("本轮可读取 %{count} 个窗口", { count: granted().length }) : tr("本轮可读取：%{window}", { window: state()?.grant ?? "" })}
                </Text>
                <Btn p={p} label={state()?.browseRemaining != null ? "撤销浏览" : "撤销读取"} small disabled={!!busy()} onPress={() => void wb.controlComputer({ action: "revoke" })} />
              </View>
              <If when={state()?.browseRemaining != null}>
                {() => <Text style={caption}>{tr("还可上下滚动 %{count} 次，用完后仅保留读取权限。", { count: state()?.browseRemaining ?? 0 })}</Text>}
              </If>
              <If when={granted().length > 1}>
                {() => <Scroll style={{ maxHeight: caption.lineHeight * 2 }}>
                  <Each of={granted()} key={(w) => w.window}>
                    {(w) => <Text style={caption}>#{w().window} · {w().title}</Text>}
                  </Each>
                </Scroll>}
              </If>
            </View>
          )}
        </If>
        <If when={!props.history() && !!state()?.sessionAuto}>
          {() => (
            <View style={row}>
              <Text style={{ ...body, flex: 1, minWidth: 0 }}>{tr("当前会话已免确认（例外规则仍生效）")}</Text>
              <Btn p={p} small label="关闭会话免确认" disabled={!!busy()} onPress={() => void wb.controlComputer({ action: "revokeSession" })} />
            </View>
          )}
        </If>
        <Each of={requests()} key={(req) => req.id}>
          {(req) => {
            // 绑定当前可见的请求，不能把上一条的点击用于刚轮询到的下一条。
            const id = req().id;
            const detailHeight = body.lineHeight * (docked ? 12 : 5);
            const overflow = signal(false);
            const selection = wb.chat.computerSelection;
            const saved = computed(() => selection()?.id === id ? selection() : null);
            const extras = () => saved()?.windows ?? [];
            const extended = () => saved()?.extended ?? false;
            const grantLabel = () => extras().length
              ? tr(extended() ? "本轮浏览 %{count} 个窗口" : "本轮可读 %{count} 个窗口", { count: extras().length + 1 })
              : tr(extended() ? "本轮浏览此窗口" : "本轮可读此窗口");
            const options = computed(() => req().otherWindows ?? []);
            const marker = req().clickPreview;
            const src = signal("");
            const failed = signal(false);
            const ready = signal(false);
            const valid = () => !!marker && state()?.previewId === marker.id && state()?.pending?.id === id && !state()?.paused;
            const canApprove = () => !busy() && state()?.pending?.id === id && !state()?.paused
              && (!state()?.point || (valid() && ready() && !failed()));
            if (marker) {
              let started = false;
              effect(() => {
                if (started || !valid() || busy()) return;
                const timer = setTimeout(() => {
                  if (!valid() || busy()) return;
                  started = true;
                  void wb.controlComputer({ action: "preview", id: marker.id }, image => src.set(image))
                    .then(() => { if (!src()) failed.set(true); });
                }, 0);
                return () => clearTimeout(timer);
              });
            }
            return (
              <View style={{ gap: GAP.related }}>
                <View style={row}>
                  <Text style={{ ...heading, flex: 1 }}>{tr(req().title)}</Text>
                  <If when={!!req().level}>{() => <Text style={caption}>{tr(req().canAllowTree && extended() ? "读取和滚动" : req().level ?? "")}</Text>}</If>
                  <If when={overflow()}>
                    <Text style={{ fontSize: TYPE.caption, lineHeight: 18, color: p.graphite }}>{tr("滚动查看全文")}</Text>
                  </If>
                </View>
                <Scroll testID="computer-detail" style={{ maxHeight: detailHeight }}>
                  <View onLayout={({ bounds }) => overflow.set(bounds.size.height > detailHeight)}>
                    <Text style={body}>{approvalDetail(req())}</Text>
                  </View>
                </Scroll>
                <If when={!!state()?.point}>
                  {() => (
                    <If when={valid() && !failed() ? marker : null} else={<Text style={{ ...body, color: p.warning }}>{tr("无法核对落点，请拒绝并重新截图。")}</Text>}>
                      {(target) => (
                        <View role="button" accessible focusable accessibilityLabel={tr(ready() ? "放大查看点击落点" : "正在加载截图…")}
                          onPress={() => { if (valid() && ready()) preview(); }}
                          style={{ height: CONTROL.lg * (docked ? 5 : 3), backgroundColor: p.canvas, borderRadius: RADIUS.control, justifyContent: "center" }}>
                          <If when={src()} else={<Spinner p={p} size={14} color={p.charcoal} />}>
                            {(image) => <ClickImage src={image()} marker={target()} label={tr("点击落点预览")}
                              onReady={() => ready.set(true)} onError={() => failed.set(true)} />}
                          </If>
                        </View>
                      )}
                    </If>
                  )}
                </If>
                <If when={!!req().canAllowTree && options().length > 0}>
                  {() => (
                    <View style={{ gap: GAP.tight }}>
                      <Text style={caption}>{tr("本轮也可读取同一应用的其他窗口（可选）")}</Text>
                      <Scroll testID="computer-windows" style={{ maxHeight: CONTROL.sm * 3 }}>
                        <Each of={options()} key={(w) => w.window}>
                          {(w) => {
                            const n = w().window;
                            const checked = () => extras().includes(n);
                            return (
                              <View role="checkbox" focusable accessible accessibilityLabel={tr("同时读取窗口 %{number} %{title}", { number: n, title: w().title })}
                                onPress={() => {
                                  if (busy() || state()?.pending?.id !== id) return;
                                  selection.set({ id, extended: extended(), windows: checked() ? extras().filter(v => v !== n) : [...extras(), n] });
                                }}
                                hoverStyle={{ backgroundColor: p.ashHover }}
                                style={{ ...row, minHeight: CONTROL.sm, paddingHorizontal: SPACE.sm, borderRadius: RADIUS.xs,
                                  backgroundColor: checked() ? p.accentSoft : p.canvas }}>
                                <View style={{ width: 16, height: 16, borderRadius: RADIUS.xs, alignItems: "center", justifyContent: "center",
                                  borderWidth: 1, borderColor: checked() ? p.ink : p.hairlineBold, backgroundColor: checked() ? p.ink : p.paper }}>
                                  <If when={checked()}><Icon icon={Check} size={11} style={{ color: p.paper }} /></If>
                                </View>
                                <Text style={{ ...body, flex: 1, minWidth: 0 }}>#{n} · {w().title}</Text>
                              </View>
                            );
                          }}
                        </Each>
                      </Scroll>
                    </View>
                  )}
                </If>
                <If when={!!req().canAllowTree || !!req().canAllowScroll}>
                  {() => (
                    <View style={row}>
                      <Text style={{ ...body, flex: 1 }}>{req().canAllowTree
                        ? tr("本轮浏览：所选窗口共可上下小步滚动 3 次")
                        : tr(extended() ? "连续滚动：仅此窗口，可上下小步滚动，含本次共 6 次。" : "连续滚动关闭：仅此窗口同向同幅，含本次共 3 次。")}</Text>
                      <Toggle p={p} label={req().canAllowTree ? "本轮浏览" : "连续滚动"} checked={extended()} disabled={!!busy()}
                        onChange={(next) => {
                          if (state()?.pending?.id === id) selection.set({ id, windows: extras(), extended: next });
                        }} />
                    </View>
                  )}
                </If>
                <View style={{ ...row, flexWrap: "wrap", gap: GAP.tight }}>
                  <Btn p={p} small label="允许当前会话不再授权" disabled={!canApprove()}
                    onPress={() => { if (canApprove()) void wb.controlComputer({ action: "allowSession", id }); }} />
                  <If when={!!req().appBundle}>
                    {() => <Btn p={p} small label="永久授权" disabled={!canApprove()}
                      onPress={() => { if (canApprove()) void wb.controlComputer({ action: "allowAlways", id }); }} />}
                  </If>
                </View>
                <Text style={caption}>{tr("永久授权仅作用于当前应用，可在权限设置移除；「每次询问」「禁止访问」例外仍生效。")}</Text>
                <View style={{ ...row, flexWrap: "wrap", justifyContent: "flex-end" }}>
                  <If when={!!req().background}>
                    {() => <Text style={{ ...caption, flexGrow: 1 }}>{tr("仅尝试后台操作")}</Text>}
                  </If>
                  <If when={req().disturb}>
                    {() => (
                      <View style={{ ...row, flexGrow: 1, width: docked ? "100%" : undefined, maxWidth: "100%" }}>
                        <Icon icon={CircleAlert} size={14} style={{ color: p.warning }} />
                        <Text style={{ ...caption, flexShrink: 1, color: p.warning }}>{tr("可能切换焦点，打断你的操作")}</Text>
                      </View>
                    )}
                  </If>
                  <Btn p={p} label="拒绝" disabled={!!busy()} onPress={() => void wb.controlComputer({ action: "deny", id })} />
                  <If when={!!req().canAllowScroll}>
                    {() => <Btn p={p} label={extended() ? "允许滚动 6 次" : "允许滚动 3 次"} disabled={!!busy()}
                      onPress={() => void wb.controlComputer({ action: "allowScroll", id, flexible: extended() })} />}
                  </If>
                  <If when={!!req().canAllowTree}>
                    {() => <Btn p={p} rawLabel label={grantLabel()} disabled={!!busy()}
                      onPress={() => void wb.controlComputer({ action: extended() ? "allowBrowse" : "allowTree", id, extraWindows: extras() })} />}
                  </If>
                  <Btn p={p} label={req().disturb ? "允许打断一次" : "仅允许一次"} tone="primary" disabled={!canApprove()}
                    onPress={() => { if (canApprove()) void wb.controlComputer({ action: "allow", id }); }} />
                </View>
              </View>
            );
          }}
        </Each>
        <If when={docked && !!state()?.previewId && !state()?.pending?.clickPreview}>
          {() => <ComputerScreenshot wb={wb} p={p} />}
        </If>
        <If when={(docked || !state()?.pending) && recent().length > 0}>
          {() => (
            <View style={{ gap: GAP.related }}>
              <If when={docked}><Text style={heading}>{tr("最近步骤")}</Text></If>
              <Scroll testID="computer-recent" style={{ maxHeight: docked ? undefined : CONTROL.sm * 3 }}>
                <Each of={recent()} key={(step) => step.id}>
                  {(step) => (
                    <View style={{ gap: GAP.tight, paddingVertical: docked ? SPACE.sm : 0,
                      borderTopWidth: docked ? 1 : 0, borderTopColor: p.hairline }}>
                      <View style={{ ...row, minHeight: docked ? body.lineHeight : CONTROL.sm }}>
                        <Text style={{ ...body, flex: 1, minWidth: 0, numberOfLines: docked ? 2 : 1 }}>
                          {tr(step().title)}{!docked && step().target ? ` · ${step().target}` : ""}
                        </Text>
                        <Text style={{ ...caption, color: computerOutcomeColor(step().outcome, p) }}>{tr(step().outcome)}</Text>
                      </View>
                      <If when={docked && !!step().target}>{() => <Text style={caption}>{step().target}</Text>}</If>
                      <If when={!!step().point}>{() => <Text style={caption}>{clickPoint(step().point)}</Text>}</If>
                      <If when={!!step().hint}>{() => <Text style={body}>{tr(step().hint ?? "")}</Text>}</If>
                    </View>
                  )}
                </Each>
              </Scroll>
            </View>
          )}
        </If>
      </View>
    );
  }

  return (
    <If when={!!state()?.enabled}>
      {() => (
        <View style={docked ? { flex: 1, minHeight: 0, padding: SPACE.md, gap: GAP.group } : panel}>
          <View style={{ ...row, flexWrap: "wrap" }}>
            <If when={!!state()?.running} else={<Icon icon={Monitor} size={14} style={{ color: p.graphite }} />}>
              {() => <Spinner p={p} size={14} color={p.charcoal} />}
            </If>
            <Text style={{ ...body, flex: 1, fontWeight: 500 }}>
              {tr(state()?.paused ? "电脑操作已暂停" : state()?.running ? state()?.operation || "正在操作电脑" : state()?.pending ? "电脑操作待批准" : props.history() ? "最近的电脑操作" : "本轮电脑操作")}
            </Text>
            <If when={!!state()?.overlay}>
              {() => <Text style={caption}>{tr("会话 #%{id}", { id: wb.chat.runtimeId() ?? "" })}</Text>}
            </If>
            <If when={!docked}>
              {() => <IconButton p={p} icon={PanelRight} tooltip="在侧栏查看电脑操作"
                onPress={() => { wb.setDrawerTab("computer"); wb.drawerOpen.set(true); }} />}
            </If>
            <If when={!docked && !!state()?.previewId && !state()?.pending?.clickPreview}>
              {() => <Btn p={p} label="查看截图" accessibilityLabel="查看最新窗口截图" small icon={ImageIcon} disabled={!!busy()} onPress={preview} />}
            </If>
            {!docked ? <StopOrClose /> : null}
          </View>
          {docked ? (
            // 新审批从顶部开始，不继承浏览记录时的滚动位置。
            <Each of={[state()?.paused ? "paused" : state()?.pending?.id ?? ""]} key={(id) => id}>
              {() => <Scroll style={{ flex: 1, minHeight: 0 }}><Details /></Scroll>}
            </Each>
          ) : <Details />}
          {docked ? (
            <View style={{ ...row, flexShrink: 0, borderTopWidth: 1, borderTopColor: p.hairline, paddingTop: SPACE.md }}>
              <View style={{ flex: 1, minWidth: 0 }}><EmergencyHint /></View>
              <StopOrClose />
            </View>
          ) : null}
        </View>
      )}
    </If>
  );
}

function ComputerScreenshot(props: { wb: Workbench; p: Palette }) {
  const { wb, p } = props;
  const previews = computed(() => {
    const id = wb.chat.computer()?.previewId;
    return id ? [id] : [];
  });
  return (
    <Each of={previews()} key={(id) => id}>
      {(item) => {
        const id = item();
        const src = signal("");
        const command = { action: "preview", id } as const;
        return (
          <View style={{ gap: GAP.related }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
              <Text style={{ flex: 1, fontFamily: FONT_SANS, fontSize: TYPE.body, fontWeight: 600, color: p.inkStrong }}>{tr("最近窗口截图")}</Text>
              <Btn p={p} label={src() ? "隐藏截图" : "显示截图"} small icon={ImageIcon} disabled={!!wb.chat.computerBusy()}
                onPress={() => src() ? src.set("") : void wb.controlComputer(command, (image) => src.set(image))} />
            </View>
            <If when={!!src()}>
              {() => (
                <View role="button" focusable accessible accessibilityLabel={tr("放大窗口截图")}
                  onPress={() => void wb.controlComputer(command)}
                  style={{ height: CONTROL.lg * 5, backgroundColor: p.canvas, borderRadius: RADIUS.control, overflow: "hidden" }}>
                  <Image src={src()} style={{ width: "100%", height: "100%", objectFit: "contain" }} />
                </View>
              )}
            </If>
          </View>
        );
      }}
    </Each>
  );
}
