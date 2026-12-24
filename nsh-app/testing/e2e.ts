// PiDeck NSH 端到端操作测试驱动层。
//
// 设计目标：
// - 统一打开测试夹具（`ui/ShellPreview.tsx`）与视口参数，测试只关心操作与断言；
// - 把常用的用户动作（按标签点按、输入、等待文本、切换导航/抽屉/设置）收敛成可读的方法；
// - 失败时带上步骤名与当前关键文本，便于定位是交互问题还是夹具漂移。
import { expect, open, test, type App } from "nsh/test";

export const E2E_VIEWPORT = { width: 1280, height: 820 } as const;
export const E2E_TIMEOUT = 45_000;
export const DEFAULT_ENTRY = "./ui/ShellPreview.tsx";
export const DEFAULT_WAIT = 4000;

export interface OpenPideckOptions {
  entry?: string;
  width?: number;
  height?: number;
  colorScheme?: "light" | "dark";
  platform?: "windows" | "macos" | "linux" | "web";
  readyTexts?: string[];
  timeout?: number;
}

export interface PideckDriver {
  app: App;
  /** 等待一段文本出现在屏幕上（精确匹配任意文本节点）。 */
  waitText(text: string, timeout?: number): Promise<void>;
  /** 等待某段文本从屏幕上消失。 */
  waitNoText(text: string, timeout?: number): Promise<void>;
  /** 等待包含指定片段的文本出现（适合 toast、状态句）。 */
  waitIncludes(fragment: string, timeout?: number): Promise<void>;
  /** 等待包含指定片段的文本消失。 */
  waitNoIncludes(fragment: string, timeout?: number): Promise<void>;
  /** 等待带 accessibilityLabel 的控件出现。 */
  waitLabel(label: string, timeout?: number): Promise<void>;
  /** 等待带 accessibilityLabel 的控件消失。 */
  waitNoLabel(label: string, timeout?: number): Promise<void>;
  /** 按 accessibilityLabel 点按。 */
  tap(label: string, timeout?: number): Promise<void>;
  /** 用裸选择器点按（testID / accessibilityLabel / 文本，按 NSH 选择器规则）。 */
  press(selector: string): Promise<void>;
  /** 在输入框中输入文本；placeholder 可含中文与符号。 */
  type(placeholder: string, text: string): Promise<void>;
  /** 清空输入框。 */
  clear(placeholder: string): Promise<void>;
  /** 提交输入框（回车）。 */
  submit(placeholder: string): Promise<void>;
  /** 发送快捷键，如 mod+k / mod+, / escape / enter。 */
  key(keys: string): Promise<void>;
  /** 在控件上点右键打开上下文菜单（NSH ContextMenu 的条目通过 texts/press 断言）。 */
  rightClick(selector: string): Promise<void>;
  /** 读取系统剪贴板文本。 */
  clipboard(): string | null;
  /** 切换左侧工作区范围：活动 / 聊天 / 项目。 */
  openScope(scope: "活动" | "聊天" | "项目"): Promise<void>;
  /** 打开设置弹窗（Ctrl+,）。 */
  openSettings(): Promise<void>;
  /** 关闭设置弹窗。 */
  closeSettings(): Promise<void>;
  /** 打开或切换右侧抽屉标签（文件 / Git / 终端 / 上下文）。 */
  openDrawerTab(label: "文件" | "Git" | "终端" | "上下文"): Promise<void>;
  /** 断言当前文本包含某段。 */
  expectText(text: string): void;
  /** 断言当前文本不包含某段。 */
  expectNoText(text: string): void;
  /** 断言当前文本存在包含片段的条目。 */
  expectIncludes(fragment: string): void;
  /** 给一段连续操作加上失败诊断前缀。 */
  step<T>(name: string, action: () => Promise<T>): Promise<T>;
  /** 当前屏幕全部文本的快照（失败诊断用）。 */
  snapshot(): string[];
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error ?? "");
}

function shortTexts(texts: string[]): string {
  return texts.slice(0, 40).join(" | ");
}

