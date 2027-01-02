import { expect, test } from "nsh/test";
import { e2eTest, type PideckDriver } from "./testing/e2e";
import { coreApi, type ComputerCommand, type ComputerState } from "./ui/api";
import { createWorkbench } from "./ui/workbench";
import { markerCenter } from "./ui/ClickImage";

const task = "在记事本中填写发布清单";

async function enableComputer(d: PideckDriver, auto = false) {
  await d.tap("打开设置");
  await d.tap("开启全局电脑操作");
  if (!auto) await d.tap("关闭自动浏览");
  await d.tap("确认开启");
  await d.waitLabel("关闭全局电脑操作");
  await d.waitIncludes("Ctrl + Alt + Shift + F10");
  await d.tap("关闭设置");
}

e2eTest("通用设置确认一次，停止本轮不影响新会话，全局关闭撤销待批准操作", async (d) => {
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  await d.app.type("id:composer-input", task);
  await d.waitNoLabel("电脑操作");
  await d.tap("打开设置");
  await d.tap("开启全局电脑操作");
  await d.waitIncludes("首次使用时会下载驱动");
  d.expectIncludes("允许自动读取应用列表、窗口标题和控件文本");
  d.expectIncludes("窗口内容会发送给模型，并保存在会话中");
  await d.tap("取消");
  await d.waitNoLabel("确认开启");
  await d.waitLabel("开启全局电脑操作");
  await d.tap("关闭设置");
  await enableComputer(d);
  await d.waitNoLabel("停止本轮");
  expect(d.app.value("id:composer-input")).toBe(task);
  await d.tap("发送消息");
  await d.waitText("在记事本中输入文本");
  await d.waitText("滚动查看全文");
  await d.app.scroll("id:computer-detail", 800);
  d.expectText("在记事本中输入文本");
  d.expectIncludes("确认回滚步骤并归档测试报告");
  d.expectText("可能切换焦点，打断你的操作");
  await d.tap("拒绝");
  await d.waitNoLabel("允许打断一次");
  await d.tap("查看电脑操作记录");
  await d.waitText("已拒绝");
  await d.tap("收起记录");
  await d.waitLabel("输入消息后可发送");
  await d.app.type("id:composer-input", task);
  await d.tap("发送消息");
  await d.tap("允许打断一次");
  await d.waitText("正在操作电脑");
  await d.waitText("待核对");
  d.expectIncludes("暂时无法确认输入内容");
  await d.tap("查看最新窗口截图");
  await d.waitLabel("关闭图片预览");
  await d.tap("关闭图片预览");
  await d.tap("停止本轮");
  await d.waitNoLabel("停止本轮");
  await d.waitNoLabel("查看最新窗口截图");
  await d.waitLabel("输入消息后可发送");
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  await d.app.type("id:composer-input", task);
  await d.tap("发送消息");
  await d.waitLabel("允许打断一次");
  await d.tap("打开设置");
  await d.tap("关闭全局电脑操作");
  await d.waitLabel("开启全局电脑操作");
  await d.tap("关闭设置");
  await d.waitNoLabel("允许打断一次");
  await d.waitLabel("输入消息后可发送");
  await d.app.type("id:composer-input", task);
  await d.tap("发送消息");
  await d.waitIncludes("已收到：" + task);
  await d.waitNoLabel("允许打断一次");
}, { width: 1040, height: 640 });

e2eTest("电脑操作等待加载可停止，发现新窗口先核对目标", async (d) => {
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  await enableComputer(d, true);
  await d.app.type("id:composer-input", "等待记事本加载");
  await d.tap("发送消息");
  await d.waitText("正在等待应用加载控件");
  await d.tap("停止本轮");
  await d.waitLabel("输入消息后可发送");
  await d.app.type("id:composer-input", "检查记事本弹窗");
  await d.tap("发送消息");
  await d.waitText("应用出现新窗口，未执行操作。请重新列出窗口并确认目标。");
  d.expectText("失败");
  await d.waitNoLabel("仅允许一次");
}, { width: 1040, height: 640 });

