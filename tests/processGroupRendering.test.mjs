import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { processDisclosureSample } from "./helpers/processDisclosureSample.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";

// Guard UI roles and the shared viewport wiring. Projection and mounted-window budgets
// are exercised in processFoldScroll.test.mjs and process-layout.spec.ts.

const groupSource = readFileSync("src/renderer/src/components/session/turn/ProcessGroupHead.tsx", "utf8");
const storedToolSource = readFileSync("src/renderer/src/components/session/timeline/StoredToolTimeline.tsx", "utf8");
const legacyContext = readFileSync("src/renderer/src/components/session/turn/processGroupScrollContext.ts", "utf8");
const disclosureSource = readFileSync("src/renderer/src/components/session/timeline/useTimelineDisclosure.ts", "utf8");
const foldSource = readFileSync("src/renderer/src/components/session/timeline/SessionTimelineViewport.tsx", "utf8");
const collapseSource = readFileSync("src/renderer/src/components/session/turn/ProcessCollapseButton.tsx", "utf8");

/** WCAG 相对亮度 → 该色对白底的对比度。把「组头静止色必须过 AA」写成可执行断言，而不是注释里的口头承诺。 */
function contrastOnWhite(hex) {
	const channel = (v) => {
		const s = v / 255;
		return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	};
	const luminance = 0.2126 * channel(Number.parseInt(hex.slice(1, 3), 16)) + 0.7152 * channel(Number.parseInt(hex.slice(3, 5), 16)) + 0.0722 * channel(Number.parseInt(hex.slice(5, 7), 16));
	return 1.05 / (luminance + 0.05);
}
const turnRowSource = readFileSync("src/renderer/src/components/session/turn/TurnRow.tsx", "utf8");
const projectionSource = readFileSync("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts", "utf8");

test("过程组组头必须全宽：占满内容列，不许按文字宽度收缩", () => {
	// 取组头 <button> 的开标签（到 aria-expanded 为止），只看它的 class
	const header = groupSource.match(/<button[\s\S]{0,600}?aria-expanded=\{props\.open\}/)?.[0] ?? "";
	assert.ok(header.length > 0, "组头 button 必须存在且带 aria-expanded");
	assert.match(header, /w-full/);
	assert.doesNotMatch(header, /inline-flex/);
	assert.doesNotMatch(header, /self-start/);
	assert.doesNotMatch(header, /align-self/);
	assert.doesNotMatch(header, /w-fit/);
});