export async function openPideck(options: OpenPideckOptions = {}): Promise<App> {
  const app = await open(options.entry ?? DEFAULT_ENTRY, {
    width: options.width ?? E2E_VIEWPORT.width,
    height: options.height ?? E2E_VIEWPORT.height,
    platform: options.platform ?? "windows",
    colorScheme: options.colorScheme ?? "light",
  });
  const readyTexts = options.readyTexts ?? ["Alpha", "重构 PiDeck"];
  await app.waitUntil(() => readyTexts.every((text) => app.texts().includes(text)), {
    timeout: options.timeout ?? DEFAULT_WAIT,
  });
  return app;
}

export function createDriver(app: App): PideckDriver {
  const wait = async (condition: () => boolean, timeout = DEFAULT_WAIT, description = "条件") => {
    try {
      await app.waitUntil(condition, { timeout });
    } catch (error) {
      throw new Error(`${description} 未在 ${timeout}ms 内满足：${errorText(error)}；屏幕文本：${shortTexts(app.texts())}`);
    }
  };

  const driver: PideckDriver = {
    app,
    async waitText(text, timeout) {
      await wait(() => app.texts().includes(text), timeout, `文本「${text}」出现`);
    },
    async waitNoText(text, timeout) {
      await wait(() => !app.texts().includes(text), timeout, `文本「${text}」消失`);
    },
    async waitIncludes(fragment, timeout) {
      await wait(() => app.texts().some((text) => text.includes(fragment)), timeout, `片段「${fragment}」出现`);
    },
    async waitNoIncludes(fragment, timeout) {
      await wait(() => !app.texts().some((text) => text.includes(fragment)), timeout, `片段「${fragment}」消失`);
    },
    async waitLabel(label, timeout) {
      await wait(() => app.shows(`label:${label}`), timeout, `控件「${label}」出现`);
    },
    async waitNoLabel(label, timeout) {
      await wait(() => !app.shows(`label:${label}`), timeout, `控件「${label}」消失`);
    },
    async tap(label, timeout) {
      await driver.waitLabel(label, timeout);
      await app.press(`label:${label}`);
    },
    async press(selector) {
      await app.press(selector);
    },
    async type(placeholder, text) {
      await app.type(`text:${placeholder}`, text);
    },
    async clear(placeholder) {
      await app.clear(`text:${placeholder}`);
    },
    async submit(placeholder) {
      await app.submit(`text:${placeholder}`);
    },
    async key(keys) {
      await app.keyboard.press(keys);
    },
    async rightClick(selector) {
      await app.rightClick(selector);
    },
    clipboard() {
      return app.clipboard();
    },
    async openScope(scope) {
      await driver.tap(scope);
    },
    async openSettings() {
      await driver.key("mod+,");
      await driver.waitLabel("关闭设置");
    },
    async closeSettings() {
      await driver.tap("关闭设置");
      await driver.waitNoLabel("关闭设置");
    },
    async openDrawerTab(label) {
      await driver.press(label);
    },
    expectText(text) {
      expect(app.texts()).toContain(text);
    },
    expectNoText(text) {
      expect(app.texts()).not.toContain(text);
    },
    expectIncludes(fragment) {
      expect(app.texts().some((text) => text.includes(fragment))).toBe(true);
    },
    async step(name, action) {
      try {
        return await action();
      } catch (error) {
        throw new Error(`步骤「${name}」失败：${errorText(error)}；屏幕文本：${shortTexts(app.texts())}`);
      }
    },
    snapshot() {
      return app.texts();
    },
  };
  return driver;
}

export type E2EBody = (driver: PideckDriver) => Promise<void> | void;

/**
 * 声明一条端到端操作测试：自动打开夹具、等待首屏、在独立引擎上执行并统一超时。
 */
export function e2eTest(name: string, body: E2EBody, options: OpenPideckOptions = {}): void {
  test(
    name,
    async () => {
      const app = await openPideck(options);
      const driver = createDriver(app);
      await body(driver);
    },
    options.timeout ?? E2E_TIMEOUT,
  );
}