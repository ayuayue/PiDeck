import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { Virtualizer } from "@tanstack/virtual-core";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

/**
 * 渲染层虚拟化的两个新件（2026-10）的行为测试。
 *
 * 为什么这个文件必须存在：`virtual-stack.tsx` 与 `structureReuse.ts` 的源码注释里写着
 * 「契约（三件事，测试钉住）」「不变量（测试钉住）」，而审计实验（2026-10）用
 * `grep -rl "reuseStructure\|sameTurnProcessNode\|VirtualStack" tests/` 拿到 0 命中——
 * 也就是那句话当时是**事实错误**：没有任何测试读过这两个文件。
 *
 * 这里补上能真跑的那一半：
 * - `structureReuse` 与 `fileChanges` 的文本缓存是纯逻辑、零运行时依赖，直接加载真跑；
 * - `virtual-stack.tsx` 用真实 Virtualizer 验证换行后的布局，DOM 测量和滚动回收由 E2E 覆盖。
 */

/**
 * 直接复用仓库共享的 TS→CommonJS 加载器，不再自己写一份 vm 沙箱。
 *
 * 曾经是手写 `vm.runInNewContext` + `require: (id) => stubs[id] ?? {}`：这个桩把
 * `structureReuse.ts` 的相对 import（`../../../lib/renderReuse`）静默吞成 `{}`，
 * re-export 出来的 `reuseStructure` / `sameReferenceList` 全是 undefined，于是 5 条
 * 纯函数测试报 `TypeError: not a function`——红光落在测试文件上，产品代码无恙，
 * 「针对性测试红」因此被误归因到产品侧。共享加载器已经解决了同一组问题（相对路径解析、
 * 项目根相对导入、vm 独立 realm 的 Error 身份、构建期 define 常量），复用它是唯一正解。
 */
const loadTs = loadTsCommonJs;

const STRUCTURE = "src/renderer/src/components/session/timeline/structureReuse.ts";
const FILE_CHANGES = "src/shared/fileChanges.ts";
const VIRTUAL_STACK = "src/renderer/src/components/ui-shadcn/virtual-stack.tsx";

/* ── reuseStructure ── */

test("reuseStructure 全命中时返回 previous 数组本身", () => {
	const { reuseStructure } = loadTs(STRUCTURE);
	const a = { id: "a", text: "1" };
	const b = { id: "b", text: "2" };
	const previous = [a, b];
	const next = [
		{ id: "a", text: "1" },
		{ id: "b", text: "2" },
	];
	const same = (x, y) => x.id === y.id && x.text === y.text;

	const out = reuseStructure(previous, next, same);

	assert.equal(out, previous, "全部命中且长度相同必须返回旧数组本身（下游 useMemo 的命中前提）");
	assert.equal(out[0], a);
	assert.equal(out[1], b);
});

test("reuseStructure 长度不同时返回新数组，但同下标命中项仍复用", () => {
	const { reuseStructure } = loadTs(STRUCTURE);
	const a = { id: "a", text: "1" };
	const b = { id: "b", text: "2" };
	const previous = [a, b];
	const next = [
		{ id: "a", text: "1" },
		{ id: "b", text: "2" },
		{ id: "c", text: "3" },
	];
	const same = (x, y) => x.id === y.id && x.text === y.text;

	const out = reuseStructure(previous, next, same);

	assert.notEqual(out, previous, "长度变了数组不能复用（长度是下游切片的依据）");
	assert.equal(out.length, 3, "返回长度必须等于 next");
	assert.equal(out[0], a, "同下标命中项换回旧引用");
	assert.equal(out[1], b);
	assert.equal(out[2].id, "c", "新增项取新对象");
});

