import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const turnRow = readFileSync("src/renderer/src/components/session/turn/TurnRow.tsx", "utf8");
// 轮尾「耗时 + 模型」那一行 2026-10 抽成 TurnRowActions（TurnRow 越过单文件红线必须拆分）：
// 模型标签的落点随之内移，"排在耗时之后"这条顺序断言改在组装处检查。
const actions = readFileSync("src/renderer/src/components/session/turn/TurnRowActions.tsx", "utf8");
const header = readFileSync("src/renderer/src/components/session/turn/TurnAuthorHeader.tsx", "utf8");
const backendMark = readFileSync("src/renderer/src/components/session/SessionSourceBadge.tsx", "utf8");
const timeline = readFileSync("src/renderer/src/components/session/SessionMessageTimeline.tsx", "utf8");

test("desktop timeline always mounts a Pi/DSH author header, not DSH-only text", () => {
	const { TurnAuthorHeader } = loadTsCommonJs("src/renderer/src/components/session/turn/TurnAuthorHeader.tsx", {
		stubs: { jotai: { useAtomValue: () => [] }, "../../../atoms": {}, "../../../i18n": { t: (key) => key }, "../TimelineFormat": { formatTime: (ms) => String(ms) }, "../../ui-shadcn/avatar": { Avatar: "div", AvatarFallback: "span" }, "../SessionSourceBadge": { PiLogo: "pi-logo", DshLogo: "dsh-logo" } },
	});
	for (const backend of ["pi", "dsh"]) {
		const { props } = TurnAuthorHeader({ backend, endedAt: 456 });
		const [avatar, time] = props.children;
		assert.equal(props["data-turn-author"], backend);
		assert.equal(props["aria-label"], "sessionBackend." + backend);
		assert.equal(avatar.props.children.props.children.type, backend + "-logo");
		assert.equal(time.props.children, "456");
	}
	const viewport = readFileSync("src/renderer/src/components/session/timeline/SessionTimelineViewport.tsx", "utf8");
	assert.match(viewport, /if \(row\?\.kind === "author"\)\s*return \([\s\S]*?<TurnAuthorHeader backend=\{backend\} acpToolId=\{acpToolId\} endedAt=\{row\.run\.endedAt\} \/>/);
	assert.doesNotMatch(viewport, /backend === "dsh" &&[\s\S]{0,90}<TurnAuthorHeader/);
	assert.doesNotMatch(viewport, /sessionBackend\.dsh/);
});

test("TurnAuthorHeader uses shadcn Avatar logos without a visible name", () => {
	assert.match(header, /from "\.\.\/\.\.\/ui-shadcn\/avatar"/);
	assert.match(header, /<Avatar title=\{name\}/);
	assert.match(header, /<AvatarFallback/);
	assert.match(header, /<PiLogo/);
	assert.match(header, /<DshLogo/);
	assert.match(header, /data-turn-author=\{backend\}/);
	// 缺省按 pi 处理，兼容旧调用方不传 backend
	assert.match(header, /props\.backend \?\? "pi"/);
	// 名称只给读屏/悬停，不再跟在 logo 旁边当可见署名
	assert.match(header, /aria-label=\{name\}/);
	assert.match(header, /sessionBackend\.pi/);
	assert.match(header, /sessionBackend\.dsh/);
	// ACP 回复头不能冒充 pi：按会话绑定的工具显示各家品牌 logo（工具已删则回退通用终端图标），
	// 名称同理回退通用名「ACP」（用户反馈：只给通用终端图标分不清是哪个 CLI 在回答）
	assert.match(header, /isAcp \? <AcpToolLogo tool=\{acpTool\}/);
	assert.match(header, /acpTool\?\.name \?\? t\("sessionBackend\.acp"\)/);
	assert.match(header, /acpToolId\?: string/);
	// 工具 id 必须从会话记录一路传到行头（中间断一环就退化成通用图标）
	assert.match(timeline, /acpToolId=\{session\?\.acpToolId\}/);
	assert.match(header, /sessionBackend\.acp/);
	assert.doesNotMatch(header, /<span[^>]*>\{\s*name\s*\}<\/span>/);
});

test("TurnRow shows the turn model after the duration in the footer once the turn ends (data-only, no dictionary copy)", () => {
	// 同一会话内用户会频繁换模型，模型名逐轮显示在回复底部耗时行（跟在耗时之后）；
	// provider/model 是数据，不进词典；缺省时不占位。
	assert.match(actions, /data-turn-model=\{props\.turnModel\.modelId\}/);
	assert.match(actions, /\{props\.turnModel\.modelId\}/);
	// 只在本轮结束后显示：流式期间模型名跟着正文一起长出来会干扰阅读
	assert.match(turnRow, /const showTurnModel = !isRunLive && Boolean\(turnModel\)/);
	// 模型名长短不一，必须限宽截断 + title 给全量 provider/model
	assert.match(actions, /min-w-0 max-w-\[16rem\] truncate[^"]*"/);
	assert.match(actions, /title=\{\x60\$\{props\.turnModel\.provider\}\/\$\{turnModelLabel\}\x60\}/);
	// 显示名可以改写（旧 Kimi 导入的占位模型名显示为 kimi code），但原始 id 必须留在 data 属性里。
	assert.match(actions, /props\.turnModel\?\.provider === "kimi" && props\.turnModel\.modelId === "kimi-import" \? "kimi code" : props\.turnModel\?\.modelId/);
	// 落点是底部耗时行，不是行头：行头不再接收 model 字段
	assert.doesNotMatch(header, /model\?: \{ provider: string; modelId: string \}/);
	assert.doesNotMatch(header, /data-turn-model/);
	// 模型分支必须排在耗时分支之后，且与耗时/操作栏同一行（同一层透明度）
	const footerStart = actions.indexOf("耗时与模型名排在");
	const durationAt = actions.indexOf("{props.showDuration && (", footerStart);
	const modelAt = actions.indexOf("{props.showTurnModel && props.turnModel && (", footerStart);
	assert.ok(footerStart > -1 && durationAt > -1 && modelAt > -1, "底部行必须同时含耗时与模型分支");
	assert.ok(modelAt > durationAt, "模型必须排在耗时之后");
	// 既无文本又无耗时的轮也要能看到模型，否则该轮完全丢失模型信息
	// 既无文本又无耗时的轮也要能看到模型：提前返回必须三个条件全空
	assert.match(actions, /if \(!showActions && !props\.showDuration && !props\.showTurnModel\) return null;/);
});

test("sidebar SessionBackendMark still hides Pi to avoid list noise", () => {
	// 侧栏/Tab 降噪策略保持不变：只有非默认后端（dsh/imagegen/acp）才打标（acp 用终端图标+Agent CLI）。
	assert.match(backendMark, /if \(props\.backend === "dsh" \|\| props\.backend === "imagegen" \|\| props\.backend === "acp"\)/);
	assert.match(backendMark, /<SessionBackendBadge backend=\{props\.backend\}/);
	assert.match(backendMark, /return null;/);
});

test("轮尾操作栏按「按钮 | 耗时 | 模型」三区分隔，字符上限只作用于模型名", () => {
	// 用户 2026-10 反馈：三个分区之间要有竖线；空正文的轮只剩耗时/模型，不能留下孤立竖线。
	assert.match(actions, /\{showActions && \(props\.showDuration \|\| \(props\.showTurnModel && props\.turnModel\)\) && <ZoneDivider \/>\}/);
	assert.match(actions, /\{props\.showDuration && props\.showTurnModel && props\.turnModel && <ZoneDivider \/>\}/);
	// 模型名字号与耗时同档（text-body），不再比同行小一号。
	assert.match(actions, /truncate font-mono text-body leading-none text-text-tertiary/);
	assert.doesNotMatch(actions, /font-mono text-chat-detail/);
	// 字符上限只钉在模型名上（等宽字体 1ch = 1 字符，超出即省略号），按钮与耗时区不得带 ch 上限。
	assert.match(actions, /<span className="block max-w-\[28ch\] truncate">\{turnModelLabel\}<\/span>/);
	const upToModel = actions.slice(0, actions.indexOf("props.showTurnModel && props.turnModel && ("));
	assert.doesNotMatch(upToModel, /max-w-\[\d+ch\]/, "字符上限只作用于模型名，不能漏到按钮/耗时区");
});
