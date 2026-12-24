/** 快捷消息 hook 的确定性宿主：模拟 React 槽位、依赖与卸载，不依赖 DOM 或真实计时器。 */
export function quickMessageHookHost() {
	const slots = [];
	let cursor = 0;
	let effects = [];
	const sameDeps = (previous, next) => previous && next && previous.length === next.length && previous.every((value, index) => Object.is(value, next[index]));
	const react = {
		useState(initial) {
			const index = cursor++;
			if (!(index in slots)) slots[index] = { value: typeof initial === "function" ? initial() : initial };
			return [
				slots[index].value,
				(next) => {
					slots[index].value = typeof next === "function" ? next(slots[index].value) : next;
				},
			];
		},
		useReducer(reducer, initialArg, init) {
			const index = cursor++;
			if (!(index in slots)) slots[index] = { value: init ? init(initialArg) : initialArg };
			return [
				slots[index].value,
				(action) => {
					slots[index].value = reducer(slots[index].value, action);
				},
			];
		},
		useSyncExternalStore(_subscribe, getSnapshot) {
			return getSnapshot();
		},
		useRef(value) {
			return (slots[cursor++] ??= { current: value });
		},
		useCallback(callback, deps) {
			const index = cursor++;
			if (!sameDeps(slots[index]?.deps, deps)) slots[index] = { value: callback, deps };
			return slots[index].value;
		},
		useEffectEvent(callback) {
			const index = cursor++;
			slots[index] ??= { invoke: (...args) => slots[index].callback(...args) };
			slots[index].callback = callback;
			return slots[index].invoke;
		},
		useEffect(effect, deps) {
			const index = cursor++;
			if (!sameDeps(slots[index]?.deps, deps))
				effects.push(() => {
					slots[index]?.cleanup?.();
					slots[index] = { cleanup: effect(), deps };
				});
		},
		useMemo(factory, deps) {
			const index = cursor++;
			if (!sameDeps(slots[index]?.deps, deps)) slots[index] = { value: factory(), deps };
			return slots[index].value;
		},
		useLayoutEffect(effect, deps) {
			const index = cursor++;
			if (!sameDeps(slots[index]?.deps, deps))
				effects.push(() => {
					slots[index]?.cleanup?.();
					slots[index] = { cleanup: effect(), deps };
				});
		},
		useId() {
			const index = cursor++;
			return (slots[index] ??= { value: `id-${index}` }).value;
		},
		// 模块级 createContext（如 removal/RemovalList 的 generation context）在 import 时
		// 就会调用；沙箱只求值模块顶层、不渲染子组件，给个带 _currentValue 的壳即可。
		createContext(defaultValue) {
			return { _currentValue: defaultValue, Provider: "provider", Consumer: "consumer" };
		},
		useContext(context) {
			return context?._currentValue;
		},
		memo(component) {
			return component;
		},
		forwardRef(render) {
			return (props) => render(props, null);
		},
		// 类组件只能被 extends：沙箱不渲染子组件，也给不出真实生命周期，给一个能继承的壳即可
		//（VirtualRunList 的 RunListLayoutSnapshot 用 getSnapshotBeforeUpdate 读切换前几何）。
		Component: class Component {
			constructor(props = {}) {
				this.props = props;
			}

			setState(next) {
				this.state = typeof next === "function" ? next(this.state) : { ...(this.state ?? {}), ...next };
			}
		},
		Suspense: "Suspense",
	};
	return {
		react,
		render(callback) {
			cursor = 0;
			const result = callback();
			const pending = effects;
			effects = [];
			for (const effect of pending) effect();
			return result;
		},
		unmount() {
			for (const slot of slots) slot?.cleanup?.();
		},
	};
}

/**
 * 最小确定性元素树渲染器：每个函数组件路径分配一份独立的 hook 宿主（复用上面的槽位实现），
 * 把 JSX 元素展开成普通节点树，供不依赖 DOM 的 UI 行为测试遍历与触发事件。
 * 同一路径多次 render 会沿用同一宿主的槽位（模拟重渲染），reset 清空全部实例。
 */
export function createTreeRenderer() {
	const hosts = new Map();
	let active = null;
	// 模块加载时拿到的是同一个 react 壳：渲染哪个组件就代理到它对应的宿主槽位。
	const template = quickMessageHookHost().react;
	const react = { ...template };
	for (const name of ["useState", "useReducer", "useSyncExternalStore", "useRef", "useCallback", "useEffectEvent", "useEffect", "useMemo", "useLayoutEffect", "useId"]) {
		react[name] = (...args) => {
			if (!active) throw new Error(`${name} called outside a component render`);
			return active.react[name](...args);
		};
	}
	function renderNode(node, path) {
		if (node === null || node === undefined || typeof node === "boolean") return null;
		if (typeof node === "string" || typeof node === "number") return node;
		if (Array.isArray(node))
			return node
				.map((child, index) => renderNode(child, `${path}.${index}`))
				.flat(Infinity)
				.filter((child) => child !== null && child !== undefined);
		if (typeof node !== "object") return null;
		const { type, props } = node;
		if (typeof type === "symbol") return renderNode(props?.children, `${path}/fragment`);
		if (typeof type === "string") {
			const children = renderNode(props?.children, `${path}/<${type}>`);
			return { type, props: props ?? {}, children: Array.isArray(children) ? children.flat(Infinity) : children };
		}
		if (typeof type !== "function") return null;
		const key = `${path}/${type.name || "anon"}`;
		let host = hosts.get(key);
		if (!host) hosts.set(key, (host = quickMessageHookHost()));
		const previous = active;
		active = host;
		let output;
		try {
			output = host.render(() => type(props ?? {}));
		} finally {
			active = previous;
		}
		return renderNode(output, key);
	}
	return {
		react,
		render(element) {
			return renderNode(element, "root");
		},
		reset() {
			hosts.clear();
		},
	};
}

/** 深度遍历渲染出的普通节点树。 */
export function walkTree(node, visit) {
	if (node === null || node === undefined) return;
	if (Array.isArray(node)) {
		for (const child of node) walkTree(child, visit);
		return;
	}
	if (typeof node !== "object") return;
	visit(node);
	walkTree(node.children, visit);
}

/** 收集指定标签类型的节点（如 "button" / "menuitem"）。 */
export function collectByType(tree, type) {
	const found = [];
	walkTree(tree, (node) => {
		if (node.type === type) found.push(node);
	});
	return found;
}

/** 拼接节点树下所有文本内容。 */
export function textOfTree(node) {
	if (node === null || node === undefined || typeof node === "boolean") return "";
	if (typeof node === "string" || typeof node === "number") return String(node);
	if (Array.isArray(node)) return node.map(textOfTree).join("");
	if (typeof node === "object") return textOfTree(node.children);
	return "";
}
