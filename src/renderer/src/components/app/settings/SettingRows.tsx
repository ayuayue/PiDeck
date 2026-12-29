import type { ReactNode } from "react";
import { ChevronsUpDown, X } from "lucide-react";
import type { ChatLineHeightMode } from "../../../../../shared/chatLineHeight";
import { cn } from "../../../lib/utils";
import { t } from "../../../i18n";
import { Button } from "../../ui-shadcn/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui-shadcn/select";
import { Switch } from "../../ui-shadcn/switch";
import { Textarea } from "../../ui-shadcn/textarea";

/**
 * 生效方式徽章（Wave 6）：在设置行标题右侧标注「即时生效 / 新会话生效 / 重启后生效」。
 * 样式对齐 DSH 配置页已验证的徽章（config.dsh.applies*），不新造视觉。
 */
export function SettingApplyBadge(props: { mode: "live" | "newSession" | "restart" }) {
	const key = props.mode === "live" ? "settings.apply.live" : props.mode === "newSession" ? "settings.apply.newSession" : "settings.apply.restart";
	return <span className="ml-2 shrink-0 rounded-md border border-border-subtle px-2 py-1 text-micro text-muted-foreground align-middle">{t(key)}</span>;
}

/** 已修改但未保存的字段标记：在标签右侧显示一个黄色圆点 */
export function DirtyMarker(props: { dirty: boolean; label: string }) {
	if (!props.dirty) return null;
	return <span className="setting-dirty-marker" title={t("settings.dirtyTooltip")} aria-label={props.label} />;
}

/**
 * 设置内容淡色框：包住一级标题下的二级内容行。
 * 四角圆弧、极淡底色（bg-muted 30%）+ 淡边框；行间分隔线由 SettingRow 自身提供。
 */
export function SettingBox(props: { children: ReactNode }) {
	return <div className="@container rounded-lg border border-border-subtle/70 bg-bg-muted/30 p-1 [[data-bg-image=on]_&]:bg-foreground/[0.035] dark:[[data-bg-image=on]_&]:bg-foreground/[0.05]">{props.children}</div>;
}

/**
 * 设置行（UI 2.0 行式布局）：label 左 + 控件右（固定 260px 列），
 * 行间无分隔线（淡色框内由留白分区）。
 *
 * - level=1：一级标题行（单行分区合并用，加粗加大、缩进更小）；
 * - level=2：普通行（标题略缩进，形成与一级的层级差）；
 * - stacked：超长控件（文本输入 / textarea）降级为单列，控件占满整行；
 * - 描述文字不设最大宽度上限，占满左侧列。
 */
export function SettingRow(props: {
	title: ReactNode;
	description?: ReactNode;
	/** 单列堆叠：label 在上、控件占满整行（文本输入 / textarea 等） */
	stacked?: boolean;
	/** 控件右对齐（开关/按钮/步进器默认 true；select 传 false 撑满 260px 列） */
	alignEnd?: boolean;
	/** 1=一级标题行（单行分区合并，加粗加大）；2=普通行（默认） */
	level?: 1 | 2;
	/**
	 * 深链锚点 slug：渲染成 `id="settings-section-<anchor>"`。
	 *
	 * 用途是让命令面板（Ctrl+P）能**精确跳到某一行设置**，而不只是跳到 tab。
	 * 命名统一 `<tab>-<field>`（如 `dev-rpc-timeout`）；全部锚点集中登记在
	 * `utils/settingsFieldAnchors.ts`，并有一条测试断言「索引里的锚点在源码里真的存在」，
	 * 防止改了字段名却忘了同步索引（那样命令面板会跳到一个不存在的 id）。
	 */
	anchor?: string;
	children: ReactNode;
}) {
	const level = props.level ?? 2;
	return (
		<div
			id={props.anchor ? `settings-section-${props.anchor}` : undefined}
			className={cn("grid gap-6 border-t border-border-subtle/60 px-1 py-1 first:border-t-0", props.stacked ? "min-h-0 grid-cols-1 items-start" : "min-h-[54px] grid-cols-[minmax(0,1fr)_260px] items-center @max-[460px]:min-h-0 @max-[460px]:grid-cols-1 @max-[460px]:items-start @max-[460px]:gap-2")}
		>
			<span className="min-w-0">
				<span className={cn("inline-flex items-center gap-1 text-foreground", level === 1 ? "text-body font-semibold" : "text-control font-medium")}>{props.title}</span>
				{props.description && <small className="mt-1 block text-caption leading-relaxed text-muted-foreground">{props.description}</small>}
			</span>
			<span className={cn("min-w-0", !props.stacked && (props.alignEnd ?? true) && "flex justify-end @max-[460px]:justify-start")}>{props.children}</span>
		</div>
	);
}

