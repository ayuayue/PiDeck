/**
 * 提示词增强设置区（设置 → 通用）的保存语义测试。
 *
 * 模型策略行已抽到 FixedModelSettingRows（见 fixedModelSettingRows.test.mjs）。这里验证
 * 按钮显示开关复用外观设置草稿，以及上下文开关和模板的独立保存语义。
 */
import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

const { DEFAULT_ENHANCE_SYSTEM_PROMPT } = loadTsCommonJs("src/shared/enhanceSystemPrompt.ts");

const flush = () => new Promise((resolve) => setImmediate(resolve));
/** 挂载后的 settings.get 跨 vm realm 解析，setImmediate 一轮不够；等一个短宏任务。 */
const hydrate = () => new Promise((resolve) => setTimeout(resolve, 20));
const plain = (value) => JSON.parse(JSON.stringify(value));

/** 保留设置组件的真实状态与保存逻辑，只替换控件和 IPC；不读写用户设置。 */
function settingsHarness(initial = {}) {
	const host = quickMessageHookHost();
	const modelAtom = {};
	const contextAtom = {};
	const values = new Map([
		[modelAtom, initial.enhanceModel ?? null],
		[contextAtom, initial.enhanceIncludeContext === true],
	]);
	const notices = [];
	const patches = [];
	const draftPatches = [];
	let draft = { ...initial };
	let settings = { ...initial };
	let update = async (patch) => (settings = { ...settings, ...patch });
	const control = (name) => ({ [name]: () => null });
	const { PromptEnhanceSettingsSection } = loadTsCommonJs("src/renderer/src/components/app/settings/PromptEnhanceSettingsSection.tsx", {
		stubs: {
			react: { ...host.react, useId: () => "context-switch", useMemo: (compute) => compute() },
			jotai: { useSetAtom: (atom) => (value) => values.set(atom, value) },
			"../../../atoms/composer-atoms": { enhanceModelAtom: modelAtom, enhanceIncludeContextAtom: contextAtom },
			"../../../i18n": { t: (key) => key },
			"../../../utils/notice": { showNotice: (message) => notices.push(message) },
			"../../../desktopApi": {
				desktopApi: {
					settings: {
						get: async () => settings,
						update: async (patch) => {
							patches.push(plain(patch));
							return update(patch);
						},
					},
					projects: { listModelsReport: async () => ({ models: [] }) },
				},
			},
			"../../session/ComposerComponents": control("ModelPicker"),
			"../../ui-shadcn/select": Object.assign({}, ...["Select", "SelectContent", "SelectGroup", "SelectItem", "SelectTrigger", "SelectValue"].map(control)),
			"../../ui-shadcn/switch": control("Switch"),
			"../../ui-shadcn/textarea": control("Textarea"),
			"../../ui-shadcn/button": control("Button"),
			"../../ui-shadcn/badge": control("Badge"),
			"./FixedModelSettingRows": control("FixedModelSettingRows"),
			"./SettingsStorageTab": control("SettingsSection"),
			"./SettingRows": { ...control("SettingRow"), ...control("DirtyMarker"), ...control("SettingsModelPickerControl") },
		},
	});
	const render = () =>
		host.render(() =>
			PromptEnhanceSettingsSection({
				draft,
				updateDraft: (patch) => {
					draftPatches.push(plain(patch));
					draft = { ...draft, ...patch };
				},
				isDirty: (field) => JSON.stringify(draft[field]) !== JSON.stringify(initial[field]),
			}),
		);
	const nodes = (element) => (Array.isArray(element) ? element.flatMap(nodes) : element?.props ? [element, ...nodes(element.props.children), ...nodes(element.props.title)] : []);
	const find = (predicate) => nodes(render()).find((node) => predicate(node.props))?.props;
	return {
		render,
		find,
		patches,
		draftPatches,
		draft: () => plain(draft),
		setDraft: (next) => {
			draft = { ...draft, ...next };
		},
		notices,
		context: () => values.get(contextAtom),
		setUpdate: (fn) => {
			update = fn;
		},
	};
}

const visibilitySwitch = (h) => h.find((props) => props["aria-label"] === "settings.enhance.showButton");

test("增强按钮默认显示，关闭入口沿用设置草稿和统一保存流程", () => {
	const h = settingsHarness();
	assert.equal(visibilitySwitch(h).checked, true);
	visibilitySwitch(h).onCheckedChange(false);
	assert.equal(visibilitySwitch(h).checked, false);
	assert.deepEqual(h.draftPatches, [{ hiddenComposerFeatures: ["enhance"] }]);
	assert.equal(h.find((props) => props.label === "settings.enhance.showButton").dirty, true);
	assert.deepEqual(h.patches, [], "显示开关应等待设置页保存，不额外调用独立保存接口");
});

test("增强按钮开关与外观草稿同步，重新开启保留其他隐藏项及增强配置", () => {
	const initial = {
		hiddenComposerFeatures: ["voice", "future-feature"],
		enhanceModel: { provider: "test", modelId: "test-model" },
		enhanceIncludeContext: true,
		enhanceSystemPrompt: "自定义增强模板",
	};
	const h = settingsHarness(initial);
	assert.equal(visibilitySwitch(h).checked, true);
	h.setDraft({ hiddenComposerFeatures: ["voice", "future-feature", "enhance"] });
	assert.equal(visibilitySwitch(h).checked, false, "外观页修改同一草稿后应反映到本页");
	visibilitySwitch(h).onCheckedChange(true);
	assert.equal(visibilitySwitch(h).checked, true);
	assert.deepEqual(h.draft(), initial);
	assert.equal(h.find((props) => props.label === "settings.enhance.showButton").dirty, false);
	visibilitySwitch(h).onCheckedChange(false);
	assert.deepEqual(h.draft().hiddenComposerFeatures, ["voice", "future-feature", "enhance"]);
	assert.deepEqual(initial.hiddenComposerFeatures, ["voice", "future-feature"], "不改写原有设置快照");
});

