import { app, dialog } from "electron";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, normalize, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { LocalProject, Project } from "../../shared/types";
import { projectLocatorFromLegacy } from "../../shared/locationAdapters";
import { CHAT_PROJECT_ID, isLocalProject, isRemoteProject, readSshProjectLocator } from "../../shared/projectLocation";
import { mountedDriveToWindowsPath, parseWslUncPath } from "../wsl/WslPaths";
import { getAppLogger } from "../logging/sharedLogger";
import { assertHostRebindRecordIds, canonicalHostLocatorJson, type HostRebindRecordPatch, type HostRebindRecordResult, type HostRebindRecordSnapshot, type HostRebindStorePort } from "../remote/HostRebindJournal";
import { errorMessage, PROJECT_STORE_BUSY, PROJECT_STORE_LOCK_UNWRITABLE, PROJECT_STORE_NEEDS_REPAIR, PROJECT_STORE_REVISION_CONFLICT, ProjectStoreNeedsRepairError, REBIND_UNKNOWN_OUTCOME, rebindTargetLocator, remoteProjectKey } from "./projectStoreHelpers";
import { isEphemeralProjectPath, projectPathKey, sanitizeProjectDisplayName } from "./projectPathPolicy";
import { loadProjectStore, writeProjectStoreSnapshot } from "./projectStorePersistence";
import { withStoreFileCas } from "../persistence/storeFileCas";
import { preserveUnchangedRecords } from "../persistence/preserveRecordIdentity";
import { claimWorktreeChild, detachWorktreeChildren } from "./worktreeMembership";
import type { RemoteReferenceWriteGuard } from "../remote/RemoteReferenceWriteGuard";

const CHAT_PROJECT_NAME = "Chat";

export { PROJECT_STORE_BUSY, PROJECT_STORE_LOCK_UNWRITABLE, PROJECT_STORE_NEEDS_REPAIR, PROJECT_STORE_REVISION_CONFLICT } from "./projectStoreHelpers";

/** 第 11 步：从 WSL 连接档案得到的项目身份（main 校验后传入，不来自渲染层自由文本）。 */
export type WslProjectIdentity = { hostId: string; distro: string; user: string };

export class ProjectStore implements HostRebindStorePort {
	/** DSH 外部会话兑底项目稳定 id（无 cwd/未匹配目录的会话归属；见 ensureExternalSessionsProject）。 */
	private static readonly EXTERNAL_PROJECT_ID = "builtin-external";
	/**
	 * 引用能力声明（设计 §4.4 / Q6）：Phase 3 第二段起 `projects.json` 可以持有 ssh locator
	 * （`projectStoreCodec.ts` 读取并校验 ssh 记录），所以这里必须声明为 true，否则注册表会把
	 * projects 整源跳过 —— 一旦某个远端项目存在而主机被 retire，就会硬删仍被引用的 profile。
	 * 注册表据此对本源做真实扫描（见 `RemoteHostReferenceSources.ts`）。
	 */
	readonly canHoldHostReferences = true;
	private readonly userDataDir = app.getPath("userData");
	private readonly filePath = join(this.userDataDir, "projects.json");
	/** 跨进程写锁；与 projects.json 同根（同源入口见 `storeFileCas` 与 `resolveRemoteHostPaths`）。 */
	private readonly lockPath = join(this.userDataDir, "projects.json.lock");
	private readonly chatPathFile = join(app.getPath("userData"), "chat-path.json");
	/** 用户从侧栏移除过的目录：启动自动导入不得再按会话 cwd 把它们加回。 */
	private readonly dismissedFilePath = join(app.getPath("userData"), "dismissed-project-paths.json");
	// 聊天工作区目录：默认在 userData 下，用户可在侧栏聊天项目设置中改为任意目录并持久化。
	private chatProjectPath = join(app.getPath("userData"), "chat-workspace");
	private projects: Project[] = [];
	private dismissedPaths: string[] = [];
	private revision = 0;
	private writeQueue: Promise<void> = Promise.resolve();
	private skipNextBackup = false;
	/** 由 `save()` 在写事务内标记：本次 mutation 需要落盘。事务外调用等于什么都不做。 */
	private writeRequested = false;
	private needsRepair = false;
	private repairError: ProjectStoreNeedsRepairError | null = null;

	/**
	 * `options.referenceGuard` 是引用写入门（INV-1，设计 §3.1 方案 A）：远端项目登记前，在写事务里
	 * 复查 hostId 仍能解析到 profile、且没有跨 store 事务在跑。生产装配必须注入（`main/index.ts`）；
	 * 不注入时不做该项复查 —— 只允许纯本地场景与测试这样用。
	 */
	constructor(
		private readonly chooseProjectTitle: () => string = () => "Choose project folder",
		options: { readonly referenceGuard?: RemoteReferenceWriteGuard } = {},
	) {
		this.referenceGuard = options.referenceGuard;
	}

	private readonly referenceGuard: RemoteReferenceWriteGuard | undefined;

