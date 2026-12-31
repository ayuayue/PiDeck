import { type RefObject, useLayoutEffect, useRef } from "react";
import "./turnScrollbar.css";

type Props = { timelineRef?: RefObject<HTMLElement | null>; count: number; label: string; older?: boolean; newer?: boolean; onScrollBy?: (delta: number, precise?: boolean) => void };

// 目录负责远跳。按真实可滚距离定位；极长窗口分段，保留抓取精度。
export function TurnScrollbar(props: Props) {
	const track = useRef<HTMLInputElement>(null);
	const current = useRef(props);
	const sync = useRef<() => void>(() => {});
	useLayoutEffect(() => {
		const { older, newer } = current.current;
		current.current = props;
		// 滚动与尺寸已由事件处理，普通 React 提交不读布局。
		if (older !== props.older || newer !== props.newer) sync.current();
	});
	useLayoutEffect(() => {
		const viewport = props.timelineRef?.current,
			slider = track.current;
		if (!viewport || !slider) return;
		const el = viewport,
			node = slider;
		const doc = el.ownerDocument,
			win = doc.defaultView!;
		let frame = 0,
			held = false,
			last = 0,
			remainder = 0,
			speed = 0,
			stamp = 0,
			scale = 1;
		let middle: number | undefined;
		let origin = 0,
			extent = 0,
			pageShift = 0;
		const move = (dy: number) => {
			if (dy) current.current.onScrollBy?.(dy, held || middle !== undefined);
		};
		const update = (releasedValue?: number) => {
			if (held) return;
			const h = el.clientHeight;
			if (!h) return;
			const { older, newer } = current.current;
			const max = Math.max(0, el.scrollHeight - h);
			const top = Math.min(max, Math.max(0, el.scrollTop));
			// 有后续页时留出跨页行程；没有时，两个端点严格对应正文首尾。
			const margin = h * 0.45;
			// 两端都可翻页时，拖动中上方行的测高会同时改变 top 和 max。
			// 保留抓取位置，把误差分配给两端的翻页余量，不能改变正文位置。
			if (!older || !newer || max + 2 * margin > 7 * h) pageShift = 0;
			else if (releasedValue !== undefined && releasedValue > 0 && releasedValue < 10000) {
				pageShift = top + margin - (releasedValue / 10000) * (max + 2 * margin);
			}
			pageShift = Math.max(-margin / 2, Math.min(margin / 2, pageShift));
			const low = older ? -margin + pageShift : 0,
				high = max + (newer ? margin + pageShift : 0);
			const span = Math.min(high - low, 7 * h);
			const visibility = span ? "visible" : "hidden";
			if (node.style.visibility !== visibility) node.style.visibility = visibility;
			if (!span) return;
			// 只在超长单页快到行程边界时平移局部坐标，避免每次滚动都重置为中点。
			if (extent !== span || top < origin || top > origin + span) origin = top - span / 2;
			origin = Math.max(low, Math.min(high - span, origin));
			extent = span;
			scale = span / 10000;
			const next = Math.round((top - origin) / scale);
			if (node.valueAsNumber !== next) node.valueAsNumber = next;
			last = next;
		};
		sync.current = update;
		function step(now: number) {
			frame = 0;
			if (!speed) return;
			// 同一帧内收到按键/鼠标事件时，帧时间戳可能早于启动时刻，不能反向走一步。
			move(speed * Math.max(0, Math.min(100, now - stamp)));
			stamp = now;
			if (speed) frame = requestAnimationFrame(step);
		}
		function drive(v: number) {
			speed = v;
			if (!v) {
				cancelAnimationFrame(frame);
				frame = 0;
			} else if (!frame) {
				stamp = performance.now();
				frame = requestAnimationFrame(step);
			}
		}
		function stop() {
			const releasedValue = held ? node.valueAsNumber : undefined;
			held = false;
			middle = undefined;
			drive(0);
			delete node.dataset.moving;
			el.classList.remove("timeline-pan");
			update(releasedValue);
		}
		function start(e: PointerEvent) {
			if (e.button !== 0) return;
			stop();
			held = true;
			last = node.valueAsNumber;
			remainder = 0;
			node.dataset.moving = "drag";
		}
		function input() {
			const next = node.valueAsNumber;
			// 保留 Chromium 按设备像素取整的余量；跨页时不携带撞到边界的位移。
			const top = el.scrollTop;
			const delta = (next - last) * scale + remainder;
			move(delta);
			const error = delta - (el.scrollTop - top);
			remainder = Math.abs(error) < 1 ? error : 0;
			last = next;
			if (!held) {
				update();
				return;
			}
			const edge = next === 0 ? -1 : next === 10000 ? 1 : 0;
			drive((edge * el.clientHeight) / 500);
		}
		function down(e: MouseEvent) {
			if (middle !== undefined) {
				stop();
				e.preventDefault();
				return;
			}
			if (e.button !== 1 || !(e.target instanceof Element) || !el.contains(e.target) || e.target.closest("a,button,textarea,input,select,[contenteditable=true]")) return;
			e.preventDefault();
			stop();
			middle = e.clientY;
			el.classList.add("timeline-pan");
			node.dataset.moving = "middle";
		}
		function pan(e: MouseEvent) {
			if (middle === undefined) return;
			const dy = e.clientY - middle;
			drive(Math.sign(dy) * Math.min(el.clientHeight / 400, Math.max(0, Math.abs(dy) - 6) / 85));
		}
		function up(e: MouseEvent) {
			if (held || (middle !== undefined && e.button === 1 && Math.abs(e.clientY - middle) > 6)) stop();
		}
		function wheel(e: WheelEvent) {
			if (middle !== undefined || held) stop();
			if (e.target === node) {
				e.preventDefault();
				move(e.deltaY);
			}
		}
		function key(e: KeyboardEvent) {
			if (middle !== undefined) stop();
			if (e.target !== node) return;
			const h = el.clientHeight;
			const steps: Record<string, number> = { ArrowDown: 48, ArrowUp: -48, PageDown: h * 0.85, PageUp: -h * 0.85, Home: -3 * h, End: 3 * h };
			if (e.key in steps) {
				e.preventDefault();
				move(steps[e.key]);
			}
		}
		const events = new AbortController(),
			signal = events.signal;
		node.addEventListener("pointerdown", start, { signal });
		node.addEventListener("input", input, { signal });
		node.addEventListener("pointercancel", stop, { signal });
		node.addEventListener(
			"lostpointercapture",
			() => {
				if (held) stop();
			},
			{ signal },
		);
		doc.addEventListener("mousedown", down, { signal, capture: true });
		doc.addEventListener("mousemove", pan, { signal });
		doc.addEventListener("mouseup", up, { signal, capture: true });
		doc.addEventListener("keydown", key, { signal });
		node.addEventListener("wheel", wheel, { signal, passive: false });
		el.addEventListener("wheel", wheel, { signal, passive: true });
		win.addEventListener("blur", stop, { signal });
		// 输入和锚点先读几何，再在绘制前提交原生滑块。直接在 scroll 事件内写
		// range.value 会使同帧后续读者强制同步布局。
		let syncFrame = 0;
		el.addEventListener(
			"scroll",
			() => {
				if (held || syncFrame) return;
				syncFrame = win.requestAnimationFrame(() => {
					syncFrame = 0;
					update();
				});
			},
			{ signal, passive: true },
		);
		signal.addEventListener("abort", () => win.cancelAnimationFrame(syncFrame));
		const resize = new ResizeObserver(() => update());
		resize.observe(el);
		if (el.firstElementChild) resize.observe(el.firstElementChild);
		// The menu boundary can move or wrap the viewport. Bind the rail to the
		// measured element for exactly the lifetime of its input handlers.
		const style = getComputedStyle(el);
		const gutter = el.offsetWidth - el.clientWidth - Number.parseFloat(style.borderLeftWidth) - Number.parseFloat(style.borderRightWidth);
		el.style.setProperty("--turn-gutter", `${Math.max(0, gutter)}px`);
		el.dataset.turnScrollbar = "bound";
		node.dataset.bound = "";
		update();
		return () => {
			delete el.dataset.turnScrollbar;
			el.style.removeProperty("--turn-gutter");
			delete node.dataset.bound;
			events.abort();
			resize.disconnect();
			stop();
			sync.current = () => {};
		};
	}, [props.timelineRef]);
	return <input ref={track} type="range" className="turn-scrollbar" min={0} max={10000} defaultValue={5000} aria-label={props.label} aria-orientation="vertical" data-count={props.count} />;
}
