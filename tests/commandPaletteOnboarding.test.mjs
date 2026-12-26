import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

for (const seenWhileWaiting of [false, true]) {
	test("command palette checks onboarding state when the delayed dialog fires: seen=" + seenWhileWaiting, () => {
		const storage = new Map();
		const opened = [];
		let fire;
		let onMutation;
		let booting = true;
		let disconnected = false;
		const { CommandPaletteOnboarding, markCommandPaletteOnboardingSeen } = loadTsCommonJs("src/renderer/src/components/overlays/CommandPaletteOnboarding.tsx", {
			globals: {
				localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
				window: { setTimeout: (callback) => (fire = callback) },
				document: { activeElement: null, querySelector: () => null, getElementById: (id) => (booting && id === "boot-overlay" ? { parentNode: {} } : null) },
				MutationObserver: class {
					constructor(callback) {
						onMutation = callback;
					}
					observe() {}
					disconnect() {
						disconnected = true;
					}
				},
				HTMLElement: class {},
			},
			stubs: {
				react: { useCallback: (fn) => fn, useEffect: (fn) => fn(), useState: (value) => [value, (next) => opened.push(next)] },
				"react/jsx-runtime": { jsx: () => null, jsxs: () => null },
				"lucide-react": {},
				"../../i18n": { t: (key) => key },
				"../../../../shared/shortcuts": {},
				"../../hooks/useShortcutBindings": { useShortcutBindings: () => ({}) },
				"../ui-shadcn/button": {},
				"../ui-shadcn/dialog": {},
			},
		});
		CommandPaletteOnboarding({ onTryNow() {} });
		assert.equal(fire, undefined, "startup time must not consume the reading delay");
		onMutation();
		assert.equal(fire, undefined);
		booting = false;
		onMutation();
		assert.equal(disconnected, true);
		assert.equal(typeof fire, "function");
		if (seenWhileWaiting) markCommandPaletteOnboardingSeen();
		fire();
		assert.deepEqual(opened, seenWhileWaiting ? [] : [true]);
	});
}

test("onboarding stays unmounted from the first send until the runtime is idle", () => {
	let status = "idle";
	const dialog = () => null;
	const onboarding = () => null;
	const { WorkbenchDialogs } = loadTsCommonJs("src/renderer/src/components/workbench/WorkbenchDialogs.tsx", {
		stubs: {
			jotai: { useAtomValue: () => ({ status }) },
			"../../atoms/composer-atoms": { currentSessionSendStateAtom: {} },
			"../../i18n": { t: (key) => key },
			"../overlays/CommandPaletteOnboarding": { CommandPaletteOnboarding: onboarding },
			"../overlays/CommandPalette": { CommandPalette: dialog },
			"../overlays/CuaApprovalDialog": { CuaApprovalDialog: dialog },
			"../overlays/MobilePairingApprovalDialog": { MobilePairingApprovalDialog: dialog },
			"../app/DataModeChoiceDialog": { DataModeChoiceDialog: dialog },
			"../app/DataEnvMismatchDialog": { DataEnvMismatchDialog: dialog },
		},
	});
	const offered = (overrides = {}) => {
		const tree = WorkbenchDialogs({ palette: { activeProjectId: "project", ...overrides }, cuaApproval: {} });
		return tree.props.children.some((child) => child?.type === onboarding);
	};
	assert.equal(offered(), true);
	for (status of ["activating", "sending"]) assert.equal(offered(), false);
	status = "idle";
	assert.equal(offered({ activeProjectHasBusyAgent: true }), false);
	assert.equal(offered({ commandPaletteOpen: true }), false);
	assert.equal(offered({ settingsPageActive: true }), false);
	assert.equal(offered({ quickTaskActive: true }), false);
	assert.equal(offered({ activeProjectId: undefined }), false);
	assert.equal(offered(), true);
});
