import { expect, open, test } from "nsh/test";
import { loadDiscounts } from "./ui/TokenDanceDiscount";

async function settings(category: string) {
  const app = await open("./ui/ShellPreview.tsx", { width: 1040, height: 640, platform: "windows" });
  await app.waitFor("Alpha");
  await app.keyboard.press("mod+,");
  await app.waitFor("label:关闭设置");
  await app.press(`label:设置分类 ${category}`);
  return app;
}

test("TokenDance：授权码失败可重试，接入后保留默认模型，确认金额后才创建订单并轮询到账", async () => {
  const app = await settings("模型与供应商");
  await app.waitFor("label:接入 TokenDance");
  await app.press("label:接入 TokenDance");
  await app.press("label:手动授权码");
  await app.waitFor("label:TokenDance 凭据");
  await app.type("label:TokenDance 凭据", "bad");
  await app.press("label:确认接入");
  await app.waitUntil(() => app.texts().some(t => t.includes("授权码无效")));
  expect(app.shows("label:供应商 TokenDance")).toBe(false);
  await app.press("label:手动授权码");
  await app.waitFor("label:TokenDance 凭据");
  await app.type("label:TokenDance 凭据", "demo");
  await app.press("label:确认接入");
  await app.waitFor("label:供应商 TokenDance");
  expect(app.shows("label:API 密钥输入")).toBe(false);
  expect(app.texts().some(t => t.includes("deepseek-v4"))).toBe(true);
  await app.press("label:查询余额");
  await app.waitFor("余额 ¥12.50");
  await app.press("label:充值");
  await app.waitFor("label:充值金额");
  expect(app.texts().some(t => t.includes("••••1234"))).toBe(true);
  await app.type("label:充值金额", "0");
  await app.press("label:确认创建订单");
  expect(app.shows("label:TokenDance 充值码")).toBe(false);
  await app.press("label:取消");
  await app.press("label:充值");
  await app.waitFor("label:充值金额");
  await app.type("label:充值金额", "20");
  await app.press("label:确认创建订单");
  await app.waitFor("label:TokenDance 充值码");
  await app.press("label:打开支付宝");
  expect(app.shows("label:TokenDance 充值码")).toBe(true);
  await app.waitUntil(() => app.texts().includes("¥20 已到账"), { timeout: 6000 });
  await app.press("label:关闭支付");
  await app.waitFor("余额 ¥32.50");
});

test("TokenDance：默认模型与输入框下拉搜索及收藏均保留折扣", async () => {
  const app = await settings("模型与供应商");
  await app.waitFor("label:接入 TokenDance");
  await app.press("label:接入 TokenDance");
  await app.press("label:填写 API Key");
  await app.type("label:TokenDance 凭据", "demo");
  await app.press("label:确认接入");
  await app.waitFor("label:编辑模型 td-demo");
  await app.waitFor("省 20%");
  await app.press("label:选择默认模型");
  await app.waitFor("label:搜索默认模型");
  await app.type("label:搜索默认模型", "td-demo-119");
  await app.waitFor("label:设默认模型 tokendance/td-demo-119");
  await app.waitFor("省 37.5%");
  await app.keyboard.press("escape");
  await app.press("label:关闭设置");
  await app.waitFor("label:切换模型");
  await app.press("label:切换模型");
  await app.waitFor("label:搜索模型");
  await app.waitFor("label:收藏 GPT-5.4");
  await app.type("label:搜索模型", "td-demo-119");
  await app.waitFor("label:收藏 TokenDance Demo 119");
  await app.waitFor("省 37.5%");
  await app.press("label:收藏 TokenDance Demo 119");
  await app.waitFor("已收藏");
  await app.waitFor("省 37.5%");
  expect(app.shows("省 20%")).toBe(false);
});

test("TokenDance：区分旧基座、网络失败和正常无折扣，失败请求也共享退避", async () => {
  let calls = 0;
  const old = { discounts: async () => { calls++; throw new Error("未知的供应商或支付操作"); } };
  expect((await loadDiscounts(old)).issue).toBe("unsupported");
  await loadDiscounts(old);
  expect(calls).toBe(1);
  expect((await loadDiscounts({ discounts: async () => { throw new Error("offline"); } })).issue).toBe("unavailable");
  expect((await loadDiscounts({ discounts: async () => ({}) })).issue).toBe(undefined);
});

test("TokenDance：预设入口、取消浏览器授权、直接提供密钥和同步模型", async () => {
  const app = await settings("模型与供应商");
  await app.waitFor("label:添加模型供应商");
  await app.press("label:添加模型供应商");
  await app.press("label:预设 TokenDance");
  await app.press("label:浏览器授权");
  await app.waitFor("label:取消");
  await app.press("label:取消");
  await app.press("label:填写 API Key");
  await app.type("label:TokenDance 凭据", "demo");
  await app.press("label:确认接入");
  await app.waitFor("label:同步模型");
  await app.press("label:同步模型");
  await app.waitFor("label:编辑模型 td-demo");
  await app.waitFor("省 20%");
  await app.press("label:批量删除");
  await app.type("label:筛选当前供应商模型", "td-demo-119");
  await app.waitFor("label:选择模型 td-demo-119");
  await app.waitFor("省 37.5%");
  expect(app.shows("省 20%")).toBe(false);
  expect(app.shows("label:选择模型 td-demo")).toBe(false);
  await app.press("label:全选匹配项");
  await app.waitFor("label:删除所选 (1)");
});

test("关于下方的支持作者：默认显示旧版微信码，主动选择爱猹收后轮询打赏，退出可再次打开", async () => {
  const app = await settings("支持作者");
  await app.waitFor("label:作者微信赞赏码");
  expect(app.layout("label:设置分类 支持作者")!.y).toBeGreaterThan(app.layout("label:设置分类 关于")!.y);
  expect(app.shows("label:打开支付宝")).toBe(false);
  await app.press("label:支付宝 · 爱猹收");
  await app.waitFor("label:爱猹收打赏码");
  await app.press("label:微信赞赏");
  await app.waitFor("label:作者微信赞赏码");
  await app.press("label:支付宝 · 爱猹收");
  await app.waitFor("label:打开支付宝");
  await app.press("label:打开支付宝");
  await app.waitUntil(() => app.texts().includes("已收到打赏，谢谢支持！"), { timeout: 7500 });
  expect(app.shows("label:爱猹收打赏码")).toBe(false);
  await app.press("label:设置分类 关于");
  await app.press("label:设置分类 支持作者");
  await app.waitFor("label:作者微信赞赏码");
});
