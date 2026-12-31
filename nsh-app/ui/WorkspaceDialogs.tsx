import { tr } from './i18n';
import { dialogAnimation } from "./plugins/motion";
import { Scroll, signal, Text, View } from "nsh";
import { Dialog, Input } from "nsh/base";
import { FileDialog } from "nsh/desktop";
import { Icon } from "./icon";
import {
  Check,
  FolderKanban,
  FolderOpen,
  FolderPlus,
  Layers,
  Pencil,
  RefreshCw,
  Trash2,
} from "nsh-icon-lucide";
import type { Project, ProjectGroup, Session } from "./api";
import { orderedProjects } from "./projectOrder";
import type { Palette } from "./theme";
import { GAP, SPACE, FONT_MONO, FONT_SANS } from "./theme";
import type { Workbench } from "./workbench";

function dialogStyle(p: Palette, width: number) {
  return {
    width,
    alignSelf: "center" as const,
    marginHorizontal: "auto" as const,
    marginVertical: "auto" as const,
    backgroundColor: p.paper,
    borderWidth: 1,
    borderColor: p.hairlineStrong,
    borderRadius: 16,
    borderCurve: "continuous" as const,
    overflow: "hidden" as const,
    boxShadow: p.shadowModal,
  };
}

function DialogAction(props: {
  p: Palette;
  label: string;
  accessibilityLabel?: string;
  primary?: boolean;
  danger?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const p = props.p;
  const bg = props.primary ? p.ink : props.danger ? p.dangerBg : p.paper;
  const fg = props.primary ? p.paper : props.danger ? p.danger : p.charcoal;
  return (
    <View
      role="button"
      focusable
      accessible
      accessibilityLabel={tr(props.accessibilityLabel ?? props.label)}
      onPress={() => {
        if (!props.disabled) props.onPress();
      }}
      hoverStyle={{ opacity: props.disabled ? 0.6 : 0.9 }}
      activeStyle={{ opacity: 0.8 }}
      style={{
        height: 32,
        paddingHorizontal: SPACE.md,
        borderRadius: 8,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: bg,
        borderWidth: props.primary || props.danger ? 0 : 1,
        borderColor: p.hairlineStrong,
        opacity: props.disabled ? 0.5 : 1,
      }}
    >
      <Text style={{ fontSize: 12.5, lineHeight: 16, fontWeight: 600, color: fg, fontFamily: FONT_SANS }}>
        {tr(props.label)}
      </Text>
    </View>
  );
}

function DialogHeader(props: { p: Palette; icon: any; title: string; subtitle?: string }) {
  const p = props.p;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: GAP.group,
        paddingHorizontal: SPACE.lg,
        paddingVertical: SPACE.md,
        borderBottomWidth: 1,
        borderBottomColor: p.hairline,
      }}
    >
      <View
        style={{
          width: 30,
          height: 30,
          borderRadius: 8,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: p.ash,
        }}
      >
        <Icon icon={props.icon} size={15} style={{ color: p.ink }} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
        <Text style={{ fontSize: 14, lineHeight: 19, fontWeight: 600, color: p.inkStrong, fontFamily: FONT_SANS }}>
          {tr(props.title)}
        </Text>
        <If when={!!props.subtitle}>
          <Text style={{ fontSize: 11.5, lineHeight: 15, color: p.mist, fontFamily: FONT_SANS, numberOfLines: 1 }}>
            {tr(props.subtitle ?? '')}
          </Text>
        </If>
      </View>
    </View>
  );
}

function inputStyle(p: Palette) {
  return {
    height: 34,
    paddingHorizontal: SPACE.md,
    backgroundColor: p.canvas,
    color: p.charcoal,
    fontSize: 13,
    lineHeight: 18,
    fontFamily: FONT_SANS,
    placeholderColor: p.mist,
    caretColor: p.ink,
    borderWidth: 1,
    borderColor: p.hairlineStrong,
    borderRadius: 8,
  };
}