test("reuseStructure 中间有项不命中时返回新数组但复用命中项", () => {
	const { reuseStructure } = loadTs(STRUCTURE);
	const a = { id: "a", text: "1" };
	const b = { id: "b", text: "2" };
	const c = { id: "c", text: "3" };
	const previous = [a, b, c];
	const next = [
		{ id: "a", text: "1" },
		{ id: "b", text: "CHANGED" },
		{ id: "c", text: "3" },
	];
	const same = (x, y) => x.id === y.id && x.text === y.text;

	const out = reuseStructure(previous, next, same);

	assert.notEqual(out, previous);
	assert.equal(out[0], a, "未变项复用");
	assert.notEqual(out[1], b, "变化项必须取新对象");
	assert.equal(out[1].text, "CHANGED");
	assert.equal(out[2], c, "未变项复用");
});

test("reuseStructure 无 previous 时直接返回 next", () => {
	const { reuseStructure } = loadTs(STRUCTURE);
	const next = [{ id: "a" }];
	const out = reuseStructure(undefined, next, () => true);
	assert.equal(out, next);
});

/* ── 同一性判据 ── */

test("sameReferenceList 逐项引用比较", () => {
	const { sameReferenceList } = loadTs(STRUCTURE);
	const a = {};
	const b = {};
	assert.equal(sameReferenceList([a, b], [a, b]), true);
	assert.equal(sameReferenceList([a], [a, b]), false, "长度不同必须为 false");
	assert.equal(sameReferenceList([a, b], [a, {}]), false, "同内容不同引用为 false（本层只认引用）");
	assert.equal(sameReferenceList(undefined, []), false);
	assert.equal(sameReferenceList(undefined, undefined), true);
});

test("sameTurnProcessEntry 逐 kind 分支", () => {
	const { sameTurnProcessEntry } = loadTs(STRUCTURE);
	const group = {};
	const message = {};
	const messages = [];

	assert.equal(sameTurnProcessEntry({ kind: "thinking-entry", id: "t", group }, { kind: "thinking-entry", id: "t", group }), true);
	assert.equal(sameTurnProcessEntry({ kind: "thinking-entry", id: "t", group }, { kind: "thinking-entry", id: "t", group: {} }), false, "思考组换了对象必须为 false");
	assert.equal(sameTurnProcessEntry({ kind: "tool-entry", id: "x", group }, { kind: "tool-entry", id: "x", group }), true);
	assert.equal(sameTurnProcessEntry({ kind: "retry-entry", id: "r", message }, { kind: "retry-entry", id: "r", message }), true);
	assert.equal(sameTurnProcessEntry({ kind: "retry-entry", id: "r", message }, { kind: "retry-entry", id: "r", message: {} }), false, "同 id 不同消息必须为 false");
	assert.equal(sameTurnProcessEntry({ kind: "extension-entry", id: "e", messages }, { kind: "extension-entry", id: "e", messages }), true);
	assert.equal(sameTurnProcessEntry({ kind: "tool-entry", id: "x", group }, { kind: "thinking-entry", id: "x", group }), false, "kind 不同必须为 false");
	assert.equal(sameTurnProcessEntry({ kind: "tool-entry", id: "x", group }, { kind: "tool-entry", id: "y", group }), false, "id 不同必须为 false");
});

test("sameTurnDisplayItem 区分 process-entry 与 interim/final 回答", () => {
	const { sameTurnDisplayItem } = loadTs(STRUCTURE);
	const group = {};
	const message = {};

	const a = { kind: "process-entry", id: "p", entry: { kind: "tool-entry", id: "x", group } };
	const b = { kind: "process-entry", id: "p", entry: { kind: "tool-entry", id: "x", group } };
	assert.equal(sameTurnDisplayItem(a, b), true, "process-entry 交给 sameTurnProcessEntry");

	assert.equal(sameTurnDisplayItem({ kind: "interim-answer", id: "i", message }, { kind: "interim-answer", id: "i", message }), true);
	assert.equal(sameTurnDisplayItem({ kind: "final-answer", id: "f", message }, { kind: "final-answer", id: "f", message }), true);
	assert.equal(sameTurnDisplayItem({ kind: "interim-answer", id: "i", message }, { kind: "final-answer", id: "i", message }), false, "interim 与 final 不能互认");
	assert.equal(sameTurnDisplayItem({ kind: "final-answer", id: "f", message }, { kind: "final-answer", id: "f", message: {} }), false);
});