e2eTest("目标窗口最小化时提示手动恢复并重新确认，不请求打断权限", async (d) => {
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  await enableComputer(d, true);
  await d.app.type("id:composer-input", "滚动已最小化的记事本");
  await d.tap("发送消息");
  await d.waitText("窗口已最小化或不在屏幕上，未执行操作。请手动恢复窗口后重新列出并确认目标。");
  d.expectText("失败");
  await d.waitNoLabel("仅允许一次");
  await d.tap("在侧栏查看电脑操作");
  await d.waitText("最近步骤");
  d.expectText("窗口已最小化或不在屏幕上，未执行操作。请手动恢复窗口后重新列出并确认目标。");
}, { width: 1040, height: 640 });

e2eTest("首次开启自动浏览，修改全局权限立即撤销待审批的输入", async (d) => {
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  await enableComputer(d, true);
  await d.app.type("id:composer-input", "检查记事本窗口");
  await d.tap("发送消息");
  await d.waitText("自动读取");
  await d.waitNoLabel("仅允许一次");
  await d.tap("停止本轮");
  await d.waitLabel("输入消息后可发送");
  await d.app.type("id:composer-input", task);
  await d.tap("发送消息");
  await d.waitLabel("允许打断一次");
  await d.tap("打开设置");
  await d.tap("管理电脑操作权限");
  await d.tap("关闭自动浏览");
  await d.tap("保存权限");
  await d.waitIncludes("先询问 · 权限设置");
  await d.tap("关闭设置");
  await d.waitNoLabel("允许打断一次");
  await d.waitLabel("输入消息后可发送");
});

e2eTest("电脑操作驱动可先安装并独立检测，不改变权限开关", async (d) => {
  await d.tap("打开设置");
  await d.waitIncludes("driver-windows-v3 · 未安装");
  await d.waitNoLabel("检测驱动");
  await d.tap("下载并安装");
  await d.waitIncludes("已安装，校验通过");
  await d.waitNoLabel("下载并安装");
  await d.tap("检测驱动");
  await d.waitIncludes("驱动可用");
  await d.waitLabel("开启全局电脑操作");
  await d.tap("关闭设置");
  await d.tap("打开设置");
  await d.waitIncludes("已安装，校验通过");
  await d.waitLabel("开启全局电脑操作");
});

for (const platform of ["macos", "linux"] as const) {
  e2eTest(`电脑操作 ${platform}：检测驱动、逐次批准和手动禁止访问`, async (d) => {
    const mac = platform === "macos";
    const app = mac ? "com.apple.TextEdit" : "gedit";
    const message = `预览电脑操作 ${platform}`;
    await d.key("mod+n");
    await d.waitText("开始一个新会话");
    await d.app.type("id:composer-input", message);
    await d.tap("发送消息");
    await d.waitIncludes("已收到：" + message);
    await d.tap("打开设置");
    await d.waitIncludes("每次操作都需批准，不支持全局快捷键");
    await d.app.scroll("id:general-settings", 180);
    if (mac) {
      d.expectIncludes("macOS 14");
      d.expectIncludes("系统设置 → 隐私与安全性");
      await d.tap("下载并安装");
      await d.waitIncludes("已安装，校验通过");
    } else {
      await d.waitIncludes("内置 AT-SPI，无需安装驱动");
      d.expectIncludes("系统 Python 3、PyGObject 和 Atspi 2.0");
      d.expectIncludes("X11 和 Wayland 下仅支持读取控件、按下控件和替换文字");
      await d.waitNoLabel("下载并安装");
    }
    const failures = mac ? ["系统版本过低", "尚未授权辅助功能", "仅截图不可用，其他操作可用"]
      : ["缺少系统依赖", "无法连接桌面会话", "屏幕已锁定"];
    for (const status of [...failures, "驱动可用"]) {
      await d.tap("检测驱动");
      await d.waitIncludes(status);
    }
    await d.tap("开启全局电脑操作");
    await d.tap("编辑应用例外");
    await d.waitNoIncludes("自动浏览");
    await d.waitNoIncludes("首次使用时会下载驱动");
    await d.waitNoLabel("运行中应用");
    await d.waitNoLabel("每次询问");
    await d.app.type("id:computer-app-name", "/invalid");
    await d.tap("禁止访问");
    await d.waitIncludes(mac ? "请输入区分大小写的 Bundle ID" : "请输入可执行文件名");
    await d.app.clear("id:computer-app-name");
    await d.app.type("id:computer-app-name", app);
    await d.tap("禁止访问");
    await d.waitLabel("移除例外 " + app);
    await d.tap("确认开启");
    await d.waitLabel("关闭全局电脑操作");
    await d.waitIncludes("逐次批准 · 1 项例外");
    await d.waitNoIncludes("F10");
    await d.tap("管理电脑操作权限");
    await d.tap("编辑应用例外");
    await d.tap("移除例外 " + app);
    await d.tap("保存权限");
    await d.waitIncludes("逐次批准 · 权限设置");
    await d.app.scroll("id:general-settings", -400);
    await d.press("id:language-en");
    await d.waitIncludes("Each action requires approval");
    await d.waitIncludes(mac ? "Privacy & Security" : "X11 and Wayland");
  }, { width: 1040, height: 640 });
}