export function AddProjectDialog(props: { wb: Workbench; p: Palette; onClose: () => void }) {
  const wb = props.wb;
  const p = props.p;
  const path = signal("");
  const name = signal("");
  const error = signal("");
  const busy = signal(false);

  const chooseFolder = async () => {
    error.set("");
    try {
      const picked = await FileDialog.openFolder({ title: tr("选择项目目录") });
      if (picked) {
        path.set(picked);
        if (!name().trim()) {
          const parts = picked.replace(/\\/g, "/").split("/").filter(Boolean);
          name.set(parts[parts.length - 1] ?? "");
        }
      }
    } catch (e) {
      error.set(tr('无法打开系统文件夹选择器，可直接粘贴目录路径（%{error}）', { error: String(e) }));
    }
  };

  const submit = async () => {
    if (busy()) return;
    const target = path().trim();
    if (!target) {
      error.set(tr("请选择或输入本地目录路径"));
      return;
    }
    busy.set(true);
    error.set("");
    const ok = await wb.addLocalProject(target, name().trim() || undefined);
    busy.set(false);
    if (ok || wb.projects().some((project) => project.path === target)) props.onClose();
  };

  return (
    <Dialog
      open
      animation={dialogAnimation(props.wb)}
      accessibilityLabel={tr("添加本地目录")}
      backdropStyle={{ backgroundColor: p.overlay }}
      style={dialogStyle(p, 540)}
      onCancel={props.onClose}
      onOpenChange={({ open }) => {
        if (!open) props.onClose();
      }}
    >
      <DialogHeader
        p={p}
        icon={FolderPlus}
        title={tr("添加本地目录")}
        subtitle="目录只在 NSH 工作区登记，不会修改旧版 PiDeck 数据"
      />
      <View style={{ padding: SPACE.lg, gap: GAP.block }}>
        <View style={{ gap: GAP.tight }}>
          <Text style={{ fontSize: 11.5, lineHeight: 15, fontWeight: 600, color: p.graphite, fontFamily: FONT_SANS }}>
            {tr('项目目录')}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
            <Input
              autoFocus
              value={path()}
              onChange={({ value }) => {
                path.set(value);
                error.set("");
              }}
              onSubmit={() => void submit()}
              placeholder={tr("输入或粘贴目录路径，例如 D:\\work\\project")}
              style={{ ...inputStyle(p), flex: 1, minWidth: 0 }}
            />
            <View
              role="button"
              focusable
              accessible
              accessibilityLabel={tr("选择文件夹")}
              onPress={() => void chooseFolder()}
              hoverStyle={{ backgroundColor: p.ashHover }}
              activeStyle={{ backgroundColor: p.ashActive }}
              style={{
                height: 34,
                paddingHorizontal: SPACE.md,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: p.hairlineStrong,
                flexDirection: "row",
                alignItems: "center",
                gap: GAP.tight,
                backgroundColor: p.paper,
              }}
            >
              <Icon icon={FolderOpen} size={14} style={{ color: p.graphite }} />
              <Text style={{ fontSize: 12, lineHeight: 16, color: p.charcoal, fontFamily: FONT_SANS }}>{tr('选择…')}</Text>
            </View>
          </View>
        </View>
        <View style={{ gap: GAP.tight }}>
          <Text style={{ fontSize: 11.5, lineHeight: 15, fontWeight: 600, color: p.graphite, fontFamily: FONT_SANS }}>
            {tr('显示名称（可选）')}
          </Text>
          <Input
            value={name()}
            onChange={({ value }) => name.set(value)}
            onSubmit={() => void submit()}
            placeholder={tr("默认使用目录名")}
            style={inputStyle(p)}
          />
        </View>
        <If when={!!error()}>
          <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.danger, fontFamily: FONT_SANS }}>{error()}</Text>
        </If>
      </View>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: GAP.related,
          paddingHorizontal: SPACE.lg,
          paddingVertical: SPACE.md,
          borderTopWidth: 1,
          borderTopColor: p.hairline,
          backgroundColor: p.canvasRaised,
        }}
      >
        <DialogAction p={p} label={tr("取消")} onPress={props.onClose} />
        <DialogAction p={p} label={busy() ? "添加中…" : "添加项目"} primary disabled={busy()} onPress={() => void submit()} />
      </View>
    </Dialog>
  );
}

