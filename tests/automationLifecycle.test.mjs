import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

function deferred() {
	let resolve;
	let reject;
	const promise = new Promise((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

function elements(node, predicate) {
	if (Array.isArray(node)) return node.flatMap((child) => elements(child, predicate));
	if (!node || typeof node !== "object") return [];
	return [...(predicate(node) ? [node] : []), ...elements(node.props?.children, predicate)];
}

function harness(component, automation = {}) {
	const slots = [];
	let cursor = 0;
	const effects = [];
	const react = {
		useState(initial) {
			const index = cursor++;
			if (!(index in slots)) slots[index] = typeof initial === "function" ? initial() : initial;
			return [
				slots[index],
				(update) => {
					slots[index] = typeof update === "function" ? update(slots[index]) : update;
				},
			];
		},
		useRef(initial) {
			const index = cursor++;
			return (slots[index] ??= { current: initial });
		},
		useMemo: (read) => read(),
		useEffect(effect, deps) {
			const index = cursor++;
			const prev = slots[index];
			if (prev?.deps && deps && deps.length === prev.deps.length && deps.every((value, i) => Object.is(value, prev.deps[i]))) return;
			effects.push(() => {
				prev?.cleanup?.();
				slots[index] = { deps, cleanup: effect() };
			});
		},
	};
	react.useLayoutEffect = react.useEffect;
	const tasks = ["a", "b"].map((id) => ({ id, name: `Task ${id}`, projectId: "project", prompt: "Keep this prompt", enabled: true, schedule: { type: "cron", expression: "0 9 * * *" } }));
	const atoms = { automationTasksAtom: "tasks", automationRunningTaskIdsAtom: "running", automationRunsAtom: "runs", automationSettingsAtom: "settings" };
	const values = { tasks, running: new Set(), runs: [], settings: { maxConcurrentRuns: 1, historyLimit: 200, quietWhenClean: true }, projects: [{ id: "project", name: "Project" }], agents: [], dsh: { state: "ready" } };
	const notices = [];
	const stubs = {
		"../../utils/relativeTime": { formatFullDateTime: () => "now" },
		"../ui-shadcn/checkbox": { Checkbox: "Checkbox" },
		"../ui-shadcn/ConfirmDialog": { ConfirmDialog: "ConfirmDialog" },
		"../../../../shared/types": { isAutomationRunTerminal: (status) => ["failed", "succeeded"].includes(status) },
		react,
		jotai: { useAtomValue: (atom) => values[atom] },
		"lucide-react": Object.fromEntries(["Clock", "Edit", "Loader2", "Play", "Plus", "Trash2", "ChevronDown", "ChevronUp", "Sparkles", "X"].map((name) => [name, name])),
		"../../atoms/automation-atoms": atoms,
		"../../atoms/agent-atoms": { agentProfilesAtom: "agents" },
		"../../atoms/project-atoms": { projectInventoryAtom: "projects" },
		"../../atoms": { dshRuntimeStatusAtom: "dsh" },
		"../../../../shared/types/dshRuntime": { dshSendBlockReason: () => null },
		"../../desktopApi": { desktopApi: { automation: { previewCron: async () => ({ valid: true, nextRuns: [1, 2, 3] }), rewritePrompt: async () => ({ ok: true, prompt: "rewritten" }), ...automation }, settings: { get: async () => ({}) } } },
		"../../i18n": { t: (key) => key },
		"../../lib/utils": { cn: (...parts) => parts.filter(Boolean).join(" ") },
		"../../utils/notice": { showNotice: (message) => notices.push(message) },
		"../common/AsyncState": { AsyncEmptyBlock: "AsyncEmptyBlock" },
		"../session/ComposerComponents": { ModelPicker: "ModelPicker" },
		"../session/sessionPickerOptions": { THINKING_LEVELS: [] },
		"../../hooks/useBackendModelCatalog": { useBackendModelCatalog: () => ({ models: [] }) },
		"./CronScheduleBuilder": { CronScheduleBuilder: "CronScheduleBuilder" },
		"./automationPresentation": { formatRunDuration: () => "short", formatRunTrigger: () => "manual", formatScheduleHuman: () => "daily", formatShortRunTime: () => "now", runBadgeMeta: () => ({ label: "ok", variant: "success" }) },
		"./AutomationTemplateGallery": { AutomationTemplateGallery: "AutomationTemplateGallery" },
	};
	for (const [file, names] of [
		["button", ["Button"]],
		["badge", ["Badge"]],
		["switch", ["Switch"]],
		["input", ["Input"]],
		["textarea", ["Textarea"]],
		["label", ["Label"]],
		["table", ["Table", "TableBody", "TableCell", "TableHead", "TableHeader", "TableRow"]],
		["alert-dialog", ["AlertDialog", "AlertDialogCancel", "AlertDialogContent", "AlertDialogDescription", "AlertDialogFooter", "AlertDialogHeader", "AlertDialogTitle"]],
		["select", ["Select", "SelectContent", "SelectItem", "SelectTrigger", "SelectValue"]],
	])
		stubs[`../ui-shadcn/${file}`] = Object.fromEntries(names.map((name) => [name, name]));
	const Component = loadTsCommonJs(`src/renderer/src/components/automation/${component}.tsx`, { stubs })[component];
	let saves = 0;
	const props = component === "AutomationTaskEditor" ? { task: tasks[0], onSave: () => saves++, onCancel() {} } : { onEditTask() {}, onCreateTask() {} };
	return {
		values,
		notices,
		tasks,
		props,
		unmount() {
			for (const slot of slots) slot?.cleanup?.();
		},
		get saves() {
			return saves;
		},
		render() {
			cursor = 0;
			const tree = Component(props);
			while (effects.length) effects.shift()();
			return tree;
		},
	};
}

function button(h, label, index = 0) {
	return elements(h.render(), (node) => node.type === "Button" && node.props["aria-label"] === label)[index];
}

test("renaming a manual task keeps it manual without requesting a cron preview", async (t) => {
	const previewCron = t.mock.fn(async () => ({ valid: true, nextRuns: [1] }));
	const updateTask = t.mock.fn(async () => {});
	const h = harness("AutomationTaskEditor", { previewCron, updateTask });
	h.props.task.schedule = { type: "manual" };
	const editor = h.render();
	elements(editor, (node) => node.props?.id === "task-name")[0].props.onChange({ target: { value: "Renamed" } });
	await Promise.resolve();
	await h.render().props.onSubmit({ preventDefault() {} });
	assert.equal(updateTask.mock.callCount(), 1);
	const [id, patch] = updateTask.mock.calls[0].arguments;
	assert.equal(id, h.props.task.id);
	assert.equal(patch.name, "Renamed");
	assert.equal(patch.enabled, true);
	assert.deepEqual(structuredClone(patch.schedule), { type: "manual" });
	assert.equal(previewCron.mock.callCount(), 0);
	assert.equal(elements(editor, (node) => node.type === "CronScheduleBuilder").length, 0);
});

test("a new manual task can be saved even after an invalid cron draft", async (t) => {
	const createTask = t.mock.fn(async () => {});
	const h = harness("AutomationTaskEditor", { createTask, previewCron: async () => ({ valid: false, error: "invalid" }) });
	h.props.task = null;
	const editor = h.render();
	for (const id of ["task-name", "task-prompt"]) elements(editor, (node) => node.props?.id === id)[0].props.onChange({ target: { value: id } });
	await Promise.resolve();
	assert.equal(elements(h.render(), (node) => node.props?.type === "submit")[0].props.disabled, true);
	elements(editor, (node) => node.props?.id === "task-manual")[0].props.onCheckedChange(true);
	const form = h.render();
	assert.equal(elements(form, (node) => node.props?.type === "submit")[0].props.disabled, false);
	await form.props.onSubmit({ preventDefault() {} });
	assert.deepEqual(structuredClone(createTask.mock.calls[0].arguments[0].schedule), { type: "manual" });
});

test("explicitly switching a manual task to cron submits the previewed expression", async (t) => {
	const updateTask = t.mock.fn(async () => {});
	const h = harness("AutomationTaskEditor", { updateTask });
	h.props.task.schedule = { type: "manual" };
	elements(h.render(), (node) => node.props?.id === "task-manual")[0].props.onCheckedChange(false);
	const builder = elements(h.render(), (node) => node.type === "CronScheduleBuilder")[0];
	await Promise.resolve();
	builder.props.onChange("15 8 * * 1");
	await h.render().props.onSubmit({ preventDefault() {} });
	assert.equal(updateTask.mock.callCount(), 0, "the previous preview cannot validate an edited expression");
	await Promise.resolve();
	await h.render().props.onSubmit({ preventDefault() {} });
	assert.deepEqual(structuredClone(updateTask.mock.calls[0].arguments[1].schedule), { type: "cron", expression: "15 8 * * 1" });
});

test("opting into cron requires a valid preview, switching back to manual ignores a late preview", async (t) => {
	const preview = deferred();
	const updateTask = t.mock.fn(async () => {});
	const h = harness("AutomationTaskEditor", { previewCron: () => preview.promise, updateTask });
	h.props.task.schedule = { type: "manual" };
	const toggle = () => elements(h.render(), (node) => node.props?.id === "task-manual")[0];
	assert.equal(toggle().props.checked, true);
	toggle().props.onCheckedChange(false);
	await h.render().props.onSubmit({ preventDefault() {} });
	assert.equal(updateTask.mock.callCount(), 0);
	toggle().props.onCheckedChange(true);
	h.render();
	preview.resolve({ valid: false, error: "expired" });
	await Promise.resolve();
	const form = h.render();
	assert.equal(elements(form, (node) => node.props?.type === "submit")[0].props.disabled, false);
	await form.props.onSubmit({ preventDefault() {} });
	assert.deepEqual(structuredClone(updateTask.mock.calls[0].arguments[1].schedule), { type: "manual" });
});

for (const fails of [false, true]) {
	test(`run pending, duplicate guard and ${fails ? "failure retry" : "success feedback"}`, async () => {
		const request = deferred();
		let calls = 0;
		const h = harness("AutomationTaskList", {
			runNow: () => {
				calls++;
				return request.promise;
			},
		});
		const original = button(h, "automation.runNow");
		const run = original.props.onClick();
		await original.props.onClick();
		assert.equal(calls, 1);
		const pending = button(h, "automation.runNow");
		assert.equal(pending.props.disabled, true);
		assert.equal(pending.props["aria-busy"], true);
		assert.equal(elements(pending, (node) => node.type === "Loader2").length, 1);
		assert.equal(elements(pending, (node) => node.type === "Play").length, 0);
		assert.equal(button(h, "automation.runNow", 1).props.disabled, false);
		if (fails) request.reject(new Error("run failed"));
		else request.resolve();
		await run;
		assert.equal(button(h, "automation.runNow").props["aria-busy"], false);
		assert.equal(button(h, "automation.runNow").props.disabled, false);
		assert.ok(h.notices.includes(fails ? "run failed" : "automation.runStarted"));
		if (fails) {
			await button(h, "automation.runNow").props.onClick();
			assert.equal(calls, 2);
		}
	});

	test(`toggle is per-task, non-optimistic and recovers after ${fails ? "failure" : "success"}`, async () => {
		const request = deferred();
		let calls = 0;
		const h = harness("AutomationTaskList", {
			updateTask: () => {
				calls++;
				return request.promise;
			},
		});
		const switches = () => elements(h.render(), (node) => node.type === "Switch");
		const original = switches()[0];
		const update = original.props.onCheckedChange(false);
		await original.props.onCheckedChange(false);
		assert.equal(calls, 1);
		assert.equal(switches()[0].props.disabled, true);
		assert.equal(switches()[0].props["aria-busy"], true);
		assert.equal(switches()[0].props.checked, true);
		assert.equal(switches()[1].props.disabled, false);
		if (fails) request.reject(new Error("toggle failed"));
		else {
			h.tasks[0].enabled = false;
			request.resolve();
		}
		await update;
		assert.equal(switches()[0].props.disabled, false);
		assert.equal(switches()[0].props.checked, fails);
		assert.ok(h.notices.includes(fails ? "toggle failed" : "automation.taskSaved"));
		if (fails) {
			await switches()[0].props.onCheckedChange(false);
			assert.equal(calls, 2);
		}
	});

	test(`delete confirmation stays busy and ${fails ? "retains task for retry" : "closes only after success"}`, async () => {
		const request = deferred();
		let calls = 0;
		const h = harness("AutomationTaskList", {
			deleteTask: () => {
				calls++;
				return request.promise;
			},
		});
		button(h, "automation.deleteTask").props.onClick();
		const confirm = () => elements(h.render(), (node) => node.type === "Button" && node.props.children === "automation.delete")[0];
		const original = confirm();
		const deletion = original.props.onClick();
		await original.props.onClick();
		assert.equal(calls, 1);
		assert.equal(confirm().props.loading, true);
		assert.equal(confirm().props["aria-busy"], true);
		assert.equal(confirm().props.disabled, true);
		assert.equal(elements(h.render(), (node) => node.type === "AlertDialogCancel")[0].props.disabled, true);
		elements(h.render(), (node) => node.type === "AlertDialog")[0].props.onOpenChange(false);
		assert.ok(confirm(), "Escape must not dismiss a pending deletion");
		if (fails) request.reject(new Error("delete failed"));
		else request.resolve();
		await deletion;
		assert.ok(h.notices.includes(fails ? "delete failed" : "automation.taskDeleted"));
		if (fails) {
			assert.equal(confirm().props.loading, false);
			assert.equal(h.tasks.length, 2);
			await confirm().props.onClick();
			assert.equal(calls, 2);
		} else assert.equal(confirm(), undefined);
	});

	for (const create of [false, true]) {
		test(`editor ${create ? "create" : "update"} loading and ${fails ? "error retention" : "success-only onSave"}`, async () => {
			const request = deferred();
			let calls = 0;
			const save = (...args) => {
				if (!create) assert.equal(args[2], h.props.task.projectId);
				assert.deepEqual(structuredClone(args[create ? 0 : 1].schedule), create ? { type: "cron", expression: "0 9 * * 1-5" } : h.props.task.schedule);
				calls++;
				return request.promise;
			};
			const h = harness("AutomationTaskEditor", { updateTask: save, createTask: save });
			if (create) h.props.task = null;
			h.render();
			await Promise.resolve();
			if (create) {
				for (const [id, value] of [
					["task-name", "New task"],
					["task-prompt", "New prompt"],
				]) {
					elements(h.render(), (node) => node.props?.id === id)[0].props.onChange({ target: { value } });
				}
			}
			const form = h.render();
			const submission = form.props.onSubmit({ preventDefault() {} });
			await form.props.onSubmit({ preventDefault() {} });
			assert.equal(calls, 1);
			const saveButton = () => elements(h.render(), (node) => node.type === "Button" && node.props.type === "submit")[0];
			assert.equal(saveButton().props.loading, true);
			assert.equal(saveButton().props["aria-busy"], true);
			assert.equal(h.saves, 0);
			if (fails) request.reject(new Error("save failed"));
			else request.resolve();
			await submission;
			assert.equal(saveButton().props.loading, false);
			assert.equal(saveButton().props["aria-busy"], false);
			assert.equal(h.saves, fails ? 0 : 1);
			assert.ok(h.notices.includes(fails ? "save failed" : "automation.taskSaved"));
			assert.equal(elements(h.render(), (node) => node.props?.id === "task-prompt")[0].props.value, create ? "New prompt" : "Keep this prompt");
			if (fails) {
				await h.render().props.onSubmit({ preventDefault() {} });
				assert.equal(calls, 2);
			}
		});
	}
}

test("task card only opens the latest result in the task's current project", () => {
	const h = harness("AutomationTaskList");
	const opened = [];
	h.props.onInspectRun = (id) => opened.push(id);
	const old = { id: "old", taskId: "a", projectId: "previous", status: "failed", error: "previous error", updatedAt: 3 };
	h.values.runs = [old];
	const cards = () => elements(h.render(), (node) => node.type === "button" && elements(node, (child) => child.type === "Badge").length > 0);
	assert.equal(cards().length, 0);
	h.values.runs = [old, { ...old, id: "current", projectId: "project", updatedAt: 2 }, { ...old, id: "earlier", projectId: "project", updatedAt: 1 }];
	assert.equal(cards().length, 1);
	cards()[0].props.onClick();
	assert.deepEqual(opened, ["current"]);
});

function inboxAction(h, key) {
	return elements(h.render(), (node) => node.type === "Button" && Array.isArray(node.props.children) && node.props.children.includes(key))[0];
}
test("moved task cannot be rerun from the old inbox, but opens the original session", () => {
	const h = harness("AutomationHistoryList");
	const viewed = [];
	h.props.onViewSession = (...args) => viewed.push(args);
	h.values.runs = [{ id: "first", taskId: "a", taskName: "old", projectId: "old", sessionId: "original", status: "failed", queuedAt: 1, events: [] }];
	for (const scope of [undefined, "old"]) {
		h.props.projectId = scope;
		inboxAction(h, "automation.inboxContinueSession").props.onClick();
		assert.deepEqual(viewed.at(-1), ["old", "original"]);
		assert.equal(!!inboxAction(h, "automation.inboxRerun"), false);
	}
});
test("inbox and task list carry the rendered project on manual execution", async () => {
	for (const component of ["AutomationHistoryList", "AutomationTaskList"]) {
		const calls = [];
		const h = harness(component, {
			runNow: async (...args) => {
				calls.push(args);
				return { id: "next" };
			},
		});
		h.values.runs = [{ id: "first", taskId: "a", taskName: "ok", projectId: "project", sessionId: "original", status: "failed", queuedAt: 1, events: [] }];
		const action = component === "AutomationHistoryList" ? inboxAction(h, "automation.inboxRerun") : button(h, "automation.runNow");
		await action.props.onClick();
		assert.deepEqual(calls, [["a", "project"]]);
	}
});
test("a delayed desktop run request cannot follow a task to a different project", async () => {
	const handlers = new Map();
	const ipcChannels = { automationRunNow: "run" };
	const ipcMain = { handle: (key, fn) => handlers.set(key, fn) };
	const ipcRenderer = { invoke: (key, ...args) => handlers.get(key)({}, ...args) };
	const stubs = { electron: { ipcMain, ipcRenderer }, "../../shared/ipc": { ipcChannels }, "./ipcHelpers": { subscribe: () => {} } };
	const { chatApi } = loadTsCommonJs("src/preload/api/chat.ts", { stubs });
	const { registerAutomationIpc } = loadTsCommonJs("src/main/ipc/automationIpc.ts", { stubs });
	const { AutomationRunCoordinator } = loadTsCommonJs("src/main/automation/AutomationRunCoordinator.ts");
	let projectId = "current";
	const store = { onChanged: () => () => {}, getTask: (id) => ({ id, projectId }) };
	const runner = new AutomationRunCoordinator({ store });
	const calls = [];
	runner.enqueueRun = async (task) => {
		calls.push(task.projectId);
		return task;
	};
	registerAutomationIpc({ automationStore: store, automationRunCoordinator: runner, appLogger: { info() {}, error() {} } });
	await assert.rejects(chatApi.automation.runNow("a", "old"));
	assert.deepEqual(calls, []);
	await chatApi.automation.runNow("a", "current");
	projectId = "later";
	await assert.rejects(chatApi.automation.runNow("a", "current"));
	await chatApi.automation.runNow("a");
	assert.deepEqual(calls, ["current", "later"]);
});

test("task edit keeps the original project across a task refresh", async (t) => {
	const updateTask = t.mock.fn(async () => ({}));
	const h = harness("AutomationTaskEditor", { updateTask });
	h.props.task.schedule = { type: "manual" };
	h.render();
	h.props.task = { ...h.props.task, projectId: "moved" };
	await h.render().props.onSubmit({ preventDefault() {} });
	assert.equal(updateTask.mock.calls[0].arguments[2], "project");
});
test("task toggle and deletion keep the project shown before confirmation", async () => {
	const calls = [];
	const h = harness("AutomationTaskList", { updateTask: async (...args) => calls.push(args), deleteTask: async (...args) => calls.push(args) });
	const toggle = elements(h.render(), (node) => node.type === "Switch")[0];
	button(h, "automation.deleteTask").props.onClick();
	h.values.tasks = [{ ...h.tasks[0], projectId: "moved" }];
	await toggle.props.onCheckedChange(false);
	await elements(h.render(), (node) => node.type === "Button" && node.props.children === "automation.delete")[0].props.onClick();
	assert.deepEqual(structuredClone(calls), [
		["a", { enabled: false }, "project"],
		["a", "project"],
	]);
});
for (const action of ["edit", "toggle", "delete"])
	test("queued project move rejects stale " + action, async (t) => {
		const { mkdtemp, rm } = await import("node:fs/promises");
		const { join } = await import("node:path");
		const { tmpdir } = await import("node:os");
		const root = await mkdtemp(join(tmpdir(), "pideck-queued-task-"));
		const { AutomationStore } = loadTsCommonJs("src/main/automation/AutomationStore.ts");
		const file = join(root, "tasks.json");
		const store = new AutomationStore(file);
		t.after(async () => {
			await store.flush();
			await rm(root, { recursive: true, force: true, maxRetries: 3 });
		});
		await store.load();
		const task = await store.createTask({ name: "original", projectId: "p1", prompt: "sample", enabled: true, schedule: { type: "manual" } });
		const handlers = new Map();
		const ipcChannels = { automationUpdateTask: "edit", automationDeleteTask: "delete" };
		const ipcMain = { handle: (key, fn) => handlers.set(key, fn) };
		const ipcRenderer = { invoke: (key, ...args) => handlers.get(key)({}, ...args) };
		const stubs = { electron: { ipcMain, ipcRenderer }, "../../shared/ipc": { ipcChannels }, "./ipcHelpers": { subscribe: () => {} } };
		const { chatApi } = loadTsCommonJs("src/preload/api/chat.ts", { stubs });
		const { registerAutomationIpc } = loadTsCommonJs("src/main/ipc/automationIpc.ts", { stubs });

		registerAutomationIpc({ automationStore: store, onNotifyChanged() {}, automationScheduler: { tick() {} }, appLogger: { info() {}, error() {} } });
		const api = chatApi.automation;
		const moved = api.updateTask(task.id, { projectId: "p2" }, "p1");
		assert.equal(store.getTask(task.id).projectId, "p1");
		const stale = action === "delete" ? api.deleteTask(task.id, "p1") : api.updateTask(task.id, action === "edit" ? { projectId: "p1", name: "stale" } : { enabled: false }, "p1");
		await Promise.all([moved, assert.rejects(stale, /project/i)]);
		const reopened = new AutomationStore(file);
		await reopened.load();
		const saved = reopened.getTask(task.id);
		assert.deepEqual([saved.projectId, saved.name, saved.enabled], ["p2", "original", true]);
		await reopened.flush();
		await api.updateTask(task.id, { name: "second" }, "p2");
		await api.updateTask(task.id, { enabled: false }, "p2");
		assert.equal(store.getTask(task.id).name, "second");
		assert.equal(await api.deleteTask(task.id, "p2"), true);
	});

for (const outcome of ["save", "run", "run failure"]) {
	test("closed editor cannot dismiss a newer draft after " + outcome, async (t) => {
		const request = deferred();
		const runNow = t.mock.fn(async () => {
			if (outcome === "run failure") throw new Error("offline");
			return { status: "queued" };
		});
		const h = harness("AutomationTaskEditor", { updateTask: () => request.promise, runNow });
		h.props.task = { ...h.tasks[0], schedule: { type: "manual" } };
		h.props.onSaveAndRun = h.props.onSave;
		const form = h.render();
		if (outcome === "save") void form.props.onSubmit({ preventDefault() {} });
		else elements(form, (node) => node.type === "Button" && node.props.children?.includes?.("automation.saveAndRun"))[0].props.onClick();
		h.unmount();
		request.resolve(h.props.task);
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(runNow.mock.callCount(), outcome === "save" ? 0 : 1);
		assert.equal(h.saves, 0);
	});
}

for (const change of ["same", "drawer", "project", "unmount"])
	test("AI create completion respects " + change, async (t) => {
		const pending = deferred(),
			onCreated = t.mock.fn(),
			onDraftChange = t.mock.fn(),
			runNow = t.mock.fn(async () => ({ status: "queued" }));
		const h = harness("AutomationAiCreator", { createTask: () => pending.promise, runNow });
		Object.assign(h.props, { projectId: "project", page: "tasks", draft: h.tasks[0], onDraftChange, onCreated });
		const run = elements(h.render(), (node) => node.type === "Button" && node.props.children?.includes?.("automation.aiDraftTryRun"))[0];
		run.props.onClick();
		if (change === "drawer") h.props.page = "editor";
		if (change === "project") h.props.projectId = "other";
		if (change === "unmount") h.unmount();
		else h.render();
		pending.resolve(h.tasks[0]);
		await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual(
			runNow.mock.calls.map((call) => [...call.arguments]),
			[["a", "project"]],
		);
		assert.equal(onCreated.mock.callCount(), change === "same" ? 1 : 0);
		assert.deepEqual(
			onDraftChange.mock.calls.map((call) => [...call.arguments]),
			change === "same" || change === "drawer" ? [[null]] : [],
		);
	});
test("task form rejects new edits only while saving and unlocks on failure", async () => {
	const request = deferred();
	const h = harness("AutomationTaskEditor", { updateTask: () => request.promise });
	h.props.task.schedule = { type: "manual" };
	const save = h.render().props.onSubmit({ preventDefault() {} });
	assert.equal(h.render().props.inert, true);
	request.reject(Error("temporary"));
	await save;
	assert.equal(h.render().props.inert, false);
	assert.equal(h.saves, 0);
});
test("changing project during AI generation releases the composer without accepting the old draft", async (t) => {
	const pending = deferred(),
		onDraftChange = t.mock.fn();
	const h = harness("AutomationAiCreator", { generateDraft: () => pending.promise });
	Object.assign(h.props, { projectId: "project", onDraftChange });
	const input = () => elements(h.render(), (node) => node.type === "input")[0];
	input().props.onChange({ target: { value: "generate" } });
	elements(h.render(), (node) => node.type === "form")[0].props.onSubmit({ preventDefault() {} });
	assert.equal(input().props.disabled, true);
	h.props.projectId = "other";
	h.render();
	pending.resolve({ ok: true, draft: h.tasks[0] });
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(onDraftChange.mock.callCount(), 0);
	assert.equal(input().props.disabled, false);
});

for (const action of ["prompt", "name", "undo", "submit", "closed", "closed error", "normal", "error"]) {
	test("AI rewrite receipt: " + action, async (t) => {
		const answer = deferred();
		const updateTask = t.mock.fn(async () => {
			throw new Error("save failed");
		});
		const h = harness("AutomationTaskEditor", { rewritePrompt: () => answer.promise, updateTask });
		h.props.task = { ...h.tasks[0], schedule: { type: "manual" } };
		const field = (id) => elements(h.render(), (n) => n.props?.id === id)[0].props;
		const change = (id, value) => field(id).onChange({ target: { value } });
		const rewrite = () => elements(h.render(), (n) => n.type === "Button" && n.props.children?.includes?.("automation.aiRewritePrompt"))[0];
		rewrite().props.onClick();
		if (action === "prompt" || action === "undo") change("task-prompt", "manual text");
		if (action === "undo") change("task-prompt", h.props.task.prompt);
		if (action === "name") change("task-name", "updated");
		if (action === "submit") {
			await h.render().props.onSubmit({ preventDefault() {} });
			assert.equal(updateTask.mock.calls[0].arguments[1].prompt, h.props.task.prompt);
			assert.ok(h.notices.includes("save failed"));
		}
		if (action.startsWith("closed")) h.unmount();
		if (action.endsWith("error")) answer.reject(new Error("rewrite failed"));
		else answer.resolve({ ok: true, prompt: "AI output" });
		await new Promise((resolve) => setImmediate(resolve));
		if (!action.startsWith("closed")) {
			assert.equal(field("task-prompt").value, action === "normal" ? "AI output" : action === "prompt" ? "manual text" : h.props.task.prompt);
			assert.equal(rewrite().props.disabled, false);
		}
		assert.equal(h.notices.includes("automation.aiRewritten"), action === "normal");
		assert.equal(h.notices.includes("rewrite failed"), action === "error");
	});
}
