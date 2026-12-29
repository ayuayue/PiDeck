import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { formatPercent } from "../src/renderer/src/components/session/TimelineFormat.ts";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { configModalSource } from "./helpers/configModalSources.mjs";

const meterPath = "src/renderer/src/components/session/SessionContextMeter.tsx";
const meterSource = () => readFileSync(meterPath, "utf8");
const bottomBarSource = () => readFileSync("src/renderer/src/components/session/ComposerComponents.tsx", "utf8");
const zh = () => readFileSync("src/renderer/src/i18n/rendererCopy.zh-CN.ts", "utf8");
const en = () => readFileSync("src/renderer/src/i18n/rendererCopy.en-US.ts", "utf8");

function loadMeterHelpers() {
	return loadTsCommonJs(meterPath, {
		stubs: {
			react: {},
			"../../i18n": { t: (key) => key },
			"../../../../shared/compactFeedback": loadTsCommonJs("src/shared/compactFeedback.ts"),
			"../../atoms/app-ui-atoms": {},
			"../ui-shadcn/tooltip": {},
			"../app/ProviderUsageDetails": {},
			"./SurfaceComponents": {},
			"../../utils/formatTokens": loadTsCommonJs("src/renderer/src/utils/formatTokens.ts"),
		},
	});
}

test("formatTokens follows the dsh StatsLine compaction", () => {
	const { formatTokens } = loadMeterHelpers();
	assert.equal(formatTokens(0), "0");
	assert.equal(formatTokens(999), "999");
	assert.equal(formatTokens(1000), "1K");
	assert.equal(formatTokens(1234), "1.2K");
	// dsh 语义：≥100 直接取整（123.4K → 123K），不保留小数
	assert.equal(formatTokens(123400), "123K");
	assert.equal(formatTokens(999500), "1000K");
	assert.equal(formatTokens(1_000_000), "1M");
	assert.equal(formatTokens(128_000_000), "128M");
	assert.equal(formatTokens(12_400_000), "12.4M");
});

test("contextOccupancy keeps raw percent and recomputes zero percent from tokens", () => {
	const { contextOccupancy } = loadMeterHelpers();
	const occ = (state) => contextOccupancy(state);
	// vm 跨 realm 对象原型不同，deepEqual 会误判，按字段断言
	const fieldsOf = (state) => {
		const result = occ(state);
		return result === null ? null : `${result.percent}:${result.usedTokens}:${result.contextWindow}`;
	};
	// 常规：percent 保留原始精度（不再四舍五入成整数）
	assert.equal(fieldsOf({ contextPercent: 45.3, contextTokens: 57600, contextWindow: 128000 }), "45.3:57600:128000");
	// 超过 100 不封顶：pi 可能上报未封顶的原始值（缓存超窗），与 CLI footer 同口径
	assert.equal(fieldsOf({ contextPercent: 112, contextTokens: 100, contextWindow: 200 }), "112:100:200");
	// percent 上报为 0 但 tokens 非 0（pi/dsh 取整成 0 或未随 tokens 刷新）：
	// 按 tokens/window 重算，避免「占用 0% 但 ~408 / 1M」的自相矛盾展示
	const recomputed = occ({ contextPercent: 0, contextTokens: 408, contextWindow: 1_000_000 });
	assert.ok(recomputed !== null && Math.abs(recomputed.percent - 0.0408) < 1e-9);
	assert.equal(recomputed.usedTokens, 408);
	// tokens 为 0 时保持 0，不重算
	assert.equal(fieldsOf({ contextPercent: 0, contextTokens: 0, contextWindow: 1000 }), "0:0:1000");
	// 缺任一字段 = 无 capacity（模型切换瞬间），返回 null 不渲染
	assert.equal(occ(undefined), null);
	assert.equal(occ({ contextPercent: 50 }), null);
	assert.equal(occ({ contextTokens: 50, contextWindow: 100 }), null);
	assert.equal(occ({ contextPercent: 50, contextTokens: 50 }), null);
});

test("formatPercent keeps sub-percent precision for small context usage", () => {
	// 1M 窗口下 408 tokens ≈ 0.04%：整数四舍五入会显示成「0%」，必须保留有效数字
	assert.equal(formatPercent(0.0408), "0.04");
	assert.equal(formatPercent(0), "0");
	assert.equal(formatPercent(0.004), "0"); // 两位小数后仍为 0
	assert.equal(formatPercent(0.996), "1");
	assert.equal(formatPercent(1), "1");
	assert.equal(formatPercent(1.26), "1.3");
	assert.equal(formatPercent(9.94), "9.9");
	assert.equal(formatPercent(10), "10");
	assert.equal(formatPercent(45), "45");
	assert.equal(formatPercent(45.3), "45");
	assert.equal(formatPercent(100), "100");
});