e2eTest("从运行中应用筛选进程，选择后仍需指定规则并保存", async (d) => {
  await d.tap("打开设置");
  await d.tap("管理电脑操作权限");
  await d.tap("编辑应用例外");
  await d.app.scroll("id:general-settings", 196);
  await d.waitNoLabel("选择 notepad.exe");
  await d.tap("运行中应用");
  await d.waitLabel("选择 msedge.exe");
  const name = "id:computer-app-name";
  await d.app.type(name, "NOTE");
  await d.waitNoLabel("选择 msedge.exe");
  await d.tap("选择 notepad.exe");
  await d.waitNoLabel("选择 notepad.exe");
  expect(d.app.value(name)).toBe("notepad.exe");
  await d.waitNoLabel("移除例外 notepad.exe");
  await d.tap("每次询问");
  await d.waitLabel("移除例外 notepad.exe");
  await d.tap("运行中应用");
  await d.app.type(name, "unlisted.exe");
  await d.waitIncludes("没有匹配的运行中应用");
  await d.tap("收起应用");
  expect(d.app.value(name)).toBe("unlisted.exe");
  await d.tap("取消");
  await d.tap("管理电脑操作权限");
  await d.tap("编辑应用例外");
  await d.waitNoLabel("移除例外 notepad.exe");
  await d.waitNoLabel("选择 msedge.exe");
  await d.tap("运行中应用");
  await d.tap("选择 msedge.exe");
  await d.tap("禁止访问");
  await d.tap("保存权限");
  await d.waitLabel("开启全局电脑操作");
  await d.tap("管理电脑操作权限");
  await d.tap("编辑应用例外");
  await d.waitLabel("移除例外 msedge.exe");
}, { width: 1040, height: 640 });

e2eTest("先设例外不会开启电脑操作，每次询问禁止重复授权，禁止访问隐藏应用", async (d) => {
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  await d.tap("打开设置");
  await d.tap("管理电脑操作权限");
  await d.tap("编辑应用例外");
  const name = "id:computer-app-name";
  await d.app.scroll("id:general-settings", 180);
  await d.app.type(name, "Notepad.EXE");
  await d.tap("每次询问");
  await d.waitLabel("移除例外 notepad.exe");
  await d.tap("保存权限");
  await d.waitLabel("开启全局电脑操作");
  await d.tap("开启全局电脑操作");
  await d.waitIncludes("应用例外（1）");
  await d.tap("确认开启");
  await d.waitLabel("关闭全局电脑操作");
  await d.tap("关闭设置");
  await d.app.type("id:composer-input", "检查记事本窗口");
  await d.tap("发送消息");
  await d.waitLabel("仅允许一次");
  await d.waitNoLabel("本轮可读此窗口");
  await d.waitNoLabel("本轮浏览");
  await d.tap("打开设置");
  await d.tap("管理电脑操作权限");
  await d.tap("编辑应用例外");
  await d.app.scroll("id:general-settings", 180);
  await d.tap("移除例外 notepad.exe");
  await d.waitNoLabel("移除例外 notepad.exe");
  await d.app.type(name, "notepad.exe");
  await d.tap("禁止访问");
  await d.waitLabel("移除例外 notepad.exe");
  await d.tap("保存权限");
  await d.waitLabel("关闭全局电脑操作");
  await d.tap("关闭设置");
  await d.waitLabel("输入消息后可发送");
  await d.app.type("id:composer-input", task);
  await d.tap("发送消息");
  await d.waitIncludes("已收到：" + task);
  await d.waitNoLabel("仅允许一次");
}, { width: 1040, height: 640 });

