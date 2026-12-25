import type { ProjectFileAccessScope, ProjectFileTarget } from "../../../shared/types";
import type { t as translate } from "../i18n";
import { isExecutableLikePath } from "./externalPathAccessPolicy";
import { isAbsoluteFilePath, resolveFileLinkPath } from "./filePathLinks";
import { getRendererHomeDir } from "./rendererHomeDir";

/**
 * 会话修改文件卡片与文件预览共用的「打开与定位」目标解析与动作执行。
 *
 * 为什么单独成模块：这两处入口的路径来源不同——卡片拿到的是模型工具上报的原始路径
 * （可能相对会话 cwd），预览 tab 可能持有项目内身份（fileTarget）或绝对路径；但
 * 「在文件夹中显示 / 打开方式 / 复制路径」必须落到同一套解析规则与同一道项目外安全门，
 * 否则同一个文件从卡片和从预览打开会得到不同目标。
 *
 * 纯函数 + 注入适配器：解析与执行都不直接触碰 React/Electron，动作测试可以验证真实调用。
 */

export type FileActionProjectInfo = {
	projectRoot?: string;
	remoteRoot?: string;
};

export type FileActionContext = {
	baseDir?: string;
	projectRoot?: string;
	scope?: ProjectFileAccessScope;
	/** 远端项目根（locator.remotePath）：本机文件管理器 / 外部编辑器不可达 */
	remoteRoot?: string;
	sessionId?: string;
	/** 按 projectId 解析已注册项目的位置信息（焦点切走后仍按目标项目真实归属判定） */
	resolveProject?: (projectId: string) => FileActionProjectInfo | undefined;
};

export type FileActionKind = "local" | "external" | "remote" | "unresolved";

export type FileActionTarget = {
	kind: FileActionKind;
	/** 文件管理器定位 / 打开 / stat 的 IPC 入参；远端与未解析时为 null */
	ipcPath: string | ProjectFileTarget | null;
	/** 字符串路径的项目授权 scope；ProjectFileTarget 形态必须为 undefined（主进程拒绝混用） */
	ipcScope?: ProjectFileAccessScope;
	/** 本机绝对路径：外部编辑器打开与复制路径用；远端 / 未解析 / 无法落到本机目录时为 null */
	localPath: string | null;
	/** 复制与提示展示用路径（本地绝对路径或远端主机绝对路径） */
	displayPath: string | null;
};

export type FileOpenLocateAction = "reveal" | "open-with-editor" | "copy-path";

export type FileLocateActionHandler = (action: FileOpenLocateAction, target: FileActionTarget, anchor?: { x: number; y: number }) => void;

const UNRESOLVED_TARGET: FileActionTarget = {
	kind: "unresolved",
	ipcPath: null,
	ipcScope: undefined,
	localPath: null,
	displayPath: null,
};

function localTarget(path: string, scope?: ProjectFileAccessScope): FileActionTarget {
	return { kind: "local", ipcPath: path, ipcScope: scope, localPath: path, displayPath: path };
}

function externalTarget(path: string): FileActionTarget {
	return { kind: "external", ipcPath: path, ipcScope: undefined, localPath: path, displayPath: path };
}

function remoteTarget(path: string, ipcPath: string | ProjectFileTarget | null = null): FileActionTarget {
	return { kind: "remote", ipcPath, ipcScope: undefined, localPath: null, displayPath: path };
}

/**
 * 解析会话修改文件卡片里的原始路径：
 * - 远端项目：只保留远端主机上的绝对路径（供复制），不产生本机动作；
 * - 项目内（含 `~` 展开后仍落在项目内）：返回绝对路径 + 项目 scope；
 * - 项目外：返回不带 scope 的绝对路径，由调用方送进项目外安全门；
 * - 相对路径且缺基准目录：无法解析，不展示动作。
 */
export function resolveFileActionTarget(rawPath: string, context: FileActionContext, homeDir = getRendererHomeDir()): FileActionTarget {
	const trimmed = rawPath.trim();
	if (!trimmed) return UNRESOLVED_TARGET;
	if (context.remoteRoot !== undefined) {
		const remotePath = resolveFileLinkPath(trimmed, context.baseDir ?? context.remoteRoot, undefined, homeDir);
		return remotePath === null ? UNRESOLVED_TARGET : remoteTarget(remotePath);
	}
	const resolved = resolveFileLinkPath(trimmed, context.baseDir, context.projectRoot, homeDir);
	if (resolved !== null) {
		const projectId = context.scope?.projectId;
		return localTarget(resolved, projectId ? { projectId } : undefined);
	}
	const externalPath = resolveFileLinkPath(trimmed, context.baseDir, undefined, homeDir);
	if (externalPath !== null) return externalTarget(externalPath);
	return UNRESOLVED_TARGET;
}

