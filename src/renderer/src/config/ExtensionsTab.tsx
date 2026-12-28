import { Button } from "../components/ui-shadcn/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../components/ui-shadcn/dialog";
import { Input } from "../components/ui-shadcn/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/ui-shadcn/table";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Loader2, Search, ShoppingBag, ToggleLeft, ToggleRight } from "lucide-react";
import type { PiCliUpdateResult, PiExtensionListResult, PiExtensionSummary, ProjectResourceOverrides } from "../../../shared/types";
import { isPackageSource } from "../../../shared/piPackageSource";
import { t } from "../i18n";
import { showNotice } from "../utils/notice";
import { writeClipboard } from "../utils/clipboard";
import { extensionShortName, filterExtensionsByQuery } from "../utils/extensionFilter";
import { ExtensionStoreTab } from "./ExtensionStoreTab";
import { ContentTabs } from "./ContentTabs";
import { SectionHeading } from "../components/ui-shadcn/section-heading";
import { isProjectDiscoverySource, projectInstalledExtensionSources, type ResourceScope } from "./resourceScopeModel";
import { buildProjectOverrideKeyIndex, matchesProjectOverride, type ProjectOverrideKeyIndex } from "./projectOverrideKeys";
import { useResourceTogglePending } from "../hooks/useResourceTogglePending";
import { DiscoveredExtensionRow, ExtensionTableRow, type DiscoveredExtensionItem } from "./extensionsTableRows";
import { RecommendedPackagesPanel } from "./extensionsRecommendedPackages";
import { BuiltInExtensionsUpdatePanel } from "./BuiltInExtensionsUpdatePanel";
import { PiBuiltinExtensionsPanel } from "./PiBuiltinExtensionsPanel";

import { useConfigEditor } from "./useConfigEditorApi";

/** 把 IPC/主进程异常转成可读文本，避免内置扩展操作退回原生 alert。 */
function formatExtensionError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** 开关乐观覆盖的行身份：scope + source（同名扩展可在 user/project 两级各自独立开关）。 */
function extensionToggleKey(extension: Pick<PiExtensionSummary, "scope" | "source">): string {
	return `${extension.scope}:${extension.source}`;
}

/**
 * 行上显示的启用状态：项目视图里继承来的全局资源再叠加项目级覆盖。
 * 包安装行看项目 packages delta 的整包停用来源；顶层本地文件扩展看 inherited 路径规则。
 */
function resolveExtensionEnabled(extension: PiExtensionSummary, inherited: boolean, disabledGlobalSources: ProjectOverrideKeyIndex, disabledGlobalPackages: ProjectOverrideKeyIndex): boolean {
	if (extension.enabled === false) return false;
	if (!inherited) return true;
	if (isPackageSource(extension.source)) return !matchesProjectOverride(disabledGlobalPackages, extension.source);
	return !matchesProjectOverride(disabledGlobalSources, extension.path ?? extension.source);
}

