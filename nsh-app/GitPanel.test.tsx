import { expect, open, test } from "nsh/test";
import { coreApi } from "./ui/api";
import { createWorkbench } from "./ui/workbench";
import { buildGitFileTree, formatCommitDateTime, splitDirAndName } from "./ui/gitTree";

test("Git log deduplicates page requests and ignores a late page after refresh", async () => {
  let calls = 0;
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const wb = createWorkbench({
    ...coreApi,
    gitLog: async () => {
      const oldPage = ++calls === 1;
      if (oldPage) await pending;
      return { isRepo: true, commits: [], hasMore: oldPage };
    },
  });
  wb.projects.set([{
    id: "p", name: "p", kind: "local", path: "C:\\repo", environment: "local", exists: true, pinned: false,
    sortOrder: 0, lastOpenedAt: null, sessionCount: 0, activeSessionCount: 0,
  }]);
  wb.selectedProjectId.set("p");
  wb.git.commitsHasMore.set(true);
  const page = wb.loadGitLog(false);
  await wb.loadGitLog(false);
  expect(calls).toBe(1);
  await wb.loadGitLog(true);
  release();
  await page;
  expect(calls).toBe(2);
  expect(wb.git.commitsHasMore()).toBe(false);
  expect(wb.git.commitsLoadingMore()).toBe(false);
});