	// 项目集变化监听（托盘菜单等主进程侧 UI 重建用）：所有 mutation 汇聚于 save()，
	// 此处统一派发，避免在 IPC/自动导入/worktree 等散点各挂一份。
	private changeListeners: Array<() => void> = [];

	onChanged(listener: () => void): () => void {
		this.changeListeners.push(listener);
		return () => {
			this.changeListeners = this.changeListeners.filter((entry) => entry !== listener);
		};
	}

	private emitChanged(): void {
		for (const listener of this.changeListeners) {
			try {
				listener();
			} catch {
				// 监听器（如托盘重建）失败不能阻断项目持久化本身
			}
		}
	}

	async load() {
		let persisted: Awaited<ReturnType<typeof loadProjectStore>>;
		try {
			persisted = await loadProjectStore(this.filePath);
		} catch (error) {
			this.needsRepair = true;
			this.repairError = new ProjectStoreNeedsRepairError(errorMessage(error));
			this.projects = [];
			void getAppLogger()?.error("project-store", "Project store recovery is required", {
				cause: this.repairError.message,
			});
			throw error;
		}
		this.needsRepair = false;
		this.repairError = null;
		this.projects = persisted.projects;
		this.revision = persisted.revision;
		this.skipNextBackup = persisted.skipNextBackup;
		// 先读取用户自定义的聊天目录（若存在），再据此修正内置聊天项目路径。
		await this.loadChatProjectPath();
		await this.loadDismissedPaths();
		await mkdir(this.chatProjectPath, { recursive: true });
		// 加载期归一化（聊天项目 / 排序 / 临时目录清理）必须写在**磁盘最新内容**之上：它们整份重写
		// 文件（含 hostId 引用），照着内存快照写就等于把另一个实例已提交的登记丢掉（INV-5a）。
		const ephemeralRemoved = await this.commitWrite(() => {
			const chatChanged = this.ensureChatProject();
			const orderChanged = this.ensureSortOrder();
			const removed = this.dropEphemeralProjects();
			if (chatChanged || orderChanged || removed.length > 0 || persisted.needsRewrite) void this.save();
			return removed;
		});
		if (ephemeralRemoved.length > 0) await this.saveDismissedPaths();
		return this.list();
	}

	list() {
		this.assertReadable();
		return [...this.projects].sort((a, b) => Number(this.isChatProject(b)) - Number(this.isChatProject(a)) || Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || this.projectSortOrder(a) - this.projectSortOrder(b) || b.lastOpenedAt - a.lastOpenedAt);
	}

	get(id: string) {
		this.assertReadable();
		return this.projects.find((project) => project.id === id);
	}

	getChatProjectPath() {
		return this.chatProjectPath;
	}

	/**
	 * 设置内置聊天项目的会话目录并持久化。
	 * 更新内存中的聊天项目路径、写入 chat-path.json，并确保目标目录存在。
	 * 返回更新后的聊天项目（便于主进程向渲染端广播 projects:changed）。
	 */
	async setChatProjectPath(path: string) {
		this.assertWritable();
		return this.commitWrite(async () => {
			const normalized = this.normalizeProjectPath(path);
			// 边界保护：聊天目录不允许指向已注册的普通项目目录（issue #149）。否则聊天项目与
			// 该项目同路径并存，重启后 ensureChatProject 曾把该项目整条吸收，且「添加项目」选
			// 同一目录只会返回 builtin-chat，项目区永远不再出现新项目。
			const occupied = this.projects.find((project) => !this.isChatProject(project) && isLocalProject(project) && this.sameProjectPath(project.path, normalized));
			if (occupied) {
				throw new Error("CHAT_PATH_OVERLAPS_PROJECT");
			}
			this.chatProjectPath = normalized;
			await writeFile(this.chatPathFile, JSON.stringify({ path: normalized }), "utf8");
			const chat = this.projects.find((project) => this.isChatProject(project) || project.id === CHAT_PROJECT_ID);
			if (chat && isLocalProject(chat)) chat.path = normalized;
			await mkdir(normalized, { recursive: true });
			await this.save();
			return chat ?? null;
		});
	}

	private rememberDismissedPath(path: string) {
		const key = projectPathKey(path);
		if (!key) return;
		if (this.dismissedPaths.some((item) => projectPathKey(item) === key)) return;
		this.dismissedPaths.push(path);
	}

	private forgetDismissedPath(path: string) {
		const key = projectPathKey(path);
		this.dismissedPaths = this.dismissedPaths.filter((item) => projectPathKey(item) !== key);
	}

	private async loadDismissedPaths() {
		try {
			const raw = await readFile(this.dismissedFilePath, "utf8");
			const parsed = JSON.parse(raw) as { paths?: unknown };
			this.dismissedPaths = Array.isArray(parsed.paths) ? parsed.paths.filter((item): item is string => typeof item === "string" && item.trim().length > 0) : [];
		} catch {
			this.dismissedPaths = [];
		}
	}

	private async saveDismissedPaths() {
		await mkdir(app.getPath("userData"), { recursive: true });
		await writeFile(this.dismissedFilePath, JSON.stringify({ paths: this.dismissedPaths }, null, 2), "utf8");
	}

