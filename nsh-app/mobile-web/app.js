import { action, api, button, clip, close, display, el, failure, icon, input, invalidate, panel, search, uid } from "./ui.js";
import { chat } from "./chat.js";
import { files } from "./files.js";

const app = document.querySelector("#app");
const root = document.documentElement;
const theme = matchMedia("(prefers-color-scheme: dark)");
const systemTheme = () => root.classList.toggle("auto-dark", !root.dataset.theme && theme.matches);
theme.addEventListener("change", systemTheme);
systemTheme();
function toggleTheme() {
	const dark = root.dataset.theme ? root.dataset.theme === "dark" : theme.matches;
	root.dataset.theme = dark ? "light" : "dark";
	systemTheme();
}
const appearance = () => action("theme", "切换主题", toggleTheme);
const brand = () => el("strong", "brand", Object.assign(el("img"), { src: "/icon.svg", alt: "" }), "PiDeck");

// No tokens, project data or device names in storage. Navigation never carries an auth fragment.
function origin(value) {
	try {
		const url = new URL(value);
		if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url.origin;
	} catch { /* Show the validation message next to the field. */ }
}
// System prompts are opt-in per origin. Never pass task content, addresses or credentials to the worker.
function alerts() {
	let worker, closed = false;
	const supported = window.isSecureContext && "Notification" in window && "serviceWorker" in navigator &&
		typeof Notification.requestPermission === "function" && "ServiceWorkerRegistration" in window && "showNotification" in ServiceWorkerRegistration.prototype;
	const hint = el("p", "meta");
	const toggle = button("开启系统提醒", () => enable(!worker), "outline");
	toggle.hidden = !supported;
	function draw(error) {
		toggle.disabled = false;
		toggle.textContent = worker ? "关闭系统提醒" : "开启系统提醒";
		toggle.setAttribute("aria-label", toggle.title = toggle.textContent);
		hint.textContent = error || (supported ? "只提醒当前对话的确认请求和回复结果。页面被系统挂起或关闭后无法提醒。" : "当前环境仅支持页面内提醒。系统提醒需要支持通知的 HTTPS 浏览器。");
	}
	function send(message) {
		try { worker?.postMessage(message || "clear"); }
		catch { worker = null; draw("系统提醒已中断，请重新开启。"); }
	}
	async function enable(on) {
		toggle.disabled = true;
		try {
			if (on) {
				if (Notification.permission !== "granted" && await Notification.requestPermission() !== "granted") {
					draw("未获通知权限，仍可在页面内查看提醒。"); return;
				}
				if (closed) return;
				await navigator.serviceWorker.register("/notify.js");
				const registration = await navigator.serviceWorker.ready;
				if (closed) return;
				worker = registration.active;
			} else {
				send("");
				worker = null;
			}
			draw();
			if (on) localStorage.setItem("pideck.alerts", "on");
			else localStorage.removeItem("pideck.alerts");
		} catch { draw(worker ? "已为当前页面开启，无法保存偏好。" : "无法开启系统提醒，仍可在页面内查看。"); }
	}
	draw();
	if (supported && Notification.permission === "granted") {
		try { if (localStorage.getItem("pideck.alerts") === "on") enable(true); } catch { /* Private browsing. */ }
	}
	return {
		settings: el("div", "stack", el("h3", "", "任务提醒"), hint, toggle),
		send,
		dispose() { closed = true; send(""); },
	};
}
function computers(connected, settings, health) {
	const box = el("div", "stack");
	const warning = el("p", "danger");
	const field = input("电脑地址", "url");
	field.placeholder = "https://…";
	let saved = [];
	try {
		saved = JSON.parse(localStorage.getItem("pideck.origins") || "[]").filter(url => url === origin(url));
	} catch { /* Private mode may disable storage. */ }
	function save(next) {
		try {
			localStorage.setItem("pideck.origins", JSON.stringify(next));
			saved = next;
			warning.textContent = "";
			draw();
		} catch { warning.textContent = "此浏览器不允许保存收藏"; }
	}
	function draw() {
		box.replaceChildren();
		for (const url of saved) {
			const go = button(url, () => location.assign(url), "row grow", icon("computer"), clip(url));
			go.disabled = url === location.origin;
			box.append(el("div", "row", go, action("close", "移除收藏", () => save(saved.filter(item => item !== url)))));
		}
	}
	const add = button("收藏", () => {
		const url = origin(field.value.trim());
		if (!url) { warning.textContent = "请输入完整的 HTTP 或 HTTPS 地址，不要包含账号或密码"; return; }
		save([...new Set([url, ...saved])]);
		field.value = "";
	}, "outline");
	const content = el("div", "stack scroll inset", el("div", "row meta", el("span", "grow", "当前电脑"), health), el("strong", "wrap", location.origin),
		button("收藏当前电脑", () => save([...new Set([location.origin, ...saved])]), "outline"),
		el("h3", "", "切换电脑"), el("div", "row", field, add), warning, box,
		el("p", "meta", "只收藏地址，不保存凭据。首次切换后需配对。可在浏览器菜单中选择“添加到主屏幕”。"));
	if (connected) content.append(settings || "", button("退出登录", async event => {
		const control = event.currentTarget;
		control.disabled = true;
		try { await api("logout"); pairing(); }
		catch (error) { warning.textContent = error.message; control.disabled = false; }
	}, "danger outline"));
	draw();
	panel("电脑", content);
}

