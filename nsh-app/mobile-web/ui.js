// Display only: technical IDs/relative file paths are passed to the host unchanged.
export function display(value) {
	return String(value ?? "")
		.replace(/(?:file:\/\/\/?|\b[a-z]:[\\/]|\\\\[^\\\s]+\\|~\/)[^\n"'`<>|]+/gi, "[本地路径]")
		.replace(/(^|[\s(=:"'`>\[，：])\/(?![/*])(?:[^\s/"'`<>|]+\/)+[^\s"'`<>|,;)]*/g, "$1[本地路径]");
}

export function el(tag, cls = "", ...children) {
	const node = document.createElement(tag);
	node.className = cls;
	for (const child of children) {
		if (child != null) node.append(child instanceof Node ? child : display(child));
	}
	return node;
}

const paths = {
	tasks: "M9 5h12M9 12h12M9 19h12M2 5l2 2 3-4M2 12l2 2 3-4M2 19l2 2 3-4",
	pin: "M9 3h6m-5 0-1 8-3 3v2h12v-2l-3-3-1-8M12 16v5",
	star: "M12 3l2.8 5.8 6.4.9-4.6 4.5 1.1 6.4-5.7-3-5.7 3 1.1-6.4-4.6-4.5 6.4-.9z",
	settings: "M9 4V2h6v2l2 1 2-1 3 5-2 1v4l2 1-3 5-2-1-2 1v2H9v-2l-2-1-2 1-3-5 2-1v-4L2 9l3-5 2 1zM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0",
	computer: "M3 4h18v13H3z M8 21h8 M12 17v4",
	chevrons: "m8 9 4-4 4 4m-8 6 4 4 4-4",
	back: "M20 12H4m7-7-7 7 7 7",
	close: "M6 6l12 12M6 18 18 6",
	add: "M12 4v16M4 12h16",
	folder: "M3 6a2 2 0 0 1 2-2h5l3 3h6a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 10h18",
	file: "M5 3h9l5 5v13H5zM14 3v6h5M9 13h6M9 17h4",
	search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0m-2 5 6 6",
	chat: "M20 14a4 4 0 0 1-4 4H9l-5 3V7a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4zM8 9h8m-8 4h5",
	git: "M8 6a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M8 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0M5.5 9v6M8 18q10 0 10-9M20.5 6a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0",
	image: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2M3 17l6-6 5 5 3-3 4 4M16 8h.1",
	up: "M12 20V4m-7 7 7-7 7 7",
	stop: "M6 6h12v12H6z",
	think: "M9 18h6m-5 3h4M8 15c0-2-3-3-3-6a7 7 0 1 1 14 0c0 3-3 4-3 6",
	tool: "M4 6l6 6-6 6m8 0h8",
	check: "M4 12l5 5L20 6",
	down: "M6 9l6 6 6-6",
	theme: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 3v18M15 5v14M18 7v10",
	refresh: "M21 4v6h-6M3 20v-6h6M20 10a8 8 0 0 0-15-2m-1 6a8 8 0 0 0 15 2",
};

export function icon(name) {
	const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("aria-hidden", "true");
	const path = document.createElementNS(svg.namespaceURI, "path");
	path.setAttribute("d", paths[name]);
	if (name === "stop") path.setAttribute("fill", "currentColor");
	svg.append(path);
	return svg;
}

export function button(label, run, cls = "", ...children) {
	const node = el("button", cls, ...(children.length ? children : [label]));
	node.type = "button";
	node.title = display(label);
	node.setAttribute("aria-label", node.title);
	node.onclick = run;
	return node;
}

export const action = (name, label, run) => button(label, run, "square", icon(name));
export const clip = text => Object.assign(el("span", "clip", text), { title: display(text) });
export const input = (label, type = "text") => {
	const field = el("input");
	Object.assign(field, { placeholder: label, type, autocomplete: "off" });
	field.setAttribute("aria-label", label);
	return field;
};
export function search(label, update) {
	const field = input(label, "search");
	field.oninput = () => update(field.value.trim());
	return el("label", "search", icon("search"), field);
}

export const dialog = document.querySelector("dialog");
dialog.onclick = event => { if (event.target === dialog) close(); };
export function close() {
	dialog.close();
	dialog.replaceChildren();
}
dialog.oncancel = () => dialog.replaceChildren();
window.addEventListener("pideck-back", event => {
	if (!dialog.open) return;
	event.preventDefault();
	// Use the same dismiss action as the visible button, including unsaved-edit checks.
	dialog.querySelector(".panel > .bar button")?.click();
});
export function panel(title, ...content) {
	const h = el("h2", "clip", title);
	h.id = "panel-title";
	const body = el("div", "panel", el("header", "bar", h, action("close", "关闭", close)), ...content);
	dialog.replaceChildren(body);
	if (!dialog.open) dialog.showModal();
	return body;
}

// Invalidate all prior requests together when authorization changes (including late 401s).
let epoch = new AbortController();
export const remoteCaps = { combinedOpen: false };
export function invalidate() {
	epoch.abort();
	epoch = new AbortController();
	remoteCaps.combinedOpen = false;
	close();
}
// Leave room on HTTP/1 connections for foreground actions and authorization checks.
let polling = 0;
// Fetch limits all outstanding keepalive bodies in a page to 64 KiB combined.
let sendingBytes = 0;
const waiting = new Set();
async function pollSlot(session, signal) {
	if (polling < 3) { polling++; return; }
	await new Promise((resolve, reject) => {
		function finish() {
			waiting.delete(start);
			session.removeEventListener("abort", cancel);
			signal?.removeEventListener("abort", cancel);
		}
		function start() { finish(); resolve(); }
		function cancel() { finish(); reject(new Error("连接已关闭")); }
		waiting.add(start);
		session.addEventListener("abort", cancel);
		signal?.addEventListener("abort", cancel);
	});
}
export async function api(op, body = {}, signal) {
	const controller = new AbortController();
	const session = epoch.signal;
	let reserved = 0;
	if (signal?.aborted) throw new Error("连接已关闭");
	if (op === "poll") await pollSlot(session, signal);
	const cancel = () => controller.abort();
	session.addEventListener("abort", cancel);
	signal?.addEventListener("abort", cancel);
	const timer = setTimeout(cancel, ["open", "commit", "stage", "unstage", "gitPull", "gitPush"].includes(op) ? 90000 : op === "ping" || op === "poll" ? 8000 : 30000);
	try {
		if (session.aborted || signal?.aborted) throw new Error("连接已关闭");
		const json = JSON.stringify(body);
		const bytes = op === "send" && json.length <= 65536 ? new TextEncoder().encode(json).length : 0;
		if (bytes && sendingBytes + bytes <= 65536) {
			reserved = bytes;
			sendingBytes += bytes;
		}
		const response = await fetch(`/api/${op}`, {
			method: "POST", mode: "same-origin", referrerPolicy: "same-origin", credentials: "same-origin", redirect: "error", cache: "no-store",
			headers: { "Content-Type": "application/json" }, body: json, keepalive: reserved > 0, signal: controller.signal,
		});
		const data = await response.json().catch(() => null);
		if (op === "send" && response.ok && data === null) throw new TypeError(); // Lost response body; reconcile, never resend.
		if (session.aborted || signal?.aborted) throw new Error("连接已关闭");
		if (!response.ok) {
			if (response.status === 503) {
				if (op === "sessions" || op === "send") throw new Error(display(data?.error || "电脑忙，请稍后重试"));
				throw new TypeError();
			}
			if (response.status === 403 && op !== "pair" && op !== "confirm" && op !== "ping") window.dispatchEvent(new Event("permissionchange"));
			if (response.status === 401 && op !== "pair" && op !== "confirm") window.dispatchEvent(new Event("unauthorized"));
			throw Object.assign(new Error(display(data?.error || `请求失败 (${response.status})`)), { status: response.status });
		}
		if (data === null) throw new Error("电脑未返回有效数据");
		if (data.caps?.combinedOpen) remoteCaps.combinedOpen = true;
		return data;
	} catch (error) {
		if (error instanceof TypeError || controller.signal.aborted) {
			// 单次轮询超时或网络抖动只由所属会话退避重试，不打断其它会话或触发全工作台重连。
			if (op !== "poll" && !session.aborted && !signal?.aborted) window.dispatchEvent(new CustomEvent("unreachable", { detail: op }));
			throw Object.assign(new Error("无法连接电脑，请检查网络"), { disconnected: true });
		}
		throw error;
	} finally {
		sendingBytes -= reserved;
		if (op === "poll") {
			const next = waiting.values().next().value;
			if (next) next(); else polling--;
		}
		clearTimeout(timer);
		session.removeEventListener("abort", cancel);
		signal?.removeEventListener("abort", cancel);
	}
}

export function failure(error, retry) {
	return el("div", "feedback", el("span", "danger", error.message), button("重试", retry, "outline"));
}

export function uid() {
	return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
}