test("buildGitFileTree folds single-child chains and sorts directories before files", () => {
  const files = [
    { path: "README.md" },
    { path: "src/main/ipc/git.ts" },
    { path: "src/main/ipc/files.ts" },
    { path: "ui\\GitPanel.tsx" },
    { path: "ui/Drawer.tsx" },
  ];

  const tree = buildGitFileTree(files);
  expect(tree.map((n) => `${n.kind}:${n.name}`)).toEqual([
    "dir:src/main/ipc",
    "dir:ui",
    "file:README.md",
  ]);

  const ipcDir = tree[0];
  expect(ipcDir.kind).toBe("dir");
  if (ipcDir.kind === "dir") {
    expect(ipcDir.fileCount).toBe(2);
    expect(ipcDir.children.map((c) => c.name)).toEqual(["files.ts", "git.ts"]);
    expect(ipcDir.filePaths).toEqual(["src/main/ipc/files.ts", "src/main/ipc/git.ts"]);
  }

  const uiDir = tree[1];
  expect(uiDir.kind).toBe("dir");
  if (uiDir.kind === "dir") {
    expect(uiDir.children.map((c) => c.name)).toEqual(["Drawer.tsx", "GitPanel.tsx"]);
  }

  expect(splitDirAndName("src/main/ipc/git.ts")).toEqual({ dir: "src/main/ipc", name: "git.ts" });
  expect(splitDirAndName("README.md")).toEqual({ dir: "", name: "README.md" });
  expect(formatCommitDateTime(0)).toBe("—");
  expect(formatCommitDateTime(1_700_000_000_000)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
});

test("large Git lists share the first screen, recycle rows independently and page on demand", async () => {
  const app = await open("./testing/GitListPreview.tsx", {
    width: 320, height: 640, platform: "windows", colorScheme: "light",
  });
  const first = "label:查看提交 1000000 调整面板布局 0";
  await app.waitUntil(() => app.shows(first));
  const initial = app.layout(first);
  if (!initial) throw new Error("首条提交没有挂载");
  expect(initial.clipped).toBe(false);
  expect(app.texts()).not.toContain("ui/Panel239.tsx");
  expect(app.texts()).not.toContain("1000029");
  const top = initial.y;
  await app.scroll("id:git-changes", 8000);
  await app.waitUntil(() => app.shows("label:暂存 ui/Panel239.tsx"));
  expect(app.layout(first)?.y).toBe(top);
  await app.press("label:暂存 ui/Panel239.tsx");
  await app.waitUntil(() => app.shows("label:取消暂存 ui/Panel239.tsx"));
  expect(app.texts()).toContain("已暂存 1 项");
  await app.scroll("id:git-history", 1800);
  await app.press("label:加载更多提交");
  await app.waitUntil(() => app.texts().includes("1000030"));
  expect(app.texts()).not.toContain("1000000");
  expect(app.texts()).toContain("ui/Panel239.tsx");
  await app.press("label:查看提交 1000030 调整面板布局 30");
  await app.waitUntil(() => app.shows("label:查看提交文件 ui/Panel000.tsx 的 diff"));
  expect(app.texts()).not.toContain("Panel239.tsx");
});

test("file drawer mounts only nearby entries and opens the recycled row's path", async () => {
  const app = await open("./testing/GitListPreview.tsx", { width: 320, height: 640, platform: "windows" });
  await app.press("文件");
  await app.waitUntil(() => app.shows("label:目录 ui"));
  await app.press("label:目录 ui");
  await app.waitUntil(() => app.shows("label:文件 Panel000.tsx"));
  expect(app.texts()).toContain("Panel001.tsx");
  expect(app.texts()).not.toContain("Panel239.tsx");
  await app.scroll("id:file-tree", 7200);
  await app.waitUntil(() => app.shows("label:文件 Panel239.tsx"));
  // NSH 可保留首行的回收槽。首行必须完全滚出视口，相邻行应已回收。
  const first = app.layout("label:文件 Panel000.tsx");
  if (first) expect(first.y + first.height).toBeLessThanOrEqual(app.layout("id:file-tree")!.y);
  expect(app.layout("label:文件 Panel239.tsx")!.clipped).toBe(false);
  expect(app.texts()).not.toContain("Panel001.tsx");
  await app.press("label:文件 Panel239.tsx");
  await app.waitUntil(() => app.texts().some((text) => text.includes("preview: ui/Panel239.tsx")));
});

test("collapsed Git directories still stage the full subtree, including unmounted rows", async () => {
  const app = await open("./testing/GitListPreview.tsx", {
    width: 264, height: 640, platform: "windows", colorScheme: "dark",
  });
  await app.waitUntil(() => app.shows("label:树形视图"));
  await app.press("label:树形视图");
  await app.press("label:折叠目录 ui");
  await app.waitUntil(() => !app.texts().includes("Panel000.tsx"));
  await app.press("label:暂存 ui");
  await app.waitUntil(() => app.shows("label:取消暂存 ui"));
  expect(app.texts()).toContain("已暂存 240 项");
  await app.press("label:展开目录 ui");
  await app.waitUntil(() => app.shows("label:取消暂存 ui/Panel000.tsx"));
  expect(app.texts()).not.toContain("Panel239.tsx");
});

test("git panel switches between flat and tree view for changed files", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.texts().includes("Alpha"));
  await app.press("Git");
  await app.waitUntil(() => app.texts().includes("ui/AppShell.tsx"), { timeout: 4000 });
  expect(app.texts()).toContain("README.md");

  // 切换到树形视图：展开目录 ui，可见子节点 AppShell.tsx，并可折叠/展开
  await app.press("label:树形视图");
  await app.waitUntil(() => app.shows("label:折叠目录 ui"), { timeout: 4000 });
  expect(app.texts()).toContain("AppShell.tsx");
  expect(app.texts()).not.toContain("ui/AppShell.tsx");

  await app.press("label:折叠目录 ui");
  await app.waitUntil(() => app.shows("label:展开目录 ui"), { timeout: 4000 });
  await app.waitUntil(() => !app.texts().includes("AppShell.tsx"), { timeout: 4000 });

  await app.press("label:展开目录 ui");
  await app.waitUntil(() => app.texts().includes("AppShell.tsx"), { timeout: 4000 });

  await app.press("label:暂存 ui/AppShell.tsx");
  await app.waitUntil(() => app.shows("label:取消暂存 ui/AppShell.tsx"));
  expect(app.shows("label:取消暂存 ui")).toBe(true);
  await app.press("label:取消暂存 ui");
  await app.waitUntil(() => app.shows("label:暂存 ui/AppShell.tsx"));
  expect(app.shows("label:暂存 ui")).toBe(true);

  // 切换回平铺视图
  await app.press("label:平铺视图");
  await app.waitUntil(() => app.texts().includes("ui/AppShell.tsx"), { timeout: 4000 });
});

