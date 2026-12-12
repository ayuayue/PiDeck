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
		useEffect(effect) {
			const index = cursor++;
			if (!(index in slots)) {
				slots[index] = true;
				effects.push(effect);
			}
		},
	};
	const tasks = ["a", "b"].map((id) => ({ id, name: `Task ${id}`, projectId: "project", prompt: "Keep this prompt", enabled: true, schedule: { type: "cron", expression: "0 9 * * *" } }));
	const atoms = { automationTasksAtom: "tasks", automationRunningTaskIdsAtom: "running", automationRunsAtom: "runs" };
	const values = { tasks, running: new Set(), runs: [], projects: [{ id: "project", name: "Project" }], dsh: { state: "ready" } };
	const notices = [];
	const stubs = {
		react,
		jotai: { useAtomValue: (atom) => values[atom] },
		"lucide-react": Object.fromEntries(["Edit", "Loader2", "Play", "Plus", "Trash2", "ChevronDown", "Sparkles", "X"].map((name) => [name, name])),
		"../../atoms/automation-atoms": atoms,
		"../../atoms/project-atoms": { projectInventoryAtom: "projects" },
		"../../atoms": { dshRuntimeStatusAtom: "dsh" },
		"../../../../shared/types/dshRuntime": { dshSendBlockReason: () => null },
		"../../desktopApi": { desktopApi: { automation: { previewCron: async () => ({ valid: true, nextRuns: [1, 2, 3] }), ...automation }, settings: { get: async () => ({}) } } },
		"../../i18n": { t: (key) => key },
		"../../utils/notice": { showNotice: (message) => notices.push(message) },
		"../common/AsyncState": { AsyncEmptyBlock: "AsyncEmptyBlock" },
		"../session/ComposerComponents": { ModelPicker: "ModelPicker" },
		"../session/sessionPickerOptions": { THINKING_LEVELS: [] },
		"../../hooks/useBackendModelCatalog": { useBackendModelCatalog: () => ({ models: [] }) },
		"./CronScheduleBuilder": { CronScheduleBuilder: "CronScheduleBuilder" },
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
			const save = () => {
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