	/** 读取用户自定义的聊天目录；不存在或解析失败时回退到默认 chat-workspace。 */
	private async loadChatProjectPath() {
		try {
			const raw = await readFile(this.chatPathFile, "utf8");
			const parsed = JSON.parse(raw) as { path?: string };
			if (parsed.path) this.chatProjectPath = this.normalizeProjectPath(parsed.path);
		} catch {
			// 无自定义路径时保持默认 userData/chat-workspace
		}
	}

	/**
	 * Windows 系统目录选择框 → 添加项目。
	 *
	 * WSL 目录**不**走这里：系统对话框只能按 Windows 身份访问 `\\wsl.localhost\<distro>\…`，而 9P 一律按
	 * 发行版默认用户鉴权，root 档案的 /root 递进去就是「无法访问网络资源」（issue 见
	 * `docs/wsl-project-in-distro-io-plan.md`）。WSL 侧由内置选择器列目录，再走 `add(path, ..., "wsl", identity)`。
	 */
	async chooseAndAdd() {
		this.assertWritable();
		const result = await dialog.showOpenDialog({
			title: this.chooseProjectTitle(),
			properties: ["openDirectory"],
		});

		if (result.canceled || result.filePaths.length === 0) return null;
		// 显式声明 windows 环境：去重会命中同一目录早先在 WSL 模式下加过的记录，
		// 不改写 environment 的话它仍被标成 wsl，随即被「按当前模式过滤可见项目」整条藏掉——
		// 表现为提示「项目已添加」但列表与工作区都看不到它（2026-11 WSL→Windows 切换现场）。
		return this.add(result.filePaths[0], undefined, "windows");
	}

	/** 添加项目，可指定所属环境（缺省 windows）；WSL 档案身份可选，供选择器链路复用。 */
	async add(path: string, worktreeParentId?: string, environment?: "windows" | "wsl", wslIdentity?: WslProjectIdentity) {
		return this.addWithLocation(path, worktreeParentId, environment, wslIdentity);
	}

	/**
	 * 第 11 步：带 WSL 档案身份写入项目。身份只来自已校验的档案（IPC 侧查询），
	 * 缺失时保持旧行为（运行时回退全局 distro/user）。
	 */
	async addWithLocation(path: string, worktreeParentId?: string, environment?: "windows" | "wsl", wslIdentity?: WslProjectIdentity) {
		this.assertWritable();
		return this.commitWrite(async () => {
			const normalizedPath = this.normalizeProjectPath(path);
			// 内置聊天项目不参与「同路径即已有项目」匹配（issue #149）：用户挑选的目录即使与
			// 聊天目录相同，也必须创建真正的项目记录——否则 add() 永远返回 builtin-chat，
			// 项目区不再出现新项目，侧栏只剩聊天区。
			const existing = this.projects.find((project) => !this.isChatProject(project) && isLocalProject(project) && this.sameProjectPath(project.path, normalizedPath));
			if (existing && isLocalProject(existing)) {
				existing.path = normalizedPath;
				existing.lastOpenedAt = Date.now();
				// 显式用某个档案重新添加同一目录：以本次选择为准，避免项目继续指向旧环境。
				if (wslIdentity !== undefined) {
					existing.environment = "wsl";
					existing.wslDistro = wslIdentity.distro;
					existing.wslUser = wslIdentity.user;
					existing.wslHostId = wslIdentity.hostId;
				} else if (environment !== undefined && existing.environment !== environment) {
					// 无档案身份（全局 WSL 模式下按路径入库）：环境仍以本次添加为准。
					// 典型场景是同一个 WSL 目录早先被记成 windows 项目（按路径添加时未带 environment），
					// 不改写的话它会被可见性过滤掉，表现为「加进去了却找不到」。
					existing.environment = environment;
				}
				// 外部已有 worktree 可能曾经作为顶级项目加入；开启工作区后需要补上父子关系。
				if (worktreeParentId && existing.id !== worktreeParentId) {
					existing.worktreeParentId = worktreeParentId;
					existing.pinned = false;
				}
				this.forgetDismissedPath(normalizedPath);
				await this.save();
				await this.saveDismissedPaths();
				return existing;
			}

			const project: LocalProject = {
				id: randomUUID(),
				name: basename(normalizedPath) || normalizedPath,
				path: normalizedPath,
				lastOpenedAt: Date.now(),
				createdAt: Date.now(),
				sortOrder: this.nextSortOrder(),
				// 兼容旧数据：environment 缺省视为 windows
				environment: environment || "windows",
				...(environment === "wsl" && wslIdentity !== undefined ? { wslDistro: wslIdentity.distro, wslUser: wslIdentity.user, wslHostId: wslIdentity.hostId } : {}),
				...(worktreeParentId ? { worktreeParentId } : {}),
			};

			this.projects.push(project);
			// 用户再次手动添加同一目录：从「已移除」名单拿掉，允许以后自动导入。
			this.forgetDismissedPath(normalizedPath);
			await this.save();
			await this.saveDismissedPaths();
			return project;
		});
	}

