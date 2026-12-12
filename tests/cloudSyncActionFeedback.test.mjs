import assert from "node:assert/strict";
import test from "node:test";
import { createTsSandbox } from "./helpers/createTsSandbox.mjs";
import { quickMessageHookHost } from "./helpers/quickMessageHookHost.mjs";

function deferred() {
	let resolve;
	let reject;
	const promise = new Promise((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

function actionBarHarness() {
	const host = quickMessageHookHost();
	const jsx = (type, props) => ({ type, props });
	const load = createTsSandbox({
		stubs: {
			react: host.react,
			"react/jsx-runtime": { jsx, jsxs: jsx, Fragment: "fragment" },
			"lucide-react": { ChevronDown: "down", ChevronRight: "right", Eye: "eye", EyeOff: "eye-off" },
			"../../../i18n": { t: (key) => key },
			"../../ui-shadcn/input": { Input: "Input" },
			"../../ui-shadcn/label": { Label: "Label" },
			"../../ui-shadcn/button": { Button: "Button" },
			"../../../lib/utils": { cn: (...classes) => classes.join(" ") },
		},
		globals: { Error },
	});
	const { ProviderActionBar } = load("src/renderer/src/components/app/settings/CloudSyncProviderShell.tsx");
	const props = {
		primaryLabel: "save",
		onPrimary: () => undefined,
		configured: true,
		status: "disconnected",
		onReconnect: () => undefined,
		onDisconnect: () => undefined,
	};
	const render = () => host.render(() => ProviderActionBar(props));
	const find = (tree, predicate) => {
		if (!tree || typeof tree !== "object") return undefined;
		if (predicate(tree)) return tree;
		const children = tree.props?.children;
		for (const child of Array.isArray(children) ? children : [children]) {
			const match = find(child, predicate);
			if (match) return match;
		}
		return undefined;
	};
	const button = (tree, label) => find(tree, (node) => node.type === "Button" && node.props.children === label);
	const feedback = (tree, role) => find(tree, (node) => node.props?.role === role);
	return { props, render, button, feedback };
}

test("ProviderActionBar locks repeated clicks, shows action-local pending and confirmed success", async () => {
	const harness = actionBarHarness();
	const first = deferred();
	let calls = 0;
	harness.props.onReconnect = () => {
		calls += 1;
		return first.promise;
	};

	let tree = harness.render();
	const connect = harness.button(tree, "cloudSync.provider.connect");
	const pendingAction = connect.props.onClick();
	tree = harness.render();
	assert.equal(calls, 1);
	assert.equal(harness.button(tree, "cloudSync.provider.connect").props.loading, true);
	assert.equal(harness.button(tree, "save").props.loading, undefined, "loading must stay on the clicked action");
	await harness.button(tree, "cloudSync.provider.connect").props.onClick();
	assert.equal(calls, 1, "a second click while pending must not start another action");

	first.resolve("Connected");
	await pendingAction;
	tree = harness.render();
	assert.equal(harness.feedback(tree, "status").props.children, "Connected");
	assert.equal(harness.feedback(tree, "alert"), undefined);
});

test("ProviderActionBar displays deferred failures and allows a successful retry", async () => {
	const harness = actionBarHarness();
	const failed = deferred();
	const retried = deferred();
	let calls = 0;
	harness.props.onPrimary = () => {
		calls += 1;
		return calls === 1 ? failed.promise : retried.promise;
	};

	let tree = harness.render();
	const failedAction = harness.button(tree, "save").props.onClick();
	tree = harness.render();
	assert.equal(harness.button(tree, "save").props.loading, true);
	failed.reject(new Error("connection refused"));
	await failedAction;
	tree = harness.render();
	assert.equal(harness.feedback(tree, "alert").props.children, "connection refused");
	assert.equal(harness.button(tree, "cloudSync.provider.connect").props.loading, undefined);

	const retryAction = harness.button(tree, "save").props.onClick();
	tree = harness.render();
	assert.equal(calls, 2);
	retried.resolve("Connected");
	await retryAction;
	tree = harness.render();
	assert.equal(harness.feedback(tree, "alert"), undefined);
	assert.equal(harness.feedback(tree, "status").props.children, "Connected");
});
