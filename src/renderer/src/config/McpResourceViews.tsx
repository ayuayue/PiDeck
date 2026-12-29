import { t } from "../i18n";
import { AlertCircle, AppWindow, BookOpen, CheckCircle2, Circle, CircleDot, CircleMinus, CircleX, CreditCard, Database, Flame, GitBranch, Globe, KeyRound, LogIn, LogOut, Map, MapPin, MessageSquare, Notebook, Bell, PenTool, RefreshCw, Search, ShieldAlert, TrainFront, Boxes } from "lucide-react";
import { Button } from "../components/ui-shadcn/button";
import { LogoMark } from "../components/app/LogoMark";
import { McpCatalogConfiguredMark, McpCatalogGroupTitle } from "./McpServiceTemplateForm";
import { MCP_SERVICE_CATALOG, type McpServiceCatalogEntry } from "./mcpServiceCatalog";
import { MCP_BRAND_ICONS, McpBrandIconSvg } from "./mcpServiceBrandIcons";
import type { McpServerDefinition, McpServerListItem, McpServerTransport } from "../../../shared/types/mcp";

// 识别规则/类型来自 shared（主进程会话启动提醒与渲染层横幅共用单一来源）。
export { MCP_PROXY_EXTENSION_RULES, detectThirdPartyMcpExtensions } from "../../../shared/mcpThirdParty";
export type { ThirdPartyMcpExtension } from "../../../shared/mcpThirdParty";

/** 渲染层传输推断（仅 stdio/http；pi 0.99 无 socket）。 */
export function inferMcpTransport(definition: McpServerDefinition): McpServerTransport {
	if (typeof definition.url === "string" && definition.url.trim()) return "http";
	return "stdio";
}

/**
 * 停用判定：pi 0.99.2 内置 MCP 只认 `enabled`（默认 true）。
 * `disabled` 是 adapter 时代字段，pi 静默忽略。
 */
export function isMcpServerDisabled(definition: McpServerDefinition): boolean {
	return definition.enabled === false;
}

/** 旧文件里仍有 `disabled` 字段（pi 不识别）：展示迁移提示，不当作已停用。 */
export function hasLegacyDisabledField(definition: McpServerDefinition): boolean {
	return (definition as { disabled?: unknown }).disabled === true;
}

/** 判定是否使用供应商登录 token（auth.provider），该模式不使用 MCP OAuth。 */
export function usesProviderAuth(definition: McpServerDefinition): boolean {
	return typeof definition.auth?.provider === "string" && definition.auth.provider.length > 0;
}

/** 判定是否使用 MCP OAuth：HTTP、无 Authorization 头、无 auth.provider。 */
export function usesMcpOAuth(definition: McpServerDefinition): boolean {
	if (typeof definition.url !== "string" || !definition.url.trim()) return false;
	if (usesProviderAuth(definition)) return false;
	return !Object.keys(definition.headers ?? {}).some((header) => header.toLowerCase() === "authorization");
}

/** 全局/项目 MCP 来源列表：合并结果按名字升序。 */

