import { e2eTest } from "./testing/e2e";

// PiDeck NSH 端到端操作测试（基于 testing/e2e.ts 驱动层与 ui/ShellPreview.tsx 夹具）。
// 这里按“用户旅程”拆分独立用例，覆盖核心工作台操作与界面反馈。

e2eTest("首页添加 ACP 工具后临时切换，新会话可在首发前切回 pi", async (d) => {
  await d.tap("选择本次会话后端");
  await d.tap("添加或启用 ACP 工具");
  await d.tap("ACP 预设库");
  await d.tap("添加 >> nth=0");
  await d.waitText("已添加 · 1");
  await d.closeSettings();
  await d.tap("选择本次会话后端");
  await d.tap("ACP · Claude Agent");
  await d.waitText("在当前项目使用 ACP");
  await d.tap("新建会话");
  await d.waitIncludes("输入消息后启动 ACP 工具");
  await d.waitNoLabel("添加图片");
  await d.tap("选择本次会话后端");
  await d.tap("pi");
  await d.waitIncludes("输入消息后启动 pi");
  await d.waitLabel("添加图片");
});

e2eTest("导航、文件预览、抽屉与主题切换可完整操作", async (d) => {
  await d.step("默认显示上下文，切换文件预览与返回文件树", async () => {
    await d.waitText("工作目录");
    await d.openDrawerTab("文件");
    await d.waitText("README.md");
    await d.press("README.md");
    await d.waitIncludes("PiDeck NSH 重构夹具项目");
    await d.tap("返回文件树");
    await d.waitText("README.md");
  });

  await d.step("抽屉收放与标签切换", async () => {
    await d.tap("关闭右侧抽屉");
    await d.waitNoText("README.md");
    await d.tap("打开右侧抽屉");
    await d.waitText("README.md");

    await d.openDrawerTab("上下文");
    await d.waitText("工作目录");
    await d.waitText("C:\\work\\alpha");
    await d.waitText("当前上下文");
    await d.waitText("未选择会话");

    await d.openDrawerTab("Git");
    await d.waitText("全部丢弃");
    await d.waitText("全部暂存");
  });

  await d.step("三区导航切换", async () => {
    await d.openScope("活动");
    await d.waitText("运行中");
    await d.waitText("最近历史");

    await d.openScope("聊天");
    await d.waitText("已固定");
    await d.waitText("每日聊天");

    await d.openScope("项目");
    await d.waitText("客户端");
  });

  await d.step("主题切换并在设置中反映", async () => {
    await d.tap("切换主题");
    await d.openSettings();
    await d.waitIncludes("当前主题：暗色");
    await d.closeSettings();

    await d.tap("切换主题");
    await d.openSettings();
    await d.waitIncludes("当前主题：亮白色");
    await d.closeSettings();
  });
});

e2eTest("项目分组重命名、折叠、删除与本地目录重复添加提示", async (d) => {
  await d.openScope("项目");
  await d.waitText("客户端");

  await d.step("编辑分组名称与成员", async () => {
    await d.tap("编辑分组 客户端");
    await d.waitLabel("保存分组");
    await d.clear("客户端");
    await d.type("例如：工作项目、客户端、后端服务", "客户端改版");
    await d.tap("勾选项目 Alpha");
    await d.tap("保存分组");
    await d.waitNoLabel("保存分组");
    await d.waitLabel("编辑分组 客户端改版");
  });

  await d.step("折叠与展开分组", async () => {
    await d.tap("折叠分组 客户端改版");
    await d.waitLabel("展开分组 客户端改版");
    await d.tap("展开分组 客户端改版");
    await d.waitLabel("折叠分组 客户端改版");
  });

  await d.step("删除分组但保留项目目录", async () => {
    await d.tap("编辑分组 客户端改版");
    await d.waitLabel("删除分组");
    await d.tap("删除分组");
    await d.waitNoLabel("编辑项目分组");
    await d.waitNoIncludes("客户端改版");
    await d.waitLabel("项目 Alpha");
    await d.waitLabel("项目 Beta");
  });

  await d.step("新建分组只列出项目目录，不包含 Chat 项目", async () => {
    await d.tap("新建分组");
    await d.waitLabel("创建分组");
    await d.waitText("已选 0 / 2");
    await d.waitNoLabel("勾选项目 Chat");
    await d.tap("取消");
    await d.waitNoLabel("创建分组");
  });

  await d.step("重复添加目录给出已有提示并关闭弹窗", async () => {
    await d.tap("添加目录");
    await d.waitLabel("添加项目");
    await d.type("输入或粘贴目录路径，例如 D:\\work\\project", "C:\\work\\alpha");
    await d.tap("添加项目");
    await d.waitIncludes("该目录已在项目中");
    await d.waitNoLabel("添加项目");
  });
});