function ToggleRow(props: { p: Palette; project: Project; checked: boolean; disabled?: boolean; onPress: () => void }) {
  const p = props.p;
  return (
    <View
      role="button"
      focusable
      accessible
      accessibilityLabel={tr('勾选项目 %{name}', { name: props.project.name })}
      onPress={props.onPress}
      hoverStyle={{ backgroundColor: p.ashHover }}
      activeStyle={{ backgroundColor: p.ashActive }}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: GAP.group,
        paddingHorizontal: SPACE.md,
        paddingVertical: SPACE.sm,
        borderRadius: 7,
        backgroundColor: props.checked ? p.accentSoft : "transparent",
      }}
    >
      <View
        style={{
          width: 16,
          height: 16,
          borderRadius: 4,
          borderWidth: 1,
          borderColor: props.checked ? p.ink : p.hairlineStrong,
          backgroundColor: props.checked ? p.ink : p.paper,
          alignItems: "center",
          justifyContent: "center",
          flexShrink: 0,
        }}
      >
        <If when={props.checked}>
          <Icon icon={Check} size={11} style={{ color: p.paper }} />
        </If>
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ fontSize: 12.5, lineHeight: 17, fontWeight: 500, color: p.charcoal, fontFamily: FONT_SANS, numberOfLines: 1 }}>
          {props.project.name}
        </Text>
        <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, fontFamily: FONT_SANS, numberOfLines: 1 }}>
          {props.project.kind === "chat" ? tr("PiDeck Chat 项目") : props.project.path}
        </Text>
      </View>
      <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, fontFamily: FONT_SANS }}>
        {tr('%{count} 会话', { count: props.project.sessionCount })}
      </Text>
    </View>
  );
}

export function GroupDialog(props: {
  wb: Workbench;
  p: Palette;
  group: ProjectGroup | null;
  onClose: () => void;
}) {
  const wb = props.wb;
  const p = props.p;
  const editing = !!props.group;
  const name = signal(props.group?.name ?? "");
  const selected = signal<Record<string, boolean>>(
    Object.fromEntries((props.group?.projectIds ?? []).map((id) => [id, true])),
  );
  const error = signal("");
  const busy = signal(false);

  const toggle = (id: string) => {
    selected.set({ ...selected(), [id]: !selected()[id] });
  };
  const candidates = () => wb.projects().filter((project) => project.kind !== "chat");
  const chosenIds = () =>
    orderedProjects(candidates(), props.group?.projectIds ?? [])
      .map((project) => project.id)
      .filter((id) => !!selected()[id]);

  const save = async () => {
    if (busy()) return;
    const title = name().trim();
    if (!title) {
      error.set(tr("请输入分组名称"));
      return;
    }
    busy.set(true);
    error.set("");
    const ids = chosenIds();
    const ok = props.group
      ? await wb.updateGroup(props.group.id, title, ids)
      : await wb.createGroup(title, ids);
    busy.set(false);
    if (ok) props.onClose();
  };

  const remove = async () => {
    if (!props.group || busy()) return;
    busy.set(true);
    await wb.deleteGroup(props.group.id);
    busy.set(false);
    props.onClose();
  };

  return (
    <Dialog
      open
      animation={dialogAnimation(props.wb)}
      accessibilityLabel={tr(editing ? "编辑项目分组" : "新建项目分组")}
      backdropStyle={{ backgroundColor: p.overlay }}
      style={dialogStyle(p, 560)}
      onCancel={props.onClose}
      onOpenChange={({ open }) => {
        if (!open) props.onClose();
      }}
    >
      <DialogHeader
        p={p}
        icon={Layers}
        title={editing ? "编辑项目分组" : "新建项目分组"}
        subtitle="一个分组可以包含多个本地目录；项目也可单独保留在分组外"
      />
      <View style={{ padding: SPACE.lg, gap: GAP.block }}>
        <View style={{ gap: GAP.tight }}>
          <Text style={{ fontSize: 11.5, lineHeight: 15, fontWeight: 600, color: p.graphite, fontFamily: FONT_SANS }}>
            {tr('分组名称')}
          </Text>
          <Input
            autoFocus
            value={name()}
            onChange={({ value }) => {
              name.set(value);
              error.set("");
            }}
            onSubmit={() => void save()}
            placeholder={tr("例如：工作项目、客户端、后端服务")}
            style={inputStyle(p)}
          />
        </View>
        <View style={{ gap: GAP.tight }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Text style={{ fontSize: 11.5, lineHeight: 15, fontWeight: 600, color: p.graphite, fontFamily: FONT_SANS }}>
              {tr('包含的项目目录')}
            </Text>
            <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, fontFamily: FONT_SANS }}>
              {tr('已选 %{selected} / %{total}', { selected: chosenIds().length, total: candidates().length })}
            </Text>
          </View>
          <Scroll
            style={{
              maxHeight: 280,
              borderRadius: 9,
              borderWidth: 1,
              borderColor: p.hairline,
              backgroundColor: p.canvasRaised,
              padding: SPACE.xs,
            }}
          >
            <View>
              <Each of={candidates()} key={(project) => project.id}>
              {(getProject) => (
                <ToggleRow
                  p={p}
                  project={getProject()}
                  checked={!!selected()[getProject().id]}
                  onPress={() => toggle(getProject().id)}
                />
              )}
            </Each>
            <If when={candidates().length === 0}>
              <View style={{ alignItems: "center", paddingVertical: SPACE.lg }}>
                <Text style={{ fontSize: 12, lineHeight: 17, color: p.mist, fontFamily: FONT_SANS }}>
                  {tr('还没有项目，先关闭并添加目录')}
                </Text>
              </View>
            </If>
            </View>
          </Scroll>
        </View>
        <If when={!!error()}>
          <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.danger, fontFamily: FONT_SANS }}>{error()}</Text>
        </If>
      </View>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: GAP.related,
          paddingHorizontal: SPACE.lg,
          paddingVertical: SPACE.md,
          borderTopWidth: 1,
          borderTopColor: p.hairline,
          backgroundColor: p.canvasRaised,
        }}
      >
        <If when={editing}>
          <DialogAction p={p} label={tr("删除分组")} accessibilityLabel={tr("删除分组")} danger onPress={() => void remove()} />
        </If>
        <View style={{ flex: 1 }} />
        <DialogAction p={p} label={tr("取消")} onPress={props.onClose} />
        <DialogAction
          p={p}
          label={busy() ? "保存中…" : editing ? "保存分组" : "创建分组"}
          accessibilityLabel={editing ? "保存分组" : "创建分组"}
          primary
          disabled={busy()}
          onPress={() => void save()}
        />
      </View>
    </Dialog>
  );
}