test("meter ring follows the dsh geometry: 14px viewBox, r=5.5, 2px stroke, top-start fill", () => {
	const source = meterSource();
	// 几何常量与 svg 结构（dsh ContextMeter 逐字节移植）
	assert.match(source, /const RADIUS = 5\.5/);
	assert.match(source, /CIRCUMFERENCE = 2 \* Math\.PI \* RADIUS/);
	assert.match(source, /viewBox="0 0 14 14" width="14" height="14"/);
	// 格式化会给模板内的算术补括号，断言只锁「percent/100 与 CIRCUMFERENCE 两段」的语义。
	assert.match(source, /strokeDasharray=\{`\$\{[\s\S]{0,12}CIRCUMFERENCE \* percent[\s\S]{0,12}\} \$\{CIRCUMFERENCE\}`\}/);
	assert.match(source, /transform="rotate\(-90 7 7\)"/);
	// 28px 圆形点击区（与附件按钮同族）+ 无 capacity 时渲染 0% 占位环常驻
	assert.match(source, /size-7 flex-none place-items-center rounded-full/);
	assert.match(source, /const percent = context\?\.percent \?\? 0;/);
	assert.match(source, /t\("sessionContext\.unavailable"\)/);
	// 打开期间挂 document 监听（外点/Escape 关闭）
	assert.match(source, /addEventListener\("pointerdown", onPointerDown\)/);
	assert.match(source, /addEventListener\("keydown", onKeyDown\)/);
});

test("contextSegments prefers host breakdown and falls back to estimate split", () => {
	const { contextSegments } = loadMeterHelpers();
	const seg = (state) => {
		const result = contextSegments(state);
		if (result === null) return null;
		return result.kind === "breakdown" ? `breakdown:${result.system}:${result.tools}:${result.conversation}` : `estimate:${result.conversation}:${result.systemTools}`;
	};
	// host contextBreakdown 投影（dsh）：系统/工具/对话三段直接可用，0 也是有效值
	assert.equal(seg({ contextSystemTokens: 2400, contextToolsTokens: 1800, contextMessageTokens: 57600 }), "breakdown:2400:1800:57600");
	assert.equal(seg({ contextSystemTokens: 0, contextToolsTokens: 0, contextMessageTokens: 0 }), "breakdown:0:0:0");
	// 无投影（pi）：对话 = 消息估算 token，系统+工具 = 反推余量
	assert.equal(seg({ contextTokens: 128000, contextMessageTokens: 57600 }), "estimate:57600:70400");
	// 估算超过总量时对话封顶，系统+工具为 0（不出现负数）
	assert.equal(seg({ contextTokens: 1000, contextMessageTokens: 5000 }), "estimate:1000:0");
	// 缺任一字段 = 无估算（渲染单段条）
	assert.equal(seg(undefined), null);
	assert.equal(seg({ contextTokens: 128000 }), null);
	assert.equal(seg({ contextMessageTokens: 100 }), null);
	assert.equal(seg({ contextTokens: 0, contextMessageTokens: 100 }), null);
});

test("meter panel shows the localized reading and ~used/window figures", () => {
	const source = meterSource();
	// 面板 320px：style.width 与定位回退共用 PANEL_WIDTH，避免首帧 offsetWidth=0 时按旧 264 错位
	assert.match(source, /const PANEL_WIDTH = 320/);
	assert.match(source, /width: PANEL_WIDTH/);
	assert.match(source, /panel\.offsetWidth \|\| PANEL_WIDTH/);
	assert.doesNotMatch(source, /w-\[264px\]/);
	assert.match(source, /t\("sessionContext\.used", \{ percent: formatPercent\(percent\) \}\)/);
	assert.match(source, /formatTokens\(context\.usedTokens!\)\} \/ \$\{formatTokens\(context\.contextWindow!\)\}/);
	// 面板占用条：4px 圆角条，宽度按 percent
	assert.match(source, /h-1 overflow-hidden rounded-full bg-muted/);
	assert.match(source, /width: `\$\{percent\}%`/);
	assert.match(source, /data-testid="session-context-meter"/);
});