test("sameTurnProcessNode 组节点只认成员引用，组头计数由 members 推导", () => {
	const { sameTurnProcessNode } = loadTs(STRUCTURE);
	const m1 = {};
	const m2 = {};

	assert.equal(sameTurnProcessNode({ kind: "group", id: "g", members: [m1, m2] }, { kind: "group", id: "g", members: [m1, m2] }), true);
	assert.equal(sameTurnProcessNode({ kind: "group", id: "g", members: [m1] }, { kind: "group", id: "g", members: [m1, m2] }), false, "成员数变了必须为 false");
	assert.equal(sameTurnProcessNode({ kind: "group", id: "g", members: [m1, m2] }, { kind: "group", id: "g", members: [m1, {}] }), false);

	const message = {};
	assert.equal(sameTurnProcessNode({ kind: "interim", id: "i", message }, { kind: "interim", id: "i", message }), true);
	assert.equal(sameTurnProcessNode({ kind: "entry", id: "e", entry: m1 }, { kind: "entry", id: "e", entry: m1 }), true);
	assert.equal(sameTurnProcessNode({ kind: "entry", id: "e", entry: m1 }, { kind: "entry", id: "e", entry: m2 }), false);
});

/* ── 文本变换缓存 ── */

test("createTextTransformCache 同一输入二次调用不再执行 transform", () => {
	const { createTextTransformCache } = loadTs(FILE_CHANGES);
	let calls = 0;
	const transform = createTextTransformCache((text) => {
		calls += 1;
		return text.toUpperCase();
	});

	assert.equal(transform("abc"), "ABC");
	assert.equal(calls, 1);
	assert.equal(transform("abc"), "ABC");
	assert.equal(calls, 1, "同一输入必须命中缓存（流式期间同一段正文每 50ms 被清 6 遍，这才是收益来源）");
	assert.equal(transform("xyz"), "XYZ");
	assert.equal(calls, 2, "不同输入各自计算");
});

test("createTextTransformCache 语义与原 transform 逐字相同", () => {
	const { createTextTransformCache } = loadTs(FILE_CHANGES);
	const raw = (text) => text.split("").reverse().join("");
	const cached = createTextTransformCache(raw);
	for (const sample of ["", "a", "hello", "中文内容", "混合 mixed 123", "\n\t  "]) {
		assert.equal(cached(sample), raw(sample), `输入 ${JSON.stringify(sample)} 的结果必须与未缓存时一致`);
	}
});

test("createTextTransformCache 超长输入不缓存但结果仍正确", () => {
	const { createTextTransformCache } = loadTs(FILE_CHANGES);
	let calls = 0;
	const transform = createTextTransformCache(
		(text) => {
			calls += 1;
			return `len=${text.length}`;
		},
		256,
		8,
	);

	const long = "x".repeat(20);
	assert.equal(transform(long), "len=20");
	assert.equal(transform(long), "len=20");
	assert.equal(calls, 2, "超过 maxInput 的输入不缓存（避免长正文把缓存撑爆）");

	const short = "abc";
	assert.equal(transform(short), "len=3");
	assert.equal(transform(short), "len=3");
	assert.equal(calls, 3, "短输入仍然命中缓存");
});

test("createTextTransformCache 条目到上限时清空整表且结果仍正确", () => {
	const { createTextTransformCache } = loadTs(FILE_CHANGES);
	let calls = 0;
	const transform = createTextTransformCache((text) => {
		calls += 1;
		return `#${text}`;
	}, 2);

	assert.equal(transform("a"), "#a");
	assert.equal(transform("b"), "#b");
	assert.equal(transform("c"), "#c");
	assert.equal(calls, 3, "第三条触发整表清空");
	assert.equal(transform("a"), "#a");
	assert.equal(calls, 4, "清空后旧条目需重算，但结果必须仍然正确");
});

