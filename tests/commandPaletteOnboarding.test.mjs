import assert from "node:assert/strict";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

for (const seenWhileWaiting of [false, true]) {
	test("command palette checks onboarding state when the delayed dialog fires: seen=" + seenWhileWaiting, () => {
		const storage = new Map();
		const opened = [];
		let fire;
		const { CommandPaletteOnboarding, markCommandPaletteOnboardingSeen } = loadTsCommonJs("src/renderer/src/components/overlays/CommandPaletteOnboarding.tsx", {
			globals: {
				localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
				window: { setTimeout: (callback) => (fire = callback) },
				document: { activeElement: null, querySelector: () => null },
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
		CommandPaletteOnboarding({ enabled: true, onTryNow() {} });
		assert.equal(typeof fire, "function");
		if (seenWhileWaiting) markCommandPaletteOnboardingSeen();
		fire();
		assert.deepEqual(opened, seenWhileWaiting ? [] : [true]);
	});
}