test("模型策略行交给共享组件，且明确指向增强模型字段", () => {
	const h = settingsHarness();
	const rows = h.find((props) => "settingKey" in props);
	assert.equal(rows.settingKey, "enhanceModel");
	assert.equal(typeof rows.onSaved, "function");
});

test("旧设置上下文默认关闭，开关保存成功才同步到输入框，保存提示无需重开会话", async () => {
	const h = settingsHarness();
	assert.equal(h.find((props) => props.id === "context-switch").disabled, true);
	await flush();
	const toggle = h.find((props) => props.id === "context-switch");
	assert.equal(toggle.checked, false);
	assert.equal(h.context(), false);
	let finish;
	h.setUpdate(
		() =>
			new Promise((resolve) => {
				finish = resolve;
			}),
	);
	toggle.onCheckedChange(true);
	assert.equal(h.context(), false, "保存未确认前不得携带正文");
	assert.equal(h.find((props) => props.id === "context-switch").disabled, true);
	finish({ enhanceIncludeContext: true });
	await flush();
	assert.equal(h.context(), true);
	assert.equal(h.find((props) => props.id === "context-switch").checked, true);
	assert.deepEqual(h.patches, [{ enhanceIncludeContext: true }]);
	assert.deepEqual(h.notices, ["settings.enhance.saved"]);
});

test("保存失败不启用上下文，并保留可读提示", async () => {
	const h = settingsHarness();
	h.render();
	await flush();
	h.setUpdate(async () => {
		throw new Error("disk full");
	});
	h.find((props) => props.id === "context-switch").onCheckedChange(true);
	await flush();
	assert.equal(h.context(), false);
	assert.equal(h.find((props) => props.id === "context-switch").checked, false);
	assert.deepEqual(h.notices, ["settings.enhance.saveFailed"]);
});

test("同一帧重复操作只能发一次保存，避免旧响应覆盖新配置", async () => {
	const h = settingsHarness();
	h.render();
	await flush();
	const toggle = h.find((props) => props.id === "context-switch");
	let finish;
	h.setUpdate(
		() =>
			new Promise((resolve) => {
				finish = resolve;
			}),
	);
	toggle.onCheckedChange(true);
	toggle.onCheckedChange(false);
	assert.deepEqual(h.patches, [{ enhanceIncludeContext: true }]);
	finish({ enhanceIncludeContext: true });
	await flush();
	assert.equal(h.context(), true);
});

/** 模板编辑器：aria-label 走 t() 原样 key，与按钮标题一起用于定位。 */
const templateArea = (h) => h.find((props) => props["aria-label"] === "settings.enhance.template");
const buttonByLabel = (h, label) => h.find((props) => props.children === label);

test("默认展示内置增强模板，未修改时不能保存", async () => {
	const h = settingsHarness();
	h.render();
	await hydrate();
	assert.equal(templateArea(h).value, DEFAULT_ENHANCE_SYSTEM_PROMPT);
	assert.equal(buttonByLabel(h, "settings.enhance.templateSave").disabled, true);
});

test("保存自定义模板：trim 后写入设置，并切换为自定义状态", async () => {
	const h = settingsHarness();
	h.render();
	await hydrate();
	templateArea(h).onChange({ target: { value: "  你是自定义增强器。  " } });
	assert.equal(buttonByLabel(h, "settings.enhance.templateSave").disabled, false);
	buttonByLabel(h, "settings.enhance.templateSave").onClick();
	await flush();
	assert.deepEqual(h.patches, [{ enhanceSystemPrompt: "你是自定义增强器。" }]);
	assert.deepEqual(h.notices, ["settings.enhance.saved"]);
	assert.equal(templateArea(h).value, "你是自定义增强器。");
	// 已保存值与原值一致后按钮回到禁用；内容已生效，不需要重复写盘。
	assert.equal(buttonByLabel(h, "settings.enhance.templateSave").disabled, true);
});

test("恢复默认只改编辑框；保存后落盘 null（重新使用内置模板）", async () => {
	const h = settingsHarness({ enhanceSystemPrompt: "旧的自定义模板" });
	h.render();
	await hydrate();
	assert.equal(templateArea(h).value, "旧的自定义模板");
	buttonByLabel(h, "settings.enhance.templateReset").onClick();
	assert.equal(templateArea(h).value, DEFAULT_ENHANCE_SYSTEM_PROMPT);
	assert.deepEqual(h.patches, [], "恢复默认在保存前不写盘，避免误点丢失自定义内容");
	buttonByLabel(h, "settings.enhance.templateSave").onClick();
	await flush();
	assert.deepEqual(h.patches, [{ enhanceSystemPrompt: null }]);
	assert.equal(templateArea(h).value, DEFAULT_ENHANCE_SYSTEM_PROMPT);
});

test("自定义模板保存失败：保留编辑内容并给出可读提示", async () => {
	const h = settingsHarness();
	h.render();
	await hydrate();
	h.setUpdate(async () => {
		throw new Error("disk full");
	});
	templateArea(h).onChange({ target: { value: "不会被保存" } });
	buttonByLabel(h, "settings.enhance.templateSave").onClick();
	await flush();
	assert.deepEqual(h.notices, ["settings.enhance.saveFailed"]);
	assert.equal(templateArea(h).value, "不会被保存");
});