test("git row actions target the named file and require confirmation to discard", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1040,
    height: 640,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.texts().includes("Alpha"));
  await app.press("Git");
  await app.waitUntil(() => app.shows("label:暂存 ui/AppShell.tsx"));
  await app.press("label:暂存 ui/AppShell.tsx");
  await app.waitUntil(() => app.shows("label:取消暂存 ui/AppShell.tsx"));
  expect(app.shows("label:暂存 README.md")).toBe(true);
  expect(app.shows("label:丢弃 ui/AppShell.tsx")).toBe(false);
  await app.press("label:取消暂存 ui/AppShell.tsx");
  await app.waitUntil(() => app.shows("label:丢弃 ui/AppShell.tsx"));
  await app.press("label:丢弃 ui/AppShell.tsx");
  await app.waitUntil(() => app.shows("label:确认丢弃"));
  expect(app.shows("label:查看 ui/AppShell.tsx 的 diff")).toBe(true);
  await app.press("label:确认丢弃");
  await app.waitUntil(() => !app.shows("label:查看 ui/AppShell.tsx 的 diff"));
  expect(app.shows("label:暂存 README.md")).toBe(true);
});

test("git panel shows commit history, hover summary card, commit changed files and commit diff", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.texts().includes("Alpha"));
  await app.press("Git");
  await app.waitUntil(() => app.texts().includes("提交历史"), { timeout: 4000 });
  await app.waitUntil(() => app.texts().includes("d5b5219"), { timeout: 4000 });

  // 1. 每一条提交都展示在历史列表中
  expect(app.texts()).toContain("0b5e30e");
  expect(app.texts()).toContain("6370241");
  expect(app.texts()).toContain("HEAD -> nsh");

  // 2. 鼠标移入某条提交：触发选中并弹出 HoverCard 概要浮卡（显示提交正文、完整时间与统计）
  await app.hover("label:查看提交 d5b5219 feat(nsh): 优化会话右侧刻度线波浪伸缩动画与间距");
  await app.waitUntil(
    () => app.texts().some((text) => text.includes("拉宽相邻刻度间隙")) && app.texts().includes("查看更改文件"),
    { timeout: 4000 },
  );
  expect(app.texts().some((text) => text.includes("3 个文件"))).toBe(true);
  expect(app.texts()).toContain("+112");
  expect(app.texts()).toContain("-24");

  // 3. 点击提交打开详情，查看更改的文件列表并支持平铺/树形切换
  await app.press("label:查看提交 d5b5219 feat(nsh): 优化会话右侧刻度线波浪伸缩动画与间距");
  await app.waitUntil(() => app.texts().includes("更改的文件"), { timeout: 4000 });
  await app.waitUntil(() => app.shows("label:查看提交文件 ui/Timeline.tsx 的 diff"), { timeout: 4000 });
  expect(app.texts()).toContain("Timeline.tsx");
  expect(app.texts()).toContain("timelineModel.ts");
  expect(app.texts()).toContain("README.md");

  await app.press("label:树形视图");
  await app.waitUntil(() => app.shows("label:折叠目录 ui"), { timeout: 4000 });

  // 点击提交中的某个文件打开该提交的 diff
  await app.press("label:查看提交文件 ui/Timeline.tsx 的 diff");
  await app.waitUntil(
    () => app.texts().some((text) => text.includes("diff --git a/ui/Timeline.tsx b/ui/Timeline.tsx")),
    { timeout: 4000 },
  );
  expect(app.texts()).toContain("d5b5219");

  // 提交详情和 diff 可并排浏览，返回列表不应关闭编辑器。
  expect(app.shows("id:split-editor-pane")).toBe(true);
  expect(app.shows("label:查看提交文件 ui/Timeline.tsx 的 diff")).toBe(true);
  await app.press("label:返回 Git 列表");
  await app.waitUntil(() => app.texts().includes("未提交变更"), { timeout: 4000 });
  await app.waitUntil(() => app.texts().includes("提交历史"), { timeout: 4000 });
  expect(app.texts().some((text) => text.includes("diff --git a/ui/Timeline.tsx b/ui/Timeline.tsx"))).toBe(true);
});
