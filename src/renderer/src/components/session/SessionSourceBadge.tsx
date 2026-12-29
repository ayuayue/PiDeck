import { useAtomValue } from "jotai";
import { Copy, ImageIcon, PanelRight, Terminal as TerminalIcon } from "lucide-react";
import type { AgentBackend, SessionChannel, SessionSource, SessionSummary } from "../../../../shared/types";
import { findAcpTool } from "../../../../shared/acpToolPresets";
import { t } from "../../i18n";
import { cn } from "../../lib/utils";
import { acpToolsAtom } from "../../atoms/acp-atoms";
import { Badge } from "../ui-shadcn/badge";
import { PiTuiLogoMark, useBrandGlyph } from "../app/PiTuiLogo";
import { type AcpToolBrand } from "./acpToolBrand";
import { AcpBrandLogo } from "./acpBrandLogos";
import { AcpToolLogo, AgentPresetLogo, DSH_LOGO_TONE, DshLogo } from "./sessionSourceLogos";

export { AcpToolLogo, AgentPresetLogo, DSH_LOGO_TONE, DshLogo };

export function AcpImportedCopyMark({ session }: { session?: Pick<SessionSummary, "backend" | "linkedSessionIds"> }) {
	if (!session?.linkedSessionIds?.length) return null;
	const label = t(session.backend === "acp" ? "sessionSource.acpHasImportedCopy" : "sessionSource.acpImportedCopy");
	return (
		<span title={label} role="img" aria-label={label} className="shrink-0 text-muted-foreground">
			<Copy className="size-3" aria-hidden="true" />
		</span>
	);
}

const SOURCE_LABELS: Record<SessionSource, string> = {
	pi: t("sessionSource.pi"),
	codex: t("sessionSource.codex"),
	claude: t("sessionSource.claude"),
	qoder: t("sessionSource.qoder"),
	opencode: t("sessionSource.opencode"),
	zcode: t("sessionSource.zcode"),
	workbuddy: t("sessionSource.workbuddy"),
	codebuddy: t("sessionSource.codebuddy"),
	cursor: t("sessionSource.cursor"),
	kimi: t("sessionSource.kimi"),
	kimiwork: t("sessionSource.kimiwork"),
	minimax: t("sessionSource.minimax"),
	doubaowork: t("sessionSource.doubaowork"),
};

const SOURCE_TONES: Record<SessionSource, string> = {
	pi: "border-[var(--color-identity-source-line)] text-[var(--color-identity-source)]  ",
	codex: "border-[var(--color-identity-source-alt-line)] text-[var(--color-identity-source-alt)]  ",
	claude: "border-warning/30 text-warning  ",
	// opencode 官方品牌为黑白灰，边框走中性灰随主题自适应
	opencode: "border-muted-foreground/40 text-muted-foreground",
	// zcode（z.ai CLI）无公开品牌图形资源，用中性色 + 自绘 Z 标记，避免错误品牌色
	zcode: "border-muted-foreground/40 text-muted-foreground",
	// WorkBuddy 无随包品牌 SVG，沿用中性色 + 自绘 W 字形标记（与 zcode 惯例一致）
	workbuddy: "border-muted-foreground/40 text-muted-foreground",
	// CodeBuddy（腾讯）采用官方圆形渐变标，徽标框走中性色
	codebuddy: "border-muted-foreground/40 text-muted-foreground",
	// Cursor 采用官方光标立方体 SVG，徽标框走中性色自适应
	cursor: "border-muted-foreground/40 text-muted-foreground",
	// Qoder 采用官方绿+中性几何 Q 标，徽标框走中性色
	qoder: "border-muted-foreground/40 text-muted-foreground",
	// Kimi Code 采用官方 K+蓝点标，徽标框走中性色
	kimi: "border-muted-foreground/40 text-muted-foreground",
	// Kimi Work（kimi-desktop 桌面版）用「K+右上角标」区分桌面版，沿用中性色惯例。
	kimiwork: "border-muted-foreground/40 text-muted-foreground",
	// MinimaxCode（CLI）采用官方声波渐变标，徽标框走中性色
	minimax: "border-muted-foreground/40 text-muted-foreground",
	// 豆包工作无公开品牌 SVG，用中性色 + 自绘「D」字形标记（与 zcode / workbuddy 同一惯例）
	doubaowork: "border-muted-foreground/40 text-muted-foreground",
};

