import { computed, effect, signal, Storage } from "nsh";
import { tr } from "./i18n";
import type { Project } from "./api";
import type { Workbench } from "./workbench";

type Edge = "before" | "after";

/** 保留已有项目的相对顺序，新增成员按原列表顺序追加。 */
export function orderedProjects(projects: Project[], order: string[]): Project[] {
  const remaining = new Map(projects.map((project) => [project.id, project]));
  const result: Project[] = [];
  for (const id of order) {
    const project = remaining.get(id);
    if (project) {
      result.push(project);
      remaining.delete(id);
    }
  }
  return result.concat([...remaining.values()]);
}

/** 先移出再定位，避免向下拖动时插入位置偏一行。 */
export function moveProject(ids: string[], source: string, target: string, edge: Edge): string[] | null {
  const from = ids.indexOf(source);
  if (from < 0 || source === target || !ids.includes(target)) return null;
  const next = ids.slice();
  next.splice(from, 1);
  const to = next.indexOf(target) + (edge === "after" ? 1 : 0);
  if (from === to) return null;
  next.splice(to, 0, source);
  return next;
}

/** 分组已有 projectIds；未分组只保存侧栏显示偏好，不改旧目录或工作区数据。 */
export function createProjectList(wb: Workbench, groupId?: string) {
  const group = () => wb.groups().find((item) => item.id === groupId);
  const key = computed(() => {
    const info = wb.info();
    return info ? `sidebar.projectOrder:${info.workspaceFile ?? info.dataDir}` : "";
  });
  const stored = signal<{ name: string; ids: string[] } | null>(null);
  const saved = () => stored()?.name === key() ? stored()?.ids : undefined;
  if (!groupId) {
    effect(() => {
      const name = key();
      if (!name) return;
      let current = true;
      void Storage.getItem(name).then((raw) => {
        if (!current) return;
        const ids: unknown = raw ? JSON.parse(raw) : [];
        stored.set({ name, ids: Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [] });
      }).catch(() => {
        if (current) {
          stored.set({ name, ids: [] });
          wb.showToast(tr("无法读取项目排序，已使用默认顺序"), "danger");
        }
      });
      return () => { current = false; };
    });
  }

  const items = computed(() => {
    const projects = wb.projects().filter((project) => project.kind !== "chat");
    if (groupId) {
      const byId = new Map(projects.map((project) => [project.id, project]));
      return (group()?.projectIds ?? []).map((id) => byId.get(id)).filter((p): p is Project => !!p);
    }
    const grouped = new Set(wb.groups().flatMap((item) => item.projectIds));
    const list = orderedProjects(projects.filter((project) => !grouped.has(project.id)), saved() ?? []);
    return list.sort((a, b) => Number(b.pinned) - Number(a.pinned));
  });

  let saving = false;
  function sourceId(value: unknown, target: string) {
    if (saving || (!groupId && !saved())) return null;
    if (!value || typeof value !== "object" || !("kind" in value) || value.kind !== "sidebar-project" || !("id" in value)) return null;
    const source = items().find((item) => item.id === value.id);
    const dest = items().find((item) => item.id === target);
    if (!source || !dest || source === dest || (!groupId && source.pinned !== dest.pinned)) return null;
    return source.id;
  }

  async function drop(value: unknown, target: string, edge: Edge) {
    const source = sourceId(value, target);
    if (!source) return;
    const current = group();
    const ids = current?.projectIds ?? items().map((item) => item.id);
    const next = moveProject(ids, source, target, edge);
    if (!next) return;
    saving = true;
    try {
      if (current) {
        await wb.updateGroup(current.id, current.name, next);
      } else {
        const name = key();
        await Storage.setItem(name, JSON.stringify(next));
        if (key() === name) stored.set({ name, ids: next });
      }
    } catch {
      wb.showToast(tr("保存项目排序失败"), "danger");
    } finally {
      saving = false;
    }
  }
  return { items, sourceId, drop };
}

/** 每个项目标题独立维护插入线，不把展开的会话或操作按钮变成拖动源。 */
export function projectDropTarget(list: ReturnType<typeof createProjectList>, target: string) {
  const indicator = signal<Edge | null>(null);
  const edge = (e: { y: number; height: number }) => e.y < e.height / 2 ? "before" : "after";
  return {
    indicator,
    canDrop: (value: unknown) => !!list.sourceId(value, target),
    onDragOver: (e: { y: number; height: number }) => indicator.set(edge(e)),
    onDragLeave: () => indicator.set(null),
    onDrop: (e: { value: unknown; y: number; height: number }) => {
      indicator.set(null);
      void list.drop(e.value, target, edge(e));
    },
  };
}
