import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";

const root = "src/renderer/src";
const read = (file) => readFileSync(`${root}/${file}`, "utf8");

function compile(file, imports = {}, context = {}) {
	const filePath = `${root}/${file}`;
	const output = ts.transpileModule(read(file), {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
		fileName: filePath,
	}).outputText;
	const module = { exports: {} };
	vm.runInNewContext(
		output,
		{
			module,
			exports: module.exports,
			require: (specifier) => imports[specifier] ?? {},
			...context,
		},
		{ filename: filePath },
	);
	return module.exports;
}

test("overlay roots expose narrow contracts and never subscribe to raw UI requests", () => {
	const runtime = read("components/overlays/SessionRuntimeUiOverlay.tsx");
	const responder = read("utils/askRuntimeUiResponder.ts");
	assert.match(runtime, /createSessionRuntimeUiResponder/);
	assert.match(responder, /readBinding/);
	assert.match(responder, /runtimeGeneration/);
	assert.match(responder, /sameBinding/);
	assert.match(responder, /response/);
	assert.doesNotMatch(runtime, /onUiRequest/);
	assert.match(read("components/overlays/ImportOverlayHost.tsx"), /kind: "codex"/);
	assert.match(read("components/overlays/EnvironmentOverlay.tsx"), /EnvironmentDialog/);
});

