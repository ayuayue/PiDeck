import { expect, open, test } from "nsh/test";

async function openSettings() {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.waitFor("Alpha");
  await app.keyboard.press("mod+,");
  const tap = async (name: string) => {
    await app.waitFor(`label:${name}`);
    await app.press(`label:${name}`);
  };
  await tap("设置分类 模型与供应商");
  await app.waitFor("label:密钥分组");
  const group = async (action: string) => { await tap("密钥分组"); await tap(action); };
  const save = async () => { await tap("保存供应商配置"); await app.waitFor("已保存"); };
  return { app, tap, group, save };
}

test("密钥分组：复制不带密钥或请求头，切换保护草稿，停用和删除只作用于当前分组", async () => {
  const { app, tap, group, save } = await openSettings();
  await tap("供应商 OpenAI");
  expect(app.shows("label:密钥分组")).toBe(false);
  await tap("供应商 DeepSeek");
  await tap("切换高级选项");
  await tap("添加请求头");
  await app.type("label:请求头名称", "Authorization");
  await app.type("label:请求头值", "fixture-only");
  await save();
  await tap("从接口拉取模型列表");
  await app.waitFor("label:选择远端模型 deepseek-r2-preview");
  await tap("测试模型 deepseek-v4");
  await app.waitUntil(() => app.texts().some(text => text.includes("142ms")));
  await group("复制分组");
  await app.waitFor("label:分组名称输入");
  expect(app.shows("label:选择远端模型 deepseek-r2-preview")).toBe(false);
  expect(app.texts().some(text => text.includes("142ms"))).toBe(false);
  expect(app.value("label:API 密钥输入")).toBe("");
  expect(app.shows("label:删除模型 deepseek-v4")).toBe(true);
  expect(app.shows("label:覆盖接口地址")).toBe(true);
  expect(app.shows("label:覆盖接口协议")).toBe(true);
  await tap("切换高级选项");
  expect(app.shows("label:供应商标识输入")).toBe(false);
  expect(app.shows("label:请求头值")).toBe(false);
  expect(app.texts().some(text => /^pd-[a-f0-9]{16}$/.test(text))).toBe(true);
  await app.clear("label:分组名称输入");
  await app.type("label:分组名称输入", "备用");
  await app.type("label:API 密钥输入", "fixture-child");
  await group("切换分组 默认分组");
  expect(app.value("label:分组名称输入")).toBe("备用");
  await tap("停用分组");
  await save();
  await app.waitFor("label:启用分组");
  await group("切换分组 默认分组");
  expect(app.value("label:请求头值")).toBe("fixture-only");
  expect(app.shows("label:删除供应商")).toBe(false);
  expect(app.shows("label:供应商标识输入")).toBe(false);
  await group("切换分组 备用");
  expect(app.value("label:API 密钥输入")).toBe("fixture-child");
  await tap("删除分组");
  await tap("确认删除");
  await app.waitUntil(() => !app.shows("label:分组名称输入"));
  expect(app.shows("label:供应商 DeepSeek")).toBe(true);
  expect(app.shows("label:供应商标识输入")).toBe(true);
}, 60000);

test("密钥分组：添加、导入模型、改名、继承和覆盖，父组更新不覆盖独立配置", async () => {
  const { app, tap, group, save } = await openSettings();
  await group("添加分组");
  expect(app.shows("label:删除模型 deepseek-v4")).toBe(false);
  await group("从其他分组导入模型");
  await tap("导入模型自 默认分组");
  await app.waitFor("label:删除模型 deepseek-v4");
  await tap("覆盖接口协议");
  await tap("协议 Responses");
  await tap("继承请求头");
  await save();
  await group("切换分组 默认分组");
  await app.clear("label:分组名称输入");
  await app.type("label:分组名称输入", "主线路");
  await app.clear("label:接口地址输入");
  await app.type("label:接口地址输入", "https://fixture.invalid/v1");
  await save();
  await group("切换分组 分组 2");
  expect(app.texts()).toContain("https://fixture.invalid/v1");
  expect(app.texts()).toContain("继承自 主线路");
  expect(app.shows("label:继承接口协议")).toBe(true);
  await tap("覆盖接口地址");
  await app.clear("label:接口地址输入");
  await app.waitFor("label:继承请求头");
  await tap("还原未保存修改");
  await app.waitFor("label:覆盖请求头");
}, 60000);

test("密钥分组：菜单中可重命名默认分组和已保存分组，重名拦截且持久生效", async () => {
  const { app, tap, group, save } = await openSettings();
  const apiKeyBefore = app.value("label:API 密钥输入");

  await group("添加分组");
  await app.clear("label:分组名称输入");
  await app.type("label:分组名称输入", "原备用");
  await app.type("label:API 密钥输入", "fixture-renamed-key");
  await save();

  // 默认分组：通过分组菜单行内的铅笔入口重命名。
  await tap("密钥分组");
  await tap("重命名分组 默认分组");
  await app.waitFor("label:重命名分组名称输入");
  expect(app.value("label:重命名分组名称输入")).toBe("默认分组");
  await app.clear("label:重命名分组名称输入");
  await app.type("label:重命名分组名称输入", "主线路");
  await tap("确认重命名分组");
  await app.waitUntil(() => !app.shows("label:重命名分组名称输入"));
  await app.waitFor("已重命名分组「主线路」");

  // 已保存的新增分组：重命名后切到默认分组再切回，确认名称与密钥未串。
  await tap("密钥分组");
  await tap("重命名分组 原备用");
  await app.waitFor("label:重命名分组名称输入");
  await app.clear("label:重命名分组名称输入");
  await app.type("label:重命名分组名称输入", "备用密钥");
  await app.submit("label:重命名分组名称输入");
  await app.waitUntil(() => !app.shows("label:重命名分组名称输入"));

  await group("切换分组 主线路");
  expect(app.value("label:分组名称输入")).toBe("主线路");
  expect(app.value("label:API 密钥输入")).toBe(apiKeyBefore);

  // 重名提示且不关闭弹层。
  await tap("密钥分组");
  await tap("重命名分组 主线路");
  await app.clear("label:重命名分组名称输入");
  await app.type("label:重命名分组名称输入", "备用密钥");
  await tap("确认重命名分组");
  await app.waitFor("同一供应商下的分组名不能重复");
  expect(app.shows("label:确认重命名分组")).toBe(true);
  await app.keyboard.press("escape");

  await group("切换分组 备用密钥");
  expect(app.value("label:分组名称输入")).toBe("备用密钥");
  expect(app.value("label:API 密钥输入")).toBe("fixture-renamed-key");
}, 60000);

test("密钥分组：合并独立供应商保留 ID 和地址，解除后重新单列", async () => {
  const { app, tap, group, save } = await openSettings();
  await tap("添加模型供应商");
  await tap("预设分类 本地引擎");
  await tap("预设 Ollama");
  const url = app.value("label:接口地址输入");
  await save();
  await tap("供应商 DeepSeek");
  await group("合并已有供应商");
  await tap("合并供应商 Ollama");
  expect(app.value("label:接口地址输入")).toBe(url);
  expect(app.shows("label:继承接口地址")).toBe(true);
  expect(app.shows("label:继承接口协议")).toBe(true);
  await save();
  await app.waitFor("label:解除关联");
  expect(app.shows("label:供应商 Ollama")).toBe(false);
  await tap("解除关联");
  await save();
  await app.waitFor("label:供应商 Ollama");
  await tap("切换高级选项");
  expect(app.value("label:供应商标识输入")).toBe("ollama");
  expect(app.value("label:接口地址输入")).toBe(url);
}, 60000);