	/**
	 * 登记已由主进程在 pin 连接上解析并经用户确认的远端目录，不做远端 I/O。
	 * 不接受 renderer 的未验证路径；locator 与 codec 共用判据。
	 * 按 hostId + NUL + remotePath 去重；重复登记只刷新 lastOpenedAt，保留 id 和 createdAt。
	 */
	async addRemote(input: { hostId: string; canonicalRemotePath: string; name?: string }): Promise<Project> {
		this.assertWritable();
		return this.commitWrite(async () => {
			// 写入侧即用与 codec / 引用扫描同一个纯判据（shared `readSshProjectLocator`）：非法 locator
			// 绝不能先写盘、再等加载时被 codec 拒掉 —— 那会让整份 projects.json 进 needs-repair，
			// 连带同一文件里的合法本地项目一起不可用。
			const locator = readSshProjectLocator({ kind: "ssh", hostId: input?.hostId, remotePath: input?.canonicalRemotePath });
			if (!locator) {
				throw new Error("REMOTE_PROJECT_TARGET_INVALID");
			}
			// INV-1：引用落盘前复查主机仍可解析、且没有跨 store 事务在跑。检查跑在写事务内（已持锁）。
			// 未注入门时（纯本地场景/测试）不做该项复查 —— 生产装配必须注入，见构造器注释。
			if (this.referenceGuard) await this.referenceGuard.assertHostReferenceWritable(locator.hostId);
			const key = remoteProjectKey(locator.hostId, locator.remotePath);
			const existing = this.projects.find((project) => isRemoteProject(project) && remoteProjectKey(project.locator.hostId, project.locator.remotePath) === key);
			if (existing) {
				existing.lastOpenedAt = Date.now();
				await this.save();
				return existing;
			}
			const project: Project = {
				id: randomUUID(),
				name: input.name && input.name.trim() ? input.name.trim() : basename(locator.remotePath) || locator.remotePath,
				locator,
				lastOpenedAt: Date.now(),
				createdAt: Date.now(),
				sortOrder: this.nextSortOrder(),
			};
			this.projects.push(project);
			await this.save();
			return project;
		});
	}

	async remove(id: string) {
		this.assertWritable();
		return this.commitWrite(async () => {
			// 事务中途删记录会让收敛侧只能报 RECORD_MISSING（需人工）：有 rebind 事务在跑时退让拒绝。
			if (this.referenceGuard) await this.referenceGuard.assertRebindIdle();
			const removed = this.projects.find((project) => project.id === id);
			if (!removed) return;
			// 删父项目记录不连坐 worktree 子项目：只解绑父子关系，子项目作为独立顶级项目保留
			//（它们拥有独立目录、分支与会话，不能因为父记录被删就一起丢失 id 与历史）。
			this.detachWorktreeChildren(id);
			this.projects = this.projects.filter((project) => project.id !== id || this.isChatProject(project));
			if (!this.isChatProject(removed) && isLocalProject(removed) && removed.path) {
				this.rememberDismissedPath(removed.path);
			}
			await this.save();
			await this.saveDismissedPaths();
		});
	}

	/** 把指定父项目名下的 worktree 子项目降级为顶级项目（保留记录与 id）。 */
	detachWorktreeChildren(parentId: string) {
		return detachWorktreeChildren(this.projects, parentId);
	}

	/**
	 * 重命名项目显示名（仅改侧栏/标题等展示 label，不修改磁盘目录）。
	 * 拒绝两类项目：
	 * - 内置聊天项目：name 由 ensureChatProject 固定为 "Chat"，重命名会被下次加载覆盖；
	 * - worktree 子项目：其 name 承载 git 分支名（WorktreeTree 展示 / 删除 worktree 时按 name 定位分支），
	 *   改名会导致分支关联错乱。
	 * 返回更新后的项目；id 不存在返回 null。
	 */
	async rename(id: string, name: string): Promise<Project | null> {
		this.assertWritable();
		return this.commitWrite(async () => {
			const project = this.get(id);
			if (!project) return null;
			if (this.isChatProject(project) || (isLocalProject(project) && project.worktreeParentId) || isRemoteProject(project)) {
				throw new Error("PROJECT_RENAME_NOT_ALLOWED");
			}
			project.name = sanitizeProjectDisplayName(name);
			await this.save();
			return project;
		});
	}

	/** 用户已从侧栏移除的目录（供启动自动导入判断是否按 cwd 重建项目）。 */
	listDismissedPaths(): string[] {
		return [...this.dismissedPaths];
	}

	/**
	 * 丢掉 e2e/临时隔离目录项目（如 %TEMP%/pideck-mockpi-*）。
	 * 这些路径本就不该进入开发者本机侧栏；启动时清掉并记入已移除名单，
	 * 避免 DSH 自动导入按 cwd 再注册。返回被删项目 id。
	 */
	dropEphemeralProjects(): string[] {
		this.assertWritable();
		const removedIds: string[] = [];
		const kept: Project[] = [];
		for (const project of this.projects) {
			if (!this.isChatProject(project) && isLocalProject(project) && project.path && isEphemeralProjectPath(project.path)) {
				removedIds.push(project.id);
				this.rememberDismissedPath(project.path);
				continue;
			}
			kept.push(project);
		}
		if (removedIds.length === 0) return [];
		this.projects = kept;
		return removedIds;
	}

