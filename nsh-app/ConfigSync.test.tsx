import { expect } from "nsh/test";
import { e2eTest, type PideckDriver } from "./testing/e2e";

async function openSync(d: PideckDriver) {
  await d.openSettings();
  await d.tap("设置分类 数据与索引");
  await d.waitText("会话内容索引");
  d.expectNoText("从 GitHub 拉取");
  await d.tap("展开配置同步与导入导出");
}

async function github(d: PideckDriver, token = "fixture-token") {
  await d.app.type("label:短期 GitHub Token", token);
}

e2eTest("配置同步：仅凭 Token 预览，首次上传明确创建 Secret Gist，拉取不会创建", async d => {
  await openSync(d);
  await d.waitIncludes("需有 gist 权限");
  await d.waitNoLabel("GitHub 仓库 owner/repo");
  await d.waitNoLabel("配置加密密码");
  await github(d, "fixture-new");
  await d.tap("预览");
  await d.waitIncludes("未找到 PiDeck 同步 Gist");
  await d.tap("上传到 GitHub");
  await github(d, "fixture-new");
  await d.tap("预览");
  await d.waitText("确认后将自动创建 Secret Gist 并上传加密快照。");
  await d.tap("创建 Gist 并上传");
  await d.waitIncludes("已创建 Secret Gist");
  expect(d.app.value("label:短期 GitHub Token")).toBe("");
});

e2eTest("配置同步：拉取时默认保留，修改字段或折叠丢弃预览和覆盖选择", async d => {
  await openSync(d);
  await github(d);
  await d.tap("预览");
  await d.waitText("新增：供应商：Aurora");
  d.expectText("冲突：凭证：Orion");
  await d.tap("覆盖同名冲突与偏好变更");
  await d.app.type("label:短期 GitHub Token", "x");
  await d.waitNoLabel("确认导入");
  await d.tap("预览");
  await d.waitText("保留本地冲突项（开启后替换）");
  await d.tap("确认导入");
  await d.waitIncludes("配置已导入 · 新增 1 项 · 已保留本地 1 项");
  await d.waitNoLabel("配置加密密码");
  expect(d.app.value("label:短期 GitHub Token")).toBe("");
  await github(d);
  await d.tap("使用独立密码");
  await d.app.type("label:配置加密密码", "example");
  await d.tap("预览");
  await d.tap("收起配置同步与导入导出");
  await d.tap("展开配置同步与导入导出");
  expect(d.app.enabled("label:预览")).toBe(false);
  expect(d.app.value("label:短期 GitHub Token")).toBe("");
  await d.waitNoLabel("配置加密密码");
}, { width: 1040, height: 640 });

e2eTest("配置同步：上传校验密码、远端替换确认、成功清密", async d => {
  await openSync(d);
  await d.tap("上传到 GitHub");
  await github(d);
  await d.tap("使用独立密码");
  expect(d.app.enabled("label:预览")).toBe(false);
  await d.app.type("label:配置加密密码", "fixture-passphrase");
  await d.app.type("label:确认加密密码", "different");
  await d.waitText("两次输入的密码不一致。");
  expect(d.app.enabled("label:预览")).toBe(false);
  await d.app.clear("label:确认加密密码");
  await d.app.type("label:确认加密密码", "fixture-passphrase");
  await d.tap("预览");
  await d.waitText("远端快照已存在，确认后将整体替换。");
  await d.tap("确认替换远端快照");
  await d.waitIncludes("Gist 快照已更新");
  await d.waitNoLabel("配置加密密码");
  await d.tap("使用独立密码");
  for (const name of ["配置加密密码", "确认加密密码", "短期 GitHub Token"]) expect(d.app.value(`label:${name}`)).toBe("");
});

e2eTest("配置同步：选新文件直接导出，只有偏好可明文，拒绝覆盖已有文件", async d => {
  await openSync(d);
  await d.tap("本地导出");
  expect(d.app.enabled("label:导出配置")).toBe(false);
  await d.tap("选择导出位置");
  await d.app.type("label:配置加密密码", "short");
  await d.waitText("密码至少需要 8 个字符。");
  expect(d.app.enabled("label:导出配置")).toBe(false);
  await d.app.clear("label:配置加密密码");
  await d.tap("包含供应商");
  expect(d.app.enabled("label:导出配置")).toBe(false);
  await d.tap("包含凭证");
  await d.tap("包含偏好（语言和主题）");
  expect(d.app.enabled("label:导出配置")).toBe(false);
  await d.tap("包含偏好（语言和主题）");
  await d.tap("导出配置");
  await d.waitIncludes("配置已导出 · 供应商 0 · 凭证 0 · 语言和主题");
  d.expectNoText("取消预览");
  await d.tap("选择导出位置");
  await d.tap("导出配置");
  await d.waitIncludes("文件已存在，请选择新文件");
});

e2eTest("配置同步：明文导入取交集，更改范围取消预览，确认覆盖偏好", async d => {
  await openSync(d);
  await d.tap("本地导入");
  await d.tap("选择快照文件");
  await d.tap("预览");
  await d.waitText("供应商 0 · 凭证 0 · 语言和主题");
  d.expectText("冲突：偏好：主题");
  await d.tap("覆盖同名冲突与偏好变更");
  await d.tap("包含凭证");
  await d.waitNoLabel("确认导入");
  await d.app.type("label:配置加密密码", "fixture-passphrase");
  await d.tap("预览");
  await d.waitText("供应商 1 · 凭证 0 · 语言和主题");
  d.expectText("保留本地冲突项（开启后替换）");
  await d.tap("覆盖同名冲突与偏好变更");
  await d.tap("确认导入");
  await d.waitIncludes("已替换 1 项");
});

e2eTest("配置同步：失败可重试，忙时禁用，切换模式不沿用密码与预览", async d => {
  await openSync(d);
  await github(d, "fixture-error");
  await d.tap("使用独立密码");
  await d.app.type("label:配置加密密码", "fixture-passphrase");
  await d.tap("预览");
  await d.waitIncludes("无法读取远端快照");
  await d.app.clear("label:短期 GitHub Token");
  await github(d, "fixture-slow");
  await d.tap("预览");
  await d.waitText("处理中…");
  expect(d.app.enabled("label:本地导入")).toBe(false);
  await d.waitLabel("确认导入");
  await d.tap("上传到 GitHub");
  await d.waitNoLabel("确认导入");
  await d.waitNoLabel("配置加密密码");
  await d.tap("使用独立密码");
  expect(d.app.value("label:配置加密密码")).toBe("");
  expect(d.app.value("label:短期 GitHub Token")).toBe("");
});
