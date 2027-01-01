import { createContext, useCallback, useEffect, useRef, type RefObject } from "react";

export type GitSectionViewport = {
	scrollRef: RefObject<HTMLDivElement | null>;
	contentRef: RefObject<HTMLDivElement | null>;
	margin: number;
	active: boolean;
	collapsed: boolean;
	reportTotal: (count: number | undefined) => void;
};
export const GitSectionContext = createContext<GitSectionViewport | null>(null);

type Entry = {
	contentRef: GitSectionViewport["contentRef"];
	setMargin: (margin: number) => void;
	setVisible: (visible: boolean) => void;
	jump: () => void;
};

/** 同一滚动窗只量一遍。注册与清理随 React section 生命周期，不观察虚拟行挂卸。
 * 内容顶边相对滚动原点的坐标不随 scrollTop 变化，滚动本身只交给虚拟器。 */
export function useScrollMargin(order: string) {
	const scrollRef = useRef<HTMLDivElement>(null);
	const entries = useRef(new Map<HTMLElement, Entry>());
	// 远跳时相邻仓刚进入预取区，异步增高可能把目标挤到屏外。只在用户未接管滚动时保持锚点。
	const destination = useRef<HTMLElement | null>(null);
	const observers = useRef<{ resize: ResizeObserver; intersection: IntersectionObserver } | null>(null);
	const measure = useCallback(() => {
		const root = scrollRef.current;
		if (!root || !root.clientHeight) return;
		const top = root.getBoundingClientRect().top + root.clientTop;
		const anchor = destination.current;
		if (anchor?.isConnected) root.scrollTop += anchor.getBoundingClientRect().top - top;
		const origin = top - root.scrollTop;
		for (const entry of entries.current.values()) {
			const content = entry.contentRef.current;
			if (content?.getClientRects().length) entry.setMargin(Math.round(content.getBoundingClientRect().top - origin));
		}
	}, []);
	const register = useCallback((node: HTMLElement, entry: Entry) => {
		entries.current.set(node, entry);
		const content = entry.contentRef.current;
		observers.current?.resize.observe(node);
		if (content) observers.current?.resize.observe(content);
		observers.current?.intersection.observe(node);
		return () => {
			if (destination.current === node) destination.current = null;
			entries.current.delete(node);
			observers.current?.resize.unobserve(node);
			if (content) observers.current?.resize.unobserve(content);
			observers.current?.intersection.unobserve(node);
		};
	}, []);
	useEffect(() => {
		const root = scrollRef.current;
		if (!root) return;
		const resize = new ResizeObserver(measure);
		const intersection = new IntersectionObserver(
			(changes) => {
				for (const change of changes) if (change.target instanceof HTMLElement) entries.current.get(change.target)?.setVisible(change.isIntersecting);
			},
			{ root, rootMargin: "240px 0px" },
		);
		observers.current = { resize, intersection };
		resize.observe(root);
		const release = () => {
			destination.current = null;
		};
		const inputs = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
		for (const event of inputs) root.addEventListener(event, release, { capture: true, passive: true });
		// 子组件 effect 先运行，首次挂载时它们已经登记。
		for (const [node, entry] of entries.current) {
			resize.observe(node);
			intersection.observe(node);
			if (entry.contentRef.current) resize.observe(entry.contentRef.current);
		}
		return () => {
			for (const event of inputs) root.removeEventListener(event, release, true);
			resize.disconnect();
			intersection.disconnect();
			observers.current = null;
		};
	}, [measure]);
	// 仅仓库重排而未变高时 ResizeObserver 不会通知。
	useEffect(measure, [measure, order]);
	const jump = useCallback((path: string) => {
		for (const [node, entry] of entries.current)
			if (node.dataset.gitRepository === path) {
				destination.current = node;
				entry.jump();
				return;
			}
	}, []);
	return { scrollRef, register, jump };
}