e2eTest("设置记住上次分类，指定入口仍直达目标页", async (d) => {
  await d.openSettings();
  await d.waitLabel("启用 ACP 协议支持");
  await d.tap("设置分类 网络");
  await d.waitText("代理模式");
  await d.closeSettings();
  await d.tap("打开设置");
  await d.waitText("代理模式");
  await d.tap("设置分类 数据与索引");
  await d.closeSettings();
  await d.openSettings();
  await d.waitText("本地存储位置");
  await d.closeSettings();

  await d.key("mod+k");
  await d.type("搜索会话、项目或命令…", "打开设置");
  await d.key("enter");
  await d.waitText("本地存储位置");
  await d.closeSettings();
  await d.tap("选择本次会话后端");
  await d.tap("添加或启用 ACP 工具");
  await d.waitLabel("ACP 预设库");
  await d.closeSettings();
  await d.openSettings();
  await d.waitLabel("ACP 预设库");
});

e2eTest("设置各分类、ACP 预设筛选与索引操作可用", async (d) => {
  await d.openSettings();
  await d.waitText("通用");

  await d.step("通用页切换 ACP 开关与无工具保护", async () => {
    await d.tap("启用 ACP 协议支持");
    await d.waitIncludes("已停用 ACP 协议支持");
    await d.tap("启用 ACP 协议支持");
    await d.waitIncludes("已启用 ACP 协议支持");

    // 还没有任何 ACP 工具时，选择 ACP 后端应被拦截并引导到 ACP 分类。
    await d.tap("默认使用 ACP 后端");
    await d.waitIncludes("请先在 ACP 工具中添加并启用至少一个工具");
    await d.waitLabel("ACP 预设库");
  });

  await d.step("ACP 预设库筛选", async () => {
    await d.tap("ACP 预设库");
    await d.waitText("Claude Agent");
    await d.waitText("Gemini CLI");
    await d.app.type("label:筛选 ACP 预设", "gemini");
    await d.waitNoText("Claude Agent");
    await d.waitText("Gemini CLI");
    await d.app.clear("label:筛选 ACP 预设");
    await d.waitText("Claude Agent");
  });

  await d.step("添加预设并切换默认后端", async () => {
    await d.tap("添加 >> nth=0");
    await d.waitText("已添加 · 1");
    await d.waitIncludes("已添加 Claude Agent");
    await d.tap("已添加的 ACP 工具");
    await d.waitText("首次启动自动下载");
    await d.tap("设置分类 通用");
    await d.waitLabel("默认 ACP 工具 Claude Agent");
    await d.tap("默认使用 ACP 后端");
    await d.waitIncludes("默认聊天后端已切换为 ACP");
    // 停用 ACP 时后端自动回退到 pi，并保持已有工具配置。
    await d.tap("启用 ACP 协议支持");
    await d.waitIncludes("已停用 ACP 协议支持");
  });

  await d.step("通用页切换主题且设置弹窗保持打开", async () => {
    await d.tap("设置分类 通用");
    await d.waitIncludes("当前主题：亮白色");
    await d.press("label:设置 >> label:切换主题");
    await d.waitIncludes("当前主题：暗色");
    await d.waitLabel("关闭设置");
    await d.press("label:设置 >> label:切换主题");
    await d.waitIncludes("当前主题：亮白色");
    await d.waitLabel("关闭设置");
    await d.press("label:设置 >> text:羊毛纸");
    await d.waitIncludes("当前主题：羊毛纸");
    await d.press("label:设置 >> text:亮白色");
    await d.waitIncludes("当前主题：亮白色");
  });

  await d.step("数据与索引页刷新和重建索引", async () => {
    await d.tap("设置分类 数据与索引");
    await d.waitText("数据与索引");
    await d.waitText("本地存储位置");
    await d.waitText("本地数据单独存储，不会修改旧版 PiDeck 的数据");
    await d.waitText("C:\\fixture\\nsh-state");
    await d.waitText("C:\\fixture\\nsh-state\\session-index.nsh.json");
    await d.tap("刷新状态");
    await d.waitText("就绪");
    await d.tap("重建索引");
    await d.waitText("就绪");
  });

  await d.step("关于页与关闭设置", async () => {
    await d.tap("设置分类 关于");
    await d.waitText("版本 0.1.0");
    await d.waitText("状态目录");
    await d.waitText("旧版 PiDeck 数据（只读复用）");
    await d.waitNoText("应用数据目录");
    await d.closeSettings();
    await d.waitNoLabel("关闭设置");
  });
});