	async reorder(projectIds: string[]) {
		this.assertWritable();
		return this.commitWrite(async () => {
			const movableProjectIds = projectIds.filter((id) => id !== CHAT_PROJECT_ID);
			const orderById = new Map(movableProjectIds.map((id, index) => [id, index]));
			const tailStart = movableProjectIds.length;
			const currentOrder = this.list()
				.filter((project) => !this.isChatProject(project))
				.map((project) => project.id);

			this.projects.forEach((project) => {
				if (this.isChatProject(project)) {
					project.sortOrder = -1;
					return;
				}
				const explicitOrder = orderById.get(project.id);
				project.sortOrder = explicitOrder ?? tailStart + currentOrder.indexOf(project.id);
			});

			await this.save();
			return this.list();
		});
	}

	/**
	 * 置顶/取消置顶普通项目：聊天项目恒置顶（list 排序里已固定第一），对其置顶无意义，
	 * 与 rename 一样拋错让调用方在 UI 层隐藏入口。置顶只改排序权重，不动 sortOrder，
	 * 取消置顶后项目回到拖拽顺序里的原位置。
	 */
	async setPinned(id: string, pinned: boolean) {
		// 写事务包一层：dev 侧 save() 是「标记本次需要落盘」，真正写盘由 commitWrite 在锁内完成；
		// 裸调 save() 只会置位标记而永远不落盘（幂等点击与重启后被回滚）。
		return this.commitWrite(async () => {
			const project = this.projects.find((candidate) => candidate.id === id);
			if (!project) throw new Error(`Project not found: ${id}`);
			if (this.isChatProject(project)) throw new Error("PROJECT_PIN_NOT_ALLOWED");
			if (Boolean(project.pinned) === pinned) return this.list();
			project.pinned = pinned;
			await this.save();
			return this.list();
		});
	}

	/**
	 * 设置项目的技能沉淀自动发现覆盖：true/false 强制开/关，null 恢复跟随全局默认。
	 * 与置顶同样走写事务；项目不存在时报错，聊天项目与其他项目一视同仁。
	 */
	async setSkillSedimentAuto(id: string, value: boolean | null) {
		return this.commitWrite(async () => {
			const project = this.projects.find((candidate) => candidate.id === id);
			if (!project) throw new Error(`Project not found: ${id}`);
			if (value === null) {
				if (project.skillSedimentAuto === undefined) return this.list();
				delete project.skillSedimentAuto;
			} else {
				if (project.skillSedimentAuto === value) return this.list();
				project.skillSedimentAuto = value;
			}
			await this.save();
			return this.list();
		});
	}

	private ensureChatProject() {
		// 只按身份定位聊天项目（kind/id），不按路径匹配（issue #149）：聊天目录被设为某项目
		// 目录后，路径相同的普通项目会被误判为聊天项目，整条覆盖（id/name/kind 被改写）并
		// 从列表中删除——用户的项目区从此只剩聊天区，重启后仍被持久化。
		const existing = this.projects.find((project) => this.isChatProject(project) || project.id === CHAT_PROJECT_ID);
		const nextChatProject: LocalProject = {
			id: CHAT_PROJECT_ID,
			name: CHAT_PROJECT_NAME,
			path: this.chatProjectPath,
			lastOpenedAt: existing?.lastOpenedAt ?? Date.now(),
			pinned: true,
			sortOrder: -1,
			kind: "chat",
		};

		if (!existing) {
			this.projects.unshift(nextChatProject);
			return true;
		}

		const previousLength = this.projects.length;
		const changed = !isLocalProject(existing) || existing.id !== nextChatProject.id || existing.name !== nextChatProject.name || existing.path !== nextChatProject.path || existing.kind !== nextChatProject.kind || existing.pinned !== nextChatProject.pinned || existing.sortOrder !== nextChatProject.sortOrder;
		Object.assign(existing, nextChatProject);
		// 仅去重多余的聊天项目记录（kind/id 命中），普通项目即使路径与聊天目录相同也保留。
		this.projects = this.projects.filter((project, index) => index === this.projects.indexOf(existing) || (!this.isChatProject(project) && project.id !== CHAT_PROJECT_ID));
		return changed || this.projects.length !== previousLength;
	}