export function ExtensionsTab(props: {
	scope: ResourceScope;
	/** Project id used by the extension store; global scope passes undefined. */
	projectId?: string;
	scopeSelector?: ReactNode;
	projectOverrides: ProjectResourceOverrides;
	/** 运行时发现（package/settings 声明）的扩展只读描述。 */
	discoveryExtensions: Array<{
		source: string;
		path: string;
		sourceId: string;
		sourceLabel: string;
		physicalScope: "user" | "project";
		enabled: boolean;
		managed: boolean;
		/** 包版本（发现链路从包 package.json 带出）；settings-* 行缺省。 */
		version?: string;
	}>;
	data: PiExtensionListResult;
	loading: boolean;
	uninstallingSource: string | null;
	onRefresh: () => void | Promise<void>;
	/** 开关后的刷新：走轻量路径（不清主进程缓存，仅重算 enabled），避免开关行长时间 pending。缺省回退 onRefresh。 */
	onRefreshAfterToggle?: () => void | Promise<void>;
	onToggle?: (extension: PiExtensionSummary, enabled: boolean) => void | Promise<void>;
	onUninstall: (extension: PiExtensionSummary) => void;
	/** 项目包发现行（package-project）的卸载请求：由 ConfigModal 弹确认后走 `pi remove -l`。 */
	onUninstallProjectPackage?: (item: DiscoveredExtensionItem) => void;
	/** 发现行（含 settings-*）打开安装位置：授权由 ConfigModal 按 physicalScope 决定项目边界。 */
	onShowDiscoveredInFolder?: (item: DiscoveredExtensionItem) => void;
	onShowInFolder: (extension: PiExtensionSummary) => void;
}) {
	const { api, remote } = useConfigEditor();
	// 一级 tab：已安装 / 扩展商店（与 SkillsTab 的「本地/商店」结构对齐）
	const [extTab, setExtTab] = useState<"local" | "store">("local");
	// 已安装列表搜索词：只服务本页渲染的局部 state（不过 IPC、不建全局 atom）
	const [extensionQuery, setExtensionQuery] = useState("");
	const [removingBuiltIn, setRemovingBuiltIn] = useState<string | null>(null);
	// 开关的乐观覆盖：点击立刻翻转显示，写盘 + 刷新结束后清掉（时间线不再等全量刷新）。
	const { begin, end, settle, shown, isPending } = useResourceTogglePending();
	// 首次加载或列表刷新时展示扩展冲突通知：多条冲突合并成一条，避免刷新一次刷一排 toast。
	useEffect(() => {
		const conflicts = props.data.conflicts;
		if (!conflicts || conflicts.length === 0) return;
		const first = conflicts[0];
		const params = {
			builtIn: extensionShortName(first.builtIn),
			thirdParty: extensionShortName(first.thirdParty),
		};
		showNotice(conflicts.length === 1 ? t("config.extensionConflict", params) : t("config.extensionConflictMany", { ...params, count: conflicts.length }), 8000, "warning");
	}, [props.data.conflicts]);

	const handleRemoveBuiltIn = async (extension: PiExtensionSummary) => {
		if (removingBuiltIn) return;
		setRemovingBuiltIn(extension.source);
		try {
			await api.extensions.removeBuiltIn(extension.source);
			props.onRefresh();
		} catch (e) {
			showNotice(t("config.extensionOperationFailed", { error: formatExtensionError(e) }), 4500, "error");
		} finally {
			setRemovingBuiltIn(null);
		}
	};

	/** 禁用/启用扩展：项目视图的全局继承行走项目覆盖，其余写 PiDeck settings 禁用列表。 */
	const handleToggle = async (extension: PiExtensionSummary, nextEnabled?: boolean) => {
		const key = extensionToggleKey(extension);
		const enabled = nextEnabled ?? extension.enabled === false;
		// 点击即翻转（乐观覆盖），写盘与刷新结束后由 finally 清掉；进行中的行不再接受第二次点击。
		if (!begin(key, enabled)) return;
		try {
			if (props.onToggle) {
				await props.onToggle(extension, enabled);
			} else {
				// 回退路径也要带 path + projectId：本地文件扩展的原生规则要精确路径，项目作用域要 projectId，
				// 缺一个就会写出 pi 匹配不上的规则（或直接报「Project scope requires a project id.」）。
				await api.extensions.toggle(extension.source, enabled, extension.scope, extension.path, props.projectId);
			}
			// 必须等刷新落地再往下走：清除覆盖只发生在真值已经跟上之后，否则开关会先弹回旧值。
			// 用轻量刷新（forceRefresh=false）：开关不改结构，重扫描（pi list + npm view）只是白等。
			await (props.onRefreshAfterToggle ?? props.onRefresh)();
			showNotice(t(enabled ? "config.extensionEnabledToast" : "config.extensionDisabledToast", { name: extensionShortName(extension.source) }), 3500);
		} catch (e) {
			showNotice(t("config.extensionOperationFailed", { error: formatExtensionError(e) }), 4500, "error");
		} finally {
			end(key);
		}
	};
	const [updating, setUpdating] = useState<string | null>(null);
	const [updateResult, setUpdateResult] = useState<PiCliUpdateResult | null>(null);
	const [showUpdateDialog, setShowUpdateDialog] = useState(false);
	// 单扩展更新进行中的 source（与批量更新互斥，同一时间只跑一个 pi update）
	const [updatingOne, setUpdatingOne] = useState<string | null>(null);

	const handleUpdateExtensions = async () => {
		setUpdating("all");
		setUpdateResult(null);
		setShowUpdateDialog(true);
		try {
			const result = await api.extensions.update();
			setUpdateResult(result);
		} catch (e) {
			showNotice(t("config.extensionOperationFailed", { error: formatExtensionError(e) }), 4500, "error");
		} finally {
			setUpdating(null);
		}
	};

	/** 更新单个扩展（`pi update <source>`），完成后强制刷新列表拿新版本。参数只收 source：已装行与发现行（项目包）共用同一回路。 */
	const handleUpdateOne = async (extension: { source: string }) => {
		if (updatingOne) return;
		setUpdatingOne(extension.source);
		try {
			await api.extensions.updateOne(extension.source);
			props.onRefresh();
			showNotice(t("config.extensionUpdatedToast", { name: extensionShortName(extension.source) }), 3000);
		} catch (e) {
			showNotice(t("config.extensionOperationFailed", { error: formatExtensionError(e) }), 4500, "error");
		} finally {
			setUpdatingOne(null);
		}
	};

	/** 复制单扩展更新指令到剪贴板，用户可在终端手动执行。 */
	const handleCopyUpdateCommand = (extension: PiExtensionSummary) => {
		const command = `pi update ${extension.source}`;
		void writeClipboard(command);
		showNotice(t("config.extensionUpdateCommandCopied", { command }), 2500);
	};

	const projectExtensions = useMemo(() => props.data.extensions.filter((extension) => extension.scope === "project"), [props.data.extensions]);
	const globalExtensions = useMemo(() => props.data.extensions.filter((extension) => extension.scope !== "project"), [props.data.extensions]);
	// 作用域内全部已安装行（未过搜索）：刷新期的加载占位仍以它判空，避免搜索无匹配时被加载态顶掉
	const visibleExtensions = useMemo(() => (props.scope === "project" ? [...projectExtensions, ...globalExtensions] : globalExtensions), [props.scope, projectExtensions, globalExtensions]);
	const disabledGlobalSources = buildProjectOverrideKeyIndex(props.projectOverrides.disabledGlobalExtensions);
	const disabledGlobalPackages = buildProjectOverrideKeyIndex(props.projectOverrides.disabledGlobalPackages);
	// 商店卡片的已安装判据：项目里安装的包只在 discovery（package-project）里，不进 data.extensions，
	// 不并入就会让装完的卡片仍显示「安装」并再次触发 pi install -l（见 projectInstalledExtensionSources）。
	const storeInstalledSources = useMemo(() => (props.scope === "project" ? projectInstalledExtensionSources(props.data.extensions, props.discoveryExtensions) : new Set(props.data.extensions.map((extension) => extension.source))), [props.scope, props.data.extensions, props.discoveryExtensions]);
	// 已安装列表搜索：纯渲染层过滤（filterExtensionsByQuery），不走 IPC、不防抖。
	// 空查询时该函数原样返回入参，因此「没有安装任何扩展」与「搜索无匹配」是两种可区分的空态；
	// discovery 行走同一规则，杜绝分组表头残留与计数/行数不符。
	const filteredProjectExtensions = useMemo(() => filterExtensionsByQuery(projectExtensions, extensionQuery), [projectExtensions, extensionQuery]);
	const filteredGlobalExtensions = useMemo(() => filterExtensionsByQuery(globalExtensions, extensionQuery), [globalExtensions, extensionQuery]);
	const filteredExtensions = useMemo(() => (props.scope === "project" ? [...filteredProjectExtensions, ...filteredGlobalExtensions] : filteredGlobalExtensions), [props.scope, filteredProjectExtensions, filteredGlobalExtensions]);
	const filteredDiscoveryExtensions = useMemo(() => {
		// discovery 行去重：与已安装列表同 source 的条目只保留普通行（带操作），列表只显示一次
		const installedSources = new Set(props.data.extensions.map((extension) => extension.source));
		return filterExtensionsByQuery(
			props.discoveryExtensions.filter((item) => !installedSources.has(item.source)),
			extensionQuery,
		);
	}, [props.data.extensions, props.discoveryExtensions, extensionQuery]);
	// 数据回落后结算乐观覆盖：真值等于目标值才清除（写盘与刷新是两条链路，不能一写完就清）。
	useEffect(() => {
		const derived: Record<string, boolean | undefined> = {};
		for (const extension of props.data.extensions) {
			derived[extensionToggleKey(extension)] = resolveExtensionEnabled(extension, props.scope === "project" && extension.scope !== "project", disabledGlobalSources, disabledGlobalPackages);
		}
		settle(derived);
	}, [props.data, props.scope, props.projectOverrides, settle, disabledGlobalSources, disabledGlobalPackages]);
	/** 项目包发现行的乐观键：source 即包源（npm:<name>），与已安装行的 extensionToggleKey 命名空间隔离。 */
	const discoveredPackageToggleKey = (item: DiscoveredExtensionItem) => `project-package:${item.source}`;
	/**
	 * package-project 发现行的整包开关：与全局包行同一原生回路（setExtensionEnabled 按 isPackageSource
	 * 分流到项目层 packages delta），path 对包源无意义传 undefined；projectId 缺失时后端会拒绝项目层写入。
	 */
	const handleDiscoveredPackageToggle = async (item: DiscoveredExtensionItem, enabled: boolean) => {
		const key = discoveredPackageToggleKey(item);
		if (!begin(key, enabled)) return;
		try {
			await api.extensions.toggle(item.source, enabled, "project", undefined, props.projectId);
			// 等刷新落地再清覆盖：轻量刷新会同时重拉 discovery（发现行 enabled 的真值来源），否则开关会弹回旧值。
			await (props.onRefreshAfterToggle ?? props.onRefresh)();
			showNotice(t(enabled ? "config.extensionEnabledToast" : "config.extensionDisabledToast", { name: extensionShortName(item.source) }), 3500);
		} catch (e) {
			showNotice(t("config.extensionOperationFailed", { error: formatExtensionError(e) }), 4500, "error");
		} finally {
			end(key);
		}
	};
	/** 发现行渲染：项目组（package-project/settings-project）与全局继承组分开；操作能力由行组件按 sourceId 自判。 */
	const renderDiscoveredRows = (projectGroup: boolean) =>
		props.scope === "project" &&
		filteredDiscoveryExtensions
			.filter((item) => isProjectDiscoverySource(item.sourceId) === projectGroup)
			.map((item) => {
				const key = discoveredPackageToggleKey(item);
				return (
					<DiscoveredExtensionRow
						key={`discovered:${item.path}`}
						item={item}
						effectiveEnabled={shown(key, item.enabled)}
						toggling={isPending(key)}
						uninstalling={props.uninstallingSource === item.source}
						updating={updatingOne === item.source}
						onToggle={handleDiscoveredPackageToggle}
						onUninstall={props.onUninstallProjectPackage}
						onUpdate={handleUpdateOne}
						onShowInFolder={props.onShowDiscoveredInFolder}
					/>
				);
			});
	const renderExtensionRows = (extensions: PiExtensionSummary[], inherited: boolean) =>
		extensions.map((extension) => {
			return (
				<ExtensionTableRow
					key={`${extension.scope}:${extension.id}`}
					extension={extension}
					effectiveEnabled={shown(extensionToggleKey(extension), resolveExtensionEnabled(extension, inherited, disabledGlobalSources, disabledGlobalPackages))}
					inherited={inherited}
					uninstalling={props.uninstallingSource === extension.source}
					onUninstall={props.onUninstall}
					onRemoveBuiltIn={handleRemoveBuiltIn}
					removingBuiltIn={removingBuiltIn === extension.source}
					toggling={isPending(extensionToggleKey(extension))}
					onToggle={handleToggle}
					updatingOne={updatingOne === extension.source}
					onUpdateOne={handleUpdateOne}
					onCopyUpdateCommand={handleCopyUpdateCommand}
					onShowInFolder={props.onShowInFolder}
				/>
			);
		});

	return (
		<div className="extensions-tab">
			{/* 远端主机的原生内置扩展由其自己的 settings.json 控制；远端项目层暂不支持。 */}
			{(!remote || props.scope === "global") && <PiBuiltinExtensionsPanel scope={props.scope} projectId={props.projectId} onChanged={props.onRefresh} />}
			{/* 一级 tab：已安装 / 扩展商店（shadcn Tabs，与 SkillsTab 的「本地/商店」结构对齐） */}
			<div className="mb-3 flex items-center justify-between gap-3">
				<ContentTabs
					value={extTab}
					onValueChange={(v) => {
						if (v !== "local" && v !== "store") return;
						setExtTab(v);
						// 切回本地时刷新列表（原 TabsTrigger onClick 行为迁到 onValueChange 统一处理）
						if (v === "local") props.onRefresh();
					}}
					items={[
						{ value: "local", label: t("config.nav.extensions") },
						{ value: "store", label: t("config.extensionStoreTab"), icon: <ShoppingBag size={14} strokeWidth={1.8} /> },
					]}
				/>
				{/* 全局下拉：商店 tab 右侧、Tabs 行内（不进 Table） */}
				<div className="shrink-0">{props.scopeSelector}</div>
			</div>
			{extTab === "store" ? (
				<ExtensionStoreTab installedSources={storeInstalledSources} projectId={props.scope === "project" ? props.projectId : undefined} onInstalled={() => props.onRefresh()} />
			) : (
				<>
					{showUpdateDialog && (
						<Dialog open onOpenChange={(next) => !next && !updating && setShowUpdateDialog(false)}>
							<DialogContent className="max-w-2xl">
								<DialogHeader>
									<DialogTitle>{t("settings.updateExtensionsAll")}</DialogTitle>
								</DialogHeader>
								<p className="text-caption text-muted-foreground">{updating ? t("settings.extensionsUpdatingDesc") : t("settings.extensionsUpdateResultHint")}</p>
								<pre className="setting-update-output">{updateResult ? `${updateResult.command}\n${updateResult.output}` : t("settings.extensionsUpdating")}</pre>
								<DialogFooter>
									<Button
										variant="outline"
										size="sm"
										onClick={() => {
											setShowUpdateDialog(false);
											props.onRefresh();
										}}
										disabled={Boolean(updating)}
									>
										{t("common.close")}
									</Button>
								</DialogFooter>
							</DialogContent>
						</Dialog>
					)}
					{false && <RecommendedPackagesPanel data={props.data} onRefresh={props.onRefresh} />}

					{/* 已安装扩展列表 */}
					<div className="config-section">
						{/* 标题走共享 SectionHeading：与系统设置各页同一套字重/字号，不再靠 legacy 类名锚定 */}
						<SectionHeading className="mb-2" title={t("config.installedExtensions")} />
						{remote && <p className="mb-2 text-caption text-muted-foreground">{t(props.scope === "global" ? "config.remoteSharedBuiltInsHint" : "config.remoteSharedBuiltInsProjectReadOnly")}</p>}
						{/* 表格工具栏：单行「搜索 + 计数 ←→ 操作」。搜索框限宽到 max-w-xs——
				    列表只有三列，铺满整行的输入框会把它读成页面级搜索而不是表格过滤；
				    计数紧跟搜索框，眼睛不用横跨整屏去找结果数。 */}
						<div className="mb-3 flex flex-col gap-1">
							<div className="flex flex-wrap items-center gap-2">
								{/* 搜索框：写法对齐 DshPluginSection / ProxyTab 的「左图标 + Input」组合 */}
								<div className="relative min-w-0 max-w-xs flex-1 basis-52">
									<Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground/70" aria-hidden="true" />
									<Input type="search" value={extensionQuery} onChange={(event) => setExtensionQuery(event.currentTarget.value)} placeholder={t("config.extensionListSearchPlaceholder")} aria-label={t("config.extensionListSearchPlaceholder")} size="sm" className="pl-8" />
								</div>
								{/* 有查询词时显示「匹配数 / 总数」，否则维持原有总数计数 */}
								<span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">{extensionQuery.trim().length > 0 ? t("config.extensionListResultCount", { matched: filteredExtensions.length, count: visibleExtensions.length }) : t("config.count.extensions", { count: visibleExtensions.length })}</span>
								{/* 窄窗口下按钮换行而不是被裁掉：shrink-0 保证按钮不被压缩，ms-auto + justify-end
								    让操作区贴右；换行后整组仍落在新一行右侧，不会散成左右两半 */}
								<div className="ms-auto flex shrink-0 flex-wrap items-center justify-end gap-1">
									{props.scope === "global" ? (
										<>
											{/* 工具栏统一 size=sm，与设置页/会话顶栏控件高度对齐 */}
											<Button variant="outline" size="sm" onClick={handleUpdateExtensions} disabled={props.loading || Boolean(updating)}>
												{updating ? t("settings.updating") : t("settings.updateExtensionsAll")}
											</Button>
										</>
									) : null}
									<Button variant="outline" size="sm" onClick={props.onRefresh} disabled={props.loading}>
										{t("common.refresh")}
									</Button>
								</div>
							</div>
							<small className="block text-caption text-text-tertiary">{t("config.extensionRestartHint")}</small>
						</div>
						{/* 内置扩展版本 + 热更新：包级版本号（不跟应用版本走），检测走 AtomGit 清单。
				    只放全局作用域——内置扩展是全局资源，项目视图里给「更新」入口会误导。 */}
						{props.scope === "global" && !remote && <BuiltInExtensionsUpdatePanel onApplied={props.onRefresh} />}
						{/* 刷新（停用/启用、卸载、手动刷新）期间必须保持表格挂载：loading 占位会把内容高度骤缩，
						    浏览器随即把 .config-content 的 scrollTop 夹到 0，用户每次操作都要从头滚回原区间，
						    聚焦的开关按钮也会随行卸载而失焦（与 ModelsTab 的 silent 回读同一类问题）。
						    仅当还没有任何数据可显示时才让位给加载占位；刷新中沿用旧表格，行高不变、视口与焦点都留在原处。 */}
						<div className="overflow-hidden rounded-lg border border-border-subtle bg-bg-panel">
							{props.loading && visibleExtensions.length === 0 ? (
								<div className="flex items-center justify-center gap-2 py-12 text-control text-muted-foreground">
									<Loader2 size={14} className="animate-pideck-spin" aria-hidden="true" />
									{t("config.loadingExtensions")}
								</div>
							) : filteredExtensions.length === 0 ? (
								// 两种空态互斥：有查询词是「无匹配」，否则是「未安装任何扩展」
								<div className="py-12 text-center text-control text-muted-foreground">{extensionQuery.trim().length > 0 ? t("config.extensionListNoResults") : t("config.emptyExtensions")}</div>
							) : (
								<Table>
									<TableHeader>
										<TableRow>
											<TableHead>{t("config.extension")}</TableHead>
											<TableHead>{t("config.extensionVersion")}</TableHead>
											<TableHead className="w-28 text-right">{t("config.actions")}</TableHead>
										</TableRow>
									</TableHeader>
									<TableBody>
										{props.scope === "project" && filteredProjectExtensions.length > 0 ? (
											<TableRow>
												<TableCell colSpan={3} className="bg-bg-hover px-3 py-1 text-caption font-semibold text-foreground">
													{t("config.resourceGroup.project")}
												</TableCell>
											</TableRow>
										) : null}
										{props.scope === "project" ? renderExtensionRows(filteredProjectExtensions, false) : null}
										{renderDiscoveredRows(true)}
										{props.scope === "project" && filteredGlobalExtensions.length > 0 ? (
											<TableRow>
												<TableCell colSpan={3} className="bg-bg-hover px-3 py-1 text-caption font-semibold text-foreground">
													{t("config.resourceGroup.global")}
												</TableCell>
											</TableRow>
										) : null}
										{renderExtensionRows(filteredGlobalExtensions, props.scope === "project")}
										{renderDiscoveredRows(false)}
									</TableBody>
								</Table>
							)}
						</div>
					</div>
				</>
			)}
		</div>
	);
}