// DialogClose / ESC / 遮罩关闭都依赖 onOpenChange(false) 真正调用 onClose；
// 写成 `!next && onClose` 只会返回函数引用，不会关弹层。
test("dialog onOpenChange handlers invoke onClose instead of returning the callback", () => {
	// SessionHistoryModal 已从 WorkspaceSurface 迁到 SessionHistoryPanel（> 600 行红线），路径跟宿主走
	const files = ["components/overlays/OverlayComponents.tsx", "features/feedback/FeedbackDialog.tsx", "components/app/ImportModals.tsx", "components/app/ProjectResourcesModal.tsx", "components/session/SessionHistoryPanel.tsx"];
	for (const file of files) {
		const source = read(file);
		// 禁止 `!next && onClose` / `!next && props.onClose` 这种未调用写法
		assert.doesNotMatch(source, /!next\s*&&\s*(?:props\.)?onClose(?!\s*\()/, `${file} must call onClose() in onOpenChange`);
		assert.match(source, /onOpenChange=\{\(next\)\s*=>\s*!next\s*&&\s*(?:props\.)?onClose\(\)\}/, `${file} must wire onOpenChange to onClose()`);
	}
});

test("background update watch keeps a single snapshot subscription and cleans it up on unmount", () => {
	const updateWatch = read("hooks/useBackgroundUpdateWatch.ts");
	// 更新状态来自主进程单一快照流；卸载时必须退订，避免重复 toast 和 atom 更新。
	assert.match(updateWatch, /api\.app\.getUpdateStatus\(\)/);
	assert.match(updateWatch, /const unsubscribe = api\.app\.onUpdateStatus\(/);
	assert.match(updateWatch, /return \(\) => unsubscribe\(\)/);
	assert.match(updateWatch, /notifiedRef/);
});

test("ScratchPad drawer keeps keyboard handling in its persistent controller", () => {
	const scratch = read("hooks/useScratchPad.ts");
	const drawer = read("components/scratchPad/ScratchPadDrawer.tsx");
	assert.match(scratch, /ctrlKey.*shiftKey/);
	assert.match(scratch, /event\.key\s*===\s*"Escape"/);
	assert.match(scratch, /removeEventListener\("keydown",\s*handler\)/);
	assert.match(scratch, /clearTimeout\(saveTimerRef\.current\)/);
	assert.doesNotMatch(drawer, /addEventListener|isClosing|scratch-pad-overlay/);
	assert.match(drawer, /<ScratchPadPanel\s/);
});

function loadResponder() {
	return compile("utils/askRuntimeUiResponder.ts", {});
}

// 与 src/renderer/src/utils/askUi.ts 行为一致的轻量替身（vm 沙箱不解析相对链）
const askUiMock = {
	pickActiveAskRequest: (entries) => {
		const list = Object.values(entries ?? {});
		const active = list.filter((entry) => entry.status === "pending" || entry.status === "responding");
		return active[active.length - 1]?.request;
	},
	resolveActiveAskRequest: (runtime, ui) => {
		if (!runtime || !ui) return undefined;
		if (runtime.status === "detached" || runtime.status === "closed") return undefined;
		if (runtime.agentId !== ui.agentId || runtime.runtimeGeneration !== ui.runtimeGeneration) return undefined;
		const list = Object.values(ui.requests ?? {});
		const active = list.filter((entry) => entry.status === "pending" || entry.status === "responding");
		return active[active.length - 1]?.request;
	},
	buildAskResponse: (method, value, options) => (options?.cancelled ? { cancelled: true } : method === "confirm" ? { confirmed: Boolean(value), value: Boolean(value) } : { value: value ?? "" }),
	serializeBatchAnswers: () => "{}",
	shouldSuppressAskClick: () => false,
	parseSecurityConfirmTitle: () => null,
	formatAskTitle: (title) => title.replace(/^\[PI_DECK_PLAN_NEXT\]\s*/u, "").trim(),
	splitAskOption: (option) => ({ label: option }),
	emptyAskBatchDraft: () => ({ answers: {}, labels: {}, customAnswerIds: [], inputValues: {}, currentTab: 0, expanded: true }),
	emptyAskSingleDraft: () => ({ selectedOption: "", value: "", expanded: true }),
	initialAskSingleDraft: (prefill) => ({ selectedOption: "", value: typeof prefill === "string" && prefill ? prefill : "", expanded: true }),
	isSameAskDraftKey: (left, right) => left === right,
	commitBatchAnswer: (draft, questionId, value, label, wasCustom) => ({
		...draft,
		answers: { ...draft.answers, [questionId]: value },
		labels: { ...draft.labels, [questionId]: label },
		customAnswerIds: wasCustom && !draft.customAnswerIds.includes(questionId) ? [...draft.customAnswerIds, questionId] : draft.customAnswerIds,
	}),
};

test("runtime responder rejects old generation and sends cancelled response with binding", async () => {
	const { createSessionRuntimeUiResponder } = loadResponder();
	const binding = { sessionId: "s1", agentId: "a1", runtimeGeneration: 4 };
	let current = { ...binding };
	const claims = [];
	const sent = [];
	const responder = createSessionRuntimeUiResponder({
		binding,
		readBinding: () => current,
		claim: (input) => {
			claims.push(input);
			return true;
		},
		rollback: () => true,
		send: async (input) => {
			sent.push(input);
		},
	});
	const request = { agentId: "a1", requestId: "r1", method: "confirm", title: "Continue" };
	assert.equal(await responder.respond(request, { cancelled: true }), true);
	assert.equal(JSON.stringify(sent[0]), JSON.stringify({ ...binding, requestId: "r1", response: { cancelled: true } }));
	assert.equal(claims[0].request, request);
	current = { ...binding, runtimeGeneration: 3 };
	assert.equal(await responder.respond(request, { confirmed: true }), false);
	assert.equal(sent.length, 1);
});

test("runtime responder rolls back when binding changes after claim", async () => {
	const { createSessionRuntimeUiResponder } = loadResponder();
	const binding = { sessionId: "s1", agentId: "a1", runtimeGeneration: 2 };
	let current = { ...binding };
	let rolledBack = 0;
	const responder = createSessionRuntimeUiResponder({
		binding,
		readBinding: () => {
			const next = { ...current };
			current = { ...current, runtimeGeneration: 3 };
			return next;
		},
		claim: () => true,
		rollback: () => {
			rolledBack += 1;
			return true;
		},
		send: async () => {
			throw new Error("must not send");
		},
	});
	assert.equal(await responder.respond({ agentId: "a1", requestId: "r2", method: "input", title: "Input" }, { value: "x" }), false);
	assert.equal(rolledBack, 1);
});

async function flushAsync() {
	for (let index = 0; index < 5; index += 1) await Promise.resolve();
}

test("background updater UI is snapshot-driven and installation remains user-confirmed", () => {
	const updateWatch = read("hooks/useBackgroundUpdateWatch.ts");
	const updateCard = read("components/app/settings/AppUpdateCard.tsx");
	assert.match(updateWatch, /api\.app\.onUpdateStatus\(/);
	assert.match(updateWatch, /api\.app\.notifyUpdateSeen\("app", version\)/);
	// 下载完成后只引导至设置页；设置页统一执行草稿保护和用户确认，订阅回调不得直接结束应用。
	assert.doesNotMatch(updateWatch, /api\.app\.installUpdate\(\)/);
	assert.match(updateWatch, /const settingsAction: NoticeActions/);
	assert.doesNotMatch(updateWatch, /api\.app\.downloadUpdate/);
	assert.match(updateCard, /const updateStatus = useAtomValue\(updateStatusAtom\)/);
	assert.match(updateCard, /download && download\.phase === "downloading"/);
	assert.match(updateCard, /download && download\.phase === "ready"/);
	assert.match(updateCard, /onClick=\{props\.onInstallUpdate\}/);
	assert.match(updateCard, /download && download\.phase === "available" && !isManualDelivery && !autoDownload/);
	assert.match(updateCard, /desktopApi\.app\.openExternal\(releaseUrl, true\)/);
});

test("Import error renders as a fixed high-z-index alert and disappears when cleared", () => {
	const jsx = (type, props) => ({ type, props: props ?? {} });
	const { renderImportError } = compile("components/overlays/ImportOverlayHost.tsx", {
		react: { lazy: (loader) => loader, Suspense: "suspense" },
		"react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
		"../app/ImportModals": {},
	});
	const rendered = renderImportError("Import failed");
	assert.equal(rendered.type, "div");
	assert.equal(rendered.props.role, "alert");
	assert.equal(rendered.props["aria-live"], "assertive");
	assert.equal(rendered.props.className, "import-overlay-error-surface");
	assert.equal(rendered.props.style.position, "fixed");
	assert.ok(rendered.props.style.zIndex > 100);
	assert.equal(rendered.props.style.padding, "12px 16px");
	assert.equal(rendered.props.style.background, "var(--color-danger-soft)");
	assert.equal(rendered.props.style.pointerEvents, "auto");
	assert.equal(rendered.props.children.props.children, "Import failed");
	assert.equal(renderImportError(null), null);
});

test("settings update card and import root keep error paths visible", () => {
	const updateCard = read("components/app/settings/AppUpdateCard.tsx");
	const imports = read("components/overlays/ImportOverlayHost.tsx");
	assert.match(updateCard, /download && download\.phase === "error"/);
	assert.match(updateCard, /update\.checkFailedDetail/);
	assert.match(updateCard, /update\.downloadFailedDetail/);
	assert.match(updateCard, /onClick=\{props\.onCheckUpdate\}/);
	// Release 页面必须交给系统浏览器，不能让 webview 截获安装引导。
	assert.match(updateCard, /desktopApi\.app\.openExternal\(releaseUrl, true\)/);
	assert.match(imports, /controller\.error/);
	assert.match(imports, /renderImportError/);
});

test("allowOther renders a custom input and sends its value through the responder envelope", async () => {
	const hookStates = [];
	let cursor = 0;
	const sent = [];
	const react = {
		useMemo: (factory) => factory(),
		useState: (initial) => {
			const index = cursor++;
			hookStates[index] ??= typeof initial === "function" ? initial() : initial;
			return [
				hookStates[index],
				(next) => {
					hookStates[index] = typeof next === "function" ? next(hookStates[index]) : next;
				},
			];
		},
		useRef: (initial) => ({ current: initial }),
		useCallback: (fn) => {
			cursor += 1;
			return fn;
		},
		useEffect: () => {
			cursor += 1;
		},
	};
	const jsx = (type, props) => ({ type, props: props ?? {} });
	const runtime = compile("components/overlays/SessionRuntimeUiOverlay.tsx", {
		react,
		"react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
		"lucide-react": { Info: () => null },
		"../../i18n": { t: (key) => key },
		"../../utils/askUi": askUiMock,
		"../../utils/askTimeoutTouch": { createAskTimeoutToucher: () => () => undefined },
		// 草稿 atom family：返回带 key 的占位对象，useAtom 按 key 读写 hookStates（切 tab 持久化语义不在此测试范围）
		"../../atoms/ask-draft-atoms": {
			askDraftBySessionRequestAtomFamily: (key) => ({ key }),
		},
		jotai: {
			useSetAtom: () => {
				const key = String(cursor++);
				return (action) => {
					hookStates[key] = action?.value;
				};
			},
			useAtom: (requestAtom) => {
				const key = requestAtom?.key ?? "";
				hookStates[`draft:${key}`] ??= undefined;
				return [
					hookStates[`draft:${key}`],
					(next) => {
						hookStates[`draft:${key}`] = typeof next === "function" ? next(hookStates[`draft:${key}`]) : next;
					},
				];
			},
		},
	});
	const request = { agentId: "a1", requestId: "r-custom", method: "select", title: "Pick", options: ["one"], allowOther: true };
	const props = {
		sessionId: "s1",
		runtime: { agentId: "a1", runtimeGeneration: 7, status: "idle", updatedAt: 1 },
		ui: { agentId: "a1", runtimeGeneration: 7, requests: { [request.requestId]: { request, status: "pending" } }, widgets: {}, revision: 1 },
		responder: {
			respond: async (nextRequest, response) => {
				sent.push({ nextRequest, response });
				return true;
			},
		},
	};
	const walk = (node, predicate, found = []) => {
		if (!node || typeof node !== "object") return found;
		if (predicate(node)) found.push(node);
		for (const child of Object.values(node.props ?? {})) {
			if (Array.isArray(child)) child.forEach((item) => walk(item, predicate, found));
			else walk(child, predicate, found);
		}
		return found;
	};
	cursor = 0;
	const firstTree = runtime.SessionRuntimeUiOverlay(props);
	// 按行为特征定位自定义输入框（受控 value + onChange），不断言具体尺寸 class，
	// 避免紧凑布局调整行高（h-9→h-8）时产生假失败。
	const input = walk(firstTree, (node) => typeof node.props?.value === "string" && typeof node.props?.onChange === "function")[0];
	assert.ok(input, "allowOther custom field must render");
	input.props.onChange({ target: { value: "custom answer" } });
	cursor = 0;
	const secondTree = runtime.SessionRuntimeUiOverlay(props);
	const submit = walk(secondTree, (node) => node.props?.variant === "default" && node.props?.disabled !== undefined)[0];
	assert.ok(submit, "allowOther submit button must render");
	assert.equal(typeof submit.props.onClick, "function");
	await submit.props.onClick();
	await flushAsync();
	assert.equal(sent.length, 1);
	assert.equal(sent[0].nextRequest.requestId, "r-custom");
	assert.equal(JSON.stringify(sent[0].response), JSON.stringify({ value: "custom answer" }));
});