/** 重命名会话弹窗。 */
export function RenameSessionDialog(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const dialog = wb.sessionDialog();
  const target = dialog || { kind: "rename" as const, sessionId: "", title: "" };
  const title = signal("");
  const error = signal("");
  const busy = signal(false);
  const close = () => wb.closeSessionDialog();

  const submit = async () => {
    if (busy()) return;
    error.set("");
    if (!title().trim()) {
      error.set(tr("会话标题不能为空"));
      return;
    }
    busy.set(true);
    const stub = { id: target.sessionId, title: target.title } as Session;
    const ok = await wb.renameSession(stub, title());
    busy.set(false);
    if (ok) close();
    else error.set(tr("重命名失败，请查看提示"));
  };

  return (
    <Dialog
      open
      animation={dialogAnimation(props.wb)}
      accessibilityLabel={tr("重命名会话")}
      style={dialogStyle(p, 440)}
      onCancel={close}
      onOpenChange={({ open }) => {
        if (!open) close();
      }}
    >
      <DialogHeader
        p={p}
        icon={Pencil}
        title={tr("重命名会话")}
        subtitle="只修改 NSH 工作区中的显示标题，不修改旧版会话文件"
      />
      <View style={{ padding: SPACE.lg, gap: GAP.group }}>
        <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.graphite, fontFamily: FONT_SANS, numberOfLines: 1 }}>
          {tr('当前标题：%{title}', { title: target.title || tr('未命名会话') })}
        </Text>
        <Input
          autoFocus
          value={title()}
          onChange={({ value }) => {
            title.set(value);
            error.set("");
          }}
          onSubmit={() => void submit()}
          placeholder={tr("输入新的会话标题")}
          style={inputStyle(p)}
        />
        <If when={!!error()}>
          <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.danger, fontFamily: FONT_SANS }}>{error()}</Text>
        </If>
      </View>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: GAP.related,
          paddingHorizontal: SPACE.lg,
          paddingVertical: SPACE.md,
          borderTopWidth: 1,
          borderTopColor: p.hairline,
          backgroundColor: p.canvasRaised,
        }}
      >
        <DialogAction p={p} label={tr("取消")} onPress={close} />
        <DialogAction
          p={p}
          label={busy() ? "保存中…" : "保存标题"}
          accessibilityLabel={tr("保存标题")}
          primary
          disabled={busy()}
          onPress={() => void submit()}
        />
      </View>
    </Dialog>
  );
}