test("panel adds dsh-style segments legend when message estimate exists", () => {
	const source = meterSource();
	// 三段（host breakdown）与两段（估算）图例共用色：对话蓝、工具紫、系统蓝灰
	assert.match(source, /COLOR_CONVERSATION = "var\(--color-context-conversation\)"/);
	assert.match(source, /COLOR_SYSTEM_TOOLS = "var\(--color-context-system-tools\)"/);
	assert.match(source, /COLOR_TOOLS = "var\(--color-context-tools\)"/);
	assert.match(source, /COLOR_SYSTEM = "var\(--color-context-system\)"/);
	// host breakdown 三段条：宽度 = percent × 份额 / breakdownTotal（dsh-web 同宽算法）
	assert.match(source, /breakdownSegments/);
	assert.match(source, /percent \* part\.tokens\) \/ breakdownTotal/);
	// 估算两段条：宽度按占 contextWindow 比例（与单段总占用条同一容器；
	// context 可能为 null（占位环）时 ?? 1 兜底，避免除零）
	assert.match(source, /segments\.conversation \/ \(context\?\.contextWindow \?\? 1\)/);
	assert.match(source, /segments\.systemTools \/ \(context\?\.contextWindow \?\? 1\)/);
	// 图例行：swatch + 文案 + 右侧 ~tokens（dsh rows 形态）
	assert.match(source, /t\("sessionContext\.conversation"\)/);
	assert.match(source, /t\("sessionContext\.systemTools"\)/);
	assert.match(source, /t\("sessionContext\.system"\)/);
	assert.match(source, /t\("sessionContext\.tools"\)/);
	assert.match(source, /size-2 flex-none rounded-\[2px\]/);
	assert.match(source, /~\{formatTokens\(segments\.conversation\)\}/);
	assert.match(source, /~\{formatTokens\(segments\.system\)\}/);
});

test("input/output token row drops arrows and keeps values on one line", () => {
	const surface = readFileSync("src/renderer/src/components/session/SurfaceComponents.tsx", "utf8");
	const meter = meterSource();
	// 标签已是「输入/输出 tokens」，数值不再套 ↑/↓（箭头加长字符串，且 `/ ↓` 会在窄面板折行）
	assert.match(surface, /label: t\("ctx\.detail\.tokens"\),\s*value: `\$\{formatCompact\(state\.inputTokens\)\} \/ \$\{formatCompact\(state\.outputTokens\)\}`,/);
	assert.doesNotMatch(surface, /↑ \$\{formatCompact\(state\.inputTokens\)\} \/ ↓/);
	// 详情数值禁止折行：tooltip 与上下文面板共用同一 builder 文案，窄宽下必须 nowrap
	assert.match(surface, /min-w-0 whitespace-nowrap text-right font-mono font-semibold tabular-nums text-popover-foreground/);
	assert.match(meter, /min-w-0 whitespace-nowrap text-right font-mono font-semibold tabular-nums text-foreground/);
});