/** 带清除按钮的设置控件包装器：值非空时在控件右侧并排显示清除按钮。 */
export function ClearableSettingsInput(props: { empty: boolean; onClear: () => void; children: ReactNode }) {
	return (
		<div className="flex w-full items-center gap-1">
			<div className="min-w-0 flex-1">{props.children}</div>
			{!props.empty && (
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					className="size-6 shrink-0 rounded-sm text-text-tertiary hover:bg-bg-hover hover:text-text-secondary"
					onMouseDown={(event) => {
						// 阻止清除操作触发选择器的焦点/值变更连锁反应；实际动作放在 click，保留键盘可用性。
						event.preventDefault();
						event.stopPropagation();
					}}
					onClick={(event) => {
						event.stopPropagation();
						props.onClear();
					}}
					title={t("common.clear")}
					aria-label={t("common.clear")}
				>
					<X size={12} aria-hidden="true" />
				</Button>
			)}
		</div>
	);
}

/** 设置页统一的模型选择触发器：右侧显示已选模型，旁边提供清除动作。 */
export function SettingsModelPickerControl(props: { value: string; placeholder: string; onOpen: () => void; onClear: () => void; disabled?: boolean }) {
	return (
		<ClearableSettingsInput empty={!props.value} onClear={props.onClear}>
			<Button type="button" variant="outline" disabled={props.disabled} className="w-full min-w-0 justify-between font-mono text-control" onClick={props.onOpen} title={props.value || props.placeholder} aria-label={props.value || props.placeholder}>
				<span className={cn("min-w-0 truncate", !props.value && "text-muted-foreground")}>{props.value || props.placeholder}</span>
				<ChevronsUpDown size={14} className="flex-none opacity-60" aria-hidden="true" />
			</Button>
		</ClearableSettingsInput>
	);
}

export function SettingSwitchRow(props: {
	title: ReactNode;
	description?: ReactNode;
	checked: boolean;
	disabled?: boolean;
	/** 未保存时在标题旁显示黄点；开关行默认不包 DirtyMarker，不传就没有标识。 */
	dirty?: boolean;
	/** 黄点无障碍标签，缺省用字符串 title。 */
	dirtyLabel?: string;
	/** 深链锚点 slug，见 SettingRow.anchor */
	anchor?: string;
	onChange: (checked: boolean) => void;
}) {
	const dirtyLabel = props.dirtyLabel ?? (typeof props.title === "string" ? props.title : "");
	return (
		<SettingRow
			anchor={props.anchor}
			title={
				<>
					<span>{props.title}</span>
					<DirtyMarker dirty={Boolean(props.dirty)} label={dirtyLabel} />
				</>
			}
			description={props.description}
		>
			<Switch checked={props.checked} disabled={props.disabled} onCheckedChange={props.onChange} />
		</SettingRow>
	);
}

/** 长文本设置项：标题/描述在上，textarea 占满整行 */
export function SettingTextarea(props: {
	title: ReactNode;
	description?: ReactNode;
	value: string;
	onChange: (value: string) => void;
	dirty?: boolean;
	dirtyLabel?: string;
	/** 深链锚点 slug，见 SettingRow.anchor */
	anchor?: string;
}) {
	const dirtyLabel = props.dirtyLabel ?? (typeof props.title === "string" ? props.title : "");
	return (
		<SettingRow
			anchor={props.anchor}
			title={
				<>
					<span>{props.title}</span>
					<DirtyMarker dirty={Boolean(props.dirty)} label={dirtyLabel} />
				</>
			}
			description={props.description}
			stacked
		>
			<Textarea value={props.value} rows={8} onChange={(event) => props.onChange(event.target.value)} className="min-h-24 w-full resize-y border-border-subtle bg-bg-input px-3 py-2 font-mono text-sm leading-relaxed text-foreground" />
		</SettingRow>
	);
}

/**
 * 会话正文行距（#547）：全局一档，只作用于消息正文；代码块/表格在 CSS 里另有固定倍率。
 * 收在通用设置行模块里，AppearanceTab 只保留一行接线（该文件已到行数红线）。
 */
export function ChatLineHeightRow(props: { value: ChatLineHeightMode; dirty?: boolean; onChange: (value: ChatLineHeightMode) => void }) {
	const options: Array<{ value: ChatLineHeightMode; label: string }> = [
		{ value: "default", label: t("settings.chatLineHeightDefault") },
		{ value: "relaxed", label: t("settings.chatLineHeightRelaxed") },
		{ value: "loose", label: t("settings.chatLineHeightLoose") },
	];
	return (
		<SettingRow
			title={
				<>
					<span>{t("settings.chatLineHeight")}</span>
					<DirtyMarker dirty={Boolean(props.dirty)} label={t("settings.chatLineHeight")} />
				</>
			}
			alignEnd={false}
		>
			<Select value={props.value} onValueChange={(value) => props.onChange(value as ChatLineHeightMode)}>
				<SelectTrigger className="w-full">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{options.map((option) => (
						<SelectItem key={option.value} value={option.value}>
							{option.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</SettingRow>
	);
}