/**
 * 解析预览 / diff tab 的动作目标。预览 tab 可能同时带有：
 * - `fileTarget`：项目内身份，IPC 直接传 target（不能混 scope）；
 * - `fileAccessScope`：从会话链接打开时固化的项目授权（外部文件没有）；
 * - 原始 `filePath`：可能是相对路径（会话 chip 打开的 diff tab）或绝对路径。
 *
 * 远端项目没有本机路径：返回 remote 目标，本机定位 / 外部编辑器入口不展示。
 */
export function resolveViewerFileActionTarget(input: { filePath: string; fileTarget?: ProjectFileTarget; fileAccessScope?: ProjectFileAccessScope; context: FileActionContext; homeDir?: string }): FileActionTarget {
	const { filePath, fileTarget, fileAccessScope, context } = input;
	const homeDir = input.homeDir ?? getRendererHomeDir();
	const contextProjectId = context.scope?.projectId;

	if (fileTarget) {
		const targetProject = context.resolveProject?.(fileTarget.projectId);
		if (targetProject) {
			if (targetProject.remoteRoot !== undefined) {
				const remotePath = resolveFileLinkPath(fileTarget.relativePath, targetProject.remoteRoot, undefined, homeDir) ?? fileTarget.relativePath;
				return remoteTarget(remotePath, fileTarget);
			}
			const matchingRoot = targetProject.projectRoot;
			const localPath = matchingRoot ? resolveFileLinkPath(fileTarget.relativePath, matchingRoot, matchingRoot, homeDir) : isAbsoluteFilePath(filePath) ? resolveFileLinkPath(filePath, undefined, undefined, homeDir) : null;
			return { kind: "local", ipcPath: fileTarget, ipcScope: undefined, localPath, displayPath: localPath };
		}
		// 目标属于其他项目且项目列表查不到归属时，保守拒绝本机定位与外部编辑器打开，
		// 避免把远端 SSH 项目的 Tab 在焦点切到本机项目后误判为 local。
		if (contextProjectId !== undefined ? contextProjectId !== fileTarget.projectId : context.resolveProject !== undefined) {
			return UNRESOLVED_TARGET;
		}
		const isRemote = context.remoteRoot !== undefined;
		if (isRemote) {
			const remotePath = resolveFileLinkPath(fileTarget.relativePath, context.remoteRoot, undefined, homeDir) ?? fileTarget.relativePath;
			return remoteTarget(remotePath, fileTarget);
		}
		const matchingRoot = context.projectRoot;
		const localPath = matchingRoot ? resolveFileLinkPath(fileTarget.relativePath, matchingRoot, matchingRoot, homeDir) : isAbsoluteFilePath(filePath) ? resolveFileLinkPath(filePath, undefined, undefined, homeDir) : null;
		return { kind: "local", ipcPath: fileTarget, ipcScope: undefined, localPath, displayPath: localPath };
	}

	const rawPath = filePath.trim();
	if (!rawPath) return UNRESOLVED_TARGET;
	const targetScopeProjectId = fileAccessScope?.projectId;
	if (targetScopeProjectId !== undefined && context.resolveProject !== undefined) {
		const scopedProject = context.resolveProject(targetScopeProjectId);
		if (scopedProject) {
			if (scopedProject.remoteRoot !== undefined) {
				const remotePath = resolveFileLinkPath(rawPath, scopedProject.remoteRoot, undefined, homeDir) ?? rawPath;
				return remoteTarget(remotePath);
			}
			const resolved = resolveFileLinkPath(rawPath, scopedProject.projectRoot, scopedProject.projectRoot, homeDir);
			return resolved !== null ? localTarget(resolved, fileAccessScope) : UNRESOLVED_TARGET;
		}
		if (contextProjectId !== targetScopeProjectId) return UNRESOLVED_TARGET;
	}
	if (context.remoteRoot !== undefined) {
		const remotePath = resolveFileLinkPath(rawPath, context.baseDir ?? context.remoteRoot, undefined, homeDir) ?? rawPath;
		return remoteTarget(remotePath);
	}
	const resolved = resolveFileLinkPath(rawPath, context.baseDir, context.projectRoot, homeDir);
	if (resolved !== null) return localTarget(resolved, fileAccessScope ?? context.scope);
	// 带项目授权绝对路径但解析落在当前上下文项目根之外：例如焦点切走后仍打开的旧项目 tab，
	// 保留它固化的 scope，主进程会按该项目根重新校验。
	if (fileAccessScope && isAbsoluteFilePath(rawPath)) {
		const absolutePath = resolveFileLinkPath(rawPath, undefined, undefined, homeDir) ?? rawPath;
		return localTarget(absolutePath, fileAccessScope);
	}
	const externalPath = resolveFileLinkPath(rawPath, context.baseDir, undefined, homeDir);
	if (externalPath !== null) return externalTarget(externalPath);
	return UNRESOLVED_TARGET;
}

