import { expect } from "nsh/test";
import { e2eTest, type PideckDriver } from "./testing/e2e";

async function openNetwork(d: PideckDriver) {
  await d.openSettings();
  await d.tap("设置分类 网络");
  await d.waitText("未检测到代理");
  d.expectNoText("服务可达（HTTP 401）");
}

async function addProfile(d: PideckDriver, name: string, address: string) {
  await d.tap("新增代理配置");
  await d.app.type("label:代理配置名称", name);
  await d.app.type("label:代理地址", address);
}

e2eTest("网络：小窗口展开范围后仍能保存，继承移除规则", async d => {
  await openNetwork(d);
  await d.tap("代理模式 直连");
  await d.waitText("默认不使用代理");
  const rules = "localhost, .example.com\n127.0.0.1\n\n.test";
  await d.app.paste("label:绕过代理", { text: rules });
  expect(d.app.value("label:绕过代理")).toBe(rules);
  expect(d.app.layout("label:绕过代理")!.height).toBeGreaterThanOrEqual(60);
  await d.tap("本地直连");
  await d.tap("按范围设置");
  await d.tap("路由 pi");
  await d.tap("路由 pi 直连");
  await d.waitText("1 条规则");
  await d.tap("路由 pi");
  await d.tap("路由 pi 继承");
  await d.waitText("全部继承");
  await d.app.scroll("id:network-settings", 2000);
  expect(d.app.layout("label:保存网络设置")!.clipped).toBe(false);
  await d.tap("保存网络设置");
  await d.waitText("网络设置已保存");
  expect(d.app.value("label:绕过代理")).toBe("localhost,.example.com,127.0.0.1,.test");
  d.expectNoText("服务可达（HTTP 401）");
}, { width: 1040, height: 640, colorScheme: "dark" });

e2eTest("网络：小窗口填入手动代理后字段名、范围和保存仍完整可见", async d => {
  await openNetwork(d);
  await d.tap("代理模式 手动");
  await addProfile(d, "办公", "http://127.0.0.1:7890");
  for (const name of ["代理配置名称", "代理地址", "用户名环境变量", "密码环境变量", "WSL 主机"]) {
    const label = d.app.layout("text:" + name)!;
    const field = d.app.layout("label:" + name)!;
    expect(label.clipped).toBe(false);
    expect(field.clipped).toBe(false);
    expect(label.y + label.height).toBeLessThanOrEqual(field.y);
  }
  const scope = d.app.layout("label:按范围设置")!;
  const save = d.app.layout("label:保存网络设置")!;
  expect(scope.clipped).toBe(false);
  expect(save.clipped).toBe(false);
  expect(scope.y + scope.height).toBeLessThanOrEqual(save.y);
}, { width: 1040, height: 640 });

e2eTest("网络：拒绝内嵌认证，只接受成对的 PIDECK_PROXY_ 变量名", async d => {
  await openNetwork(d);
  await d.tap("代理模式 手动");
  await addProfile(d, "办公", "http://user@example.com:8080");
  await d.tap("保存网络设置");
  await d.waitIncludes("地址中不能包含凭据");
  await d.app.clear("label:代理地址");
  await d.app.type("label:代理地址", "https://example.com:8080");
  await d.app.type("label:用户名环境变量", "PIDECK_PROXY_USER");
  await d.tap("保存网络设置");
  await d.waitIncludes("请成对填写");
  await d.app.type("label:密码环境变量", "OTHER_PASS");
  await d.tap("测试连接");
  await d.waitIncludes("请成对填写");
  d.expectNoText("服务可达（HTTP 401）");
  await d.app.clear("label:密码环境变量");
  await d.app.type("label:密码环境变量", "PIDECK_PROXY_PASS");
  await d.app.type("label:WSL 主机", "localhost:7890");
  await d.tap("保存网络设置");
  await d.waitIncludes("WSL 仅填写主机");
  await d.app.clear("label:WSL 主机");
  await d.app.type("label:WSL 主机", "localhost");
  await d.tap("保存网络设置");
  await d.waitText("网络设置已保存");
});

e2eTest("网络：切换配置，确认移除后只清理关联范围", async d => {
  await openNetwork(d);
  await d.tap("代理模式 手动");
  await addProfile(d, "办公", "http://127.0.0.1:7890");
  await addProfile(d, "备用", "socks5://localhost:1080");
  await d.tap("按范围设置");
  await d.tap("路由 pi");
  await d.tap("路由 pi 办公");
  await d.tap("路由 acp");
  await d.tap("路由 acp 当前代理");
  await d.waitText("2 条规则");
  await d.tap("按范围设置");
  await d.tap("切换代理配置");
  await d.tap("切换代理配置 办公");
  await d.tap("移除代理配置");
  await d.tap("取消");
  d.expectText("2 条规则");
  await d.tap("移除代理配置");
  await d.tap("确认移除");
  await d.waitText("已移除配置并清理关联规则，保存后生效");
  await d.waitText("1 条规则");
  await d.waitText("备用");
  await d.tap("移除代理配置");
  await d.tap("确认移除");
  await d.waitText("全部继承");
  await d.waitText("未检测到代理");
  await d.tap("保存网络设置");
  await d.waitText("网络设置已保存");
}, { width: 1440, height: 900 });

e2eTest("网络：供应商页单独保存策略，与按范围设置共用同一条规则", async d => {
  await d.openSettings();
  await d.tap("设置分类 模型与供应商");
  await d.waitText("DeepSeek V4");
  await d.tap("供应商网络策略");
  await d.tap("供应商网络策略 直连");
  await d.waitText("网络策略已保存");
  await d.tap("设置分类 网络");
  await d.waitText("1 条规则");
  await d.tap("按范围设置");
  await d.tap("路由 provider:deepseek");
  await d.tap("路由 provider:deepseek 继承");
  await d.waitText("全部继承");
}, { width: 1440, height: 900 });

e2eTest("网络：按需选择供应商源、自定义测试地址和额外直连对照", async d => {
  await openNetwork(d);
  await d.waitText("https://registry.npmjs.org/");
  await d.tap("测试目标");
  await d.tap("测试目标 AtomGit");
  await d.waitText("https://atomgit.com/");
  await d.tap("测试目标");
  await d.tap("测试目标 CNB");
  await d.waitText("https://api.cnb.cool/");
  await d.tap("测试目标");
  await d.tap("测试目标 GitHub");
  await d.waitText("https://github.com/");
  await d.tap("测试目标");
  await d.tap("测试目标 deepseek");
  await d.waitText("https://api.deepseek.com");
  d.expectText("供应商 · deepseek");
  d.expectNoText("服务可达（HTTP 401）");
  await d.tap("测试连接");
  await d.waitText("服务可达（HTTP 401）");
  d.expectNoText("直连对照");
  await d.tap("测试目标");
  await d.tap("测试目标 自定义 URL");
  await d.app.type("label:自定义测试地址", "https://example.com/health");
  await d.tap("测试范围");
  await d.tap("测试范围 Git");
  await d.tap("额外直连对照");
  d.expectNoText("服务可达（HTTP 401）");
  await d.tap("测试连接");
  await d.waitText("直连对照");
  expect(d.snapshot().filter(text => text === "服务可达（HTTP 401）").length).toBe(2);
});