e2eTest("本轮可读单个窗口，显示自动读取记录并能撤销", async (d) => {
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  await d.app.type("id:composer-input", "检查记事本窗口");
  await enableComputer(d);
  await d.tap("发送消息");
  await d.waitIncludes("Ctrl + Alt + Shift + F10");
  await d.waitIncludes("会话 #");
  await d.tap("本轮可读此窗口");
  await d.waitIncludes("本轮可读取：记事本");
  await d.waitText("自动读取");
  await d.tap("撤销读取");
  await d.waitNoLabel("撤销读取");
  await d.tap("停止本轮");
  await d.waitNoLabel("停止本轮");
  await d.waitNoIncludes("会话 #");
}, { width: 1040, height: 640 });

e2eTest("勾选同一应用的其他窗口，仅授权选中项并能整体撤销", async (d) => {
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  await d.app.type("id:composer-input", "检查记事本窗口");
  await enableComputer(d);
  await d.tap("发送消息");
  await d.waitLabel("本轮可读此窗口");
  await d.tap("同时读取窗口 8 更新日志.txt");
  await d.waitLabel("本轮可读 2 个窗口");
  await d.tap("同时读取窗口 9 内部备忘录.txt");
  await d.waitLabel("本轮可读 3 个窗口");
  await d.tap("同时读取窗口 9 内部备忘录.txt");
  await d.tap("切换主题");
  await d.tap("本轮可读 2 个窗口");
  await d.waitIncludes("本轮可读取 2 个窗口");
  await d.waitIncludes("#7 · 发布清单.txt");
  await d.waitIncludes("#8 · 更新日志.txt");
  await d.waitNoIncludes("内部备忘录.txt");
  await d.tap("撤销读取");
  await d.waitNoIncludes("更新日志.txt");
  await d.tap("停止本轮");
  await d.waitNoLabel("停止本轮");
}, { width: 1040, height: 640 });

e2eTest("本轮浏览默认关闭，所选窗口共享滚动次数，撤销同时收回读取", async (d) => {
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  await d.app.type("id:composer-input", "检查记事本窗口");
  await enableComputer(d);
  await d.tap("发送消息");
  await d.waitLabel("本轮可读此窗口");
  await d.tap("本轮浏览");
  await d.waitLabel("本轮浏览此窗口");
  d.expectText("读取和滚动");
  await d.tap("同时读取窗口 8 更新日志.txt");
  await d.waitLabel("本轮浏览 2 个窗口");
  await d.tap("切换主题");
  await d.tap("本轮浏览 2 个窗口");
  await d.waitIncludes("还可上下滚动 3 次");
  d.expectIncludes("#8 · 更新日志.txt");
  await d.waitNoIncludes("内部备忘录.txt");
  await d.tap("撤销浏览");
  await d.waitNoIncludes("本轮可读取");
  await d.waitNoIncludes("还可上下滚动");
  await d.tap("停止本轮");
}, { width: 1040, height: 640 });

e2eTest("滚动按窗口和步幅限次授权，显示执行目标并能单独撤销", async (d) => {
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  await d.app.type("id:composer-input", "向下滚动记事本");
  await enableComputer(d);
  await d.tap("发送消息");
  await d.waitIncludes("含本次共 3 次");
  d.expectIncludes("向下滚动 96 逻辑点");
  await d.waitNoLabel("本轮可读此窗口");
  await d.tap("允许滚动 3 次");
  await d.waitText("正在等待应用响应");
  d.expectText("记事本 · 发布清单.txt");
  d.expectIncludes("还可自动执行 1 次");
  await d.tap("撤销滚动");
  await d.waitNoLabel("撤销滚动");
  await d.waitNoIncludes("还可自动执行");
  await d.tap("停止本轮");
}, { width: 1040, height: 640 });

e2eTest("连续滚动须主动选择，侧栏沿用选择且能单独撤销", async (d) => {
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  await d.app.type("id:composer-input", "向下滚动记事本");
  await enableComputer(d);
  await d.tap("发送消息");
  await d.waitLabel("允许滚动 3 次");
  const before = d.app.layout("label:连续滚动");
  await d.tap("连续滚动");
  await d.waitLabel("允许滚动 6 次");
  const after = d.app.layout("label:连续滚动");
  if (!before || !after) throw new Error("未找到连续滚动开关");
  expect(after.y).toBe(before.y);
  await d.waitNoLabel("允许滚动 3 次");
  await d.tap("在侧栏查看电脑操作");
  await d.waitNoLabel("在侧栏查看电脑操作");
  await d.waitIncludes("含本次共 6 次");
  await d.tap("允许滚动 6 次");
  await d.waitIncludes("上下小步滚动 · 剩余 4 次");
  await d.waitNoLabel("撤销读取");
  await d.tap("撤销滚动");
  await d.waitNoLabel("撤销滚动");
  await d.tap("停止本轮");
}, { width: 1040, height: 640 });

