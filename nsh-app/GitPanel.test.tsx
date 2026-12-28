import { expect, open, test } from "nsh/test";
import { buildGitFileTree, formatCommitDateTime, splitDirAndName } from "./ui/gitTree";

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

  // 返回提交详情，再返回 Git 列表
  await app.press("label:返回提交详情");
  await app.waitUntil(() => app.texts().includes("更改的文件"), { timeout: 4000 });
  await app.press("label:返回 Git 列表");
  await app.waitUntil(() => app.texts().includes("未提交变更"), { timeout: 4000 });
  await app.waitUntil(() => app.texts().includes("提交历史"), { timeout: 4000 });
});