let dispose;
function reset() {
	dispose?.();
	dispose = null;
	invalidate();
	app.replaceChildren();
	app.className = "";
}
function pairing(scanned = "") {
	reset();
	let timer;
	dispose = () => clearTimeout(timer);
	const code = input("配对码");
	Object.assign(code, { inputMode: "numeric", maxLength: 8, pattern: "[0-9]{8}", placeholder: "8 位配对码", required: true });
	const name = input("设备名称");
	Object.assign(name, { maxLength: 40, value: "我的手机" });
	const error = el("p", "danger");
	error.role = "alert";
	const submit = button("请求配对", null, "primary");
	submit.type = "submit";
	const form = el("form", "stack", el("h1", "", "连接电脑"), el("p", "meta", "用手机相机扫描电脑端二维码，或输入配对码。"),
		el("label", "stack tight", "设备名称", name), el("label", "stack tight", "配对码", code), error, submit);
	const content = el("section", "pair", form);
	const shell = el("section", "welcome scroll", el("header", "bar", brand(), appearance()), content,
		button("管理电脑", () => computers(false), "muted", icon("computer"), "切换电脑"));
	app.append(shell);
	async function send(value) {
		if (submit.disabled || !/^\d{8}$/.test(value)) return;
		submit.disabled = true;
		code.value = "";
		error.textContent = "";
		function fail(e) {
			if (!shell.isConnected) return;
			content.replaceChildren(form);
			error.textContent = e.message;
			submit.disabled = false;
		}
		try {
			const { ticket, number } = await api("pair", { code: value, name: name.value.trim() || "我的手机" });
			if (!shell.isConnected) return;
			content.replaceChildren(el("h1", "", "核对设备"), el("p", "meta", "仅在电脑上显示相同数字时允许连接。"),
				el("strong", "digits", String(number).padStart(6, "0")), el("p", "meta", "等待电脑确认…"), button("取消", () => pairing(), "outline"));
			async function confirm() {
				try {
					const response = await api("confirm", { ticket });
					if (!shell.isConnected) return;
					if (response.ok) return connect();
					if (!response.pending) throw new Error("配对未获批准");
					timer = setTimeout(confirm, 1200);
				} catch (e) { fail(e); }
			}
			timer = setTimeout(confirm, 900);
		} catch (e) { fail(e); }
	}
	form.onsubmit = e => { e.preventDefault(); send(code.value); };
	if (scanned) send(scanned);
}

function chooseProject(projects, select) {
	const list = el("div", "scroll rows");
	function filter(query) {
		const found = projects.filter(p => display(p.name).toLowerCase().includes(query.toLowerCase()));
		let count = 0;
		list.replaceChildren();
		const more = button("更多项目", append, "wide muted");
		function append() {
			more.remove();
			for (const project of found.slice(count, count + 50)) {
				list.append(button(project.name, () => { close(); select(project); }, "row wide", icon("folder"), clip(project.name)));
				count++;
			}
			if (count < found.length) list.append(more);
		}
		append();
		if (!count) list.append(el("p", "empty", "没有匹配项目"));
	}
	filter("");
	panel("选择项目", search("搜索项目", filter), list);
}