e2eTest("暂停电脑操作保留所选窗口，继续后仍须批准，暂停时可停止本轮", async (d) => {
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  await d.app.type("id:composer-input", "检查记事本窗口");
  await enableComputer(d);
  await d.tap("发送消息");
  await d.tap("同时读取窗口 8 更新日志.txt");
  await d.waitLabel("本轮可读 2 个窗口");
  await d.tap("暂停电脑操作");
  await d.waitText("电脑操作已暂停");
  await d.waitNoLabel("仅允许一次");
  await d.waitNoLabel("本轮可读 2 个窗口");
  await d.tap("在侧栏查看电脑操作");
  await d.waitNoLabel("在侧栏查看电脑操作");
  await d.tap("继续电脑操作");
  await d.waitLabel("本轮可读 2 个窗口");
  await d.tap("本轮可读 2 个窗口");
  await d.waitText("自动读取");
  await d.tap("暂停电脑操作");
  await d.waitLabel("继续电脑操作");
  await d.tap("撤销读取");
  await d.waitNoLabel("撤销读取");
  await d.tap("停止本轮");
  await d.waitNoLabel("继续电脑操作");
  await d.waitText("当前会话暂无电脑操作");
}, { width: 1040, height: 640 });

test("落点按图片实际可见区域定位，不把留白算入坐标", () => {
  const box = { width: 400, height: 200 };
  const marker = { id: "shot", u: 0.25, v: 0.75 };
  const portrait = markerCenter(box, { width: 400, height: 800 }, marker);
  expect(portrait.x).toBe(175);
  expect(portrait.y).toBe(150);
  const landscape = markerCenter(box, { width: 800, height: 200 }, marker);
  expect(landscape.x).toBe(100);
  expect(landscape.y).toBe(125);
});

e2eTest("点击过期截图不能批准，前台请求单独提示打断风险", async (d) => {
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  await enableComputer(d, true);
  await d.app.type("id:composer-input", "点击过期截图");
  await d.tap("发送消息");
  await d.waitText("无法核对落点，请拒绝并重新截图。");
  await d.waitNoLabel("放大查看点击落点");
  await d.tap("仅允许一次");
  await d.tap("拒绝");
  await d.waitLabel("输入消息后可发送");
  await d.app.type("id:composer-input", "前台点击记事本");
  await d.tap("发送消息");
  await d.tap("在侧栏查看电脑操作");
  await d.waitLabel("放大查看点击落点");
  await d.waitText("可能切换焦点，打断你的操作");
  await d.waitNoLabel("仅允许一次");
  await d.waitNoLabel("显示截图");
  await d.tap("允许打断一次");
  await d.waitText("正在等待应用响应");
  await d.tap("停止本轮");
}, { width: 1040, height: 640 });

e2eTest("点击落点和目标在执行与记录中可见，暂停提示已发出的动作仍可能完成", async (d) => {
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  await d.app.type("id:composer-input", "点击记事本窗口");
  await enableComputer(d);
  await d.tap("发送消息");
  await d.waitIncludes("横坐标 128，纵坐标 64");
  await d.waitText("仅尝试后台操作");
  await d.waitNoLabel("允许打断一次");
  await d.tap("放大查看点击落点");
  await d.tap("关闭图片预览");
  await d.tap("暂停电脑操作");
  await d.waitIncludes("点击位置 (128, 64)");
  await d.waitNoLabel("放大查看点击落点");
  await d.tap("继续电脑操作");
  await d.waitLabel("放大查看点击落点");
  await d.tap("仅允许一次");
  await d.waitText("正在等待应用响应");
  await d.waitIncludes("点击位置 (128, 64)");
  await d.tap("暂停电脑操作");
  await d.waitIncludes("已发出的动作仍可能完成");
  d.expectText("记事本 · 发布清单.txt");
  await d.tap("在侧栏查看电脑操作");
  await d.tap("继续电脑操作");
  await d.waitText("最近步骤");
  await d.waitText("已发出");
  d.expectIncludes("点击位置 (128, 64)");
  await d.tap("停止本轮");
}, { width: 1040, height: 640 });