/** 能否「在文件夹中显示」：本机文件（项目内 / 项目外）且拿到可定位目标。 */
export function canRevealFileTarget(target: FileActionTarget): boolean {
	return Boolean(target.ipcPath) && (target.kind === "local" || target.kind === "external");
}

/**
 * 能否用外部编辑器打开：需要本机绝对路径。
 * 项目外可执行/脚本后缀不提供（与文件链接菜单「默认方式打开」同一安全口径）。
 */
export function canOpenFileTargetWithEditor(target: FileActionTarget): boolean {
	if (!target.localPath) return false;
	if (target.kind === "local") return true;
	if (target.kind === "external") return !isExecutableLikePath(target.localPath);
	return false;
}

/** 能否复制路径：远端目标同样可复制（主进程侧另有远端路径复制语义，但这里仅写剪贴板）。 */
export function canCopyFileTargetPath(target: FileActionTarget): boolean {
	return target.kind !== "unresolved" && Boolean(target.displayPath);
}

export function hasFileOpenLocateActions(target: FileActionTarget): boolean {
	return canRevealFileTarget(target) || canOpenFileTargetWithEditor(target) || canCopyFileTargetPath(target);
}

/**
 * 计算外部编辑器选择器的锚点：
 * 指针事件取鼠标坐标；键盘触发（clientX/clientY 均为 0）时回退触发元素矩形左下角。
 */
export function resolveMenuTriggerAnchor(event: { clientX?: number; clientY?: number; currentTarget?: { getBoundingClientRect?: () => { left: number; bottom: number } } | null }, fallback: { x: number; y: number } = { x: 80, y: 80 }): { x: number; y: number } {
	const clientX = event.clientX ?? 0;
	const clientY = event.clientY ?? 0;
	if (clientX !== 0 || clientY !== 0) {
		return { x: clientX - 4, y: clientY + 4 };
	}
	const rect = event.currentTarget?.getBoundingClientRect?.();
	if (rect) {
		return { x: Math.round(rect.left), y: Math.round(rect.bottom + 4) };
	}
	return fallback;
}

/** 项目外路径安全门的请求形状（与 useExternalPathOpenGate 的 ExternalPathOpenRequest 对齐）。 */
export type ChatFileActionGateRequest = {
	kind?: "read" | "default-app" | "reveal";
	path: string;
	sessionId?: string;
	cwd?: string;
	projectRoot?: string;
	proceed: () => void;
};

export type ChatFileActionAdapter = {
	context: FileActionContext;
	openExternalEditor?: (targetPath: string, anchor?: { x: number; y: number }) => void;
	stat: (path: string | ProjectFileTarget, scope?: ProjectFileAccessScope) => Promise<{ exists: boolean; isDirectory: boolean; availability?: "present" | "missing" | "unavailable"; code?: string }>;
	open: (path: string | ProjectFileTarget, scope?: ProjectFileAccessScope) => Promise<void>;
	showInFolder: (path: string | ProjectFileTarget, scope?: ProjectFileAccessScope) => Promise<void>;
	requestExternalPathOpen: (request: ChatFileActionGateRequest) => void | Promise<void>;
	copyText: (text: string) => Promise<boolean>;
	notify: (message: string, kind?: "error") => void;
	t: typeof translate;
};