/**
 * 品牌图形统一入口：会话来源徽标（SessionSource）与 ACP 工具品牌共用同一套内联 SVG，
 * 避免同一品牌（codex/claude/opencode/kimi/cursor/minimax）在两处各画一份而逐渐失真。
 * 尺寸由调用方 className 控制，缺省 14px（徽标/下拉项用）。
 */
type BrandKey = SessionSource | Extract<AcpToolBrand, "gemini" | "antigravity" | "qwen" | "codebuddy" | "mimo" | "copilot" | "kilo" | "cline" | "omp">;

function BrandMark(props: { brand: BrandKey; className?: string }) {
	const cls = props.className ?? "size-3.5";
	// 品牌路径内联到渲染层，保证离线会话列表也能显示 Logo，不依赖远程图片或字体资源。
	if (props.brand === "zcode") {
		// z.ai ZCode 无公开品牌 SVG，用等宽「Z」字形作为可辨识标记；
		// 与 opencode 一样走中性色，名称经 title/aria-label 保留。
		return (
			<svg viewBox="0 0 24 24" className={cls} aria-hidden="true" focusable="false">
				<path fill="currentColor" d="M4 3h16v3.2L10.8 16H20v5H4v-3.2L13.2 8H4z" />
			</svg>
		);
	}

	if (props.brand === "doubaowork") {
		// 豆包工作无随包品牌 SVG：中性色 + 自绘「D」字形标记，与 zcode / workbuddy 同惯例。
		return (
			<svg viewBox="0 0 24 24" className={cls} aria-hidden="true" focusable="false">
				<path fill="currentColor" d="M4 3h7c4.4 0 8 3.6 8 8s-3.6 8-8 8H4V3zm3.4 3.2v9.6H11c2.8 0 4.8-2 4.8-4.8S13.8 6.2 11 6.2H7.4z" />
			</svg>
		);
	}

	if (props.brand === "workbuddy") {
		// WorkBuddy 无公开品牌 SVG，用等宽「W」字形作为可辨识标记（与 zcode 的 Z 同一惯例）。
		return (
			<svg viewBox="0 0 24 24" className={cls} aria-hidden="true" focusable="false">
				<path fill="currentColor" d="M1.6 4h3.3l2.5 12.2L10 4h4l2.6 12.2L19.1 4h3.3l-3.9 16h-3.7l-2.8-12-2.8 12H5.5z" />
			</svg>
		);
	}

	if (props.brand === "kimiwork") {
		// Kimi Work（kimi-desktop 桌面版）：「K」字形 + 右上角实心小方块（桌面应用角标意象），
		// 与 Kimi Code 区分；沿用中性色惯例。
		return (
			<svg viewBox="0 0 24 24" className={cls} aria-hidden="true" focusable="false">
				<path fill="currentColor" d="M3 3.6h3.4V11l8.2-7.4h4.2l-9.2 8.4L20 20.4h-4.3l-7.2-7.2-1.1 1V20.4H3z" />
				<path fill="currentColor" d="M17.2 1.8h5v5h-5z" />
			</svg>
		);
	}

	if (props.brand === "pi") {
		// pi 来源与后端标记共用入口，避免复制的旧 SVG 绕过 Logo 风格设置。
		return <PiLogo className={cls} />;
	}

	return <AcpBrandLogo brand={props.brand} className={cls} />;
}