e2eTest("侧栏接管同一份审批，保留所选窗口，关闭抽屉后回到输入区", async (d) => {
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  await d.app.type("id:composer-input", "检查记事本窗口");
  await enableComputer(d);
  await d.tap("发送消息");
  await d.tap("同时读取窗口 8 更新日志.txt");
  await d.tap("本轮浏览");
  await d.tap("在侧栏查看电脑操作");
  await d.waitLabel("本轮浏览 2 个窗口");
  await d.waitNoLabel("在侧栏查看电脑操作");
  const tab = d.app.layout("text:电脑");
  const close = d.app.layout("label:关闭抽屉");
  const approval = d.app.layout("label:本轮浏览 2 个窗口");
  const stop = d.app.layout("label:停止本轮");
  if (!tab || !close || !approval || !stop) throw new Error("未找到电脑侧栏或操作按钮");
  expect(tab.x + tab.width).toBeLessThan(close.x);
  expect(stop.y).toBeGreaterThan(approval.y + approval.height);
  expect(stop.y + stop.height).toBeLessThanOrEqual(640);
  await d.tap("关闭抽屉");
  await d.waitLabel("在侧栏查看电脑操作");
  await d.tap("在侧栏查看电脑操作");
  await d.waitNoLabel("在侧栏查看电脑操作");
  await d.tap("本轮浏览 2 个窗口");
  await d.waitText("最近步骤");
  d.expectText("自动读取");
  d.expectIncludes("#8 · 更新日志.txt");
  await d.tap("撤销浏览");
  await d.tap("停止本轮");
  await d.waitText("当前会话暂无电脑操作");
  await d.waitNoIncludes("发布清单.txt");
}, { width: 1040, height: 640 });

e2eTest("电脑侧栏按需显示最近截图，可放大，停止后清空", async (d) => {
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  await d.app.type("id:composer-input", task);
  await enableComputer(d, true);
  await d.tap("发送消息");
  await d.tap("在侧栏查看电脑操作");
  await d.waitLabel("允许打断一次");
  d.expectIncludes("确认回滚步骤并归档测试报告");
  await d.waitNoIncludes("滚动查看全文");
  await d.tap("允许打断一次");
  await d.waitLabel("显示截图");
  await d.waitText("读回不同");
  d.expectIncludes("不要重复输入");
  await d.waitNoIncludes("确认回滚步骤并归档测试报告");
  await d.waitNoLabel("放大窗口截图");
  await d.tap("显示截图");
  await d.tap("放大窗口截图");
  await d.tap("关闭图片预览");
  await d.tap("隐藏截图");
  await d.waitNoLabel("放大窗口截图");
  await d.tap("显示截图");
  await d.waitLabel("放大窗口截图");
  await d.tap("停止本轮");
  await d.waitNoLabel("放大窗口截图");
  await d.waitNoLabel("显示截图");
});

const png = "data:image/png;base64,AAAA";
const pending = { id: "request", title: "输入文本", detail: "文本", disturb: false };

function setup(handle: (command: ComputerCommand) => Promise<{ ok: true; image?: string }>) {
  const calls: ComputerCommand[] = [];
  const wb = createWorkbench({ ...coreApi, chatComputer: async (runtimeId, command) => {
    expect(runtimeId).toBe(7);
    calls.push(command);
    return handle(command);
  } });
  wb.chat.runtimeId.set(7);
  const state: ComputerState = { enabled: true, pending, previewId: "window" };
  return { wb, calls, state };
}

test("无能力不调用，过期审批不提交，窗口截图按 ID 懒加载并随会话清除", async () => {
  const { wb, calls, state } = setup(async () => ({ ok: true, image: png }));
  await wb.controlComputer({ action: "allow", id: pending.id });
  wb.chat.computer.set(state);
  await wb.controlComputer({ action: "allow", id: "old" });
  await wb.controlComputer({ action: "allowTree", id: pending.id });
  await wb.controlComputer({ action: "allowBrowse", id: pending.id });
  await wb.controlComputer({ action: "allowScroll", id: pending.id });
  await wb.controlComputer({ action: "revokeScroll" });
  await wb.controlComputer({ action: "revoke" });
  await wb.controlComputer({ action: "preview", id: "old" });
  expect(calls.length).toBe(0);
  let inline = "";
  await wb.controlComputer({ action: "preview", id: "window" }, (src) => { inline = src; });
  expect(inline).toBe(png);
  expect(wb.lightbox.images().length).toBe(0);
  await wb.controlComputer({ action: "preview", id: "window" });
  expect(calls.length).toBe(1);
  expect(wb.lightbox.images()[0].src).toBe(png);
  wb.chat.computerSelection.set({ id: pending.id, windows: [8] });
  wb.goHome();
  expect(wb.chat.computerSelection()).toBe(null);
  expect(wb.chat.computer()).toBe(null);
  expect(wb.lightbox.images().length).toBe(0);
});

