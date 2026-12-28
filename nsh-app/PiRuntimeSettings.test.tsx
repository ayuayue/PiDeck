import { expect, open, test } from "nsh/test";

test("pi 运行时设置：自动扫描候选、本机自定义校验、WSL 选择与恢复自动", async () => {
  const app = await open("./ui/ShellPreview.tsx", {
    width: 1280,
    height: 820,
    platform: "windows",
    colorScheme: "light",
  });
  await app.waitUntil(() => app.texts().includes("Alpha"));

  // 打开设置（默认进入「通用」）
  await app.keyboard.press("mod+,");
  await app.waitUntil(() => app.shows("label:关闭设置"));
  await app.waitUntil(() => app.texts().includes("pi 运行时与路径"), { timeout: 4000 });

  // 发现其他安装路径时保留启动校验结果，不锁住当前配置。
  await app.waitUntil(() => app.texts().includes("扫描中…"));
  expect(app.texts().some((t) => t.includes("pi 已就绪"))).toBe(true);
  expect(app.texts()).toContain("检测校验");
  await app.press("label:检测校验 pi 配置");
  await app.waitUntil(() => app.texts().some((t) => t.includes("pi 检测通过")));
  expect(app.texts()).toContain("扫描中…");
  await app.waitUntil(() => app.texts().includes("pnpm 全局"), { timeout: 4000 });
  expect(app.texts()).toContain("mise (Node 24.13.0)");
  expect(app.texts()).toContain("WSL (Ubuntu-24.04)");

  // 再次打开直接复用候选；显式重新扫描仍然会刷新。
  await app.press("label:关闭设置");
  await app.waitUntil(() => !app.shows("label:关闭设置"));
  await app.keyboard.press("mod+,");
  await app.waitUntil(() => app.shows("label:扫描 pi 路径"));
  expect(app.texts()).toContain("pnpm 全局");
  await app.wait(350);
  expect(app.texts()).toContain("重新扫描");
  await app.press("label:扫描 pi 路径");
  await app.waitUntil(() => app.texts().includes("扫描中…"));
  await app.waitUntil(() => app.texts().includes("重新扫描"), { timeout: 4000 });

  // 切换到「本机路径」并输入不存在的路径 → 点击「检测校验」报告错误
  await app.press("label:pi 运行方式 本机路径");
  await app.waitUntil(() => app.shows("label:pi 可执行路径"));
  await app.type("label:pi 可执行路径", "C:\\missing\\pi.exe");
  await app.press("label:检测校验 pi 配置");
  await app.waitUntil(() => app.texts().some((t) => t.includes("指定的 pi 路径不存在")), { timeout: 4000 });
  expect(app.texts()).toContain("未检测到可用的 pi");

  // 点击候选路径「pnpm 全局」的「采用」→ 自动回填并通过检测，再保存配置
  await app.press("label:采用候选路径 pnpm 全局");
  await app.waitUntil(() => app.texts().some((t) => t.includes("pi 检测通过")), { timeout: 4000 });
  await app.press("label:保存 pi 配置");
  await app.waitUntil(() => app.texts().some((t) => t.includes("pi 运行时配置已保存")), { timeout: 4000 });

  // 切换到「WSL」模式，看到探测到的发行版芯片
  await app.press("label:pi 运行方式 WSL");
  await app.waitUntil(() => app.shows("label:选择 WSL 发行版 Debian"));
  await app.press("label:选择 WSL 发行版 Debian");

  // 输入 WSL 中不存在的命令 → 检测校验报错
  await app.type("label:pi WSL 命令路径", "/opt/missing/pi");
  await app.press("label:检测校验 pi 配置");
  await app.waitUntil(() => app.texts().some((t) => t.includes("WSL 中未找到可执行文件")), { timeout: 4000 });

  // 改为采用 WSL (Ubuntu-24.04) 候选并保存 → pi 卡片徽章更新为 WSL · v1.10.0
  await app.press("label:采用候选路径 WSL (Ubuntu-24.04)");
  await app.waitUntil(
    () => app.texts().some((t) => t.includes("pi 检测通过") && t.includes("WSL (Ubuntu-24.04)")),
    { timeout: 4000 },
  );
  await app.press("label:保存 pi 配置");
  await app.waitUntil(() => app.texts().some((t) => t.includes("pi 运行时配置已保存")), { timeout: 4000 });
  expect(app.texts()).toContain("WSL · v1.10.0");

  // 点击「恢复自动」恢复默认自动检测并保存
  await app.press("label:恢复 pi 自动检测");
  await app.waitUntil(() => app.texts().some((t) => t.includes("pi 检测通过")), { timeout: 4000 });
  await app.press("label:保存 pi 配置");
  await app.waitUntil(() => app.texts().some((t) => t.includes("pi 运行时配置已保存")), { timeout: 4000 });
});