e2eTest("全局搜索命中内容片段、空结果提示与清空恢复", async (d) => {
  await d.step("按会话内容搜索并跳转", async () => {
    await d.type("搜索全部会话（标题或内容）", "代码签名");
    await d.waitText("Beta 规划");
    await d.waitIncludes("发布清单：构建、代码签名");
    await d.waitIncludes("显示 1 条结果");
    await d.tap("会话 Beta 规划");
    await d.waitIncludes("发布清单已整理");
    await d.waitNoIncludes("显示 1 条结果");
  });

  await d.step("空结果提示与清空", async () => {
    await d.type("搜索全部会话（标题或内容）", "不存在的检索词xyz");
    await d.waitText("没有找到匹配标题或内容的会话。");
    await d.tap("清空搜索");
    await d.waitNoText("没有找到匹配标题或内容的会话。");
    await d.waitNoLabel("清空搜索");
  });
});

e2eTest("Git 抽屉保留列表，在分屏编辑器查看 diff、暂存与取消暂存", async (d) => {
  await d.openDrawerTab("Git");
  await d.waitLabel("查看 README.md 的 diff");
  await d.tap("查看 README.md 的 diff");
  await d.waitIncludes("diff --git a/README.md b/README.md");
  await d.waitLabel("查看 README.md 的 diff");
  await d.waitLabel("切换编辑器标签 README.md · Git");
  await d.tap("复制文件路径");
  await d.waitIncludes("已复制文件路径");
  await d.tap("关闭通知");
  await d.waitNoIncludes("已复制文件路径");
  if (d.clipboard() !== "C:\\work\\alpha\\README.md") throw new Error("Git diff 复制文件路径未写入正确的 Windows 路径");
  await d.waitLabel("暂存");
  await d.tap("暂存");
  await d.waitLabel("取消暂存");
  await d.waitNoLabel("暂存");
  await d.tap("取消暂存");
  await d.waitLabel("暂存");
  await d.tap("关闭编辑器标签 README.md · Git");
  await d.waitNoIncludes("diff --git a/README.md b/README.md");
  await d.waitLabel("查看 README.md 的 diff");
  await d.waitText("全部暂存");
});

e2eTest("命令面板输入过滤后回车执行切换范围与打开设置", async (d) => {
  await d.key("mod+k");
  await d.waitText("切换到活动");
  await d.type("搜索会话、项目或命令…", "切换到聊天");
  await d.waitText("切换到聊天");
  await d.key("enter");
  await d.waitText("已固定");
  await d.waitText("每日聊天");

  await d.key("mod+k");
  await d.type("搜索会话、项目或命令…", "打开设置");
  await d.waitText("打开设置");
  await d.key("enter");
  await d.waitLabel("关闭设置");
  await d.closeSettings();
});

e2eTest("Composer 输入斜杠展示内置与扩展命令建议", async (d) => {
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  const placeholder = "在 Alpha 里给 pi 发指令…（/ 命令 · @ 引用文件）";
  await d.type(placeholder, "/");
  await d.waitText("斜杠命令");
  await d.waitLabel("使用命令 new");
  await d.waitLabel("使用命令 compact");
  await d.waitLabel("使用命令 goal");
  await d.waitLabel("使用命令 ctx-wrapup");
  // 首屏最多六项，筛选后检查 prompt 类型的命令。
  await d.app.type("id:composer-input", "rev");
  await d.waitLabel("使用命令 review");
  await d.key("escape");
  await d.waitNoText("斜杠命令");
});

e2eTest("Composer 斜杠命令可筛选并用键盘选中", async (d) => {
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  const placeholder = "在 Alpha 里给 pi 发指令…（/ 命令 · @ 引用文件）";
  await d.type(placeholder, "/rev");
  await d.waitLabel("使用命令 review");
  await d.waitNoLabel("使用命令 new");
  await d.waitNoLabel("使用命令 compact");
  await d.key("enter");
  await d.waitNoText("斜杠命令");
  await d.waitNoLabel("使用命令 review");
});