	private ensureSortOrder() {
		const needsOrder = this.projects.some((project) => typeof project.sortOrder !== "number" || Number.isNaN(project.sortOrder));
		if (!needsOrder) return false;

		// 首次升级旧数据时保留原来的“置顶优先 + 最近打开”顺序，之后由用户拖拽顺序接管。
		[...this.projects]
			.filter((project) => !this.isChatProject(project))
			.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.lastOpenedAt - a.lastOpenedAt)
			.forEach((project, index) => {
				project.sortOrder = index;
			});
		const chatProject = this.projects.find((project) => this.isChatProject(project));
		if (chatProject) chatProject.sortOrder = -1;
		return true;
	}

	private nextSortOrder() {
		if (this.projects.length === 0) return 0;
		return Math.max(...this.projects.map((project) => this.projectSortOrder(project))) + 1;
	}

	private projectSortOrder(project: Project) {
		return typeof project.sortOrder === "number" && !Number.isNaN(project.sortOrder) ? project.sortOrder : Number.MAX_SAFE_INTEGER;
	}

	/** 仅返回顶级项目（非 worktree 子项目），用于侧栏主列表 */
	listRoot() {
		return this.list().filter((p) => !p.worktreeParentId);
	}

	/** 获取指定父项目的所有 worktree 子项目 */
	listWorktreeChildren(parentId: string) {
		return this.list().filter((p) => p.worktreeParentId === parentId);
	}

	/** 按本机路径查找项目（只看 local 记录）；Windows 上忽略大小写和分隔符差异。 */
	findByPath(path: string) {
		this.assertReadable();
		const normalizedPath = this.normalizeProjectPath(path);
		return this.projects.find((project) => isLocalProject(project) && this.sameProjectPath(project.path, normalizedPath)) ?? null;
	}

	/**
	 * DSH 外部会话兑底项目（稳定 id，幂等）：给「没有 cwd / cwd 未注册项目」的
	 * 外部会话一个确定归属，而不是随机挂到第一个非 chat 项目（用户不可预期）。
	 * 目录落在 userData/external-sessions（随应用数据存在，不会被标记 missing）。
	 */
	async ensureExternalSessionsProject(name: string): Promise<Project> {
		this.assertWritable();
		return this.commitWrite(async () => {
			const existing = this.projects.find((project) => project.id === ProjectStore.EXTERNAL_PROJECT_ID);
			if (existing) {
				// 语言切换等场景下名称可能变化：就地更新，保持 id 稳定（catalog 引用不失效）。
				const changed = existing.name !== name || existing.pinned !== true;
				existing.name = name;
				existing.pinned = true;
				if (changed) await this.save();
				return existing;
			}
			const project: LocalProject = {
				id: ProjectStore.EXTERNAL_PROJECT_ID,
				name,
				path: join(app.getPath("userData"), "external-sessions"),
				lastOpenedAt: Date.now(),
				createdAt: Date.now(),
				pinned: true,
				sortOrder: this.nextSortOrder(),
			};
			await mkdir(project.path, { recursive: true });
			this.projects.push(project);
			await this.save();
			return project;
		});
	}

	async toggleWorktreeEnabled(id: string) {
		this.assertWritable();
		return this.commitWrite(async () => {
			const project = this.get(id);
			if (!project) return null;
			project.worktreeEnabled = !project.worktreeEnabled;
			// 关闭工作区只改变「如何展示」：把子项目从树下放回顶级列表，**不删除记录**。
			// 项目 id 是会话归属与运行中 Agent 的身份锚点；删记录换新 id 会让活会话从活动页消失，
			// 也会让用户手动加过的项目凭空丢失。物理 worktree 目录本来就不归这里管。
			if (!project.worktreeEnabled) {
				this.detachWorktreeChildren(id);
			}
			await this.save();
			return project;
		});
	}

	/**
	 * 把某个目录登记为父项目的 worktree 子项目（仅由工作区显式同步调用）：
	 * - 同路径已有项目（用户先手动加过）：就地复用并保留原 id，只补父子关系，绝不新建第二个项目；
	 * - 已经是该父项目的子项目：原样返回且不写盘（列表刷新这类高频调用不得制造写入）。
	 */
	async ensureWorktreeChild(path: string, parentId: string, environment?: "windows" | "wsl"): Promise<LocalProject> {
		this.assertWritable();
		return this.commitWrite(async () => {
			const normalizedPath = this.normalizeProjectPath(path);
			const existing = this.projects.find((project) => !this.isChatProject(project) && isLocalProject(project) && this.sameProjectPath(project.path, normalizedPath));
			const { project, created, changed } = claimWorktreeChild(existing, parentId, { environment, normalizedPath }, () => {
				const now = Date.now();
				return {
					id: randomUUID(),
					name: basename(normalizedPath) || normalizedPath,
					path: normalizedPath,
					lastOpenedAt: now,
					createdAt: now,
					sortOrder: this.nextSortOrder(),
					environment: environment || "windows",
					worktreeParentId: parentId,
				};
			});
			if (created) this.projects.push(project);
			if (changed) await this.save();
			return project;
		});
	}

	/**
	 * Host-rebind read port（设计 §4.4）：逐条返回记录的当前 locator（规范 JSON）；记录不存在时按契约
	 * 返回缺省 locator（收敛侧据此判 `REMOTE_HOST_REBIND_RECORD_MISSING`，INV-6：不复活）。
	 *
	 * Phase 3 第二段起本 store **能**持有 ssh locator，所以这里如实返回记录真实持有的 locator：
	 * 远端项目回 ssh locator，本地项目回由 `path/environment` 派生的 local locator（与落盘形态
	 * 同源，`encodeProjectStoreSnapshot` 用同一个派生规则）。
	 */
	async readHostRecordLocators(recordIds: readonly string[]): Promise<readonly HostRebindRecordSnapshot[]> {
		this.assertHostRebindUsable();
		assertHostRebindRecordIds(recordIds);
		// 权威是**磁盘**（INV-5a / §1.7 第 8 条）：内存快照可能落后于另一个实例（或本进程那次“写抛异常但已落地”）
		// 已提交的写入，拿它声明 before/after 会让写端口“看不见”别人改过的记录并把它整份覆盖（CE-4）。
		// 读与写走同一个进程内队列，并把内存对齐到刚读到的内容：读不能与在飞的写事务交错，
		// 也不能让旧快照继续当权威。
		const operation = this.writeQueue
			.catch(() => undefined)
			.then(async () => {
				let fresh: Project[];
				try {
					fresh = (await this.readFreshSnapshot()).state;
				} catch {
					throw new Error(PROJECT_STORE_NEEDS_REPAIR);
				}
				// 同步走一趟刚读到的快照：整批读是同一个一致性视图（本回调内没有 await）。
				return recordIds.map((recordId) => {
					const project = fresh.find((candidate) => candidate.id === recordId);
					if (!project) return { recordId };
					const locator = isRemoteProject(project) ? project.locator : projectLocatorFromLegacy({ path: project.path, environment: project.environment, wslDistro: project.wslDistro });
					return { recordId, locator: canonicalHostLocatorJson(locator) };
				});
			});
		this.writeQueue = operation.then(
			() => undefined,
			() => undefined,
		);
		return operation;
	}

	/**
	 * Host-rebind write port（设计 §4.4）：把 ssh 记录的 `hostId` 换成另一个（`remotePath` 原样保留）。
	 *
	 * 与 `SessionCatalog` 同构：逐记录 CAS —— 记录不存在、当前 locator 已是 after、或既不是 before
	 * 也不是 after（别人改过）都判 `changed`，整批全有或全无（INV-9）。只允许“只换 hostId 的
	 * ssh→ssh”补丁，local 记录或 remotePath 变化一律拒绝：这不是通用 locator 改写入口。
	 */
	async applyHostRebind(_txId: string, patches: readonly HostRebindRecordPatch[]): Promise<readonly HostRebindRecordResult[]> {
		this.assertHostRebindUsable();
		if (!Array.isArray(patches)) throw new Error(REBIND_UNKNOWN_OUTCOME);
		if (patches.length === 0) return [];
		return this.commitWrite(async () => {
			const outcomes: HostRebindRecordResult["outcome"][] = [];
			const pending: { project: Project; hostId: string }[] = [];
			for (const [index, patch] of patches.entries()) {
				const project = this.projects.find((candidate) => candidate.id === patch.recordId);
				if (!project || !isRemoteProject(project)) {
					outcomes.push("changed");
					continue;
				}
				const current = canonicalHostLocatorJson(project.locator);
				if (current === patch.afterLocator) {
					outcomes.push("already-applied");
					continue;
				}
				if (current !== patch.beforeLocator) {
					outcomes.push("changed");
					continue;
				}
				const target = rebindTargetLocator(patch.beforeLocator, patch.afterLocator);
				if (!target) {
					outcomes.push("changed");
					continue;
				}
				outcomes.push("applied");
				pending.push({ project, hostId: target.hostId });
			}
			if (outcomes.some((outcome) => outcome !== "applied" && outcome !== "already-applied")) {
				return patches.map((patch, index) => ({ recordId: patch.recordId, outcome: outcomes[index] === "applied" ? "changed" : outcomes[index] }));
			}
			for (const item of pending) {
				if (isRemoteProject(item.project)) item.project.locator = { ...item.project.locator, hostId: item.hostId };
			}
			await this.save();
			return patches.map((patch, index) => ({ recordId: patch.recordId, outcome: outcomes[index] === "applied" ? "applied" : "already-applied" }));
		});
	}

	/** 端口边界只允许稳定码：needs-repair 时读写都必须 fail closed，不能答成"没有记录"或"没有补丁"。 */
	private assertHostRebindUsable(): void {
		if (this.needsRepair) throw new Error(PROJECT_STORE_NEEDS_REPAIR);
	}

	private assertReadable() {
		if (this.needsRepair) throw this.repairError ?? new ProjectStoreNeedsRepairError(PROJECT_STORE_NEEDS_REPAIR);
	}

	private assertWritable() {
		this.assertReadable();
	}

	private isChatProject(project: Project) {
		return project.kind === "chat" || project.id === CHAT_PROJECT_ID;
	}

	private normalizeProjectPath(path: string) {
		// WSL Linux 路径（/mnt/d/xxx、/home/user/...）不能走 Windows path.resolve/normalize，
		// 否则 /mnt/d/xxx 会被解析为 D:\\mnt\\d\\xxx。仅去除尾部斜杠。
		if (process.platform === "win32" && path.startsWith("/")) {
			return path.replace(/\/+$/, "");
		}
		return normalize(resolve(path));
	}

	/** drvfs（/mnt/<盘符>）的三种写法归一到盘符路径（小写比较前先去掉尾部分隔符）；非 drvfs 返回 null。 */
	private mountedDriveForm(path: string) {
		const linuxPath = parseWslUncPath(path)?.linuxPath ?? path;
		const drivePath = mountedDriveToWindowsPath(linuxPath) ?? (/^[A-Za-z]:(?:[\\/]|$)/.test(path) ? path.replace(/\//g, "\\") : null);
		return drivePath === null ? null : drivePath.replace(/\\+$/, "");
	}

	private sameProjectPath(a: string, b: string) {
		// drvfs 同一目录可以是 /mnt/d/x、D:\x、\\wsl.localhost\<distro>\mnt\d\x；先统一到盘符路径
		// 再比，否则修好路径后重新添加同一目录会多出一条重复项目（盘符不区分大小写）。
		const leftDrive = this.mountedDriveForm(a);
		const rightDrive = this.mountedDriveForm(b);
		if (leftDrive !== null && rightDrive !== null) return leftDrive.toLowerCase() === rightDrive.toLowerCase();
		const leftWsl = parseWslUncPath(a);
		const rightWsl = parseWslUncPath(b);
		if (leftWsl && rightWsl) {
			return leftWsl.distro.toLowerCase() === rightWsl.distro.toLowerCase() && leftWsl.linuxPath === rightWsl.linuxPath;
		}
		const left = this.normalizeProjectPath(a);
		const right = this.normalizeProjectPath(b);
		// WSL 路径保留原始大小写（Linux 文件系统区分大小写）
		if (process.platform === "win32" && a.startsWith("/") && b.startsWith("/")) {
			return left === right;
		}
		return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
	}

	/**
	 * 事务内的“需要落盘”标记：真正的写入由外层 `commitWrite` 在取得锁、重读磁盘之后执行。
	 * 方法名与返回值保持不变，让各 mutator 里既有的 `await this.save()` 保持字面语义。
	 */
	private async save(): Promise<void> {
		this.writeRequested = true;
	}

	/**
	 * 一次写事务（INV-5a）：取得跨进程锁 → 重读磁盘最新快照（顺带把内存对齐到它）→ 在最新状态上执行
	 * `body`（body 照旧直接改 `this.projects`，需要落盘时调 `this.save()`）→ 有改动才写 revision+1。
	 *
	 * 为什么不是“比一下 revision 不合就拒绝”：`addRemote` / `add` / `remove` 这类操作本身是**可重放的
	 * 意图**（“把这个远端目录登记为项目”），在最新内容上重放既保住并发写者的记录，又不需要调用方重试。
	 * 需要严格令牌的写法（`expectedRevision`）由 `storeFileCas` 提供，两者共用同一把锁与同一套码。
	 *
	 * 事务内的 `body` 持有锁：不得等待用户输入或长时间 I/O（选目录弹框在事务外）。
	 */
	private commitWrite<T>(body: () => T | Promise<T>): Promise<T> {
		const operation = this.writeQueue
			.catch(() => undefined)
			.then(async () => {
				this.assertWritable();
				return withStoreFileCas<Project[], T>({
					rootDir: this.userDataDir,
					lockPath: this.lockPath,
					unwritableCode: PROJECT_STORE_LOCK_UNWRITABLE,
					busyCode: PROJECT_STORE_BUSY,
					conflictCode: PROJECT_STORE_REVISION_CONFLICT,
					readFresh: () => this.readFreshSnapshot(),
					mutate: async () => {
						this.writeRequested = false;
						const value = await body();
						return { state: this.projects, changed: this.writeRequested, value };
					},
					write: (state, revision) => this.writeSnapshot(state, revision),
				});
			});
		this.writeQueue = operation.then(
			() => undefined,
			() => undefined,
		);
		return operation;
	}

	/** 锁内重读磁盘并把内存对齐到它（另一个实例可能刚提交过）。读不出来就 fail closed，不猜。 */
	private async readFreshSnapshot(): Promise<{ state: Project[]; revision: number }> {
		const persisted = await loadProjectStore(this.filePath);
		// 内容未变的记录保留原对象：写事务重读磁盘会重建对象图，而调用方（与旧行为）依赖“同一记录还是
		// 同一个对象/同一组键”。见 preserveUnchangedRecords 的说明。
		this.projects = preserveUnchangedRecords(this.projects, persisted.projects);
		this.revision = persisted.revision;
		this.skipNextBackup = persisted.skipNextBackup;
		return { state: this.projects, revision: persisted.revision };
	}

	private async writeSnapshot(state: Project[], revision: number): Promise<void> {
		await writeProjectStoreSnapshot(this.filePath, state, revision, { skipBackup: this.skipNextBackup });
		this.revision = revision;
		this.skipNextBackup = false;
		// 项目集真正落盘后统一派发（dev 侧 onChanged 语义）：读事务/未变更事务不发。
		this.emitChanged();
	}
}
