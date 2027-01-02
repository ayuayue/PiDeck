import { action, api, button, clip, close, dialog, display, el, failure, icon, input, invalidate, panel, search, uid } from "./ui.js";
import { chat } from "./chat.js";
import { terminal } from "./console.js";
import { files } from "./files.js";

const app = document.querySelector("#app");
const nativeTask = / PiDeckTask\/1\b/.test(navigator.userAgent);
const nativeSettings = / PiDeckSettings\/1\b/.test(navigator.userAgent);
const root = document.documentElement;
const theme = matchMedia("(prefers-color-scheme: dark)");
const systemTheme = () => root.classList.toggle("auto-dark", !root.dataset.theme && theme.matches);
theme.addEventListener("change", systemTheme);
const themeKey = "pideck.theme";
try {
	const saved = localStorage.getItem(themeKey);
	if (saved === "light" || saved === "dark") root.dataset.theme = saved;
} catch { /* Private browsing. */ }
systemTheme();
function appearance() {
	const options = el("div", "tabs row tight theme-options");
	for (const [value, label] of [["", "跟随系统"], ["light", "亮色"], ["dark", "暗色"]]) {
		const choice = button(label, () => {
			if (value) root.dataset.theme = value; else delete root.dataset.theme;
			systemTheme();
			for (const item of options.children) item.setAttribute("aria-pressed", String(item === choice));
			try {
				if (value) localStorage.setItem(themeKey, value); else localStorage.removeItem(themeKey);
			} catch { /* Keep the choice for this page. */ }
		}, "grow");
		choice.setAttribute("aria-pressed", String(value === (root.dataset.theme || "")));
		options.append(choice);
	}
	return el("div", "stack tight", el("h3", "", "工作台外观"), options);
}
const settingsButton = open => button("设置", open, "row", icon("settings"), "设置");
function brand(compact = false) {
	const mark = document.createElementNS("http://www.w3.org/2000/svg", "svg");
	mark.setAttribute("viewBox", "2.5 2.5 11 11");
	mark.setAttribute("aria-hidden", "true");
	// The desktop header uses the unboxed PiDeck mark, not the launcher tile.
	for (const d of ["M2.5 2.5H8A5.5 5.5 0 0 1 8 13.5H6.25V11H8A3 3 0 0 0 8 5H2.5Z", "M2.5 6.25H8A1.75 1.75 0 0 1 8 9.75H5V13.5H2.5Z"]) {
		const path = document.createElementNS(mark.namespaceURI, "path");
		path.setAttribute("d", d);
		mark.append(path);
	}
	return el("strong", "brand", mark, compact ? null : "PiDeck");
}