e2eTest("Composer /compact 指令交给工作台执行上下文压缩", async (d) => {
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  const placeholder = "在 Alpha 里给 pi 发指令…（/ 命令 · @ 引用文件）";
  await d.type(placeholder, "/compact 聚焦接口");
  await d.waitNoText("斜杠命令");
  await d.key("enter");
  await d.waitIncludes("上下文已压缩（重点：聚焦接口）");
});

e2eTest("Composer @ 文件引用建议可筛选并插入路径", async (d) => {
  await d.key("mod+n");
  await d.waitText("开始一个新会话");
  const placeholder = "在 Alpha 里给 pi 发指令…（/ 命令 · @ 引用文件）";
  await d.type(placeholder, "看看 @READ");
  await d.waitText("引用文件");
  await d.waitLabel("引用文件 README.md");
  await d.waitNoLabel("引用文件 src/main.ts");
  await d.tap("引用文件 README.md");
  await d.waitNoText("引用文件");
  await d.key("enter");
  // 带选择器读取时间线，NSH 会把内联文件链接还原到正文中的原位置。
  await d.app.waitUntil(() => d.app.texts("id:timeline-column").some(text => text.includes("已收到：看看 @README.md。")));
});

e2eTest("后台会话在活动面板可见，重新挂载后结算并刷新完整历史", async (d) => {
  await d.openScope("活动");
  await d.tap("会话 重构 PiDeck");
  const placeholder = "给 pi 发指令…（/ 命令 · @ 引用文件 · Enter 发送）";
  await d.step("发送消息并触发另一项目的后台运行时", async () => {
    await d.type(placeholder, "执行后台任务");
    await d.key("enter");
    await d.waitIncludes("已收到：执行后台任务。");
  });

  await d.step("活动面板同时列出当前会话与后台运行会话", async () => {
    await d.openScope("活动");
    await d.waitText("正在生成");
    await d.waitText("已连接 · 等待输入");
    await d.waitIncludes("· 后台");
    await d.waitLabel("运行中会话 Beta 规划");
    await d.waitLabel("运行中会话 重构 PiDeck");
  });

  await d.step("点击后台会话重新挂载，立即实时渲染并在结算后同步完整内容", async () => {
    await d.tap("运行中会话 Beta 规划");
    await d.waitIncludes("后台实时片段：");
    await d.waitNoIncludes("该会话仍在后台运行，完成后会自动刷新完整内容。");
    await d.waitNoText("正在生成", 5000);
    await d.waitText("已连接 · 等待输入", 5000);
    await d.waitIncludes("发布清单已整理", 5000);
  });
});

e2eTest("项目目录展开内联展示所有会话，可直接跨项目切换", async (d) => {
  await d.openScope("活动");
  await d.tap("会话 重构 PiDeck");
  await d.waitIncludes("继续重构 PiDeck 的 NSH 外壳");

  await d.openScope("项目");
  await d.step("展开 Beta 目录在侧边栏展示其会话，不打断当前阅读", async () => {
    await d.tap("项目 Beta");
    await d.waitLabel("会话 Beta 规划");
    await d.waitIncludes("继续重构 PiDeck 的 NSH 外壳");
  });

  await d.step("直接点击展开的会话切换到 Beta 规划", async () => {
    await d.tap("会话 Beta 规划");
    await d.waitIncludes("发布清单已整理");
  });
});

e2eTest("右键菜单可定向停止与关闭后台会话，不影响当前会话", async (d) => {
  await d.openScope("活动");
  await d.tap("会话 重构 PiDeck");
  const placeholder = "给 pi 发指令…（/ 命令 · @ 引用文件 · Enter 发送）";
  await d.type(placeholder, "后台任务目标");
  await d.key("enter");
  await d.waitIncludes("已收到：后台任务目标。");
  await d.openScope("活动");
  await d.waitLabel("运行中会话 Beta 规划");

  await d.step("右键停止后台会话", async () => {
    await d.waitText("正在生成");
    await d.rightClick("label:会话 Beta 规划");
    await d.press("停止回答");
    await d.waitIncludes("已向后台会话发送停止指令");
    await d.waitNoText("正在生成", 4000);
    await d.waitLabel("运行中会话 重构 PiDeck");
  });

  await d.step("右键关闭后台 Agent，当前会话仍保留", async () => {
    await d.rightClick("label:会话 Beta 规划");
    await d.press("关闭 Agent");
    await d.waitIncludes("已关闭 Agent，会话记录保留");
    await d.waitNoLabel("运行中会话 Beta 规划");
    await d.waitLabel("运行中会话 重构 PiDeck");
    await d.waitText("已连接 · 等待输入");
  });
});