/** pi 后端 / 来源标记：订阅统一 Logo 风格；经典保留单色，pi-tui 复用官方三色位图，自定义风格用用户上传的图。 */
export function PiLogo(props: { className?: string }) {
	const { style: logoStyle, customLogo } = useBrandGlyph();
	// 自定义图按调用方给的尺寸缩放（徽标位多为 size-3.5）；没有图时按 logoStyle 回落内置标。
	if (customLogo) {
		return <img src={customLogo} alt="" className={cn(props.className ?? "size-3.5", "object-contain")} />;
	}
	// PD 是工作台品牌，不能拿来指代 Pi 后端。
	if (logoStyle !== "classic") {
		return <PiTuiLogoMark size={14} className={props.className ?? "size-3.5"} />;
	}
	return (
		<svg viewBox="140 140 520 520" className={props.className ?? "size-3.5"} aria-hidden="true" focusable="false">
			<path fill="currentColor" fillRule="evenodd" d="M165.29 165.29H517.36V400H400v117.36H282.65V634.72H165.29ZM282.65 282.65V400H400V282.65Z" />
			<path fill="currentColor" d="M517.36 400H634.72V634.72H517.36Z" />
		</svg>
	);
}

/**
 * 后端标记：DSH 用官方鲸鱼 logo（品牌蓝），不再显示灰色「DSH」文本；
 * 生图/ACP 仍是「图标 + 短文本」，避免与来源徽标重复（工具名在输入框/会话详情展示）。
 */
export function SessionBackendBadge(props: { backend?: AgentBackend; className?: string }) {
	const backend = props.backend ?? "dsh";
	const isImageGen = backend === "imagegen";
	const isAcp = backend === "acp";
	const label = isImageGen ? t("sessionBackend.imagegen") : isAcp ? t("sessionBackend.acp") : t("sessionBackend.dsh");
	// DSH：会话列表 / Tab 上的品牌标识用图形而非文字（用户反馈文本徽标又灰又弱，认不出是哪个后端）。
	if (backend === "dsh") {
		return (
			<span role="img" aria-label={label} title={label} data-backend={backend} className={cn("inline-flex shrink-0 items-center justify-center", props.className)}>
				<DshLogo className="size-3.5" />
			</span>
		);
	}
	return (
		<Badge
			variant="outline"
			aria-label={label}
			title={label}
			data-backend={backend}
			className={cn("h-4 rounded px-1 text-[10px] font-semibold leading-none tracking-wide", isImageGen ? "border-[var(--color-identity-agent-line)] text-[var(--color-identity-agent)]  " : "border-muted-foreground/40 text-muted-foreground", props.className)}
		>
			{isImageGen && <ImageIcon className="mr-1 size-2.5" aria-hidden="true" />}
			{isAcp && <TerminalIcon className="mr-1 size-2.5" aria-hidden="true" />}
			{label}
		</Badge>
	);
}

/**
 * 后端标识统一入口：Pi 是默认运行时，不额外显示 logo；只有非默认后端需要提示用户。
 * 这样保留来源信息的同时，避免每个普通 Pi 会话都增加一个视觉噪点。
 */
export function SessionBackendMark(props: { backend?: AgentBackend; className?: string }) {
	if (props.backend === "dsh" || props.backend === "imagegen" || props.backend === "acp") {
		return <SessionBackendBadge backend={props.backend} className={props.className} />;
	}
	return null;
}

/**
 * ACP 后端品牌标记：按 acpToolId 解析工具品牌（与消息区 TurnAuthorHeader 同源同库），
 * 解决 tab/侧栏只显示通用「Agent CLI」文本徽标、认不出具体 CLI 的问题；
 * acpToolId 缺失（旧 catalog / 工具已删）时回退通用终端图标，不假装成某个品牌。
 */
export function AcpBackendMark(props: { acpToolId?: string | null; className?: string }) {
	const tools = useAtomValue(acpToolsAtom);
	const tool = findAcpTool(tools, props.acpToolId);
	return <AcpToolLogo tool={tool} className={props.className} />;
}

