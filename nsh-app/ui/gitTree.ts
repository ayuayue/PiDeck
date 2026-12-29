/**
 * Git 文件树建模与提交时间格式化纯函数：
 * 将平铺的变更文件列表折叠成压缩目录树（合并单子目录链），
 * 同时供工作区未提交变更与历史提交文件列表复用。
 */

export type GitViewMode = "flat" | "tree";

export interface GitTreeDirNode<T extends { path: string }> {
  kind: "dir";
  id: string;
  name: string;
  children: GitTreeNode<T>[];
  fileCount: number;
  filePaths: string[];
}

export interface GitTreeFileNode<T extends { path: string }> {
  kind: "file";
  id: string;
  name: string;
  file: T;
}

export type GitTreeNode<T extends { path: string }> = GitTreeDirNode<T> | GitTreeFileNode<T>;

interface MutableDir<T extends { path: string }> {
  name: string;
  path: string;
  dirs: Map<string, MutableDir<T>>;
  files: GitTreeFileNode<T>[];
}

function normalizeSegments(path: string): string[] {
  return path
    .replace(/\\/g, "/")
    .split("/")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function sortNodes<T extends { path: string }>(nodes: GitTreeNode<T>[]): GitTreeNode<T>[] {
  return nodes.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  });
}

function finalizeDir<T extends { path: string }>(dir: MutableDir<T>): GitTreeDirNode<T> {
  // 压缩单子目录链：例如 src -> main -> ipc 合并成 src/main/ipc，减少无意义层级。
  let current = dir;
  let label = dir.name;
  while (current.files.length === 0 && current.dirs.size === 1) {
    const onlyChild = current.dirs.values().next().value as MutableDir<T>;
    label = `${label}/${onlyChild.name}`;
    current = onlyChild;
  }

  const children: GitTreeNode<T>[] = [];
  for (const sub of current.dirs.values()) {
    children.push(finalizeDir(sub));
  }
  for (const fileNode of current.files) {
    children.push(fileNode);
  }
  sortNodes(children);

  const filePaths: string[] = [];
  for (const child of children) {
    if (child.kind === "dir") filePaths.push(...child.filePaths);
    else filePaths.push(child.file.path);
  }

  return {
    kind: "dir",
    id: current.path,
    name: label,
    children,
    fileCount: filePaths.length,
    filePaths,
  };
}

/** 将平铺文件路径构建为按目录优先排序、压缩单子目录链的树形结构。 */
export function buildGitFileTree<T extends { path: string }>(files: T[]): GitTreeNode<T>[] {
  const root: MutableDir<T> = { name: "", path: "", dirs: new Map(), files: [] };

  for (const file of files) {
    const segments = normalizeSegments(file.path);
    if (segments.length === 0) continue;
    let cursor = root;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      const nextPath = cursor.path ? `${cursor.path}/${seg}` : seg;
      let child = cursor.dirs.get(seg);
      if (!child) {
        child = { name: seg, path: nextPath, dirs: new Map(), files: [] };
        cursor.dirs.set(seg, child);
      }
      cursor = child;
    }
    const name = segments[segments.length - 1];
    cursor.files.push({
      kind: "file",
      id: file.path,
      name,
      file,
    });
  }

  const nodes: GitTreeNode<T>[] = [];
  for (const dir of root.dirs.values()) {
    nodes.push(finalizeDir(dir));
  }
  for (const fileNode of root.files) {
    nodes.push(fileNode);
  }
  return sortNodes(nodes);
}

export type GitRow<T extends { path: string }> =
  | { kind: "file"; file: T; depth: number; label?: string }
  | { kind: "dir"; dir: GitTreeDirNode<T>; depth: number; key: string; expanded: boolean };

/** 一层虚拟列表只收展开行；目录操作仍使用完整子树的路径，不能只操作视口里的文件。 */
export function visibleGitRows<T extends { path: string }>(
  tree: GitTreeNode<T>[],
  prefix: string,
  collapsed: Readonly<Record<string, boolean>>,
): GitRow<T>[] {
  const rows: GitRow<T>[] = [];
  function visit(nodes: GitTreeNode<T>[], depth: number) {
    for (const node of nodes) {
      if (node.kind === "file") {
        rows.push({ kind: "file", file: node.file, label: node.name, depth });
      } else {
        const key = `${prefix}:${node.id}`;
        const expanded = !collapsed[key];
        rows.push({ kind: "dir", dir: node, depth, key, expanded });
        if (expanded) visit(node.children, depth + 1);
      }
    }
  }
  visit(tree, 0);
  return rows;
}

/** 拆分文件路径为目录前缀与文件名。 */
export function splitDirAndName(path: string): { dir: string; name: string } {
  const normalized = path.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  if (idx < 0) return { dir: "", name: normalized };
  return { dir: normalized.slice(0, idx), name: normalized.slice(idx + 1) };
}

/** 格式化提交时间为精确本地时间 `YYYY-MM-DD HH:mm`。 */
export function formatCommitDateTime(ts: number): string {
  if (!ts) return "—";
  const ms = ts < 10_000_000_000 ? ts * 1000 : ts;
  const d = new Date(ms);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${day} ${hh}:${mm}`;
}