test("process group heads delegate disclosure to the shared viewport", () => {
	const { model, toolRow, groupRow, executionRow } = processDisclosureSample(loadTsCommonJs("src/renderer/src/components/app/AppUtils.ts").groupToolMessages, loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts").projectStoredHistory);
	const { projectTimelineRows } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineVisibleRows.ts");
	const opened = projectTimelineRows(model.tree, new Set([executionRow, groupRow]));
	assert.equal(opened.find((r) => r.id === toolRow).depth, 2);
	assert.match(foldSource, /<StoredToolTimeline\b/);
	assert.match(storedToolSource, /<FlatTimelineTree\b/);
	assert.doesNotMatch(groupSource, /CollapseMotion|forceMount/);
});

test("the unified row tree owns execution disclosure and preserves final-answer placement", () => {
	const { model, toolRow, groupRow, executionRow } = processDisclosureSample(loadTsCommonJs("src/renderer/src/components/app/AppUtils.ts").groupToolMessages, loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts").projectStoredHistory);
	const answer = model.byMessage.get("answer");
	assert.equal(model.tree.parentOf(answer), null);
	assert.equal(model.material.get(answer).outcome.execution, executionRow);
	assert.match(projectionSource, /groupTurnProcess\(display\)/);
	assert.match(foldSource, /<ProcessGroupHead/);
	assert.match(foldSource, /<StoredToolTimeline/);
	assert.match(foldSource, /<ProcessCollapseButton/);
	assert.match(collapseSource, /execution-summary-collapse/);
	assert.match(turnRowSource, /<FinalAnswer/);
	assert.doesNotMatch(turnRowSource, /<ProcessFold|<CollapsibleContent/);
});

test("shared viewport reuses the reasoning, tool and diagnostic cards", () => {
	const { model, toolRow, groupRow, executionRow } = processDisclosureSample(loadTsCommonJs("src/renderer/src/components/app/AppUtils.ts").groupToolMessages, loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts").projectStoredHistory);
	const tool = model.material.get(toolRow);
	assert.equal(tool.message.meta.toolName, "read");
	assert.equal(tool.message.text, "result");
	for (const card of ["ThinkingStep", "ThinkingBlock", "ToolCard", "RetryStep", "ErrorStep"]) {
		assert.match(foldSource, new RegExp("<" + card + "\\b"));
	}
	assert.match(foldSource, /<InterimAnswer\s+mode="live"/);
});

test("manual run disclosure is owned by the shared history viewport", () => {
	const { model, toolRow, groupRow, executionRow } = processDisclosureSample(loadTsCommonJs("src/renderer/src/components/app/AppUtils.ts").groupToolMessages, loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts").projectStoredHistory);
	const { projectTimelineRows } = loadTsCommonJs("src/renderer/src/components/session/timeline/timelineVisibleRows.ts");
	const visible = (expanded) => projectTimelineRows(model.tree, new Set(expanded)).map((r) => r.id);
	assert.ok(!visible([]).includes(groupRow));
	assert.ok(visible([executionRow]).includes(groupRow));
	assert.ok(!visible([executionRow]).includes(toolRow));
	assert.match(disclosureSource, /const \[manual, setManual\] = useAtom\(readScope\(branchKey\)\)/);
	assert.match(disclosureSource, /setManual\(\(previous\) => \(previous\.size \? new Set<RowId>\(\) : previous\)\)/);
	assert.match(foldSource, /setOpen\(\(before\) =>/);
});

test("组头不得小于组体里的行（用户反馈：容器比内容小 = 层级倒置）", () => {
	// 成员行是 text-chat-row（正文 −2px，默认 13px）/ min-h-7。组头若退回界面轨道的 caption(12px)
	// + 固定 h-6/h-7，就会出现「容器比内容还小」的倒置（用户原话"组头偏小"）。
	const header = groupSource.match(/data-process-group-head=""[\s\S]{0,700}?aria-expanded=/)?.[0] ?? "";
	assert.ok(header.length > 0, "组头 button 必须带 data-process-group-head 锚点");
	const cls = header.match(/className="([^"]+)"/)?.[1]?.split(/\s+/) ?? [];
	assert.ok(cls.includes("text-chat-row"), "组头字号必须与成员行同档（会话正文 −2px）");
	assert.ok(cls.includes("min-h-7"), "组头高度必须与成员行同档");
	assert.ok(!cls.includes("h-7") && !cls.includes("h-6"), "不得用固定高度：字号放大后会裁切行");
	assert.ok(!cls.includes("text-caption") && !cls.includes("text-control"), "不得退回界面字号轨道");
});

// 过程层字号轨道（2026-08 用户要求：组头 / 工具调用 / 思考全部跟进「会话正文字号」）。
// 原先是挂在界面轨道（text-control / -caption / -micro）上的固定值——用户调大正文时过程行不变大，
// 而这既违反可访问性（用户调大字号就是因为看不清），又和已确立的「降权只走颜色/字重、不靠缩小字号」
// 原则冲突。现在改为从 --font-size-chat 派生三档，层级由固定偏移量保证。
// 这条守卫防两类回归：(1) 有人图省事把某行改回界面轨道 class；
// (2) 偏移量被改坏，导致「正文 > 标题 > 详情 > 徽章」的层阶不再成立。
test("过程层字号派生自会话正文：解析间距变量后仍保持标题和详情两档", () => {
	const css = readFileSync("src/renderer/src/styles/foundation.css", "utf8");
	const spaces = new Map([...css.matchAll(/(--space-\d+):\s*(\d+px);/g)].map(([, key, value]) => [key, value]));
	const foundation = css.replace(/var\((--space-\d+)\)/g, (raw, key) => spaces.get(key) ?? raw);
	const offsetOf = (tier, floor) => {
		const m = foundation.match(new RegExp(`--font-size-chat-${tier}:\\s*max\\(\\s*${floor}px\\s*,\\s*calc\\(\\s*var\\(--font-size-chat\\)\\s*-\\s*(\\d+)px\\s*\\)\\s*\\)`));
		return m ? Number(m[1]) : null;
	};
	const rowOff = offsetOf("row", 13);
	const detailOff = offsetOf("detail", 12);
	assert.deepEqual([rowOff, detailOff], [2, 4], "两档偏移必须是 2 / 4（恒定 2px 步长）");
	assert.doesNotMatch(foundation, /--font-size-chat-micro:/, "过程层只保留两档：徽章并入详情档，不再有第三档");

	// 会话正文必须是 4 档、等距 2px（旧的 5 档 14/15/16/18/20 里有 1px 步长，相邻档肉眼分不出）
	const load = createTsSandbox({ stubs: { "../../themeAppearance": {}, "../../../../shared/themeSchedule": {}, "../../i18n": {}, "./appearanceTransition": {}, "./videoWallpaper": {} } });
	const { applyFontSizeAttributes } = load("src/renderer/src/hooks/appearance/useAppAppearance.ts");
	const chatSizes = ["compact", "medium", "large", "xlarge"].map((chatFontSize) => {
		const root = { dataset: {} };
		applyFontSizeAttributes(root, { fontSize: "medium", uiFontSize: "compact", chatFontSize });
		const rule = foundation.split(`:root[data-chat-font-size="${root.dataset.chatFontSize}"]`)[1]?.split("}")[0];
		return Number(rule?.match(/--font-size-chat:\s*(\d+)px/)?.[1]);
	});
	assert.deepEqual(chatSizes, [14, 16, 18, 20], "字号档位必须是紧凑 14 / 中 16 / 大 18 / 特大 20");

	for (const chat of chatSizes) {
		// 与 CSS 的 max() 下限保护一致：小档位下不继续缩
		const row = Math.max(13, chat - rowOff);
		const detail = Math.max(12, chat - detailOff);
		assert.ok(detail < row && row < chat, `正文 ${chat}px 时层阶必须成立（得到 标题 ${row} / 详情 ${detail}）`);
	}

	// 行高必须用无单位倍率（固定 px 行高会在大档位下压扁文字）
	for (const tier of ["row", "detail"]) {
		assert.match(foundation, new RegExp(`--line-height-chat-${tier}:\\s*[\\d.]+\\s*;`), `--line-height-chat-${tier} 必须是倍率而非固定 px`);
	}
});

test("过程层组件不得回退到界面字号轨道", () => {
	// TimelineEventCards 只扫思考行相关行：该文件还渲染通知/诊断卡片，它们不在本次范围内。
	const wholeFiles = {
		"ToolCallComponents.tsx": "src/renderer/src/components/session/ToolCallComponents.tsx",
		"RetryStep.tsx": "src/renderer/src/components/session/turn/RetryStep.tsx",
		"ErrorStep.tsx": "src/renderer/src/components/session/turn/ErrorStep.tsx",
		"ProcessGroupHead.tsx": "src/renderer/src/components/session/turn/ProcessGroupHead.tsx",
		"SessionTimelineViewport.tsx": "src/renderer/src/components/session/timeline/SessionTimelineViewport.tsx",
		"TurnRow.tsx": "src/renderer/src/components/session/turn/TurnRow.tsx",
	};
	for (const [name, path] of Object.entries(wholeFiles)) {
		const src = readFileSync(path, "utf8");
		const bad = src.match(/\btext-(control|caption|micro)\b/g) ?? [];
		assert.deepEqual(bad, [], `${name} 不得再用界面轨道字号 class，应使用 text-chat-row / text-chat-detail / text-chat-micro`);
	}
	// 已有的界面轨道字号 token 也不得出现在过程层的 legacy CSS 里
	const timelineCss = readFileSync("src/renderer/src/styles/timeline.css", "utf8");
	const processCss = timelineCss.match(/\.(execution-summary-(toggle|collapse)|thinking-card|responding-indicator|tool-card-kind|tool-activity-copy|ask-question-card|ask-inline-bar)[\s\S]{0,120}?\{[^}]*\}/g) ?? [];
	assert.ok(processCss.length > 0, "必须能匹配到过程层 legacy 规则");
	for (const block of processCss) {
		assert.doesNotMatch(block, /var\(--font-size-(control|caption|micro)\)/, `过程层 legacy 规则不得再用界面轨道字号：\n${block.slice(0, 120)}`);
	}
});

// 组头「自重」契约（2026-08 用户两轮反馈的产物）：
//   第一次「组头偏小」→ 尺寸不得小于成员行（下一条测试钉住字号/高度）；
//   第二次「组头喧宾夺主，比中间回复还重」→ 降权**只能走颜色/填充**，而且静止色仍须过 WCAG AA。
// 注意中间回复本来就更大（text-chat 15px / text-primary，组头是 13px）：组头抢戏靠的是
// 「全场唯一实心色块 + 600 字重 + 一轮里重复出现」这三件事，所以守卫防的是把它们加回去。
test("组头不得靠填充/字号抢戏：无实心色块 + 静止降色且仍过 WCAG AA", () => {
	// ① 不填色：类别图标方块（size-[22px] 那个 span）不得有任何 bg- 填充
	const chip = groupSource.match(/size-\[22px\][\s\S]{0,300}?<Icon/)?.[0] ?? "";
	assert.ok(chip.length > 0, "必须能找到类别图标方块（size-[22px] → <Icon>）");
	assert.doesNotMatch(chip, /\bbg-/, "① 类别图标方块不得有底色填充——那曾是整屏唯一的实心块");
	assert.match(chip, /--color-tool/, "运行中仍须保留工具身份色图标，作为「正在跑」的信号");

	// ④ 静止降色：tertiary → hover secondary；不得改用 opacity 压暗
	const headerTag = groupSource.match(/<button[\s\S]{0,900}?aria-expanded=\{props\.open\}/)?.[0] ?? "";
	assert.ok(headerTag.length > 0, "必须能找到组头 button 开标签");
	assert.match(headerTag, /text-text-tertiary/, "④ 组头静止色应为 text-tertiary（比 secondary 退后一档）");
	assert.match(headerTag, /hover:text-text-secondary/, "hover 应回到 secondary");
	assert.doesNotMatch(headerTag, /hover:text-text-primary/);
	assert.doesNotMatch(headerTag, /\bopacity-\d/, "④ 不得用 opacity 淡化：会把静态对比度压到 AA 以下（实测约 2.87:1）");

	// ② 降字重：组头曾是整轮唯一的 600（胶囊/过程行/正文分别是 500/400/400）→ 降到 500
	assert.match(headerTag, /font-medium/, "② 组头字重应为 500（font-medium）");
	assert.doesNotMatch(headerTag, /font-semibold/, "② 组头不得回到 600——那会是整轮最粗的一行，重新喧宾夺主");
	assert.doesNotMatch(headerTag, /hover:font-/, "② hover 不改字重（宽度变化会导致行内 chevron 抖动）");

	// 静止色对白底的对比度必须 ≥ 4.5:1（AGENTS.md：浅色档必须够深才能过 AA）
	const foundation = readFileSync("src/renderer/src/styles/foundation.css", "utf8");
	const tertiaryHex = foundation.match(/--color-text-tertiary:\s*(#[0-9a-fA-F]{6})/)?.[1] ?? "";
	assert.ok(tertiaryHex, "必须能读到亮色主题的 --color-text-tertiary");
	const ratio = contrastOnWhite(tertiaryHex);
	assert.ok(ratio >= 4.5, `--color-text-tertiary(${tertiaryHex}) 对白底仅 ${ratio.toFixed(2)}:1，低于 WCAG AA 4.5:1——组头静止色不能用比它更浅的 token`);
});

test("运行中组头报「正在」必须用当前工具类别，不能用整组摘要", () => {
	// 2026-08 审计：组内从搜索切到读取后，用摘要（topActivityKinds 首位）会写「正在搜索代码」，
	// 而右侧实时详情（lastToolLoadingLabel）已是「正在读取 main.ts」——同一行自相矛盾。
	assert.match(groupSource, /props\.running \? lastRunningTool\(props\.group\.members\) : undefined/);
	assert.match(groupSource, /runningTool \? toolActivityCategory\(getToolName\(runningTool\)\) : undefined/);
	assert.match(groupSource, /const runningLabel = props\.running \? runningGroupLabel\(runningKind\) : ""/);
	// 已结束的组仍是摘要（doneLabel），不能改成最后一个工具
	assert.match(groupSource, /const doneLabel = props\.running \? "" : doneGroupLabel\(props\.group\)/);
	// 详情与类别必须消费同一个调用，不能各自取数组末项。
	assert.match(groupSource, /lastToolDetail\(runningTool\)/);
});

test("both source paths provide a group anchor for the shared viewport", () => {
	const { model, toolRow, groupRow, executionRow } = processDisclosureSample(loadTsCommonJs("src/renderer/src/components/app/AppUtils.ts").groupToolMessages, loadTsCommonJs("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts").projectStoredHistory);
	assert.equal(model.material.get(groupRow).group.id.length > 0, true);
	assert.equal(model.tree.parentOf(executionRow), null);
	assert.match(groupSource, /data-process-group-head=""/);
	assert.match(foldSource, /data-process-group-id=\{row\.group\.id\}/);
	assert.match(storedToolSource, /data-process-group-id=\{content\.kind === "group" \? content\.group\.groupId/);
	assert.match(foldSource, /running=\{id === liveGroup\}/);
});

test("回到底部按钮不能被 aria-hidden 父层从辅助技术中隐藏", () => {
	const source = readFileSync("src/renderer/src/components/session/SessionSurfaceStage.tsx", "utf8");
	assert.match(source, /data-scroll-to-bottom=""/);
	assert.doesNotMatch(source, /<div\s+className="pointer-events-none absolute inset-0 z-20"\s+aria-hidden="true"/);
});

test("组头实时详情必须在组体收起时才显示，避免与组内的运行中行重复", () => {
	// 复现的原问题（2026-11 用户截图）：组头在运行中会追加「· 正在执行 <命令>…」，
	// 展开后组体里那条运行中的工具行本来就是「执行 <同一命令>」，同一行样式一屏出现两次；
	// 长命令还会铺满整行、把右侧 chevron 挤到边缘。
	//
	// 规则：详情只服务「收起时看不到组体」这一种情况 → 必须同时满足 running 且 !open。
	const detailLine = groupSource.match(/const detail = [^;]+;/)?.[0] ?? "";
	assert.ok(detailLine.length > 0, "必须能找到组头实时详情的派生语句");
	assert.match(detailLine, /props\.running/, "详情仍只在运行中才有意义");
	assert.match(detailLine, /!props\.open/, "展开后必须不再报详情（组体内已有同一行）");
	// 组头渲染侧只认 detail：不得绕过它直接调 lastToolDetail
	const header = groupSource.match(/data-process-group-head=""[\s\S]*?<\/button>/)?.[0] ?? "";
	assert.ok(header.length > 0, "必须能找到组头 button");
	assert.doesNotMatch(header, /lastToolDetail/, "组头只能消费 detail，不得绕过收起判定直接取实时短语");
});

test("组头实时详情只取作用对象，且标签不参与收缩", () => {
	// 复现的原问题（2026-11 用户截图）：「等待你的操作 · 正在ask_question...」「正在运行命令 · 正在执行 <长命令>」
	// 1) 类别标签已经说了在做什么，详情再拼一个「正在…」是同一句两个「正在」；
	//    ask_question 这类没有可读参数的，详情就只剩原始工具名，纯噪声。
	// 2) 标签与详情都带 min-w-0 时两者会一起收缩，长命令下标签被压成省略号，
	//    读起来像「详情盖住了标签」。改成：标签 shrink-0 永远完整，详情单独吃剩余宽度并尾部截断。
	const helper = groupSource.match(/function lastToolDetail[\s\S]*?\n\}/)?.[0] ?? "";
	assert.ok(helper.length > 0, "必须能找到 lastToolDetail");
	assert.match(helper, /\.object/, "详情取作用对象（命令/路径/查询词）");
	assert.doesNotMatch(helper, /\.loadingLabel/, "详情不得再拼 loadingVerb，否则与类别标签重复");

	const header = groupSource.match(/data-process-group-head=""[\s\S]*?<\/button>/)?.[0] ?? "";
	const label = header.match(/<ShimmerText[\s\S]{0,200}?\/>/)?.[0] ?? "";
	assert.ok(label.length > 0, "组头运行中分支必须有 ShimmerText 标签");
	assert.match(label, /shrink-0/, "标签不得参与收缩（长命令不得把状态词压成省略号）");
	const detailSpan = header.match(/<span[^>]*\{detail\}[^>]*>/) ?? header.match(/<span[^>]*font-mono[^>]*>/);
	const detailClass = detailSpan?.[0] ?? "";
	assert.ok(detailClass.length > 0, "组头必须有等宽详情 span");
	assert.match(detailClass, /flex-\[1_1_auto\]/, "详情吃剩余宽度");
	assert.match(detailClass, /truncate/, "详情单行尾部截断（溢出不得压到标签）");
});