test("panel reuses the SessionStatus detail builder and keeps compact action", () => {
	const source = meterSource();
	// 详情复用会话头部 SessionStatus 的构建器：两处明细语义一致（首字/耗时/tps 等）
	assert.match(source, /import \{ buildSessionStatusDetail \} from "\.\/SurfaceComponents"/);
	assert.match(source, /const detail = buildSessionStatusDetail\(\s*props\.state,/);
	assert.match(source, /props\.state\?\.cacheHitAveragePercent \?\? undefined,/);
	// 明细行与「最近一次回复」性能组分开渲染（不混读为会话均值）；
	// 2027-02 重构后圆环迁入输入框底栏，面板改为保留完整明细
	// （tokens/hitLatest 不再过滤——源码注释：避免用户从一行截断文本里猜数值）
	assert.match(source, /panelDetailRows\.map\(/);
	assert.match(source, /const panelDetailRows = detail\.detailRows;/);
	assert.doesNotMatch(source, /row\.label !== t\("ctx\.detail\.tokens"\)/);
	assert.match(source, /detail\.replyPerfRows\.map\(/);
	assert.match(source, /t\("ctx\.detail\.lastReply"\)/);
	// DSH 会话统计组（host sessionStats 投影；回合/墙钟/平均首字/生成速度）
	assert.match(source, /detail\.sessionStatRows\.map\(/);
	assert.match(source, /t\("ctx\.detail\.sessionStats"\)/);
	assert.match(source, /row\.emphasis \? " mt-1 border-t border-border\/70 pt-1"(?!\.) : ""/);
	// 旧的自实现三行（命中率/输入输出/费用）已删除，避免与 builder 重复
	assert.doesNotMatch(source, /sessionContext\.cacheHit/);
	assert.doesNotMatch(source, /sessionContext\.inputOutput/);
	assert.doesNotMatch(source, /sessionContext\.cost/);
	// 压缩按钮：从右上角紧凑徽章迁入面板底部；可用态/紧急色走 compactUiState
	assert.match(source, /t\("sessionContext\.compact"\)/);
	assert.match(source, /t\("sessionContext\.compacting"\)/);
	assert.match(source, /t\("sessionContext\.compactNotReady"\)/);
	assert.match(source, /compactUi\.urgency === "danger"\s*\?\s*"text-destructive/);
	assert.match(source, /compactUi\.urgency === "warn"\s*\?\s*"text-warning/);
	assert.match(source, /disabled=\{compactDisabled\}/);
	assert.match(source, /onClick=\{\(\) => \{/);
	assert.match(source, /showCompact = props\.onCompact !== undefined \|\|/);
	assert.match(source, /data-testid="session-context-compact"/);
});

test("panel re-anchors on scroll instead of closing during streaming", () => {
	const source = meterSource();
	// 定位逻辑抽成 positionPanel 供 layout effect 与滚动/resize 复用
	assert.match(source, /const positionPanel = useCallback\(\(\) => \{\s*const trigger = triggerRef\.current;/);
	// 滚动监听回调不再是「关闭面板」（旧行为：任何滚动/缩放都 setOpen(false)，
	// 流式渲染追底滚动会反复点开即关）
	assert.doesNotMatch(source, /const onViewportChange = \(\): void => setOpen\(false\);/);
	assert.doesNotMatch(source, /addEventListener\("scroll", onViewportChange, true\)/);
	// 改为重新锚定：capture 滚动 + rAF 合并 + 位置未变不重复 setState
	// （流式追底滚动每帧触发 scroll，trigger 固定时避免每帧 re-render）
	assert.match(source, /addEventListener\("scroll", reanchor, true\)/);
	assert.match(source, /requestAnimationFrame\(positionPanel\)/);
	// 格式化后单行且无尾逗号：只锁「位置未变则复用 prev」的比较语义。
	assert.match(source, /setPlacement\(\(prev\) => \(prev !== null && prev\.left === left && prev\.top === top \? prev : \{ left, top \}\)\);/);
	// 外点 / Escape 仍是唯一关闭途径（监听保持）
	assert.match(source, /addEventListener\("pointerdown", onPointerDown\)/);
	assert.match(source, /addEventListener\("keydown", onKeyDown\)/);
});

test("bottom bar keeps model and thinking together with independent one-click entries", () => {
	const source = bottomBarSource();
	// 2027-02 重构（07b7e164c keep context ring beside composer stats）：ContextMeter
	// 装配点从 composer-bottom-right 容器内迁到 ComposerArea，以 contextMeter prop
	// 注入 ComposerStatsLine（与统计行并排）；chip 容器仍在 ComposerComponents。
	const areaSource = readFileSync("src/renderer/src/components/session/ComposerArea.tsx", "utf8");
	assert.match(areaSource, /import \{ SessionContextMeter \} from "\.\/SessionContextMeter"/);
	// 装配点契约是「contextMeter prop 注入 SessionContextMeter 且带 backend」，不绑字数：
	// 组件长出的新 prop / 注释（ACP 分支）会不断撑大这一段，限额只会定期红一次。
	assert.match(areaSource, /contextMeter=\{[\s\S]*?<SessionContextMeter[\s\S]*?backend=\{usageBackend\}/);
	// 2027-02 底栏密度统一：右区与左区同一间距（gap-1 = 4px，原 gap-2 = 8px）
	assert.match(source, /composer-bottom-right ml-auto flex shrink-0 items-center gap-1/);
	const chip = readFileSync("src/renderer/src/components/session/ModelThinkingChip.tsx", "utf8");
	const host = readFileSync("src/renderer/src/components/session/ComposerPickerHost.tsx", "utf8");
	// 同一紧凑组合保留分隔点，两个入口各自直达目标，不再先弹二级导航菜单。
	assert.match(source, /<ModelThinkingChip\s/);
	assert.match(source, /thinkingControl=\{props\.thinkingControl\}/);
	assert.match(chip, /composer-bar-btn model-thinking/);
	assert.match(chip, /onClick=\{props\.onPickModel\}/);
	assert.match(chip, /aria-hidden="true">\s*·\s*<\/span>/);
	assert.match(chip, /\{props\.thinkingControl\}/);
	// 思考强度选择器：壳是受控 Popover（Radix Menu 劫持方向键、滑条键盘不可达），
	// 内部换成 EffortSlider（凹槽滑条 + 刻度点 + 名称切换 + 点阵流光 + 档位标签行）。
	// 提交时机：onOpenChange 必须走本地 handleOpenChange（关闭时统一提交），
	// 不能把 props.onOpenChange 直连——那样选择期间的每次变更都会立刻回写底栏。
	assert.match(chip, /<Popover\s+open=\{props\.open\} onOpenChange=\{handleOpenChange\}>/);
	assert.match(chip, /const handleOpenChange = \(next: boolean\) => \{/);
	// 中途不得提交：onPick 只在 handleOpenChange 的关闭分支出现一次。
	assert.equal((chip.match(/props\.onPick\(/g) ?? []).length, 1);
	assert.match(chip, /<EffortSlider/);
	const effortSlider = readFileSync("src/renderer/src/components/session/thinking-effort/EffortSlider.tsx", "utf8");
	assert.match(effortSlider, /role="slider"/);
	assert.match(effortSlider, /data-tick-value=\{step\.id\}/);
	assert.match(host, /<ThinkingLevelDropdown\s/);
	assert.doesNotMatch(host, /<ThinkingPicker\s/);
	// drill-in / CommandPickerDialog 二级导航不再回归；Popover 是新壳的合法载体，不在禁列。
	assert.doesNotMatch(chip, /drillIn|CommandPickerDialog/);
	// 旧的分离按钮（绿色思考、斜体模型）不再存在
	assert.doesNotMatch(source, /composer-bar-btn model flex h-7/);
	assert.doesNotMatch(source, /composer-bar-btn thinking h-7 max-w-\[10rem\]/);
});

test("context meter copy is present in both locale dictionaries", () => {
	assert.match(zh(), /"sessionContext\.used": "上下文已用 \{percent\}%"/);
	assert.match(en(), /"sessionContext\.used": "\{percent\}% of context used"/);
	for (const locale of [zh(), en()]) {
		assert.match(locale, /"sessionContext\.figures": "~\{used\} \/ \{window\}"/);
		assert.match(locale, /"sessionContext\.conversation":/);
		assert.match(locale, /"sessionContext\.systemTools":/);
		// host breakdown 三段图例文案（系统/工具/对话）
		assert.match(locale, /"sessionContext\.system":/);
		assert.match(locale, /"sessionContext\.tools":/);
		// 会话统计组文案（DSH sessionStats 投影）
		assert.match(locale, /"ctx\.detail\.sessionStats":/);
		assert.match(locale, /"ctx\.detail\.turnsSteps":/);
		assert.match(locale, /"ctx\.detail\.llmDuration":/);
		assert.match(locale, /"ctx\.detail\.toolDuration":/);
		assert.match(locale, /"ctx\.detail\.ttftAverage":/);
		// 命中/输入输出/费用行已并入共享明细构建器（ctx.detail.*），面板不再单独占用文案 key
		assert.doesNotMatch(locale, /"sessionContext\.cacheHit":/);
		assert.doesNotMatch(locale, /"sessionContext\.cacheHitAvg":/);
		assert.doesNotMatch(locale, /"sessionContext\.inputOutput":/);
		assert.doesNotMatch(locale, /"sessionContext\.cost":/);
		assert.match(locale, /"sessionContext\.compact":/);
		assert.match(locale, /"sessionContext\.compacting":/);
		assert.match(locale, /"sessionContext\.compactNotReady":/);
		assert.match(locale, /"sessionContext\.compactNotReadyHint":/);
	}
});

test("usage block is delegated to the shared ProviderUsageDetails with settings deep-link on failure", () => {
	const source = meterSource();
	// 圆球面板用量区块 = 共享 ProviderUsageDetails（与模型选择器展开区同一份数据源与视觉，
	// 本组件只决定「是否渲染」与「失败跳转」，不再自持 fetch/缓存/展示逻辑）
	assert.match(source, /import \{ ProviderUsageDetails \} from "\.\.\/app\/ProviderUsageDetails"/);
	assert.match(source, /<ProviderUsageDetails provider=\{provider\} backend=\{props\.backend\} onConfigureUsage=\{props\.backend === "acp" \? undefined : onConfigureUsage\} \/>/);
	// 失败态入口 = 跳「设置 → 配置管理 → 模型」并定位该供应商（openSettingsAtom 深链）
	assert.match(source, /openSettingsAtom/);
	assert.match(source, /configTab: "models", provider \}/);
	// 旧的「装 skill + 预填输入框」链路已整体删除（配置唯一入口在模型页）
	assert.doesNotMatch(source, /onInsertUsageProbePrompt/);
	assert.doesNotMatch(source, /installUsageSkill/);
	assert.doesNotMatch(source, /usageCache/);
});

test("picker shows usage inline on the provider group row; provider config pages keep the header badge", () => {
	const picker = bottomBarSource();
	// 用量回到「模型提供商」标题行右侧（trailing inline 单值位）：无数据/未启用时不渲染，
	// 所以标题行保持干净；backend 随会话后端透传（DSH 会话走 dsh 链路，不误查 pi 的 usage-probes.json）。
	assert.match(picker, /trailing=\{<ProviderUsageInline provider=\{provider\} variant="row" backend=\{props\.backend\} \/>\}/);
	assert.match(picker, /useProviderUsageBatchRefresh/);
	// 展开区不再挂用量明细块（明细在圆球面板；标题行只放单值位）。
	assert.doesNotMatch(picker, /ProviderUsageDetails/);
	assert.doesNotMatch(picker, /className="border-t-0 pt-1"/);
	// command-picker 仍保留 trailing 插槽（其他 picker 可能用）。
	const commandPicker = readFileSync("src/renderer/src/components/ui-shadcn/command-picker.tsx", "utf8");
	assert.match(commandPicker, /trailing\?: ReactNode/);
	// Pi 模型页：折叠卡片不再另开 h-9 底栏——模型数徽章 + 卡头用量徽标都收进标题行；
	// 展开体里的「用量」明细块（ProviderUsageDetails）仍不挂（卡头徽标已覆盖展示）；
	// 整行点击展开来自上游，卡头徽标常驻；模型/认证/DSH 三页统一。
	const modelsTab = readFileSync("src/renderer/src/config/ModelsTab.tsx", "utf8");
	assert.match(modelsTab, /ProviderUsageInline\s+provider=\{name\}\s+variant="card"/);
	assert.match(modelsTab, /UsageQueryEntryButton/);
	assert.match(modelsTab, /config\.count\.models/);
	assert.match(modelsTab, /cursor-pointer/);
	assert.match(modelsTab, /onClick=\{\(\) => props\.onToggleProvider\(name\)\}/);
	assert.doesNotMatch(modelsTab, /ProviderUsageDetails/);
	assert.doesNotMatch(modelsTab, /ProviderUsageRow/);
	assert.doesNotMatch(modelsTab, /leading=/);
	assert.match(modelsTab, /UsageQueryEntryButton/);
	const inlineSource = readFileSync("src/renderer/src/components/app/ProviderUsageInline.tsx", "utf8");
	assert.match(inlineSource, /variant: "row" \| "card"/);
	assert.doesNotMatch(inlineSource, /export function ProviderUsageFooter/);
	assert.doesNotMatch(inlineSource, /export function ProviderUsageRow/);
	assert.doesNotMatch(inlineSource, /provider-usage-configure-icon/);
	const entryButton = readFileSync("src/renderer/src/components/app/UsageQueryEntryButton.tsx", "utf8");
	// 「用量查询」按钮常驻：不再因内置识别命中而隐藏（认证页/模型卡片都要能看到这个图标与开关入口）。
	assert.doesNotMatch(entryButton, /useProviderUsageRecognized/);
	assert.match(entryButton, /provider-usage-configure-icon/);
	assert.match(entryButton, /BarChart3/);
	const authTab = readFileSync("src/renderer/src/config/AuthTab.tsx", "utf8");
	// 认证页卡片同样常驻徽章（只读展示，开关在右侧「用量查询」弹窗里），仍不挂详情块（详情在圆球/选择器展开区）。
	assert.match(authTab, /<ProviderUsageInline provider=\{name\} variant="card" \/>/);
	assert.doesNotMatch(authTab, /ProviderUsageDetails/);
	assert.doesNotMatch(authTab, /ProviderUsageRow/);
	assert.match(authTab, /UsageQueryEntryButton/);
	const dshCards = readFileSync("src/renderer/src/config/DshProviderCards.tsx", "utf8");
	// DSH 卡片徽章必须走 dsh 链路（配置/凭据都在 $DSH_HOME，不误读 pi 的 usage-probes.json）。
	assert.match(dshCards, /<ProviderUsageInline provider=\{entry\.key\} variant="card" backend="dsh" \/>/);
	assert.match(dshCards, /<ProviderUsageInline provider="deepseek" variant="card" backend="dsh" \/>/);
	assert.doesNotMatch(dshCards, /ProviderUsageDetails/);
	assert.match(dshCards, /config\.dsh\.modelsCount/);
	assert.doesNotMatch(dshCards, /ProviderUsageRow/);
	assert.match(dshCards, /UsageQueryEntryButton/);
	// 旧胶囊徽标组件已删除（现行样式不用胶囊）
	assert.equal(existsSync("src/renderer/src/components/app/ProviderUsageBadge.tsx"), false);
});

test("provider usage inline stays silent when usage is not enabled", () => {
	const source = readFileSync("src/renderer/src/components/app/ProviderUsageInline.tsx", "utf8");
	// 未开启/失败/不支持 → 不渲染任何文案（查不到就不显示），底部行组件已删除、无空占位。
	assert.doesNotMatch(source, /provider-usage-not-enabled/);
	assert.doesNotMatch(source, /provider-usage-footer-configure/);
	assert.doesNotMatch(source, /空占位/);
});

test("recognized usage badge keeps its label separated from the hint", () => {
	const source = readFileSync("src/renderer/src/config/UsageProbeConfigDialog.tsx", "utf8");
	const badgeSection = source.match(/\{hintKey && \([\s\S]*?\n\s*\)\}/)?.[0] ?? "";
	// 徽标文字按单行盒渲染，并与下一行说明保持明确间距，避免高字号/主题切换时叠字。
	assert.match(badgeSection, /text-micro leading-none tracking-wide/);
	// 徽标与说明同行布局：水平 flex + 明确间距，既防叠字又防 flex-col cross-axis stretch
	// 把徽标拉成整行宽的「大灰杠」（用户截图里的视觉 bug）。
	assert.match(badgeSection, /flex items-center gap-2/);
	// 徽标必须显式禁止在 flex 轴上收缩/拉伸，保持内容宽。
	assert.match(badgeSection, /inline-flex shrink-0/);
	assert.doesNotMatch(badgeSection, /flex flex-col/);
});

test("provider usage inline keeps no bottom row footprint", () => {
	const source = readFileSync("src/renderer/src/components/app/ProviderUsageInline.tsx", "utf8");
	// 底部行组件（ProviderUsageRow）已随三处页面迁移删除：无 justify-end/h-9 底栏残留。
	assert.doesNotMatch(source, /export function ProviderUsageRow/);
	assert.doesNotMatch(source, /justify-end/);
	assert.doesNotMatch(source, /h-9/);
});

test("usage probe dialog separates title from enable row", () => {
	const source = readFileSync("src/renderer/src/config/UsageProbeConfigDialog.tsx", "utf8");
	// 标题与启用开关是两个视觉层级，标题下必须保留稳定的呼吸间距。
	assert.match(source, /<DialogHeader className="px-5 pt-4 pb-2">/);
});

test("usage probe dialog lives outside all TabsContent (tab switch must not unmount it)", () => {
	// 回归契约：弹窗曾放在 config:models TabsContent 内，Radix Tabs 默认卸载非激活内容，
	// 导致切到认证 tab / DSH 页时弹窗被卸载、点击柱状图按钮「没反应」。
	const configModal = configModalSource;
	const tabsClose = configModal.lastIndexOf("</Tabs>");
	const dialog = configModal.indexOf("<UsageProbeConfigDialog");
	assert.ok(tabsClose > 0 && dialog > tabsClose, "用量查询弹窗必须挂在最外层 Tabs（Pi/DSH 分页）之外");
});

test("ProviderUsageDetails renders each usage window as a labeled progress row", () => {
	const source = readFileSync("src/renderer/src/components/app/ProviderUsageDetails.tsx", "utf8");
	// 多窗口分支优先命中（windows.length > 0 在普通 credits 分支之前）
	assert.match(source, /windows\.length > 0 \? \(/);
	// 每个窗口一行：label（5h/周）+ 进度条 + 百分比 + 剩余小字
	// 窗口 label 走 providerUsageDisplay.usageWindowLabelText 统一映射
	// （与 inline 多段行同源；内置 key 统一 i18n，未知 key 原样展示）
	assert.match(source, /usageWindowLabelText\(window\.key, t\)/);
	assert.match(source, /t\("sessionContext\.usageWindowRemaining", \{ n: formatAmount\(remaining\) \}\)/);
	// 用超封顶 100、≥90% 红字警示（与 periods 同判断）
	// 封顶与 used 缺失时 total-remaining 反推都由 providerUsageDisplay.usageWindowPercent 负责（#380），
	// 面板只做四舍五入取整——两处各算一份正是「详情面板恒显示 —」的根因。
	assert.match(source, /usageWindowPercent\(window\)/);
	assert.match(source, /pct != null && pct >= 90/);
});

test("usage windows copy is present in both locale dictionaries", () => {
	for (const locale of [zh(), en()]) {
		assert.match(locale, /"sessionContext\.usageWindowFiveHour":/);
		assert.match(locale, /"sessionContext\.usageWindowWeekly":/);
		assert.match(locale, /"sessionContext\.usageWindowRemaining":/);
	}
	assert.match(zh(), /"sessionContext\.usageWindowFiveHour": "5小时"/);
	assert.match(en(), /"sessionContext\.usageWindowFiveHour": "5h"/);
});

// 圆环常驻：无 capacity 数据（会话未运行/模型切换瞬间）也渲染 0% 占位环，
// 面板内容降级为「暂不可用」，不再整环隐藏（用户要求非激活会话也要常驻）。
test("meter stays visible without capacity: placeholder ring + unavailable panel", () => {
	const source = meterSource();
	// percent 兜底 0：环照画（strokeDasharray 按 percent 计算），不 return null
	assert.match(source, /const percent = context\?\.percent \?\? 0;/);
	assert.doesNotMatch(source, /if \(context === null\) return null/);
	// 面板标题走 reading（占位时显示 unavailable 文案），figures 仅在可用时渲染
	assert.match(source, /<span className="text-text-tertiary" title=\{t\("sessionContext\.usageHint"\)\}>[\s\S]*?\{reading\}[\s\S]*?<\/span>/);
	assert.match(source, /\{available && figures !== undefined && /);
	// 不再因 capacity 消失自动关闭面板
	assert.doesNotMatch(source, /if \(!available && open\) setOpen\(false\)/);
	// 面板定位/外点/滚动监听不再受可用性限制
	assert.doesNotMatch(source, /if \(!open \|\| !available\) return;/);
	// 占用条/图例在无可用时隐藏；压缩按钮无数据时传 undefined → compactUiState not ready（禁用）
	assert.match(source, /\{available && segments !== null && \(/);
	assert.match(source, /t\("sessionContext\.unavailable"\)/);
});

test("placeholder copy is present in both locale dictionaries", () => {
	assert.match(zh(), /"sessionContext\.unavailable": "上下文数据暂不可用"/);
	assert.match(en(), /"sessionContext\.unavailable": "Context data unavailable"/);
});

test("usage provider falls back to session/default model so idle sessions can still probe usage", () => {
	const meterSource = readFileSync(meterPath, "utf8");
	// 非激活会话没有 runtime state，组件用会话记录/默认 model 推导的 provider 兜底查用量；
	// ACP 链路只认 fallbackProvider（由 ComposerArea 传入支持配额探测的工具 id），不把 state.provider="acp" 当 pi 供应商查。
	assert.match(meterSource, /fallbackProvider\?: string/);
	assert.match(meterSource, /const provider = props\.backend === "acp" \? props\.fallbackProvider\?\.trim\(\) \|\| undefined : props\.state\?\.provider\?\.trim\(\) \|\| props\.fallbackProvider\?\.trim\(\) \|\| undefined;/);
	// 用量查询不依赖 agent 运行（注释里明示设计意图）
	assert.match(meterSource, /用量查询不依赖 agent 运行/);
});

test("ProviderUsageDetails renders grouped Antigravity windows with progress bars and reset countdowns", async () => {
	const { createElement } = await import("react");
	const { renderToStaticMarkup } = await import("react-dom/server");
	const display = loadTsCommonJs("src/renderer/src/utils/providerUsageDisplay.ts");
	const dict = {
		"sessionContext.usageHeader": "用量",
		"sessionContext.usageWindowFiveHour": "5小时",
		"sessionContext.usageWindowWeekly": "周",
		"sessionContext.usageResetSoon": "即将重置",
		"sessionContext.usageResetMinutes": "{m}分后",
		"sessionContext.usageResetHours": "{h}时后",
		"sessionContext.usageResetHoursMinutes": "{h}时{m}分后",
		"sessionContext.usageResetDays": "{d}天后",
		"sessionContext.usageResetDaysHours": "{d}天{h}时后",
		"sessionContext.usageResetAtHint": "重置时间：{time}",
		"config.usage.refresh": "刷新",
		"config.usage.timeJustNow": "刚刚",
	};
	const t = (key, params = {}) => (dict[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? ""));
	const future5h = new Date(Date.now() + 4 * 3_600_000 + 30 * 60_000 + 30_000).toISOString();
	const futureWeek = new Date(Date.now() + 36 * 3_600_000 + 30_000).toISOString();
	const { ProviderUsageDetails } = loadTsCommonJs("src/renderer/src/components/app/ProviderUsageDetails.tsx", {
		stubs: {
			"../../i18n": { t },
			"../../utils/providerUsageDisplay": display,
			"../../hooks/useProviderUsage": {
				useProviderUsageEntry: () => ({
					status: "ready",
					fetchedAt: Date.now(),
					result: {
						success: true,
						kind: "credits",
						credits: {
							windows: [
								{ key: "fiveHour", group: "Gemini Models", groupDescription: "Gemini 4 Neon", percent: 94, resetsAt: future5h },
								{ key: "weekly", group: "Gemini Models", groupDescription: "Gemini 4 Neon", percent: 29, resetsAt: futureWeek },
								{ key: "fiveHour", group: "Claude and GPT models", groupDescription: "Claude Opus 5.5", percent: 0 },
							],
						},
					},
				}),
				useProviderUsageState: () => undefined,
				useProviderUsageRefresh: () => () => undefined,
			},
		},
	});
	const html = renderToStaticMarkup(createElement(ProviderUsageDetails, { provider: "tool-agy-1", backend: "acp" }));
	assert.match(html, /Gemini Models/);
	assert.match(html, /Claude and GPT models/);
	// 即使 ≥90%（94% 告警态）重置倒计时仍展示
	assert.match(html, /94%/);
	assert.match(html, /4时30分后/);
	assert.match(html, /29%/);
	assert.match(html, /1天12时后/);
	assert.match(html, /0%/);
	// ACP 不出现「用量查询未开启」
	assert.equal(html.includes("config.usage.notEnabled"), false);
});