export function RestartAgentDialog(props: { wb: Workbench; p: Palette; onClose: () => void; onConfirm: () => void }) {
  const { p, onClose, onConfirm } = props;
  return (
    <Dialog
      open
      animation={dialogAnimation(props.wb)}
      accessibilityLabel={tr("重启 Agent")}
      style={dialogStyle(p, 380)}
      onCancel={onClose}
      onOpenChange={({ open }) => {
        if (!open) onClose();
      }}
    >
      <DialogHeader p={p} icon={RefreshCw} title={tr("停止当前任务并重启 Agent？")} />
      <View style={{ padding: SPACE.lg, gap: GAP.block }}>
        <Text style={{ fontSize: 12.5, lineHeight: 18, color: p.charcoal, fontFamily: FONT_SANS }}>
          {tr('重启会中断当前回复，已保存的会话记录会保留。')}
        </Text>
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: GAP.related }}>
          <DialogAction p={p} label={tr("取消")} accessibilityLabel={tr("取消重启")} onPress={onClose} />
          <DialogAction p={p} label={tr("停止并重启")} danger onPress={onConfirm} />
        </View>
      </View>
    </Dialog>
  );
}

/** 删除会话确认弹窗（写入 NSH 删除墓碑）。 */
export function DeleteSessionDialog(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const dialog = wb.sessionDialog();
  const target = dialog || { kind: "delete" as const, sessionId: "", title: "" };
  const busy = signal(false);
  const close = () => wb.closeSessionDialog();

  const submit = async () => {
    if (busy()) return;
    busy.set(true);
    const stub = { id: target.sessionId, title: target.title } as Session;
    await wb.deleteSession(stub);
    busy.set(false);
  };

  return (
    <Dialog
      open
      animation={dialogAnimation(props.wb)}
      accessibilityLabel={tr("删除会话")}
      style={dialogStyle(p, 440)}
      onCancel={close}
      onOpenChange={({ open }) => {
        if (!open) close();
      }}
    >
      <DialogHeader
        p={p}
        icon={Trash2}
        title={tr("删除会话")}
        subtitle="写入 NSH 删除墓碑并从列表隐藏，不会物理删除旧版 PiDeck 会话文件"
      />
      <View style={{ padding: SPACE.lg, gap: GAP.group }}>
        <Text style={{ fontSize: 12, lineHeight: 18, color: p.charcoal, fontFamily: FONT_SANS }}>
          {tr('确认删除「%{title}」？删除后不会出现在活动、聊天与搜索结果中。', { title: target.title || tr('未命名会话') })}
        </Text>
      </View>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: GAP.related,
          paddingHorizontal: SPACE.lg,
          paddingVertical: SPACE.md,
          borderTopWidth: 1,
          borderTopColor: p.hairline,
          backgroundColor: p.canvasRaised,
        }}
      >
        <DialogAction p={p} label={tr("取消")} onPress={close} />
        <DialogAction
          p={p}
          label={busy() ? "删除中…" : "确认删除"}
          accessibilityLabel={tr("确认删除")}
          danger
          disabled={busy()}
          onPress={() => void submit()}
        />
      </View>
    </Dialog>
  );
}

