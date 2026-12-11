import { StrictMode, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import type { Virtualizer } from "@tanstack/react-virtual";
import { VirtualStack } from "../../src/renderer/src/components/ui-shadcn/virtual-stack";

// Observe the real private callback Map without adding a production diagnostics API.
const callbackMaps = new Set<Map<unknown, unknown>>();
const NativeMap = globalThis.Map;
globalThis.Map = class<K, V> extends NativeMap<K, V> {
	override set(key: K, value: V) {
		if (typeof key === "string" && key.startsWith("probe-row-") && typeof value === "function") callbackMaps.add(this);
		return super.set(key, value);
	}
};
// Replay genuine, previously delivered RO entries after their nodes leave the DOM.
const resizeDeliveries = new Map<Element, { entry: ResizeObserverEntry; callback: ResizeObserverCallback; observer: ResizeObserver }>();
const NativeResizeObserver = globalThis.ResizeObserver;
globalThis.ResizeObserver = class extends NativeResizeObserver {
	constructor(callback: ResizeObserverCallback) {
		super((entries, observer) => {
			for (const entry of entries) {
				if (entry.target.hasAttribute("data-index")) resizeDeliveries.set(entry.target, { entry, callback, observer });
			}
			callback(entries, observer);
		});
	}
};
let attaches = 0;
let detaches = 0;
let keyCalls = 0;
let instance: Virtualizer<HTMLElement, HTMLDivElement> | null = null;
const instanceRef = {
	get current() {
		return instance;
	},
	set current(value: Virtualizer<HTMLElement, HTMLDivElement> | null) {
		if (value && value !== instance) {
			const measure = value.measureElement;
			value.measureElement = (node) => {
				if (node) attaches++;
				else detaches++;
				measure(node);
			};
		}
		instance = value;
	},
};
let update: (() => void) | undefined;
let replace: (() => void) | undefined;
let shorten: (() => void) | undefined;
let reorder: (() => void) | undefined;
let detachRetiredRef: (() => void) | undefined;

const initialItems = Array.from({ length: 200 }, (_, index) => `probe-row-0-${index}`);

function Row({ item }: { item: string }) {
	const [selected, setSelected] = useState(false);
	return (
		<button type="button" data-selected={selected} onClick={() => setSelected((value) => !value)} style={{ height: 30, width: "100%", boxSizing: "border-box" }}>
			{item}
		</button>
	);
}

function Fixture() {
	const scrollRef = useRef<HTMLDivElement>(null);
	const [items, setItems] = useState(initialItems);
	const [tick, setTick] = useState(0);
	const generation = useRef(0);
	update = () => flushSync(() => setTick((value) => value + 1));
	replace = () => {
		generation.current++;
		const next = Array.from({ length: 200 }, (_, index) => `probe-row-${generation.current}-${index}`);
		flushSync(() => setItems(next));
	};
	shorten = () => flushSync(() => setItems(initialItems.slice(0, 3)));
	reorder = () =>
		flushSync(() =>
			setItems((previous) => {
				const next = [...previous];
				[next[3], next[4]] = [next[4], next[3]];
				return next;
			}),
		);
	return (
		<div ref={scrollRef} data-testid="scroll" data-tick={tick} style={{ height: 240, overflow: "auto", position: "relative" }}>
			<VirtualStack
				items={items}
				getKey={(item) => {
					keyCalls++;
					return item;
				}}
				renderItem={(item) => <Row item={item} />}
				scrollRef={scrollRef}
				estimateHeight={30}
				virtualizerRef={instanceRef}
			/>
		</div>
	);
}

const root = createRoot(document.getElementById("root")!);
const strict = new URLSearchParams(location.search).get("strict") !== "false";
root.render(
	strict ? (
		<StrictMode>
			<Fixture />
		</StrictMode>
	) : (
		<Fixture />
	),
);

export type VirtualStackProbe = typeof probe;
const savedRefs = new NativeMap<unknown, unknown>();
const probe = {
	saveRefs: () => {
		savedRefs.clear();
		for (const map of callbackMaps) for (const [key, callback] of map) savedRefs.set(key, callback);
	},
	unchangedRefs: () => [...callbackMaps].reduce((count, map) => count + [...map].filter(([key, callback]) => savedRefs.get(key) === callback).length, 0),
	saveFirstRef: () => {
		const callback = [...callbackMaps].map((map) => map.get("probe-row-0-0")).find((value) => typeof value === "function");
		if (typeof callback !== "function") throw new Error("First row has no cached ref");
		detachRetiredRef = () => callback(null);
	},
	detachRetiredRef: () => detachRetiredRef?.(),
	replayDetachedResizes: () => {
		let delivered = 0;
		for (const [node, { entry, callback, observer }] of resizeDeliveries) {
			if (node.isConnected) continue;
			callback([entry], observer);
			delivered++;
		}
		return delivered;
	},
	update: () => update?.(),
	replace: () => replace?.(),
	shorten: () => shorten?.(),
	reorder: () => reorder?.(),
	unmount: () => flushSync(() => root.unmount()),
	reset: () => {
		attaches = 0;
		detaches = 0;
		keyCalls = 0;
	},
	stats: () => ({
		attaches,
		detaches,
		keyCalls,
		callbackCount: [...callbackMaps].reduce((sum, map) => sum + map.size, 0),
		callbackKeys: [...callbackMaps].flatMap((map) => [...map.keys()]),
		elementCount: instance?.elementsCache.size ?? 0,
		connectedElements: [...(instance?.elementsCache.values() ?? [])].filter((node) => node.isConnected).length,
		rowCount: document.querySelectorAll("[data-virtual-stack] [data-index]").length,
	}),
};
declare global {
	interface Window {
		virtualStackProbe: VirtualStackProbe;
	}
}
window.virtualStackProbe = probe;