export function McpServerListPane(props: {
	servers: McpServerListItem[];
	selected: string | null;
	creating: boolean;
	onSelect: (name: string) => void;
	/** pi mcp list 的连接状态（按 server 名）；未检测的行显示未检测态。 */
	statusByName: Record<string, { state: string; tools: string[]; error?: string }>;
	credentialNames: ReadonlySet<string>;
	providerAuthNames: ReadonlySet<string>;
	loggingInServer: string | null;
	onLogin: (name: string) => void;
	onLogout: (name: string) => void;
	onRefreshStatus: () => void;
	statusLoading: boolean;
	selectedTemplate: string | null;
	onSelectTemplate: (template: string) => void;
}) {
	const stateOf = (name: string): { state: string; tools: string[]; error?: string } | undefined => props.statusByName[name];

	// scroll-ok: nested —— 窗内先有两段表头（计数 + 刷新、分组标题）再接服务器行；
	// VirtualStack 没有 scrollMargin 补偿表头高度，且两段节点形状不同。
	return (
		<div className="flex min-h-0 flex-1 flex-col gap-1 overflow-auto rounded-md border border-border-subtle bg-bg-panel p-1">
			<div className="flex items-center justify-between gap-2 px-1 pb-1">
				<span className="text-micro text-muted-foreground">{t("config.mcp.serverCount", { count: props.servers.length })}</span>
				<Button variant="ghost" size="icon-xs" onClick={props.onRefreshStatus} disabled={props.statusLoading} title={t("config.mcp.status.check")}>
					<RefreshCw size={12} className={props.statusLoading ? "animate-pideck-spin" : ""} />
				</Button>
			</div>
			<div className="px-1 pb-1 text-micro text-muted-foreground">{t("config.mcp.template.configured")}</div>
			{props.servers.length > 0 ? (
				props.servers.map((item) => {
					const disabled = isMcpServerDisabled(item.definition);
					const status = props.statusByName[item.name];
					const state = status?.state ?? (disabled ? "disabled" : "");
					const needsAuth = state === "needs-auth";
					const connected = state === "connected";
					const hasCredential = props.credentialNames.has(item.name);
					return (
						<div
							key={item.name}
							className={`flex items-center gap-2 rounded-sm px-2 py-1 text-left text-control ${props.selected === item.name && !props.creating ? "bg-accent/40" : "hover:bg-bg-hover"}`}
							onClick={() => {
								if (!props.creating) props.onSelect(item.name);
							}}
						>
							<span
								role="img"
								aria-label={connected ? t("config.mcp.status.connected", { count: status?.tools.length ?? 0 }) : needsAuth ? t("config.mcp.status.needsAuth") : disabled ? t("config.mcp.status.disabled") : status ? t("config.mcp.status.disconnected") : t("config.mcp.status.notTested")}
								className="inline-flex shrink-0 items-center"
							>
								{connected ? (
									<CheckCircle2 className="size-3.5 text-[var(--color-success)]" aria-hidden="true" />
								) : needsAuth ? (
									<KeyRound className="size-3.5 text-warning" aria-hidden="true" />
								) : disabled ? (
									<CircleMinus className="size-3.5 text-text-tertiary" aria-hidden="true" />
								) : status ? (
									<CircleX className="size-3.5 text-danger" aria-hidden="true" />
								) : (
									<Circle className="size-3.5 text-text-tertiary" aria-hidden="true" />
								)}
							</span>
							<span className={`min-w-0 flex-1 truncate font-medium ${item.pendingDelete && !item.revertsToInherited ? "text-text-tertiary line-through" : ""}`}>{item.name}</span>
							{item.pendingDelete ? <span className="shrink-0 rounded-sm border border-border-subtle px-1 text-micro text-muted-foreground">{item.revertsToInherited ? t("config.mcp.revertBadge") : t("config.mcp.pendingDeleteBadge")}</span> : null}
							{item.originScope === "project-pi" && !item.pendingDelete ? <span className="shrink-0 rounded-sm border border-border-subtle px-1 text-micro text-muted-foreground">{t("config.mcp.layer.projectPi")}</span> : null}
							{connected ? (
								<span className="shrink-0 text-micro text-muted-foreground" title={status.tools.join("\n")}>
									{t("config.mcp.status.toolCount", { count: status.tools.length })}
								</span>
							) : null}
							{needsAuth && !props.providerAuthNames.has(item.name) ? (
								props.loggingInServer === item.name ? (
									<span className="shrink-0 text-micro text-muted-foreground">{t("config.mcp.oauth.loggingIn")}</span>
								) : (
									<Button
										variant="outline"
										size="xs"
										onClick={(event) => {
											event.stopPropagation();
											props.onLogin(item.name);
										}}
									>
										<LogIn size={12} />
										{t("config.mcp.oauth.login")}
									</Button>
								)
							) : null}
							{hasCredential ? (
								<Button
									variant="ghost"
									size="icon-xs"
									title={t("config.mcp.oauth.logout")}
									onClick={(event) => {
										event.stopPropagation();
										props.onLogout(item.name);
									}}
								>
									<LogOut size={12} />
								</Button>
							) : null}
							{status?.error ? (
								<span role="img" aria-label={status.error} className="inline-flex shrink-0 items-center" title={status.error}>
									<AlertCircle className="size-3.5 text-danger" aria-hidden="true" />
								</span>
							) : null}
						</div>
					);
				})
			) : !props.creating ? (
				<div className="px-2 py-2 text-micro text-muted-foreground">{t("config.mcp.empty")}</div>
			) : null}
			<div className="mt-2 px-1 pb-1 text-micro text-muted-foreground">{t("config.mcp.template.recommended")}</div>
			{(["dev", "work", "data", "maps", "search", "design"] as const).map((category) => (
				<div key={category} className="mt-1">
					<McpCatalogGroupTitle category={category} />
					{MCP_SERVICE_CATALOG.filter((entry) => entry.category === category).map((entry) => {
						const brand = MCP_BRAND_ICONS[entry.id];
						const Icon = catalogEntryIcon(entry);
						const configured = props.servers.some((item) => item.name === entry.defaultName);
						return (
							<Button key={entry.id} variant="ghost" size="sm" className={`w-full justify-start gap-2 px-2 ${props.selectedTemplate === entry.id ? "bg-accent/40" : ""}`} aria-pressed={props.selectedTemplate === entry.id} disabled={props.creating} onClick={() => props.onSelectTemplate(entry.id)}>
								{entry.id === "pideck" ? <LogoMark size={14} variant="inline" /> : brand ? <McpBrandIconSvg icon={brand} size={14} /> : <Icon size={14} className="shrink-0" aria-hidden="true" />}
								<span className="min-w-0 flex-1 truncate text-left">{t(entry.titleKey)}</span>
								{configured ? <McpCatalogConfiguredMark /> : null}
							</Button>
						);
					})}
				</div>
			))}
			{props.creating ? <div className="rounded-sm bg-accent/40 px-2 py-1 text-control font-medium">{t("config.mcp.newServer")}</div> : null}
		</div>
	);
}

/** 回退图标：拿不到官方图形源的服务（simple-icons 未收录且官方只发位图/无 logo 资产）用语义相近的 lucide 图标；品牌图标见 mcpServiceBrandIcons。 */
function catalogEntryIcon(entry: McpServiceCatalogEntry) {
	switch (entry.id) {
		case "context7":
			return BookOpen;
		case "playwright":
			return Globe;
		case "chrome-devtools":
			return AppWindow;
		case "github":
			return GitBranch;
		case "sentry":
			return ShieldAlert;
		case "supabase":
			return Database;
		case "notion":
			return Notebook;
		case "brave-search":
			return Search;
		case "firecrawl":
			return Flame;
		case "figma":
			return PenTool;
		case "lark":
			return MessageSquare;
		case "dingtalk":
			return Bell;
		case "amap":
			return Map;
		case "tencent-map":
			return MapPin;
		case "rail12306":
			return TrainFront;
		case "modelscope":
			return Boxes;
		case "alipay":
			return CreditCard;
		default:
			return CircleDot;
	}
}