/**
 * 统一渲染会话来源标记：Badge 只承载品牌 Logo，不显示文字；名称通过 title 和 aria-label
 * 保留给悬停提示及辅助技术，避免用户无法区分相似 Logo。
 */
export function SessionSourceBadge(props: { source: SessionSource; label?: string; className?: string }) {
	const label = props.label ?? SOURCE_LABELS[props.source];
	return (
		<Badge variant="outline" aria-label={label} title={label} data-source={props.source} className={cn("size-5 rounded-md p-0", SOURCE_TONES[props.source], props.className)}>
			<BrandMark brand={props.source} />
		</Badge>
	);
}

/**
 * 生图过滤徽标（来源过滤菜单用）：与来源徽标同款描边徽标，但用图片图标而非品牌 logo，
 * 因为是独立后端而非品牌来源；tone 取紫色与 pi/dsh 区分。
 */
export function ImageGenSourceBadge(props: { className?: string }) {
	const label = t("sessionBackend.imagegen");
	return (
		<Badge variant="outline" aria-label={label} title={label} data-source="imagegen" className={cn("size-5 rounded-md p-0 border-[var(--color-identity-agent-line)] text-[var(--color-identity-agent)]  ", props.className)}>
			<ImageIcon className="size-3" aria-hidden="true" />
		</Badge>
	);
}
export function DshSourceBadge(props: { className?: string }) {
	const label = t("sessionBackend.dsh");
	// 描边保持中性，logo 用 DeepSeek 官方品牌蓝：与列表/Tab 上的 DSH 标记同一观感。
	return (
		<Badge variant="outline" aria-label={label} title={label} data-source="dsh" className={cn("size-5 rounded-md border-border-strong p-0", props.className)}>
			<DshLogo className="size-3" />
		</Badge>
	);
}

/**
 * ACP 过滤徽标（来源过滤菜单用）：ACP 会话 source 恒为 "pi"，按 backend 独立归类；
 * 用通用终端图标而非某个 CLI 品牌，避免把自定义 ACP 工具误标成品牌。
 */
export function AcpSourceBadge(props: { className?: string }) {
	const label = t("sessionBackend.acp");
	return (
		<Badge variant="outline" aria-label={label} title={label} data-source="acp" className={cn("size-5 rounded-md border-muted-foreground/40 p-0 text-muted-foreground", props.className)}>
			<TerminalIcon className="size-3" aria-hidden="true" />
		</Badge>
	);
}

/** 微信品牌绿双气泡（叠形轮廓 + 白点，避免引入外部资源）。 */
function WeChatLogo() {
	const green = "#07C160";
	return (
		<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" className="size-3" aria-hidden="true">
			{/* 后气泡：左上的大圆与左下小尾巴 */}
			<path d="M9.4 2.6C4.9 2.6 1.3 5.5 1.3 9c0 1.9 1 3.6 2.6 4.7l-.8 2.6 2.9-1.5c.9.3 1.9.5 2.9.5h.6a6.6 6.6 0 0 1-.2-1.6c0-3.6 3.4-6.4 7.5-6.4.4 0 .8 0 1.1.1-.8-3.1-3.9-4.8-8.5-4.8Z" fill={green} />
			<circle cx="6.6" cy="7.5" r="1.15" fill="#fff" />
			<circle cx="11.9" cy="7.5" r="1.15" fill="#fff" />
			{/* 前气泡：右下的圆与右下小尾巴 */}
			<path d="M16.4 8.6c-3.7 0-6.7 2.4-6.7 5.4 0 3 3 5.4 6.7 5.4.8 0 1.6-.1 2.4-.4l2.9 1.5-.8-2.6c1.5-1 2.4-2.4 2.4-3.9 0-3-3-5.4-6.9-5.4Z" fill={green} />
			<circle cx="14" cy="13.7" r="1" fill="#fff" />
			<circle cx="18.8" cy="13.7" r="1" fill="#fff" />
		</svg>
	);
}