function workbench(host) {
	let project, current, query = "", seq = 0, debounce;
	const notices = host.readOnly ? null : alerts();
	const health = el("span");
	const manager = action("computer", "管理电脑", () => computers(true, notices?.settings, health));
	const top = el("header", "bar", brand(), appearance(), manager);
	const projects = button("切换项目", () => chooseProject(host.projects, select), "row grow");
	const browse = action("folder", "项目文件", () => files(project));
	const list = el("div", "scroll rows grow");
	const count = el("span", "meta");
	const filter = search("搜索会话", value => {
		query = value;
		seq++;
		clearTimeout(debounce);
		list.replaceChildren(el("p", "empty", "正在搜索…"));
		debounce = setTimeout(() => sessions(), 250);
	});
	const start = button("新建会话", create, "primary wide", icon("add"), "新建会话");
	const heading = el("div", "row section", count, action("refresh", "刷新会话", () => sessions()));
	const status = el("span"), dot = el("i", "dot");
	status.role = "status";
	const reminder = button("返回当前对话", showTask, "outline wide");
	reminder.hidden = true;
	const rail = el("aside", "rail", top, el("div", "row project", projects, browse), filter, heading, list,
		el("footer", "stack", reminder, host.readOnly ? null : start, el("div", "row meta", dot, clip(host.name), status)));
	const stage = el("section", "stage");
	app.append(rail, stage);
	app.className = "workspace";
	let checking = false, heartbeat, healthSeq = 0, reachable = true, listFailed = false;
	function report(ok) {
		if (!rail.isConnected) return;
		healthSeq++;
		const recovered = !reachable && ok;
		reachable = ok;
		status.textContent = health.textContent = ok ? host.readOnly ? "只读 · 已连接" : "已连接" : "连接中断，正在恢复…";
		dot.hidden = !ok;
		status.classList.toggle("danger", !ok);
		clearTimeout(heartbeat);
		heartbeat = setTimeout(check, ok ? 15000 : 4000);
		if (recovered && listFailed) sessions();
	}
	function disconnected() { report(false); current?.disconnect(); }
	async function check() {
		if (document.hidden || !rail.isConnected) return;
		if (checking) { heartbeat = setTimeout(check, 4000); return; }
		const key = healthSeq;
		checking = true;
		try {
			await api("ping");
			if (key !== healthSeq || !rail.isConnected) return;
			if (!reachable) current?.resume();
			report(true);
		} catch { if (key === healthSeq) disconnected(); }
		finally { checking = false; }
	}
	function notify(message) {
		const unseen = message && !app.classList.contains("in-chat");
		reminder.hidden = !unseen;
		reminder.textContent = unseen ? message + " · 返回对话" : "";
		document.title = message && (unseen || document.hidden) ? message + " · PiDeck" : "PiDeck";
		if (!message || document.hidden) notices?.send(message);
	}
	function showTask() {
		if (!current) return;
		close();
		app.classList.add("in-chat");
		notify("");
	}
	function onMessage(e) { if (e.data === "show-task") showTask(); }
	function resume() {
		if (document.hidden) return;
		if (app.classList.contains("in-chat")) notify("");
		current?.resume();
		check();
	}
	const listeners = new AbortController();
	const options = { signal: listeners.signal };
	window.addEventListener("offline", disconnected, options);
	window.addEventListener("unreachable", disconnected, options);
	window.addEventListener("online", resume, options);
	document.addEventListener("visibilitychange", resume, options);
	navigator.serviceWorker?.addEventListener("message", onMessage, options);
	report(true);
	dispose = () => {
		clearTimeout(heartbeat);
		listeners.abort();
		notices?.dispose();
		document.title = "PiDeck";
		current?.dispose(); seq++; clearTimeout(debounce);
	};
	function select(next) {
		notify("");
		current?.dispose();
		current = null;
		project = next;
		query = "";
		filter.querySelector("input").value = "";
		projects.replaceChildren(clip(next?.name || "暂无项目"), icon("chevrons"));
		start.disabled = projects.disabled = browse.disabled = !next;
		const empty = !next ? "请先在电脑上添加项目" : "从左侧选择会话";
		stage.replaceChildren(el("div", "empty center", icon("chat"), el("h2", "", empty)));
		if (!next) { list.append(el("p", "empty", empty)); return; }
		sessions();
	}
	function create() {
		if (host.readOnly || !project) return;
		function option(backend, name, acpToolId) {
			return button(name, () => {
				close();
				open({ backend, acpToolId, draftId: uid(), title: "新建会话" });
			}, "row wide", icon("chat"), clip(name));
		}
		const choices = el("div", "scroll rows", option("pi", "pi"));
		if (host.acp) {
			choices.append(option("acp", "ACP"));
			if (host.acpTools?.length) choices.append(el("p", "meta inset", "指定 ACP 工具"), ...host.acpTools.map(tool => option("acp", tool.name, tool.id)));
		}
		panel("新建会话", choices);
	}
	function open(session) {
		if (current && session.id && current.id === session.id) { showTask(); return; }
		notify("");
		current?.dispose();
		app.classList.add("in-chat");
		current = chat(stage, project, session, host.readOnly || session.readOnly,
			() => {
				app.classList.remove("in-chat");
				notify(current.activity);
				sessions();
			}, () => sessions(), report, notify);
		markSelected();
	}
	function markSelected() {
		for (const row of list.querySelectorAll(".session")) row.classList.toggle("active", row.sessionId === current?.id);
	}
	async function sessions(offset = 0) {
		if (!project) return;
		clearTimeout(debounce);
		const key = ++seq;
		listFailed = false;
		if (!offset) list.replaceChildren();
		const loading = el("p", "empty", "加载会话…");
		list.append(loading);
		try {
			const data = await api("sessions", { projectId: project.id, query, offset });
			if (key !== seq) return;
			loading.remove();
			count.textContent = `会话 · ${data.total}`;
			for (const s of data.sessions) {
				const updated = new Date(s.updatedAt);
				const date = updated.toDateString() === new Date().toDateString() ? updated.toTimeString().slice(0, 5) : `${updated.getMonth() + 1}/${updated.getDate()}`;
				const title = s.title || "未命名会话";
				const row = button(title, () => open(s), "session wide", clip(title), el("time", "meta", date),
					el("span", "meta", `${s.backend === "acp" ? "ACP" : s.backend}${s.readOnly ? " · 只读" : ""}`));
				row.sessionId = s.id;
				list.append(row);
			}
			markSelected();
			const next = offset + data.sessions.length;
			if (!next) list.append(el("p", "empty", query ? "没有匹配会话" : "暂无会话"));
			if (next > offset && next < data.total) list.append(button("更多会话", e => { e.currentTarget.remove(); sessions(next); }, "wide muted"));
		} catch (e) {
			if (key !== seq) return;
			listFailed = !offset && e.disconnected;
			loading.replaceWith(failure(e, () => { list.lastChild.remove(); sessions(offset); }));
		}
	}
	select(host.projects[0]);
}