/** 项目设置弹窗：重命名、固定到顶部、从工作区移除（不触碰旧数据与磁盘目录）。 */
export function ProjectDialog(props: { wb: Workbench; p: Palette }) {
  const wb = props.wb;
  const p = props.p;
  const dialog = wb.projectDialog();
  const projectId = dialog?.projectId ?? "";
  const fallback = wb.projects().find((item) => item.id === projectId);
  const current = () => wb.projects().find((item) => item.id === projectId) ?? fallback;
  const name = signal("");
  const error = signal("");
  const saved = signal(false);
  const busy = signal(false);
  const confirming = signal(false);
  const close = () => wb.closeProjectDialog();

  const saveName = async () => {
    if (busy()) return;
    error.set("");
    saved.set(false);
    const project = current();
    if (!project) return;
    if (!name().trim()) {
      error.set(tr("项目名称不能为空"));
      return;
    }
    busy.set(true);
    const ok = await wb.renameProject(project, name());
    busy.set(false);
    if (ok) {
      name.set("");
      saved.set(true);
    } else {
      error.set(tr("重命名失败，请查看提示"));
    }
  };

  const togglePin = async () => {
    if (busy()) return;
    const project = current();
    if (!project) return;
    busy.set(true);
    await wb.pinProject(project, !project.pinned);
    busy.set(false);
  };

  const remove = async () => {
    if (busy()) return;
    busy.set(true);
    const ok = await wb.removeProjectById(projectId);
    busy.set(false);
    if (ok) close();
    else confirming.set(false);
  };

  const isLocal = () => (current()?.origin ?? "local") === "local";

  return (
    <Dialog
      open
      animation={dialogAnimation(props.wb)}
      accessibilityLabel={tr("项目设置")}
      style={dialogStyle(p, 480)}
      onCancel={close}
      onOpenChange={({ open }) => {
        if (!open) close();
      }}
    >
      <DialogHeader
        p={p}
        icon={FolderKanban}
        title={tr("项目设置")}
        subtitle={
          isLocal()
            ? "只修改 NSH 工作区的本地项目登记，不修改旧版 PiDeck 数据或磁盘目录"
            : "旧版 PiDeck 项目只写 NSH 覆盖，不修改旧版 projects.json 或磁盘目录"
        }
      />
      <View style={{ paddingHorizontal: SPACE.lg, paddingVertical: SPACE.md, gap: GAP.block }}>
        <View
          style={{
            borderRadius: 9,
            borderWidth: 1,
            borderColor: p.hairline,
            backgroundColor: p.canvasRaised,
            paddingHorizontal: SPACE.md,
            paddingVertical: SPACE.sm,
            gap: GAP.tight,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.tight }}>
            <Text style={{ flex: 1, fontSize: 13, lineHeight: 18, fontWeight: 600, color: p.inkStrong, numberOfLines: 1 }}>
              {current()?.name ?? tr("项目")}
            </Text>
            <View style={{ paddingHorizontal: SPACE.xs, borderRadius: 4, backgroundColor: p.accentSoft }}>
              <Text style={{ fontSize: 9.5, lineHeight: 12, fontWeight: 600, color: p.graphite, fontFamily: FONT_SANS }}>
                {tr(isLocal() ? "本地目录" : "旧版 PiDeck")}
              </Text>
            </View>
            <If when={!!current()?.pinned}>
              <Text style={{ fontSize: 10, lineHeight: 13, fontWeight: 600, color: p.graphite, fontFamily: FONT_SANS }}>
                {tr('已固定')}
              </Text>
            </If>
          </View>
          <Text style={{ fontSize: 11, lineHeight: 15, color: p.graphite, fontFamily: FONT_MONO, numberOfLines: 2 }}>
            {current()?.path || "PiDeck Chat"}
          </Text>
          <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, fontFamily: FONT_SANS }}>
            {tr('%{count} 个会话', { count: current()?.sessionCount ?? 0 })}
            {current() && !current()?.exists && current()?.kind !== "chat" ? tr(" · 目录不存在") : ""}
          </Text>
        </View>

        <View style={{ gap: GAP.related }}>
          <Text style={{ fontSize: 11.5, lineHeight: 15, fontWeight: 600, color: p.graphite, fontFamily: FONT_SANS }}>
            {tr('重命名')}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: GAP.related }}>
            <Input
              value={name()}
              onChange={({ value }) => {
                name.set(value);
                error.set("");
                saved.set(false);
              }}
              onSubmit={() => void saveName()}
              placeholder={tr("输入新的项目名称")}
              style={{ ...inputStyle(p), flex: 1, minWidth: 0 }}
            />
            <DialogAction
              p={p}
              label={busy() ? "保存中…" : "保存名称"}
              accessibilityLabel={tr("保存名称")}
              primary
              disabled={busy()}
              onPress={() => void saveName()}
            />
          </View>
          <If when={!!saved()}>
            <Text style={{ fontSize: 11, lineHeight: 15, color: p.success, fontFamily: FONT_SANS }}>{tr('项目名称已保存')}</Text>
          </If>
          <If when={!!error()}>
            <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.danger, fontFamily: FONT_SANS }}>{error()}</Text>
          </If>
        </View>

        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: GAP.group,
            borderRadius: 9,
            borderWidth: 1,
            borderColor: p.hairline,
            paddingHorizontal: SPACE.md,
            paddingVertical: SPACE.sm,
          }}
        >
          <View style={{ flex: 1, minWidth: 0, gap: GAP.tight }}>
            <Text style={{ fontSize: 12.5, lineHeight: 17, fontWeight: 600, color: p.inkStrong, fontFamily: FONT_SANS }}>
              {tr('固定到顶部')}
            </Text>
            <Text style={{ fontSize: 10.5, lineHeight: 14, color: p.mist, fontFamily: FONT_SANS }}>
              {tr('固定后排在项目列表前面，可随时取消。')}
            </Text>
          </View>
          <DialogAction
            p={p}
            label={current()?.pinned ? "取消固定" : "固定到顶部"}
            accessibilityLabel={current()?.pinned ? "取消固定" : "固定到顶部"}
            disabled={busy()}
            onPress={() => void togglePin()}
          />
        </View>

        <View
          style={{
            borderRadius: 9,
            borderWidth: 1,
            borderColor: p.hairline,
            paddingHorizontal: SPACE.md,
            paddingVertical: SPACE.sm,
            gap: GAP.group,
          }}
        >
          <View style={{ gap: GAP.tight }}>
            <Text style={{ fontSize: 12.5, lineHeight: 17, fontWeight: 600, color: p.danger, fontFamily: FONT_SANS }}>
              {tr('从工作区移除')}
            </Text>
            <Text style={{ fontSize: 10.5, lineHeight: 15, color: p.graphite, fontFamily: FONT_SANS }}>
              {tr(isLocal()
                ? "只移除 NSH 工作区中的项目登记，不删除磁盘目录与会话文件。"
                : "只在 NSH 中隐藏这个旧版 PiDeck 项目，不修改旧版 projects.json 或磁盘目录。")}
            </Text>
          </View>
          <If when={!confirming()}>
            <View style={{ flexDirection: "row", justifyContent: "flex-start" }}>
              <DialogAction
                p={p}
                label={tr("从工作区移除")}
                accessibilityLabel={tr("从工作区移除")}
                danger
                disabled={busy()}
                onPress={() => confirming.set(true)}
              />
            </View>
          </If>
          <If when={confirming()}>
            <View style={{ gap: GAP.related }}>
              <Text style={{ fontSize: 11.5, lineHeight: 16, color: p.charcoal, fontFamily: FONT_SANS }}>
                {tr('确认移除「%{name}」？会话文件仍保留在磁盘上，重新添加同一目录可恢复。', { name: current()?.name ?? tr('该项目') })}
              </Text>
              <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: GAP.related }}>
                <DialogAction p={p} label={tr("取消")} onPress={() => confirming.set(false)} />
                <DialogAction
                  p={p}
                  label={busy() ? "移除中…" : "确认移除"}
                  accessibilityLabel={tr("确认移除")}
                  danger
                  disabled={busy()}
                  onPress={() => void remove()}
                />
              </View>
            </View>
          </If>
        </View>
      </View>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "flex-end",
          gap: GAP.related,
          paddingHorizontal: SPACE.lg,
          paddingVertical: SPACE.md,
          borderTopWidth: 1,
          borderTopColor: p.hairline,
          backgroundColor: p.canvasRaised,
        }}
      >
        <DialogAction p={p} label={tr("关闭")} accessibilityLabel={tr("关闭项目设置")} onPress={close} />
      </View>
    </Dialog>
  );
}

