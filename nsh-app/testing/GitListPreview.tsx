import { mount, signal, Text, View } from "nsh";
import { coreApi, type GitCommitSummary, type GitStatus } from "../ui/api";
import { Drawer } from "../ui/Drawer";
import { applyLanguage } from "../ui/i18n";
import { DARK, LIGHT } from "../ui/theme";
import { createWorkbench } from "../ui/workbench";

const status: GitStatus = {
  isRepo: true, clean: false, branch: "nsh", upstream: "origin/nsh",
  files: Array.from({ length: 240 }, (_, i) => ({
    path: `ui/Panel${String(i).padStart(3, "0")}.tsx`, index: " ", worktree: "M", status: "M",
  })),
};
const commits: GitCommitSummary[] = Array.from({ length: 90 }, (_, i) => ({
  hash: String(1000000 + i), shortHash: String(1000000 + i), subject: `调整面板布局 ${i}`,
  authorName: "PiDeck", authorEmail: "", committedAt: Date.now() - (i + 1) * 60_000,
  refs: i === 0 ? ["HEAD -> nsh"] : [], parents: [], body: "", filesChanged: 240, insertions: 240, deletions: 0,
}));
const wb = createWorkbench({
  ...coreApi,
  fileTree: async (_, path) => {
    const entries = path === "ui"
      ? status.files.map((file) => ({ name: file.path.slice(3), path: file.path, isDir: false, size: 20 }))
      : [{ name: "ui", path: "ui", isDir: true, size: 0 }];
    return { path: path ?? "", entries, total: entries.length, truncated: false };
  },
  fileRead: async (_, path) => ({ path, name: path.slice(3), content: `preview: ${path}`, size: 20, binary: false, truncated: false }),
  gitStatus: async () => status,
  gitBranches: async () => ({ isRepo: true, current: "nsh", branches: ["nsh", "main"] }),
  gitLog: async (_, limit = 30, skip = 0) => ({
    isRepo: true, commits: commits.slice(skip, skip + limit), hasMore: skip + limit < commits.length,
  }),
  gitStage: async (_, paths) => ({
    ok: true,
    status: { ...status, files: status.files.map((file) => paths.includes(file.path) ? { ...file, index: "M", worktree: " " } : file) },
  }),
  gitCommitDetail: async (_, hash) => ({
    commit: commits.find((c) => c.hash === hash)!,
    files: status.files.map((file) => ({ ...file, insertions: 1, deletions: 0, binary: false })),
  }),
});
applyLanguage("zh-CN");
wb.projects.set([{
  id: "demo", name: "Demo", kind: "local", path: "C:\\demo", exists: true, environment: "local",
  pinned: false, sortOrder: 0, lastOpenedAt: 0, sessionCount: 0, activeSessionCount: 0,
}]);
wb.selectedProjectId.set("demo");
wb.drawerTab.set("git");
wb.refreshGit();

function Preview() {
  const dark = signal(false);
  return (
    <View style={{ height: "100%", backgroundColor: dark() ? DARK.canvas : LIGHT.canvas }}>
      <View role="button" accessible accessibilityLabel="切换主题" onPress={() => dark.set(!dark())}
        style={{ height: 42, justifyContent: "center", alignItems: "center" }}>
        <Text style={{ color: dark() ? DARK.inkStrong : LIGHT.inkStrong }}>切换主题</Text>
      </View>
      <View style={{ flex: 1, minHeight: 0 }}>
        <Each of={[dark()]} key={(value) => String(value)}>
          {(value) => <Drawer wb={wb} p={value() ? DARK : LIGHT} />}
        </Each>
      </View>
    </View>
  );
}
mount(Preview);