test("stripAnsi 行为与未加缓存时一致", () => {
	const { stripAnsi } = loadTs(FILE_CHANGES);
	// 构造项：ESC [ 0 m 包住正文
	const ESC = String.fromCharCode(27);
	assert.equal(stripAnsi(`${ESC}[0mhello${ESC}[0m`), "hello");
	assert.equal(stripAnsi("plain"), "plain");
	assert.equal(stripAnsi(""), "");
	assert.equal(stripAnsi(`${ESC}[31mred${ESC}[0m and ${ESC}[1mbold${ESC}[0m`), "red and bold");
});

/* ── virtual-stack 的纯导出与源码契约 ── */

test("VirtualStack 的短列表门槛是 16 行", () => {
	const exports = loadTs(VIRTUAL_STACK, {
		stubs: {
			react: { useCallback: () => {}, useMemo: () => {} },
			"react/jsx-runtime": { jsx: () => {}, jsxs: () => {}, Fragment: Symbol("Fragment") },
			"@tanstack/react-virtual": { useVirtualizer: () => ({}) },
		},
	});
	assert.equal(exports.VIRTUAL_STACK_MIN_ROWS, 16, "门槛变更会影响 7 处接入点的 DOM 形态，必须显式改这条测试");
});

test("VirtualStack 等长窗口前移时，截图高度跟随原记录，后续行不重叠也不留空", () => {
	const host = quickMessageHookHost();
	let instance;
	const { VirtualStack } = loadTs(VIRTUAL_STACK, {
		stubs: {
			react: host.react,
			"@tanstack/react-virtual": {
				useVirtualizer(options) {
					if (instance) instance.setOptions(options);
					else instance = new Virtualizer(options);
					return instance;
				},
			},
		},
	});
	const render = (start) => {
		const items = Array.from({ length: 32 }, (_, i) => ({ id: `row-${start + i}` }));
		return host.render(() => VirtualStack({ items, getKey: (item) => item.id, renderItem: (item) => item.id, scrollRef: { current: null }, initialViewportHeight: 640, estimateHeight: 34, anchorTo: "start" })).props.children;
	};
	render(0);
	instance.resizeItem(3, 134);
	const rows = render(1);
	assert.equal(rows[2].props.children, "row-3");
	assert.equal(rows[3].props.style.transform, "translateY(202px)", "截图后的第一行应留足 134px");
	assert.equal(rows[4].props.style.transform, "translateY(236px)", "普通行恢复 34px");
	const getItemKey = instance.options.getItemKey;
	render(1);
	assert.equal(instance.options.getItemKey, getItemKey, "行标识不变时复用测量缓存");
	host.unmount();
});