test("切会话和紧急停止都使迟到的截图失效，停止不等待预览", async () => {
  for (const stop of [true, false]) {
    let finish!: () => void;
    const delayed = new Promise<void>((resolve) => { finish = resolve; });
    const { wb, state, calls } = setup(async (command) => {
      if (command.action === "preview") await delayed;
      return { ok: true, image: png };
    });
    wb.chat.computer.set({ ...state, pending: null, running: true });
    const image = wb.controlComputer({ action: "preview", id: "window" });
    if (stop) {
      await wb.controlComputer({ action: "disable" });
      expect(calls[1].action).toBe("disable");
      expect(wb.chat.computer()?.enabled).toBe(false);
    } else {
      wb.goHome();
      wb.chat.runtimeId.set(7);
      wb.chat.computer.set(state);
    }
    finish();
    await image;
    expect(wb.lightbox.images().length).toBe(0);
    expect(wb.chat.computerBusy()).toBe(null);
    wb.goHome();
  }
});

e2eTest("电脑操作当前会话免确认跨轮生效，可随时关闭恢复逐次确认", async (d) => {
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  await enableComputer(d, false);
  const sendTask = async () => {
    await d.app.type("id:composer-input", task);
    await d.tap("发送消息");
  };

  await sendTask();
  await d.waitLabel("允许当前会话不再授权");
  await d.waitLabel("永久授权");
  await d.tap("允许当前会话不再授权");
  await d.waitNoLabel("允许当前会话不再授权");
  await d.waitText("当前会话已免确认（例外规则仍生效）");
  await d.waitLabel("关闭会话免确认");
  await d.waitLabel("输入消息后可发送");

  // 同一聊天会话的下一条消息不再弹出审批卡片。
  await sendTask();
  await d.app.waitFor("text:已完成");
  await d.waitNoLabel("允许打断一次");
  await d.waitNoLabel("仅允许一次");
  d.expectText("当前会话已免确认（例外规则仍生效）");
  await d.waitLabel("输入消息后可发送");

  // 手动恢复逐次确认后，下一条消息重新询问。
  await d.tap("关闭会话免确认");
  await d.waitNoLabel("关闭会话免确认");
  await d.app.waitUntil(() => !d.app.texts().includes("当前会话已免确认（例外规则仍生效）"));
  await sendTask();
  await d.waitLabel("允许打断一次");
}, { width: 1040, height: 640 });

e2eTest("电脑操作永久授权只放行当前应用规则，可在权限设置查看和移除", async (d) => {
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  await enableComputer(d, false);
  const sendTask = async () => {
    await d.app.type("id:composer-input", task);
    await d.tap("发送消息");
  };

  await sendTask();
  await d.waitLabel("永久授权");
  await d.tap("永久授权");
  await d.waitNoLabel("永久授权");
  await d.app.waitFor("text:已完成");
  // 永久授权只按应用规则生效，不会打开当前会话的全局免确认开关。
  d.expectNoText("当前会话已免确认（例外规则仍生效）");
  await d.waitLabel("输入消息后可发送");

  await sendTask();
  await d.app.waitFor("text:已完成");
  await d.waitNoLabel("允许打断一次");
  await d.waitLabel("输入消息后可发送");

  await d.tap("打开设置");
  await d.tap("管理电脑操作权限");
  await d.tap("编辑应用例外");
  await d.waitLabel("移除例外 notepad.exe");
  d.expectText("永久允许");
  await d.tap("移除例外 notepad.exe");
  await d.tap("保存权限");
  await d.waitLabel("关闭全局电脑操作");
  await d.tap("关闭设置");
  // 移除永久规则后，下一条消息恢复逐次确认。
  await sendTask();
  await d.waitLabel("允许打断一次");
}, { width: 1040, height: 640 });