// Only pairing-specific references and read markers. Never persist titles, paths or tokens.
const libraryKey = "pideck.sessions";
function clearLibrary() {
	try { localStorage.removeItem(libraryKey); } catch { /* Private browsing. */ }
}
function library(scope) {
	const limits = { stars: 100, recent: 30, pins: 30 };
	const data = { scope, stars: [], recent: [], pins: [] };
	// 0 = unseen result, -1 = observed running, positive = last viewed desktop result.
	const inbox = new Map();
	let saving = false;
	try {
		const saved = JSON.parse(localStorage.getItem(libraryKey));
		if (saved && saved.scope !== scope) clearLibrary();
		else if (saved) {
			if (Array.isArray(saved.inbox)) for (const item of saved.inbox.slice(-200)) {
				if (Array.isArray(item) && typeof item[0] === "string" && /^[\w-]{43}$/.test(item[0]) && Number.isFinite(item[1])) inbox.set(item[0], item[1]);
			}
			for (const key of Object.keys(limits)) {
				if (Array.isArray(saved[key])) data[key] = saved[key].filter(id => typeof id === "string" && /^[\w-]{43}$/.test(id)).slice(0, limits[key]);
			}
		}
	} catch { /* Use the in-memory list. */ }
	function update(key, ref, add = true) {
		if (!ref) return;
		data[key] = data[key].filter(id => id !== ref);
		if (add) data[key].unshift(ref);
		data[key] = data[key].slice(0, limits[key]);
		save();
	}
	function save() {
		if (inbox.size) data.inbox = [...inbox];
		try { localStorage.setItem(libraryKey, JSON.stringify(data)); } catch { /* Private browsing. */ }
	}
	function mark(ref, stamp) {
		if (!ref || inbox.get(ref) === stamp) return;
		inbox.delete(ref);
		inbox.set(ref, stamp);
		if (inbox.size > 200) inbox.delete(inbox.keys().next().value);
		if (!saving) {
			saving = true;
			queueMicrotask(() => { saving = false; save(); });
		}
	}
	return { data, update, inbox, mark };
}
function origin(value) {
	try {
		const url = new URL(value);
		if (["https:", "http:"].includes(url.protocol) && !url.username && !url.password) return url.origin;
	} catch { /* Show the validation message next to the field. */ }
}
// System prompts are opt-in per origin. Never pass task content, addresses or credentials to the worker.
function alerts() {
	if (nativeSettings) return null;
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
		hint.textContent = error || (supported ? "提醒本页面跟踪的确认请求和回复结果。页面被系统挂起或关闭后无法提醒。" : "当前环境仅支持页面内提醒。系统提醒需要支持通知的 HTTPS 浏览器。");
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
function guide() {
	const secure = location.protocol === "https:";
	const steps = el("div", "stack scroll inset guide",
		el("h3", "", "1. 在电脑上启用远程连接"),
		el("p", "", "在 PiDeck 打开「设置 → 远程连接」，保持电脑开机和 PiDeck 运行。"),
		el("h3", "", secure ? "2. 连接同一个 Tailscale 网络" : "2. 检查局域网"),
		el("p", "", secure ? "两台设备都要登录并连接同一个 Tailscale 网络。首次启用时，按电脑上的提示开启 HTTPS 和 Serve。检查网络策略是否允许 TCP 18443，授权到期后需重新扫码。" : "手机和电脑需接入同一可信局域网。当前连接使用明文 HTTP，请勿在公共 Wi-Fi 上使用。检查专用网络防火墙和 Wi-Fi 设备隔离。服务重启后地址可能改变，请重新扫码。"),
		el("h3", "", "3. 配对并核对数字"),
		el("p", "", "用手机相机扫描电脑上的二维码，或在本页输入 8 位配对码。配对码 2 分钟内有效。核对两端 6 位数字一致后，在电脑上选择「允许」或「仅查看」。"),
		el("h3", "", "添加到主屏幕"),
		el("p", "", "iPhone 或 iPad 用 Safari 打开地址，点「分享 → 添加到主屏幕」。Android 用 Chrome 打开，点菜单中的「添加到主屏幕」或「安装应用」。"),
		el("p", "meta", "入口只保存电脑地址。若新窗口提示配对，请在电脑上刷新配对码。局域网重新启用后端口可能变化。"));
	panel("连接与安装指南", steps);
}
function settingsPanel(health, diagnostics, access, notices) {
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
	const computer = el("section", "stack tight", el("div", "row", el("h3", "grow", "当前电脑"), health),
		el("strong", "wrap", location.origin), access, diagnostics);
	const content = el("div", "stack scroll inset settings", appearance(), computer);
	if (nativeSettings) {
		const link = el("a", "native-settings outline", icon("settings"), "原生通知与设备设置");
		link.href = "pideck-settings://open";
		content.append(el("div", "stack tight", link, el("p", "meta", "在应用内开启后台任务提醒、切换电脑或设置设备锁。")), warning);
	}
	else {
		computer.append(button("收藏当前电脑", () => save([...new Set([location.origin, ...saved])]), "outline"));
		content.append(el("section", "stack", el("h3", "", "切换电脑"), el("div", "row", field, add), warning, box,
			el("p", "meta", "只收藏地址，不保存凭据。首次切换后需配对。"), button("连接与安装指南", guide, "outline")));
	}
	if (health) content.append(notices?.settings || "", button("退出登录", async event => {
		const control = event.currentTarget;
		control.disabled = true;
		try { await api("logout"); pairing(); }
		catch (error) { warning.textContent = error.message; control.disabled = false; }
	}, "danger outline"));
	draw();
	panel("设置", content);
}

let dispose;
function reset() {
	dispose?.();
	dispose = null;
	invalidate();
	app.replaceChildren();
	app.className = "";
}
function pairing(scanned = "", issue = "") {
	reset();
	if (!scanned) clearLibrary();
	let timer;
	dispose = () => clearTimeout(timer);
	const code = input("配对码");
	Object.assign(code, { inputMode: "numeric", maxLength: 8, pattern: "[0-9]{8}", placeholder: "8 位配对码", required: true });
	const name = input("设备名称");
	Object.assign(name, { maxLength: 40, value: "我的手机" });
	const error = el("p", "danger", issue);
	error.role = "alert";
	const submit = button("请求配对", null, "primary");
	submit.type = "submit";
	const form = el("form", "stack", el("h1", "", "连接电脑"), el("p", "meta", "用手机相机扫描电脑端二维码，或输入配对码。"),
		el("label", "stack tight", "设备名称", name), el("label", "stack tight", "配对码", code), error, submit, button("连接与安装指南", guide, "muted"));
	const content = el("section", "pair", form);
	const shell = el("section", "welcome scroll", el("header", "bar", brand()), content, settingsButton(() => settingsPanel()));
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

function orderedProjects(projects, pins) {
	const ranks = new Map(pins.map((ref, i) => [ref, i]));
	return projects.slice().sort((a, b) => (ranks.get(a.ref) ?? pins.length) - (ranks.get(b.ref) ?? pins.length));
}
function navigateResults(searchBox, list, selector) {
	const field = searchBox.querySelector("input");
	function navigate(event) {
		if (event.isComposing || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
		const { key, target } = event;
		if (target !== field && !target.matches(selector)) return;
		if (key === "Escape" && target !== field) {
			event.preventDefault();
			field.focus();
			return;
		}
		if (key !== "ArrowDown" && key !== "ArrowUp" && !(key === "Enter" && target === field)) return;
		const rows = [...list.querySelectorAll(selector)].filter(row => !row.closest("[hidden]"));
		if (!rows.length) return;
		event.preventDefault();
		if (key === "Enter") { if (!event.repeat) rows[0].click(); return; }
		const index = rows.indexOf(target);
		if (key === "ArrowDown") rows[index + 1]?.focus();
		else if (index === 0) field.focus();
		else rows[index < 0 ? rows.length - 1 : index - 1].focus();
	}
	field.addEventListener("keydown", navigate);
	list.addEventListener("keydown", navigate);
}
function projectPicker(projects, current, saved, choose, inline = false) {
	const list = el("div", "scroll rows project-list");
	function filter(query) {
		const found = orderedProjects(projects, saved.data.pins).filter(p => display(p.name).toLowerCase().includes(query.toLowerCase()));
		// Keep the active project on the first page without rendering all preceding pages.
		const index = found.indexOf(current);
		if (inline && !query && index >= 50) {
			found.splice(index, 1);
			found.splice(saved.data.pins.length, 0, current);
		}
		let count = 0;
		list.replaceChildren();
		const more = button("更多项目", append, "wide muted");
		function append() {
			more.remove();
			for (const project of found.slice(count, count + 50)) {
				const selected = project === current;
				const open = button(project.name, event => choose(project, event.detail === 0), "grow", icon("folder"), clip(project.name), selected ? icon("check") : null);
				const pinned = saved.data.pins.includes(project.ref);
				const label = (pinned ? "取消置顶 · " : "置顶 · ") + project.name;
				const pin = action("pin", label, () => {
					if (!pinned && saved.data.pins.length >= 30) {
						panel("置顶已满", el("p", "inset", "最多置顶 30 个项目，请先取消部分置顶。"));
						return;
					}
					saved.update("pins", project.ref, !pinned);
					filter(query);
					list.scrollTop = 0;
				});
				pin.setAttribute("aria-pressed", String(pinned));
				if (!count || pinned !== saved.data.pins.includes(found[count - 1].ref)) {
					list.append(el("h3", "meta group-label", pinned ? "已置顶" : "项目列表"));
				}
				if (selected) open.setAttribute("aria-current", "true");
				list.append(el("div", "row tight project-option", open, pin));
				count++;
			}
			if (count < found.length) list.append(more);
		}
		append();
		if (!count) list.append(el("p", "empty", "没有匹配项目"));
	}
	filter("");
	const box = search("搜索项目", filter);
	navigateResults(box, list, ".project-option > .grow");
	return [box, list];
}

function workbench(host) {
	const tasks = new Set();
	const saved = library(host.scope);
	const recent = [];
	const available = new Set(host.projects.map(p => p.ref));
	saved.data.pins = saved.data.pins.filter(ref => available.has(ref));
	let scope = "";
	let lastAlert, taskSheet, refreshMonitor, queued = false;
	let project, current, query = "", listing, retryPage, debounce;
	let notices = host.readOnly ? null : alerts();
	const access = el("p", "meta");
	const health = el("span");
	const tailnet = location.protocol === "https:" && location.hostname.endsWith(".ts.net");
	const via = location.protocol === "http:" ? "局域网 · HTTP 明文" : tailnet ? "Tailscale · HTTPS" : "HTTPS";
	const resultLine = el("span", "meta", "尚未检测");
	resultLine.role = "status";
	const testConnection = button("检测连接", check, "outline");
	const diagnostics = el("div", "stack tight", el("div", "row", el("div", "grow", el("p", "", via), resultLine), testConnection),
		tailnet ? el("p", "meta", "同一局域网内，Tailscale 会尝试直连。外出时保持两端在线即可，无需换地址。") : null);
	const openSettings = () => settingsPanel(health, diagnostics, access, notices);
	const logo = brand(true);
	logo.setAttribute("aria-label", "PiDeck");
	const wide = matchMedia("(min-width: 1120px)");
	const directory = el("nav", "directory");
	directory.setAttribute("aria-label", "项目");
	const projects = button("切换项目", () => {
		panel("切换项目", ...projectPicker(host.projects, project, saved, next => {
			close();
			if (project !== next) select(next);
		}));
	}, "row grow");
	const projectTitle = el("h2", "clip");
	const shell = action("tool", "项目终端", () => terminal(project));
	shell.hidden = true;
	const browse = action("folder", "项目文件", () => files(project));
	const list = el("div", "scroll rows grow inbox");
	const names = { waiting: "等待确认", running: "运行中", failed: "回复中断", stopped: "已停止", done: "已完成" };
	const live = new Map();
	const folded = new Set();
	let inboxRequest, lastSync = 0, catalog, rendered = "";
	const count = el("span", "meta");
	const filter = search("搜索会话", value => {
		query = value;
		catalog = null;
		listing?.abort();
		retryPage = null;
		count.textContent = "";
		clearTimeout(debounce);
		list.replaceChildren(el("p", "empty", "正在搜索…"));
		debounce = setTimeout(() => sessions(), 250);
	});
	navigateResults(filter, list, ".session");
	const sessionSearch = filter.querySelector("input");
	sessionSearch.setAttribute("aria-keyshortcuts", "Control+k Meta+k");
	filter.append(el("kbd", "meta", /Mac/.test(navigator.platform) ? "⌘K" : "Ctrl K"));
	const start = button("新建会话", create, "primary grow", icon("add"), "新建会话");
	const actions = el("nav", "row home-actions", settingsButton(openSettings), button("跨项目任务", monitor, "row", icon("tasks"), "任务"), host.readOnly ? null : start);
	const tabs = [["", "全部"], ["stars", "收藏"], ["recent", "最近"]].map(([value, name]) => {
		const tab = button(name + "会话", () => { scope = value; sessions(); }, "scope", name);
		tab.value = value;
		return tab;
	});
	const heading = el("div", "row section library", ...tabs, count, action("refresh", "刷新会话", () => sessions(0, true)));
	const status = el("span"), dot = el("i", "dot");
	status.role = "status";
	const otherTask = button("查看其他任务", () => taskCenter(), "task-alert wide");
	otherTask.hidden = true;
	const reminder = button("返回当前对话", () => {
		const pending = tracked();
		if (pending.length === 1) showTask(pending[0]); else taskCenter();
	}, "outline wide");
	reminder.hidden = true;
	const rail = el("aside", "rail", el("header", "bar project", logo, projects, projectTitle, shell, browse), filter, heading, list,
		el("footer", "stack", reminder, actions, el("div", "row meta", dot, clip(host.name), status)));
	function applyRights(rights) {
		if (!rights) return;
		const readOnly = rights.readOnly === true;
		const labels = { upload: "上传文件", edit: "编辑文件", gitWrite: "Git 写入", gitSync: "Git 同步", terminal: "终端" };
		const grants = Object.keys(labels).filter(k => !readOnly && rights[k] === true);
		const expires = rights.expiresAt ? " · 授权至 " + new Date(rights.expiresAt).toLocaleString() : "";
		access.textContent = [readOnly ? "仅查看" : "允许对话", ...grants.map(k => labels[k])].join(" · ") + expires;
		for (const key in labels) {
			const on = grants.includes(key);
			if (!host.projects.some(p => !!p[key] !== on)) continue;
			const panel = document.querySelector("dialog .browser");
			if (panel && (panel.matches(".editor") ? key === "edit" : panel.matches(".console") ? key === "terminal" : true)) close();
			for (const p of host.projects) p[key] = on;
		}
		shell.hidden = !project?.terminal;
		if (readOnly === !!host.readOnly) return;
		close();
		host.readOnly = readOnly;
		if (readOnly) { start.remove(); notices?.dispose(); notices = null; }
		else { actions.append(start); notices = alerts(); }
		for (const task of tasks) task.chat.setReadOnly(readOnly || !!task.session.readOnly);
	}
	applyRights(host.rights);
	let stage = el("section", "stage");
	app.append(rail, stage);
	app.className = "workspace";
	// A browser history snapshot may belong to an expired or replaced pairing.
	const restore = el("div", "restore");
	let checking, heartbeat, slowTimer, slow = false, reachable = true, syncing = false, failures = 0;
	function showHealth() {
		status.textContent = health.textContent = !reachable ? "连接中断，正在自动重连…" : slow ? "网络不稳定，正在检测…" : host.readOnly ? "只读 · 已连接" : "已连接";
		dot.hidden = !reachable || slow;
		status.classList.toggle("danger", !reachable || slow);
	}
	function setSlow(value) {
		if (slow === value) return;
		slow = value;
		showHealth();
		for (const task of tasks) task.chat.setSlow(value);
	}
	function finishCheck() {
		clearTimeout(slowTimer);
		setSlow(false);
		checking = null;
		testConnection.disabled = false;
		testConnection.textContent = "检测连接";
	}
	function cancelCheck() {
		clearTimeout(heartbeat);
		heartbeat = null;
		checking?.abort();
		finishCheck();
	}
	function report(ok) {
		if (!rail.isConnected) return;
		if (ok && syncing) return;
		const recovered = !reachable && ok;
		if (reachable && !ok) { clearTimeout(heartbeat); heartbeat = null; }
		reachable = ok;
		showHealth();
		// Successful chat polls must not postpone the permission and expiry check indefinitely.
		if (!checking && (recovered || !heartbeat)) {
			clearTimeout(heartbeat);
			heartbeat = setTimeout(check, ok ? 15000 : Math.min(15000, 1000 * 2 ** failures));
		}
		if (recovered) retryPage?.();
	}
	function pauseTasks() {
		if (!syncing) window.dispatchEvent(new Event("connectionpaused"));
		syncing = true;
		for (const task of tasks) task.chat.disconnect();
	}
	function disconnected() {
		pauseTasks();
		report(false);
		resultLine.textContent = navigator.onLine ? "未连通，请检查电脑和网络" : "手机网络已断开";
	}
	async function check() {
		if (!rail.isConnected || (document.hidden && (restore.isConnected || !syncing || ![...tasks].some(t => t.chat.activity)))) return;
		if (checking) return;
		clearTimeout(heartbeat);
		heartbeat = null;
		const controller = checking = new AbortController();
		slowTimer = setTimeout(() => { if (reachable && !document.hidden) setSlow(true); }, 2500);
		testConnection.disabled = true;
		testConnection.textContent = "检测中…";
		const started = performance.now();
		try {
			const result = await api("ping", {}, controller.signal);
			if (!rail.isConnected || controller.signal.aborted) return;
			if (result.scope !== host.scope) { connect(); return; }
			failures = 0;
			const elapsed = Math.max(1, Math.round(performance.now() - started));
			resultLine.textContent = new Date().toTimeString().slice(0, 8) + " · 往返 " + elapsed + " ms";
			applyRights(result.rights);
			if (restore.isConnected) reveal();
			if (syncing) {
				syncing = false;
				resumeTasks();
				refreshMonitor?.();
				window.dispatchEvent(new Event("connectionready"));
			}
			finishCheck();
			if (reachable) retryPage?.();
			report(true);
			if (!dialog.open && !app.classList.contains("in-chat") && Date.now() - lastSync > 5000) syncInbox();
		} catch (error) {
			if (!rail.isConnected || controller.signal.aborted) return;
			finishCheck();
			if (restore.isConnected) restore.replaceChildren(failure(error, check));
			disconnected();
			failures++;
		}
	}
	function tracked() {
		return [...tasks].filter(t => t.notice || t.chat.activity || t.chat.draft)
			.sort((a, b) => Number(b.chat.waiting) - Number(a.chat.waiting));
	}
	function forget(task) {
		tasks.delete(task);
		task.chat.dispose();
		if (task === current) { current = null; placeholder(); }
		changed();
	}
	function summary(task) {
		const status = task.notice || task.chat.activity;
		return [task.chat.offline && "连接中断", status, task.chat.draft && "草稿"].filter(Boolean).join(" · ");
	}
	function monitor() {
		inboxRequest?.abort();
		const links = el("div");
		const delegated = el("section", "delegations");
		const empty = el("p", "empty");
		delegated.hidden = empty.hidden = true;
		const rows = el("div", "scroll rows monitor", links, delegated, empty);
		const info = el("p", "meta monitor-note", "正在读取…");
		info.role = "status";
		const refresh = action("refresh", "刷新任务", load);
		const groups = { "全部": Object.keys(names), "待确认": ["waiting"], "运行中": ["running"], "已结束": ["failed", "stopped", "done"] };
		const delegationNames = { pending: "待审批", running: "运行中", done: "已完成", failed: "失败", rejected: "已拒绝", cancelled: "已取消" };
		const delegationGroups = { "全部": Object.keys(delegationNames), "待确认": ["pending"], "运行中": ["running"], "已结束": ["done", "failed", "rejected", "cancelled"] };
		let selected = "全部", entries = [], delegations = [], key, timer, previous, pending, message = "";
		const filters = Object.keys(groups).map(label => button(label + "任务", () => {
			selected = label;
			rows.scrollTop = 0;
			draw();
		}, "scope", label));
		panel("跨项目任务", el("div", "row section task-filters", ...filters, refresh), info, rows);
		function elapsed(ms) {
			if (!Number.isFinite(ms)) return "";
			const seconds = Math.floor(ms / 1000);
			if (!seconds) return "< 1 秒";
			if (seconds < 60) return seconds + " 秒";
			const two = n => String(n).padStart(2, "0");
			const hours = Math.floor(seconds / 3600);
			return (hours ? hours + ":" : "") + two(Math.floor(seconds / 60) % 60) + ":" + two(seconds % 60);
		}
		let delegationKey;
		function drawDelegations(visible) {
			const next = JSON.stringify(visible);
			if (delegationKey === next) return;
			delegationKey = next;
			delegated.hidden = !visible.length;
			delegated.replaceChildren();
			if (!visible.length) return;
			delegated.append(el("h3", "row", "外部 Agent 委派", el("span", "meta", "只读")));
			for (const { projectId, status, count } of visible) {
				const target = host.projects.find(p => p.id === projectId);
				const row = el("p", "row", clip(target?.name || "未知项目"),
					el("span", "meta", delegationNames[status]), el("span", "amount", count + " 项"));
				row.dataset.status = status;
				delegated.append(row);
			}
		}
		function draw() {
			for (const [i, name] of Object.keys(groups).entries()) filters[i].setAttribute("aria-pressed", String(name === selected));
			const shown = entries.filter(t => groups[selected].includes(t.status));
			const visible = delegations.filter(t => delegationGroups[selected].includes(t.status));
			const total = items => items.reduce((sum, t) => sum + t.count, 0);
			const counts = delegations.length
				? `会话任务 ${shown.length} / ${entries.length} · 外部 Agent 委派 ${total(visible)} / ${total(delegations)}`
				: "电脑保留的任务 · " + shown.length + " / " + entries.length;
			info.textContent = message || (previous ? counts : "正在读取…");
			empty.hidden = !previous || shown.length > 0 || visible.length > 0;
			if (!empty.hidden) empty.textContent = entries.length || delegations.length ? "此状态下暂无任务" : "暂无任务";
			drawDelegations(visible);
			const next = JSON.stringify(shown.map(t => [t.projectId, t.id, t.title, t.status, t.backend, t.readOnly]));
			// Keep touch targets stable when only the elapsed time changes.
			if (key !== next) {
				key = next;
				links.replaceChildren();
				for (const t of shown) {
					const target = host.projects.find(p => p.id === t.projectId);
					const jump = () => {
						if (!target) return;
						close();
						if (project !== target) select(target);
						open(t);
					};
					const title = t.title || "未命名会话";
					const row = button(title, jump, "task-link wide", clip(title),
						el("span", "meta clip", el("span", "outcome", names[t.status]), " · ", target?.name || "请刷新项目", " · ", t.backend), el("time", "meta"));
					row.dataset.status = t.status;
					row.disabled = !target;
					links.append(row);
				}
			}
			rows.querySelectorAll("time").forEach((node, i) => { node.textContent = elapsed(shown[i].elapsedMs); });
		}
		async function load() {
			clearTimeout(timer);
			if (!rows.isConnected || refresh.disabled || document.hidden || syncing) return;
			refresh.disabled = true;
			const controller = pending = new AbortController();
			try {
				const result = await api("tasks", {}, controller.signal);
				if (!rows.isConnected || controller.signal.aborted) return;
				updateInbox(result.tasks);
				delegations = Array.isArray(result.delegations) ? result.delegations.filter(t =>
					t?.source === "agent" && typeof t.projectId === "string" && delegationGroups["全部"].includes(t.status)
					&& Number.isSafeInteger(t.count) && t.count > 0) : [];
				const rank = t => groups["全部"].indexOf(t.status);
				entries = result.tasks.filter(t => rank(t) >= 0).sort((a,b) => rank(a) - rank(b));
				const id = t => JSON.stringify([t.projectId, t.backend, t.id]);
				const ended = entries.filter(t => groups["已结束"].includes(t.status) && ["waiting", "running"].includes(previous?.get(id(t))));
				previous = new Map(entries.map(t => [id(t), t.status]));
				message = ended.length ? ended.length + " 个任务刚刚结束 · " + [...new Set(ended.map(t => names[t.status]))].join("、") : "";
				draw();
			} catch (error) {
				if (!controller.signal.aborted) info.textContent = error.message + "，正在重试…";
			} finally {
				if (pending === controller) {
					pending = null;
					refresh.disabled = false;
					if (rows.isConnected) timer = setTimeout(load, 5000);
				}
			}
		}
		filters[0].setAttribute("aria-pressed", "true");
		refreshMonitor = () => {
			if (!rows.isConnected) { refreshMonitor = null; return; }
			pending?.abort();
			refresh.disabled = false;
			load();
		};
		load();
	}
	function taskCenter(limit = false) {
		taskSheet = el("div", "scroll rows");
		panel("任务与草稿", limit ? el("p", "inset danger", "已保留 8 个对话。请先查看完成的任务或移除不需要的草稿。") : null, taskSheet);
		drawTasks();
	}
	function drawTasks() {
		const pending = tracked();
		const count = pending.length;
		const single = count === 1 ? pending[0] : null;
		reminder.hidden = !count;
		reminder.textContent = single ? summary(single) + " · 返回对话" : "任务与草稿 · " + count;
		reminder.setAttribute("aria-label", reminder.title = single ? "返回当前对话" : "任务与草稿");
		if (lastAlert && (!tasks.has(lastAlert) || !lastAlert.notice)) {
			notices?.send("");
			lastAlert = null;
		}
		if (nativeSettings) rail.dataset.sync = String(pending.some(t => t.chat.syncing));
		const unseen = pending.find(t => t.notice);
		const other = pending.find(t => t !== current && (t.notice || t.chat.waiting));
		otherTask.hidden = !other;
		if (other && current) {
			if (otherTask.parentNode !== stage) stage.firstElementChild.after(otherTask);
			otherTask.replaceChildren(icon("chat"), clip(other.chat.title), other.notice || other.chat.activity);
		}
		if (nativeTask) rail.dataset.taskTitle = unseen ? unseen.chat.notificationTitle.slice(0, 100) : "";
		const title = unseen ? unseen.notice + " · PiDeck" + (nativeTask ? " #" + unseen.key : "") : "PiDeck";
		if (document.title !== title) document.title = title;
		if (!taskSheet?.isConnected) { taskSheet = null; return; }
		// Keep focus and touch targets stable during background polling.
		const key = JSON.stringify(pending.map(t => [t.key, t.chat.title, summary(t), !!t.chat.activity]));
		if (taskSheet.rendered === key) return;
		taskSheet.rendered = key;
		const rows = pending.map(task => {
			const label = task.chat.title;
			const open = button(label, () => showTask(task), "task-link grow", clip(label), el("span", "meta clip", task.project.name + " · " + summary(task)));
			const remove = !task.chat.activity && action("close", "移除任务", () => {
				if (!task.chat.draft) { forget(task); return; }
				panel("丢弃草稿？", el("div", "stack inset", el("p", "wrap", label), el("p", "meta", "尚未发送的文字和图片将被移除。"),
					button("丢弃草稿", () => {
						if (!task.chat.activity) forget(task);
						if (tracked().length) taskCenter(); else close();
					}, "outline danger"), button("取消", () => taskCenter(), "outline")));
			});
			return el("div", "row", open, remove || null);
		});
		taskSheet.replaceChildren(...(count ? rows : [el("p", "empty", "暂无任务和草稿")]));
	}
	function changed() {
		if (queued) return;
		queued = true;
		queueMicrotask(() => {
			queued = false;
			if (!rail.isConnected) return;
			for (const t of tasks) {
				if (t !== current && !t.notice && !t.chat.activity && !t.chat.draft) forget(t);
			}
			if (current && visible(current) && current.chat.loaded) {
				const { ref } = current.session;
				if (saved.inbox.get(ref) === 0) saved.mark(ref, live.get(ref)?.updatedAt || Date.now());
			}
			drawInbox();
			drawTasks();
		});
	}
	function visible(task) { return current === task && app.classList.contains("in-chat") && !document.hidden; }
	function notify(task, message) {
		if (!tasks.has(task)) return;
		task.notice = visible(task) ? "" : message;
		if (message && !task.chat.waiting && task.session.ref) {
			const { ref } = task.session;
			live.delete(ref);
			saved.mark(ref, task.notice ? 0 : Date.now());
		}
		if (document.hidden && (message || lastAlert === task)) {
			// The worker replaces one notification per window. Keep its click target in sync.
			const target = [...tasks].find(t => t.notice && t.chat.waiting) || (message ? task : null);
			if (target && (target !== lastAlert || target === task)) {
				lastAlert = target;
				notices?.send(target.notice);
			}
		}
		changed();
	}
	function leave() {
		if (!current) return;
		const task = current;
		current = null;
		if (task.chat.id) {
			const index = recent.findIndex(r => r.project === task.project && r.session.id === task.chat.id);
			if (index >= 0) recent.splice(index, 1);
			recent.unshift({ project: task.project, session: { ...task.session, id: task.chat.id, title: task.chat.title } });
			if (recent.length > 30) recent.pop();
		}
		if (task.notice || task.chat.activity || task.chat.draft) task.chat.hide();
		else forget(task);
	}
	function switchChat() {
		const rows = el("div", "scroll rows");
		const heading = label => el("p", "meta group-label", label);
		const row = (title, detail, go) => button(title, go, "task-link wide", clip(title), el("span", "meta clip", detail));
		const pending = tracked().filter(t => t !== current);
		if (pending.length) rows.append(heading("任务与草稿"));
		for (const t of pending) rows.append(row(t.chat.title, t.project.name + " · " + summary(t), () => showTask(t)));
		const others = recent.filter(r => ![...tasks].some(t => t.project === r.project && t.chat.id === r.session.id));
		if (others.length) rows.append(heading("本页最近打开"));
		for (const r of others) {
			rows.append(row(r.session.title, r.project.name + " · " + r.session.backend, () => {
				if (tracked().length >= 8) { taskCenter(true); return; }
				close();
				if (project !== r.project) select(r.project);
				open(r.session);
			}));
		}
		rows.append(button("跨项目任务", monitor, "row wide", icon("tasks"), clip("跨项目任务")),
			button("查看会话列表", () => { close(); app.classList.remove("in-chat"); sessions(0, true); }, "row wide", icon("chat"), clip("查看会话列表")));
		panel("切换对话", rows);
	}
	function showTask(task) {
		if (!tasks.has(task)) return;
		close();
		saved.update("recent", task.session.ref);
		if (task !== current) {
			if (task.project.id !== project.id) select(task.project);
			else leave();
			current = task;
			stage.replaceWith(task.stage);
			stage = task.stage;
		}
		app.classList.add("in-chat");
		task.chat.show();
		notify(task, "");
		markSelected();
	}
	function onMessage(e) {
		if (e.data !== "show-task") return;
		if (lastAlert) showTask(lastAlert); else if (tracked().length) taskCenter();
	}
	function resumeTasks() {
		if (current && visible(current)) notify(current, "");
		for (const task of tasks) task.chat.resume();
	}
	function resume() {
		// A frozen WebView can thaw before it is visible. Revalidate before resuming polls.
		if (document.hidden) {
			if (syncing) check();
			return;
		}
		failures = 0;
		if (syncing && checking) return;
		if (checking) cancelCheck();
		pauseTasks();
		check();
	}
	function freeze() {
		cancelCheck();
		pauseTasks();
	}
	function hideSnapshot(event) {
		if (!event.persisted) return;
		freeze();
		close();
		root.classList.add("verifying");
		restore.textContent = "正在验证连接…";
		document.body.append(restore);
	}
	function reveal() {
		restore.remove();
		root.classList.remove("verifying");
	}
	const listeners = new AbortController();
	const options = { signal: listeners.signal };
	wide.addEventListener("change", drawDirectory, options);
	window.addEventListener("keydown", event => {
		if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "k") return;
		if (dialog.open || restore.isConnected || !matchMedia("(min-width: 761px)").matches) return;
		if (event.target.isContentEditable || event.target.closest?.("textarea, input:not([type=search])")) return;
		event.preventDefault();
		sessionSearch.focus();
		sessionSearch.select();
	}, options);
	window.addEventListener("pideck-back", event => {
		if (event.defaultPrevented || !current || !app.classList.contains("in-chat")) return;
		event.preventDefault();
		current.chat.back();
	}, options);
	if (nativeTask) window.addEventListener("pideck-task", event => {
		const openNotice = () => {
			const target = [...tasks].find(t => t.key === event.detail && t.notice);
			if (target && !dialog.open) showTask(target);
		};
		// Do not discard edits or bypass a pending confirmation in another panel.
		if (dialog.open) dialog.addEventListener("close", openNotice, { ...options, once: true });
		else openNotice();
	}, options);
	window.addEventListener("pagehide", hideSnapshot, options);
	window.addEventListener("pageshow", event => {
		if (!event.persisted) return;
		if (!restore.isConnected) hideSnapshot(event);
		check();
	}, options);
	document.addEventListener("freeze", freeze, options);
	document.addEventListener("resume", resume, options);
	window.addEventListener("offline", () => { cancelCheck(); disconnected(); }, options);
	window.addEventListener("unreachable", event => {
		// A failed list refresh alone is not evidence that an in-flight turn was lost.
		if (event.detail === "tasks") return; // A task snapshot is optional, not a connection probe.
		if (event.detail === "sessions" && [...tasks].some(t => t.chat.syncing)) return; // Retry on the next heartbeat.
		disconnected();
	}, options);
	window.addEventListener("online", resume, options);
	window.addEventListener("pideck-network", event => {
		event.preventDefault();
		cancelCheck();
		resume();
	}, options);
	window.addEventListener("permissionchange", check, options);
	document.addEventListener("visibilitychange", resume, options);
	navigator.serviceWorker?.addEventListener("message", onMessage, options);
	report(true);
	dispose = () => {
		cancelCheck();
		reveal();
		listeners.abort();
		notices?.dispose();
		document.title = "PiDeck";
		for (const task of tasks) task.chat.dispose();
		tasks.clear(); listing?.abort(); inboxRequest?.abort(); clearTimeout(debounce);
	};
	function placeholder() {
		app.classList.remove("in-chat");
		const empty = project ? "从左侧选择会话" : "请先在电脑上添加项目";
		const next = el("section", "stage", el("div", "empty center", icon("chat"), el("h2", "", empty)));
		stage.replaceWith(next);
		stage = next;
		if (!project) list.append(el("p", "empty", empty));
		markSelected();
	}
	function drawDirectory() {
		if (!wide.matches || host.projects.length < 2) { directory.remove(); return; }
		if (dialog.querySelector(".project-list")) close();
		const header = el("header", "bar", brand(), el("span", "meta", host.projects.length + " 个项目"));
		directory.replaceChildren(header, ...projectPicker(host.projects, project, saved, (next, keyboard) => {
			if (project !== next) select(next);
			if (keyboard) sessionSearch.focus();
		}, true));
		rail.before(directory);
		directory.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
	}
	function select(next) {
		leave();
		project = next;
		drawDirectory();
		inboxRequest?.abort();
		live.clear();
		folded.clear();
		shell.hidden = !next?.terminal;
		scope = "";
		query = "";
		sessionSearch.value = "";
		projectTitle.textContent = projectTitle.title = display(next?.name);
		projects.replaceChildren(clip(next?.name || "暂无项目"), el("span", "meta", "切换项目"), icon("down"));
		start.disabled = projects.disabled = browse.disabled = !next;
		placeholder();
		if (next) sessions();
	}
	function create() {
		if (host.readOnly || !project) return;
		function launch(backend, acpToolId) {
			if (host.readOnly || !project) return;
			close();
			open({ backend, acpToolId, draftId: uid(), title: "新建会话" });
		}
		if (!host.acp) return launch("pi");
		const choices = el("div", "scroll rows new-session",
			el("p", "row wrap", icon("folder"), el("strong", "grow", project.name)),
			el("h3", "meta group-label", "选择助手"),
			button("pi", () => launch("pi"), "row wide", icon("chat"), clip("pi"), el("span", "meta", "内置助手")),
			button("ACP", () => launch("acp"), "row wide", icon("tool"), clip("ACP"), el("span", "meta", "电脑默认工具")));
		if (host.acpTools?.length) {
			choices.append(el("h3", "meta group-label", "其他 ACP 工具"), ...host.acpTools.map(tool =>
				button(tool.name, () => launch("acp", tool.id), "row wide", icon("tool"), clip(tool.name))));
		}
		panel("新建会话", choices);
	}
	function open(session) {
		const existing = session.id && [...tasks].find(t => t.project.id === project.id && t.chat.id === session.id);
		if (!existing && tracked().length >= 8) { taskCenter(true); return; }
		if (existing) { showTask(existing); return; }
		const task = { key: uid(), project, session, stage: el("section", "stage"), notice: "" };
		task.chat = chat(task.stage, project, session, host.readOnly || session.readOnly,
			() => {
				app.classList.remove("in-chat");
				changed();
				sessions(0, true);
			}, ref => {
				if (!session.ref && ref) {
					session.ref = ref;
					saved.update("recent", ref);
				}
				if (project === task.project) sessions(0, true);
			}, report, message => notify(task, message), changed, switchChat);
		if (slow) task.chat.setSlow(true);
		if (syncing) task.chat.disconnect();
		tasks.add(task);
		showTask(task);
	}
	function markSelected() {
		for (const row of list.querySelectorAll(".session")) row.classList.toggle("active", row.sessionId === current?.chat.id);
	}
	// Merge live jobs from the existing task endpoint, including ones beyond page one.
	// Never inject extra rows into server-filtered search, recent or starred lists.
	function updateInbox(jobs) {
		lastSync = Date.now();
		live.clear();
		for (const job of jobs) {
			if (job.projectId !== project?.id || !job.ref || live.has(job.ref) || !Object.hasOwn(names, job.status)) continue;
			const { ref, status, updatedAt } = job;
			live.set(ref, job);
			if (status === "running" || status === "waiting") saved.mark(ref, -1);
			else {
				const last = saved.inbox.get(ref);
				const viewed = current && current.session.ref === ref && current.chat.loaded && visible(current);
				const seen = last === undefined ? saved.data.recent.includes(ref) : last > 0 && last >= updatedAt;
				saved.mark(ref, viewed || seen ? updatedAt : 0);
			}
		}
		drawInbox();
	}
	async function syncInbox() {
		if (!project || !host.scope || document.hidden || syncing || dialog.open) return;
		inboxRequest?.abort();
		const { signal } = inboxRequest = new AbortController();
		try {
			const result = await api("tasks", {}, signal);
			if (!signal.aborted) updateInbox(result.tasks);
		} catch { /* Keep the last snapshot; the next successful heartbeat retries. */ }
	}
	function drawInbox() {
		if (!catalog || !project) return;
		const local = new Map([...tasks].filter(t => t.project === project).map(t => [t.chat.id, t]));
		const entries = new Map(catalog.map(s => [s.ref || s.id, s]));
		if (!scope && !query) for (const [ref, job] of live) {
			if (!entries.has(ref) && saved.inbox.get(ref) <= 0) entries.set(ref, job);
		}
		const groups = { unread: [], running: [], read: [] };
		for (const s of entries.values()) {
			const job = live.get(s.ref), task = local.get(s.id);
			const waiting = task?.chat.running ? task.chat.waiting : job?.status === "waiting";
			const running = waiting || task?.chat.running || job?.status === "running";
			const unread = saved.inbox.get(s.ref) === 0 || task?.notice;
			let status = task?.notice || names[job?.status] || "";
			if (running) status = waiting ? task?.chat.waiting ? task.chat.activity : names.waiting : names.running;
			const target = running ? groups.running : unread ? groups.unread : groups.read;
			target.push({ s, status, waiting, time: job?.updatedAt || s.updatedAt });
		}
		groups.running.sort((a,b) => Number(b.waiting) - Number(a.waiting) || b.time - a.time);
		groups.unread.sort((a,b) => b.time - a.time);
		const key = JSON.stringify(Object.values(groups).map(rows => rows.map(({ s, status, time }) => [s.id, status, Math.floor(time / 60000), live.get(s.ref)?.title])));
		if (key === rendered) return;
		rendered = key;
		list.querySelectorAll(".inbox-group, .no-sessions").forEach(node => node.remove());
		if (!entries.size) {
			const empty = query ? "没有匹配会话" : scope === "stars" ? "点会话右侧的星标即可收藏" : scope === "recent" ? "还没有最近打开的会话" : "暂无会话";
			list.prepend(el("p", "empty no-sessions", empty));
			return;
		}
		const sections = [];
		for (const [kind, label] of [["unread", "未读"], ["running", "进行中"], ["read", "已读"]]) {
			const rows = groups[kind];
			if (!rows.length) continue;
			const body = el("div", "", ...rows.map(sessionLine));
			const more = kind === "read" && entries.size < Number(count.textContent);
			const toggle = button(label, () => {
				if (folded.has(kind)) folded.delete(kind); else folded.add(kind);
				show();
			}, "group-toggle wide", el("span", "", label), el("span", "meta", rows.length + (more ? "+" : "")), icon("down"));
			function show() {
				body.hidden = folded.has(kind);
				toggle.setAttribute("aria-expanded", String(!body.hidden));
			}
			show();
			const section = el("section", "inbox-group " + kind, toggle, body);
			section.setAttribute("aria-label", label);
			sections.push(section);
		}
		list.prepend(...sections);
		markSelected();
	}
	function sessionLine({ s, status, time }) {
		const updated = new Date(time);
		const date = updated.toDateString() === new Date().toDateString() ? updated.toTimeString().slice(0, 5) : `${updated.getMonth() + 1}/${updated.getDate()}`;
		const title = live.get(s.ref)?.title || s.title || "未命名会话";
		const source = (s.backend === "acp" ? "ACP" : s.backend) + (s.readOnly ? " · 只读" : "");
		const detail = el("span", "meta row", status ? el("span", "outcome", status) : null, source);
		if (status === names.failed) detail.classList.add("failed");
		const row = button(title, () => open(s), "session grow", clip(title), el("time", "meta", date), detail);
		row.setAttribute("aria-description", [status, source, date].filter(Boolean).join("，"));
		row.sessionId = s.id;
		const star = action("star", "收藏会话", () => {
			const add = !saved.data.stars.includes(s.ref);
			if (add && saved.data.stars.length >= 100) {
				panel("收藏已满", el("p", "inset", "最多收藏 100 个会话，请先取消部分收藏。"));
				return;
			}
			saved.update("stars", s.ref, add);
			if (scope === "stars") sessions(); else drawStar();
		});
		function drawStar() {
			const on = saved.data.stars.includes(s.ref);
			star.setAttribute("aria-pressed", String(on));
			star.setAttribute("aria-label", star.title = (on ? "取消收藏 · " : "收藏 · ") + display(title));
		}
		drawStar();
		return el("div", "session-line", row, star);
	}
	async function sessions(offset = 0, refresh = false) {
		if (!project) return;
		clearTimeout(debounce);
		for (const tab of tabs) tab.setAttribute("aria-pressed", String(tab.value === scope));
		listing?.abort();
		listing = new AbortController();
		const { signal } = listing;
		retryPage = null;
		if (!offset && !refresh) { catalog = null; folded.clear(); list.replaceChildren(); count.textContent = ""; }
		if (refresh) list.querySelectorAll(":scope > .feedback, :scope > .empty").forEach(row => row.remove());
		const loading = el("p", "empty", "加载会话…");
		list.append(loading);
		try {
			const data = await api("sessions", { projectId: project.id, query, offset, selected: scope ? saved.data[scope] : undefined }, signal);
			if (signal.aborted) return;
			loading.remove();
			if (refresh) list.replaceChildren();
			count.textContent = String(data.total);
			count.title = `共 ${data.total} 个会话`;
			catalog = offset ? catalog.concat(data.sessions) : data.sessions;
			rendered = "";
			drawInbox();
			if (!offset && (refresh || !query && !scope)) syncInbox();
			const next = offset + data.sessions.length;
			if (next > offset && next < data.total) list.append(button("更多会话", e => { e.currentTarget.remove(); sessions(next); }, "wide muted"));
		} catch (e) {
			if (signal.aborted) return;
			const retry = () => {
				if (signal.aborted) return;
				feedback.remove();
				sessions(offset, refresh);
			};
			const feedback = failure(e, retry);
			if (e.disconnected) retryPage = retry;
			loading.replaceWith(feedback);
		}
	}
	select(orderedProjects(host.projects, saved.data.pins)[0]);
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
		pending.replaceWith(el("div", "pair", failure(error, () => connect()), button("连接与安装指南", guide, "outline"), settingsButton(() => settingsPanel())));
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
window.addEventListener("unauthorized", () => pairing("", "当前浏览器尚未配对，或授权已到期、被撤销。请在电脑上刷新配对码。"));
window.addEventListener("hashchange", boot);
window.addEventListener("pageshow", e => { if (e.persisted && !app.classList.contains("workspace")) boot(); });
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