/** 飞书官方三色 Logo（与 FeishuLinkIndicator 同源绘形，尺寸随徽标）。 */
function FeishuChannelLogo() {
	return (
		<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" className="size-3" aria-hidden="true">
			<path
				d="M12.9238 12.8029C12.9427 12.784 12.9616 12.7682 12.9806 12.7493C13.0184 12.7146 13.0563 12.6767 13.091 12.6389L13.1667 12.5631L13.397 12.336L14.7315 11.0173L15.0659 10.686C15.129 10.6229 15.1952 10.563 15.2615 10.5031C15.3845 10.3926 15.5076 10.2854 15.6369 10.1813C15.7536 10.0866 15.8767 9.99514 15.9997 9.9068C16.1732 9.78376 16.3499 9.67019 16.5329 9.55977C16.7127 9.45251 16.8957 9.35471 17.085 9.26322C17.2616 9.17804 17.4415 9.09917 17.6276 9.02661C17.7317 8.9856 17.8326 8.94774 17.9399 8.91304C17.9935 8.89411 18.044 8.87834 18.0977 8.86256C17.6276 7.00439 16.7632 5.3008 15.5991 3.84959C15.3719 3.56566 15.0249 3.40161 14.6589 3.40161H5.0084C4.83489 3.40161 4.76233 3.6256 4.90114 3.72656C8.18528 6.13997 10.9236 9.24114 12.9017 12.825C12.908 12.8187 12.9175 12.8124 12.9238 12.8029Z"
				fill="#00D6B9"
			/>
			<path
				d="M9.09696 21.2986C14.0815 21.2986 18.4225 18.5476 20.6877 14.4843C20.7666 14.3423 20.8454 14.1972 20.918 14.052C20.8044 14.2729 20.6751 14.4811 20.5394 14.6767C20.4889 14.7461 20.4385 14.8155 20.388 14.8818C20.3217 14.9669 20.2555 15.049 20.1861 15.1278C20.1324 15.1909 20.0757 15.2509 20.0189 15.3108C19.9021 15.4307 19.7823 15.5474 19.6561 15.6547C19.5867 15.7146 19.5141 15.7714 19.4415 15.8282C19.3564 15.8944 19.268 15.9575 19.1797 16.0143C19.1229 16.0522 19.0661 16.09 19.0093 16.1247C18.9494 16.1626 18.8895 16.1973 18.8264 16.232C18.7002 16.3014 18.574 16.3645 18.4446 16.4245C18.3311 16.4749 18.2175 16.5223 18.1008 16.5633C17.9746 16.6106 17.8452 16.6516 17.7159 16.6863C17.5234 16.7399 17.3247 16.7809 17.1259 16.8125C16.9808 16.8346 16.8357 16.8504 16.6874 16.863C16.5328 16.8724 16.3751 16.8787 16.2173 16.8756C16.0438 16.8724 15.8703 16.863 15.6936 16.844C15.5643 16.8314 15.435 16.8125 15.3056 16.7873C15.192 16.7683 15.0785 16.7431 14.9649 16.7178C14.9049 16.7021 14.845 16.6895 14.7851 16.6737C14.6179 16.6295 14.4538 16.5822 14.2898 16.5349C14.2077 16.5096 14.1257 16.4875 14.0437 16.4623C13.9206 16.4245 13.7976 16.3897 13.6777 16.3519C13.5768 16.3203 13.479 16.2888 13.378 16.2572C13.2834 16.2257 13.1887 16.1942 13.0941 16.1626C13.031 16.1405 12.9647 16.1184 12.9016 16.0964C12.8228 16.0711 12.7471 16.0427 12.6682 16.0143C12.6114 15.9954 12.5578 15.9765 12.501 15.9544C12.3906 15.9134 12.2802 15.8755 12.1729 15.8345C12.1098 15.8093 12.0467 15.7872 11.9836 15.7619C11.8984 15.7304 11.8132 15.6957 11.7312 15.6641C11.6429 15.6294 11.5514 15.5947 11.4631 15.5569C11.4063 15.5348 11.3463 15.5096 11.2895 15.4875C11.217 15.4591 11.1476 15.4275 11.075 15.3991C11.0214 15.3771 10.9646 15.3518 10.911 15.3297C10.8542 15.3045 10.7974 15.2793 10.7406 15.254C10.6901 15.2319 10.6428 15.2099 10.5923 15.1878C10.5482 15.1688 10.5008 15.1468 10.4567 15.1278C10.4094 15.1057 10.3652 15.0868 10.3179 15.0647C10.2705 15.0427 10.2232 15.0206 10.1759 14.9985C10.116 14.9701 10.056 14.9417 9.99608 14.9165C9.93299 14.8881 9.87304 14.8565 9.80995 14.8281C9.7437 14.7966 9.67745 14.765 9.6112 14.7303C9.55441 14.7019 9.49762 14.6735 9.44084 14.6483C6.45324 13.1592 3.80321 11.1717 1.54438 8.76145C1.43081 8.64157 1.23206 8.72044 1.23206 8.88449L1.23836 18.0933C1.23836 18.494 1.43712 18.8726 1.77153 19.0934C3.86631 20.4878 6.38699 21.2986 9.09696 21.2986Z"
				fill="#3370FF"
			/>
			<path
				d="M23.7322 9.29488C22.7226 8.79642 21.5838 8.5188 20.3818 8.5188C19.6688 8.5188 18.9747 8.6166 18.3217 8.80273C18.246 8.82481 18.1703 8.8469 18.0977 8.86898C18.0441 8.88476 17.9905 8.90368 17.94 8.91946C17.8359 8.95416 17.7318 8.99202 17.6276 9.03303C17.4447 9.10559 17.2617 9.18446 17.085 9.26964C16.8957 9.36113 16.7128 9.45893 16.5329 9.56619C16.35 9.67345 16.1701 9.79018 15.9998 9.91322C15.8767 10.0016 15.7569 10.093 15.637 10.1877C15.5076 10.2918 15.3846 10.3991 15.2616 10.5095C15.1953 10.5694 15.1322 10.6325 15.066 10.6925L14.7315 11.0206L13.3939 12.3424L13.1636 12.5696L13.0879 12.6453C13.05 12.6831 13.0122 12.7178 12.9775 12.7557C12.9586 12.7746 12.9396 12.7904 12.9207 12.8093C12.8923 12.8377 12.8639 12.863 12.8355 12.8882C12.804 12.9166 12.7724 12.9481 12.7409 12.9765C11.9143 13.7368 10.9931 14.3899 9.99304 14.923C10.053 14.9514 10.1129 14.9798 10.1729 15.0051C10.2202 15.0271 10.2675 15.0492 10.3148 15.0713C10.359 15.0934 10.4063 15.1123 10.4536 15.1344C10.4978 15.1533 10.5451 15.1754 10.5893 15.1943C10.6398 15.2164 10.6871 15.2385 10.7376 15.2606C10.7944 15.2858 10.8511 15.3111 10.9079 15.3363C10.9616 15.3584 11.0184 15.3836 11.072 15.4057C11.1445 15.4373 11.2139 15.4657 11.2865 15.4941C11.3433 15.5193 11.4032 15.5414 11.46 15.5635C11.5484 15.5982 11.6367 15.636 11.7282 15.6707C11.8134 15.7023 11.8954 15.737 11.9806 15.7685C12.0437 15.7938 12.1068 15.8158 12.1699 15.8411C12.2803 15.8821 12.3875 15.9231 12.498 15.961C12.5547 15.9799 12.6084 16.002 12.6652 16.0209C12.744 16.0493 12.8197 16.0745 12.8986 16.1029C12.9617 16.125 13.028 16.1471 13.0911 16.1692C13.1857 16.2007 13.2803 16.2323 13.375 16.2638C13.4728 16.2954 13.5737 16.3269 13.6747 16.3585C13.7977 16.3963 13.9176 16.4342 14.0406 16.4689C14.1227 16.4941 14.2047 16.5162 14.2867 16.5414C14.4508 16.5888 14.618 16.6361 14.782 16.6803C14.842 16.696 14.9019 16.7118 14.9618 16.7244C15.0754 16.7528 15.189 16.7749 15.3026 16.7938C15.4319 16.8159 15.5613 16.8348 15.6906 16.8506C15.8673 16.8695 16.0408 16.8822 16.2143 16.8822C16.372 16.8853 16.5298 16.879 16.6844 16.8695C16.8326 16.8601 16.9778 16.8412 17.1229 16.8191C17.3248 16.7875 17.5204 16.7465 17.7128 16.6929C17.8422 16.6582 17.9715 16.6172 18.0977 16.5698C18.2144 16.5257 18.328 16.4815 18.4416 16.4279C18.5709 16.3679 18.7003 16.3048 18.8233 16.2354C18.8833 16.2007 18.9464 16.166 19.0063 16.1282C19.0631 16.0935 19.1199 16.0556 19.1767 16.0178C19.265 15.9578 19.3533 15.8947 19.4385 15.8316C19.5111 15.7748 19.5836 15.718 19.653 15.6581C19.7792 15.5508 19.8991 15.4341 20.0158 15.3142C20.0726 15.2543 20.1294 15.1943 20.183 15.1313C20.2524 15.0524 20.3187 14.9704 20.3849 14.8852C20.4354 14.8189 20.4859 14.7495 20.5364 14.6801C20.672 14.4845 20.7982 14.2763 20.9118 14.0586L21.0411 13.7999L22.2084 11.4748L22.2053 11.4812C22.5807 10.6578 23.1012 9.91953 23.7322 9.29488Z"
				fill="#133C9A"
			/>
		</svg>
	);
}