async function connect(attempt = 0) {
	reset();
	const pending = el("p", "empty", "正在连接电脑…");
	app.append(pending);
	try {
		const host = await api("projects");
		if (!pending.isConnected) return;
		pending.remove();
		workbench(host);
	} catch (error) {
		if (!pending.isConnected) return;
		pending.replaceWith(el("div", "pair", failure(error, () => connect()), button("切换电脑", () => computers(false), "outline")));
		if (error.disconnected) {
			const retry = () => { if (!document.hidden && !document.querySelector("dialog").open) connect(attempt + 1); };
			const timer = setTimeout(retry, Math.min(15000, 2000 * 2 ** attempt));
			window.addEventListener("online", retry);
			document.addEventListener("visibilitychange", retry);
			dispose = () => {
				clearTimeout(timer);
				window.removeEventListener("online", retry);
				document.removeEventListener("visibilitychange", retry);
			};
		}
	}
}
function boot() {
	const code = /^#pair=(\d{8})$/.exec(location.hash)?.[1];
	if (location.hash) history.replaceState(null, "", location.pathname);
	if (code) pairing(code);
	else connect();
}
window.addEventListener("unauthorized", () => pairing());
window.addEventListener("hashchange", boot);
window.addEventListener("pageshow", e => { if (e.persisted) boot(); });
// visualViewport also shrinks on iOS, which ignores interactive-widget=resizes-content.
function viewport() {
	const v = window.visualViewport;
	if (!v || v.scale !== 1) return;
	root.style.setProperty("--view", `${v.height}px`);
	root.style.setProperty("--top", `${v.offsetTop}px`);
}
window.visualViewport?.addEventListener("resize", viewport);
window.visualViewport?.addEventListener("scroll", viewport);
viewport();
boot();