/**
 * 把解析好的目标执行成真实动作（定位 / 外部编辑器选择器 / 复制路径）。
 * 所有系统动作都用解析后的绝对路径或 ProjectFileTarget，不透传模型上报的原始字符串。
 */
export function createFileActionHandlers(adapter: ChatFileActionAdapter) {
	const notifyFailure = (error: unknown) => {
		adapter.notify(adapter.t("app.openFileFailed", { error: error instanceof Error ? error.message : String(error) }), "error");
	};
	const revealViaIpc = (ipcPath: string | ProjectFileTarget, ipcScope?: ProjectFileAccessScope, displayPath?: string | null) => {
		void adapter
			.stat(ipcPath, ipcScope)
			.then((stat) => {
				if (stat.availability === "unavailable") {
					notifyFailure(new Error(stat.code || "PROJECT_FILE_STAT_UNAVAILABLE"));
					return undefined;
				}
				if (!stat.exists) {
					const shownPath = displayPath ?? (typeof ipcPath === "string" ? ipcPath : ipcPath.relativePath);
					adapter.notify(adapter.t("app.fileLinkNotFound", { path: shownPath }), "error");
					return undefined;
				}
				return stat.isDirectory ? adapter.open(ipcPath, ipcScope) : adapter.showInFolder(ipcPath, ipcScope);
			})
			.catch(notifyFailure);
	};

	const revealTarget = (target: FileActionTarget) => {
		if (!canRevealFileTarget(target) || !target.ipcPath) return;
		if (target.kind === "local") {
			revealViaIpc(target.ipcPath, target.ipcScope, target.displayPath);
			return;
		}
		const externalPath = target.localPath;
		if (!externalPath) return;
		const ipcPath = target.ipcPath;
		// kind=reveal：只唤起系统文件管理器，不读内容、不执行，安全门不会为它弹确认框。
		void adapter.requestExternalPathOpen({
			kind: "reveal",
			path: externalPath,
			sessionId: adapter.context.sessionId,
			cwd: adapter.context.baseDir,
			projectRoot: adapter.context.projectRoot,
			proceed: () => revealViaIpc(ipcPath, undefined, target.displayPath),
		});
	};

	const openTargetWithEditor = (target: FileActionTarget, anchor?: { x: number; y: number }) => {
		const openEditor = adapter.openExternalEditor;
		if (!openEditor || !canOpenFileTargetWithEditor(target) || !target.localPath || !target.ipcPath) return;
		const localPath = target.localPath;
		const ipcPath = target.ipcPath;
		const shownPath = target.displayPath ?? (typeof ipcPath === "string" ? ipcPath : ipcPath.relativePath);
		const proceed = () => openEditor(localPath, anchor);
		// 打开外部编辑器前先经主进程 stat：触发 projectFileAccess realpath 越界校验，
		// 并拦截不存在的路径与目录（防止项目外目录绕过安全门后又被当成单文件交给编辑器）。
		const checkStatThenProceed = (scope: ProjectFileAccessScope | undefined, onValid: () => void) => {
			void adapter
				.stat(ipcPath, scope)
				.then((stat) => {
					if (stat.availability === "unavailable") {
						notifyFailure(new Error(stat.code || "PROJECT_FILE_STAT_UNAVAILABLE"));
						return;
					}
					if (!stat.exists) {
						adapter.notify(adapter.t("app.fileLinkNotFound", { path: shownPath }), "error");
						return;
					}
					if (stat.isDirectory) {
						notifyFailure(new Error("EISDIR"));
						return;
					}
					onValid();
				})
				.catch(notifyFailure);
		};
		if (target.kind === "local") {
			checkStatThenProceed(target.ipcScope, proceed);
			return;
		}
		// 项目外路径：校验通过后再交安全等级门确认，放行后打开外部编辑器。
		checkStatThenProceed(undefined, () => {
			void adapter.requestExternalPathOpen({
				kind: "default-app",
				path: localPath,
				sessionId: adapter.context.sessionId,
				cwd: adapter.context.baseDir,
				projectRoot: adapter.context.projectRoot,
				proceed,
			});
		});
	};

	const copyTargetPath = (target: FileActionTarget) => {
		const path = target.displayPath;
		if (!path) return;
		void adapter.copyText(path).then((ok) => {
			if (ok) adapter.notify(adapter.t("app.pathCopied"));
		});
	};

	return { revealTarget, openTargetWithEditor, copyTargetPath };
}
