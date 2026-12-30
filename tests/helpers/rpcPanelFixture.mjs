import { quickMessageHookHost } from "./quickMessageHookHost.mjs";

export function rpcPanelFixture() {
	const host = quickMessageHookHost();
	const watching = [];
	let subscribed;
	const rpcLogs = {
		getLive: async () => [],
		setWatching: async (_agentId, enabled) => watching.push(enabled),
		onLog(callback) {
			subscribed = callback;
			return () => {
				subscribed = null;
			};
		},
	};
	const options = {
		globals: { window: { piDesktop: { rpcLogs } } },
		stubs: {
			react: host.react,
			"../../i18n": { t: (key) => key },
			"../ui-shadcn/button": { Button: "button" },
			"../ui-shadcn/input": { Input: "input" },
			"../../lib/utils": { cn: (...values) => values.join(" ") },
			"../../utils/notice": {},
			"../session/timeline/FlatTimelineViewport": { FlatTimelineViewport: "viewport" },
			"./ModelTraceDetail": {},
		},
	};
	function render(Panel) {
		const element = host.render(() => Panel({ agentId: "one", onClose() {} }));
		const nodes = [];
		function visit(node) {
			if (Array.isArray(node)) return node.forEach(visit);
			if (!node?.props) return;
			nodes.push(node);
			visit(node.props.children);
		}
		visit(element);
		return { root: element.props, viewport: nodes.find((node) => node.type === "viewport").props, toggle: nodes.find((node) => node.props.title === "rpc.autoScroll").props };
	}
	return { options, render, watching, unmount: host.unmount, listener: () => subscribed };
}