const CHANNEL_LABELS: Record<SessionChannel, string> = {
	wechat: t("sessionChannel.wechat"),
	feishu: t("sessionChannel.feishu"),
};

const CHANNEL_TONES: Record<SessionChannel, string> = {
	// 渠道徽标沿用来源徽标的「浅描边 + 深色字形」，颜色取品牌方向：微信用绿、飞书用蓝。
	wechat: "border-success/30 text-success  ",
	feishu: "border-[var(--color-identity-tool-line)] text-[var(--color-identity-tool)]  ",
};

/**
 * 外部连接渠道标志（微信/飞书）：这类会话的 source 是 pi（由 IM 桥接域建出），
 * 单看来源徽标分不出入口，用渠道徽标把「消息从哪来」带到侧栏与标题栏。
 */
export function SessionChannelMark(props: { channel: SessionChannel; className?: string }) {
	const label = CHANNEL_LABELS[props.channel];
	return (
		<Badge variant="outline" aria-label={label} title={label} data-channel={props.channel} className={cn("size-4 shrink-0 rounded-md p-0", CHANNEL_TONES[props.channel], props.className)}>
			{props.channel === "wechat" ? <WeChatLogo /> : <FeishuChannelLogo />}
		</Badge>
	);
}

/**
 * 侧边任务标记：这条会话由右侧抽屉「侧边任务」面板持有。
 * 左栏列表照常收录（用户口径：不隐藏），主区 Tab 不收录（归属右侧侧边任务面板），徽标用于区分归属、便于从列表一键定位到面板。
 */
export function SideTaskMark(props: { className?: string }) {
	const label = t("sideTask.title");
	return (
		<Badge variant="outline" aria-label={label} title={label} data-side-task="true" className={cn("size-4 shrink-0 items-center justify-center rounded-md border-[var(--color-identity-agent-line)] p-0 text-[var(--color-identity-agent)]  ", props.className)}>
			<PanelRight size={10} aria-hidden="true" />
		</Badge>
	);
}
