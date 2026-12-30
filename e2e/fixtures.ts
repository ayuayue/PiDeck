import { test as base, _electron as electron, type ElectronApplication, type Page } from "@playwright/test";
import { mkdtempSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { armStartupOverlayDismissal } from "./startupOverlays";
import { ensureWindowsProfileSkeleton } from "./win-profile";

/**
 * Electron 应用 fixture：默认启动构建产物（out/main/index.js）；设置
 * PIDEK_E2E_EXECUTABLE_PATH 时改为启动已打包的 Electron 可执行文件。
 * 用临时数据目录隔离 userData（Windows 走 APPDATA，Linux 走 XDG_CONFIG_HOME，
 * macOS 走 HOME），避免 E2E 污染开发者本机的 PiDeck 数据。
 *
 * 注意：不要传 ELECTRON_RENDERER_URL，那样会指向不存在的 dev server；
 * 打包产物自带 renderer 资源。
 */
export type AppFixture = {
	app: ElectronApplication;
	window: Page;
	userDataRoot: string;
};

/** 用于只加载本地测试页面的独立 Electron 入口。调用方使用 userDataRoot fixture 管理生命周期。 */
export async function launchFixtureElectron(main: string, userDataRoot: string) {
	if (process.platform === "win32") ensureWindowsProfileSkeleton(userDataRoot);
	const profile = join(userDataRoot, "profile");
	mkdirSync(profile, { recursive: true });
	const env = { ...process.env, HOME: userDataRoot, USERPROFILE: userDataRoot, APPDATA: userDataRoot, LOCALAPPDATA: userDataRoot, XDG_CONFIG_HOME: userDataRoot, XDG_DATA_HOME: userDataRoot, XDG_CACHE_HOME: userDataRoot, PIDECK_E2E_USER_DATA_DIR: profile };
	delete env.ELECTRON_RENDERER_URL;
	delete env.ELECTRON_RUN_AS_NODE;
	return electron.launch({ args: [main, `--user-data-dir=${profile}`], env });
}

/** E2E 窗口摆放：默认 quiet（屏幕外，不遮挡用户桌面）；需要真实几何的用例切 visible。 */
export type E2EWindowMode = "quiet" | "visible";

/** 测试文件可通过 test.use({ seedProjects }) 预置项目列表（写入 projects.json） */
export type SeedProject = { id: string; name: string; path: string; pinned?: boolean };

/** 测试文件可通过 test.use({ seedSettings }) 预置桌面设置（写入 settings.json，启动即生效） */
export type SeedSettings = Record<string, unknown>;

/**
 * 测试文件可通过 test.use({ seedPiAgent }) 预置被隔离的 `$USERPROFILE/.pi/agent` 文件。
 *
 * 为什么必须走这里：`ConfigManager` 在模块加载期就按 `os.homedir()` 定死 pi 目录，
 * 而 `os.homedir()` 在 Windows 上读 `USERPROFILE`、在 POSIX 上读 `HOME`。只有本 fixture
 * 的 launch 环境同时重定向了两者；在测试体里临时改 `process.env` 不会影响子进程。
 */
export type SeedPiAgent = { settings?: Record<string, unknown>; models?: unknown; auth?: unknown };

const repoRoot = resolve(__dirname, "..");

/**
 * Windows 下 `USERPROFILE` 被重定向到临时目录时，必须先把「用户配置目录骨架」建出来 ——
 * 实现与原因见 `./win-profile.ts`（本文件与 `./mock-pi-fixture.ts` 共用同一份）。
 */

export const test = base.extend<AppFixture & { seedProjects: SeedProject[] | undefined; seedSettings: SeedSettings | undefined; seedPiAgent: SeedPiAgent | undefined; e2eWindowMode: E2EWindowMode }>({
	seedProjects: [undefined, { option: true }],
	seedSettings: [undefined, { option: true }],
	seedPiAgent: [undefined, { option: true }],
	e2eWindowMode: ["quiet", { option: true }],
	userDataRoot: async ({}, use) => {
		const dir = mkdtempSync(join(tmpdir(), "pideck-e2e-"));
		await use(dir);
		if (process.env.PIDECK_E2E_KEEP) return;
		// Electron/native-addon shutdown may finish a cache write just after app.close().
		// Let Node retry the documented Windows transient errors, but still surface a
		// persistent cleanup failure instead of silently leaving test profiles behind.
		await rm(dir, { recursive: true, force: true, maxRetries: 12, retryDelay: 250 });
	},
	app: async ({ userDataRoot, seedProjects, seedSettings, seedPiAgent, e2eWindowMode }, use) => {
		// 预置项目列表（ProjectStore.load 保留种子项目并追加内置 Chat 项目）；
		// 写进 profile 目录（应用尊重 --user-data-dir，见 main/index.ts 注释）。
		if (seedProjects && seedProjects.length > 0) {
			mkdirSync(join(userDataRoot, "profile"), { recursive: true });
			writeFileSync(
				join(userDataRoot, "profile", "projects.json"),
				JSON.stringify(
					seedProjects.map((project, index) => ({
						lastOpenedAt: Date.now() + index,
						sortOrder: index,
						...project,
					})),
				),
			);
		}
		// 预置桌面设置（如 dshHomeDir）：必须在启动前写入，DSH 目录解析与自动导入
		// 都发生在启动期/懒解析，运行后再 update 存在被缓存覆盖的时序风险。
		// piEnvironmentChecked 默认 true：开发机普遍有多份 pi 安装，全新 profile 首启会弹出
		// 「Pi 环境检测」模态，Radix 会把主界面 aria-hidden → 所有 getByRole/toBeVisible 集体
		// 失效（伪装成点击超时等业务失败，见 tab-context-menu.spec.ts 注释）。
		// 要验证该弹窗自身的用例显式传 piEnvironmentChecked: false 覆盖。
		// language 默认 zh-CN：settings.language 缺省是 "system"，会跟宿主语系走——本机 zh-CN
		// 时弹中文、CI runner 是 en-US 就渲染 "Projects"，按中文文案定位的用例集体 30s 超时
		// （2026-10 main 流水线实际红过）。要测语系切换的用例用 seedSettings 覆盖。
		mkdirSync(join(userDataRoot, "profile"), { recursive: true });
		writeFileSync(join(userDataRoot, "profile", "settings.json"), JSON.stringify({ piEnvironmentChecked: true, language: "zh-CN", ...seedSettings }));
		// pi 的 agent 目录（settings/models/auth）：homedir 已被重定向到 userDataRoot，
		// 所以这里写的文件就是应用里读到的那一份，不会碰开发者真实 `~/.pi`。
		if (seedPiAgent) {
			const piAgentDir = join(userDataRoot, ".pi", "agent");
			mkdirSync(piAgentDir, { recursive: true });
			if (seedPiAgent.settings) writeFileSync(join(piAgentDir, "settings.json"), JSON.stringify(seedPiAgent.settings));
			if (seedPiAgent.models !== undefined) writeFileSync(join(piAgentDir, "models.json"), JSON.stringify(seedPiAgent.models));
			if (seedPiAgent.auth !== undefined) writeFileSync(join(piAgentDir, "auth.json"), JSON.stringify(seedPiAgent.auth));
		}
		// 重定向 USERPROFILE 后，shell 文件夹解析要求配置目录骨架存在（见函数注释）；
		// 骨架缺失会让主进程在 win32 上启动即崩，先补目录再 spawn。
		if (process.platform === "win32") ensureWindowsProfileSkeleton(userDataRoot);
		const profileDir = join(userDataRoot, "profile");
		const env = {
			...process.env,
			// The Chromium switch can be consumed before main-process JavaScript sees
			// it. Keep an E2E-only copy so packaged startup can set Electron storage
			// paths before reading settings and acquiring its version lock.
			PIDECK_E2E_USER_DATA_DIR: profileDir,
			PIDECK_E2E_HOME_DIR: userDataRoot,
			// 隔离 userData；同时清掉 dev 注入，防止指到 dev server
			ELECTRON_RENDERER_URL: "",
			// APPDATA isolates Electron's userData, while USERPROFILE/HOME isolate APIs
			// such as os.homedir() used by external-resource scans. Without the latter,
			// an E2E MCP import dialog could inspect the developer's real .claude/.codex.
			...(process.platform === "win32" ? { APPDATA: userDataRoot, LOCALAPPDATA: userDataRoot, USERPROFILE: userDataRoot, HOME: userDataRoot } : process.platform === "darwin" ? { HOME: userDataRoot } : { XDG_CONFIG_HOME: userDataRoot, HOME: userDataRoot }),
			// PIDECK_E2E enables both main-process profile isolation and the updater's
			// temporary development configuration for the local generic feed.
			PIDECK_E2E: "1",
			// 默认把窗口摆到屏幕外，避免每个用例的新窗口弹到用户桌面最前打断其他工作。
			// 需要真实窗口位置/几何断言的用例用 test.use({ e2eWindowMode: "visible" }) 关掉。
			PIDECK_E2E_WINDOW_MODE: e2eWindowMode,
			CI: "1",
		};
		delete env.ELECTRON_RENDERER_URL;
		delete env.ELECTRON_RUN_AS_NODE;
		const packagedExecutablePath = process.env.PIDEK_E2E_EXECUTABLE_PATH ? resolve(process.env.PIDEK_E2E_EXECUTABLE_PATH) : undefined;
		const isolatedBuiltRoot = process.env.PIDECK_E2E_BUILT_APP_DIR ? resolve(process.env.PIDECK_E2E_BUILT_APP_DIR) : undefined;
		if (isolatedBuiltRoot && (packagedExecutablePath || !existsSync(join(isolatedBuiltRoot, "out", "main", "index.js")))) {
			throw new Error("Isolated built app requires a built main entry and cannot be combined with packaged mode");
		}
		if (packagedExecutablePath && !existsSync(packagedExecutablePath)) {
			throw new Error(`Packaged E2E executable does not exist: ${packagedExecutablePath}`);
		}
		const app = await electron.launch({
			...(packagedExecutablePath ? { executablePath: packagedExecutablePath } : {}),
			// 未打包运行时应用名解析为 "Electron"，userData 默认落到真实
			// %APPDATA%/Electron-dev（跨 E2E 运行共享、污染本机）。必须显式
			// --user-data-dir 指向临时目录（Electron 尊重该 Chromium 开关）。
			args: packagedExecutablePath ? [`--user-data-dir=${profileDir}`] : [isolatedBuiltRoot ?? repoRoot, `--user-data-dir=${profileDir}`],
			env,
		});
		await use(app);
		await app.close();
	},
	window: async ({ app }, use) => {
		const window = await app.firstWindow();
		await window.waitForLoadState("domcontentloaded");
		if (process.env.PIDEK_E2E_EXECUTABLE_PATH) {
			// 打包 Dev 首启仍在 fixture 的临时 profile 中；完成共用模式选择即可继续，无需导入或重启。
			const dataModeDialog = window.getByRole("dialog", { name: /^(选择数据模式|Choose Data Mode)$/ });
			await window.addLocatorHandler(dataModeDialog, async () => {
				await dataModeDialog.getByRole("button", { name: /^(与正式版共用|Share with Stable)/ }).click();
			});
		}
		// 启动引导弹窗会抢焦点/遮拦点击，统一在这里挂上「出现即关」，
		// 否则会伪装成业务失败（点击超时、打字被吞）。
		await armStartupOverlayDismissal(window);
		await use(window);
	},
});

export { expect } from "@playwright/test";