test("VirtualStack 虚拟化行带 data-index（virtual-core 靠它定位）", () => {
	const source = readFileSync(VIRTUAL_STACK, "utf8");
	const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
	assert.match(code, /data-index=\{virtualItem\.index\}/, "缺 data-index 时 measureElement 找不到行下标，行高全部按估值走");
	assert.match(code, /height:\s*virtualizer\.getTotalSize\(\)/, "内容盒高度必须取 getTotalSize，否则 scrollHeight 与实际内容不符");
	assert.match(code, /transform:\s*`translateY\(/, "行用 translateY 定位（不用 top，避免每帧触发布局）");
});

test("VirtualStack 短列表分支：无 containerProps 时直出 Fragment，有则包一层", () => {
	const source = readFileSync(VIRTUAL_STACK, "utf8");
	const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
	// 没有 containerProps 时必须直出 Fragment：多包一层会改掉接入点的 flex / 子选择器排版。
	// 有 containerProps 时必须包一层——分支树的 role="tree" 就在这里，且在 ≤16 行的常态下
	// 也必须存在，否则 treeitem 失去 tree 祖先（审计缺陷 2）。
	assert.match(code, /return containerProps \? \(\s*<div \{\.\.\.containerRest\} className=\{containerClassName\}>/, "短列表分支必须消费 containerProps（拆出 className 后合并），且无 containerProps 时不多包层");
	assert.match(code, /<>\(?\s*\{plainRows\}\s*\)?<\/>/, "无 containerProps 时直出 Fragment");
	assert.match(code, /<Fragment key=\{getKey\(item, index\)\}>/, "短列表行必须带 key：renderItem 的返回值多数不产 key");
});

test("VirtualStack 在滚动窗 ref 迟到挂载时必须补一次渲染", () => {
	// 回归防线（2026-11 待办条「展开后一片空白、等好久才出来」）：
	// React 先跑子组件 layout effect、后 attach 父 host 元素 ref，所以子组件首次 _willUpdate 读到
	// getScrollElement() === null；virtual-core 见 scrollElement 未变就直接 return（不订阅、不 notify），
	// 没有这次补渲染就永远不会自己恢复。删掉这段时 e2e/todo-strip-many-items.spec.ts 会一直 0 行。
	const source = readFileSync(VIRTUAL_STACK, "utf8");
	const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
	assert.match(code, /const element = scrollRef\.current;/, "必须读 scrollRef.current 做就绪判定");
	assert.match(code, /if \(element && \(virtualize \|\| initialViewportHeight\)\) forceRender\(\);/, "拿到滚动窗（且确实虚拟化）后必须强制重渲染一次");
	assert.match(code, /if \(element === attachedScrollElement\.current\) return;/, "必须比对上次元素，否则每次渲染都多触发一次");
});

/* 视口现在直接复用历史前缀和行树，尾部内容必须独立更新。 */
test("the session viewport keeps one history projector across stream frames", () => {
	const { createHistoryProjector, projectStoredHistory } = loadTs("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts");
	const { groupToolMessages } = loadTs("src/renderer/src/components/app/appUtils/groupMessages.ts");
	const view = createHistoryProjector(),
		other = createHistoryProjector();
	const user = { kind: "message", message: { id: "q", role: "user", text: "question", timestamp: 1 } };
	const frame = (project, text) => {
		const [run] = groupToolMessages([{ id: "a", role: "assistant", text, stopReason: "pending", timestamp: 2 }], { agentBusy: true });
		const p = project([user, run], true, run.id, false);
		return { tree: p.tree, head: p.material.get(p.byMessage.get("q")), tail: p.material.get(p.byMessage.get("a")) };
	};
	const first = frame(view, "a"),
		second = frame(view, "ab"),
		parallel = frame(other, "x");
	assert.ok(first.head && first.tail);
	assert.equal(first.head, second.head);
	assert.notEqual(first.head, parallel.head);
	assert.equal(first.tail.text, "a");
	assert.equal(second.tail.text, "ab");
	assert.equal(second.tail.streaming, true);
	assert.equal(parallel.tail.text, "x");
	assert.deepEqual(second.tail, frame(projectStoredHistory, "ab").tail);
	const source = readFileSync("src/renderer/src/components/session/timeline/SessionTimelineViewport.tsx", "utf8");
	assert.match(source, /const project = useMemo\(createHistoryProjector, \[\]\)/);
	assert.match(source, /project\(items, showThinking, liveRunId, liveTextActive\)/);
});
test("stable row topology reuses the prefix without hiding tool updates or reusing a replaced prefix", () => {
	const { createHistoryProjector } = loadTs("src/renderer/src/components/session/timeline/timelineStoredHistoryProjection.ts");
	const { groupToolMessages } = loadTs("src/renderer/src/components/app/appUtils/groupMessages.ts");
	const project = createHistoryProjector();
	const user = { kind: "message", message: { id: "q", role: "user", text: "first", timestamp: 1 } };
	function frame(prefix, status, id = "call") {
		const [run] = groupToolMessages([{ role: "tool", id, timestamp: 2, text: "read", meta: { toolName: "read", toolCallId: id, status } }], { agentBusy: true });
		const p = project([prefix, run], true, run.id);
		const tool = p.byMessage.get(id);
		return { tree: p.tree, question: p.material.get(p.byMessage.get("q")), tool: p.material.get(tool), group: p.material.get(p.tree.parentOf(tool)) };
	}
	const first = frame(user, "running"),
		next = frame(user, "error");
	assert.ok(first.question && first.group.running);
	assert.equal(next.tree, first.tree);
	assert.equal(next.question, first.question);
	assert.equal(next.tool.message.meta.status, "error");
	assert.equal(next.group.running, false);
	const moved = frame(user, "running", "new");
	assert.notEqual(moved.tree, next.tree);
	const edited = frame({ ...user, message: { ...user.message, text: "second" } }, "running", "new");
	assert.notEqual(edited.question, moved.question);
	assert.equal(edited.question.item.message.text, "second");
});
/**
 * 两条虚拟列表的「列表语义」契约（2026-10 审查后补）。
 *
 * 为什么需要源码级断言：虚拟化后行的父元素不再是 ul/ol，而是 div[data-index]。
 * 装配错的表现是「DOM 合法但屏幕阅读器不再按列表播报」，没有报错、没有视觉差异，
 * 只有读 DOM 才发现。仓库里这两处（子代理条 / 轨迹视图）恰好是两种正确写法的样本：
 * 短列表用真标签 ul>li（ol>li），虚拟分支用 role=list / listitem 补语义。
 * e2e 只覆盖了子代理条的短列表（1 行），虚拟路径（>16 行）没有任何自动化，这里补上静态那一半。
 */
test("子代理条：两条路径各用合法标签，虚拟路径的 role 挂在栈的内容盒上", () => {
	const source = readFileSync("src/renderer/src/components/session/SessionSubagentsStrip.tsx", "utf8");
	// 容器标签与行标签由同一个布尔量导出，不会分叉成「容器 div、行 li」。
	assert.match(source, /const ListTag: "ul" \| "div" = virtualizeRows \? "div" : "ul";/);
	assert.match(source, /const ItemTag: "li" \| "div" = virtualizeRows \? "div" : "li";/);
	// 虚拟行是 div[data-index] 的子节点：role=list 必须在栈的内容盒上（containerProps），
	// 挂在栈外面的容器上等于跨了一层，与轨迹视图的写法不一致。
	assert.match(source, /containerProps=\{\{ role: "list" \}\}/);
	assert.match(source, /rowProps=\{\(\) => \(\{ role: "listitem" \}\)\}/);
	// 短列表不许再套一层 li：行组件根节点就是 li，再包一层是非法的 li > li。
	assert.match(source, /rows\.map\(\(row\) => renderRow\(row, "li"\)\)/);
	assert.doesNotMatch(source, /<li key=\{row\.id\}>/, "外层 li 已被移除（行组件自带 li）");
	assert.match(source, /const RowTag = as \?\? "li";/);
});

test("轨迹视图：短列表保留基线两层结构，虚拟分支压平但补 role", () => {
	const source = readFileSync("src/renderer/src/components/session/trajectory/SessionTrajectoryView.tsx", "utf8");
	// 短列表必须与接入虚拟化前逐字节一致：**两层** ul —— 外层 divide-y /50 分隔轮，
	// 内层 divide-y /40 分隔记录行。
	// 这条被维护者打回过两次：一次写成 ol，一次把两层拍平成一层（记录行分隔线从内层 /40
	// 变成外层 /50）。所以断言必须同时钉两层与两个颜色档 —— 只钉外层 ul 的话，拍平照样绿。
	assert.match(source, /<ul className="divide-y divide-border\/50">\s*\{\[\.\.\.byTurn\.entries\(\)\]\.map/);
	assert.match(source, /<ul className="divide-y divide-border\/40">/);
	assert.match(source, /<li key=\{`turn:\$\{turnIndex\}`\}>/);
	// 虚拟路径只吃一维数组，压平是必要代价；行分隔线取记录行那一档 /40。
	assert.match(source, /rowClassName="border-b border-border\/40"/);
	assert.match(source, /containerProps=\{\{ role: "list" \}\}/);
	assert.match(source, /rowProps=\{\(\) => \(\{ role: "listitem" \}\)\}/);
});
