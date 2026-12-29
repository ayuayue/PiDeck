import { action, api, button, clip, close, dialog, el, input, panel } from "./ui.js";

export function terminal(project) {
	if (!project.terminal) return;
	const projectId = project.id;
	const output = el("pre", "grow scroll");
	output.tabIndex = 0;
	output.setAttribute("aria-label", "终端输出");
	const info = el("span", "meta grow", "正在连接终端…");
	info.role = "status";
	const field = input("输入命令");
	Object.assign(field, { autocapitalize: "off", spellcheck: false, maxLength: 4096 });
	field.setAttribute("autocorrect", "off");
	const send = action("up", "执行命令", null);
	send.type = "submit";
	const form = el("form", "row", field, send);
	const end = button("结束终端", () => {
		const cancel = button("取消", () => { controls.replaceChildren(keys, form); field.focus(); }, "outline");
		const confirm = button("确认结束", async () => {
			if (paused || busy || !active()) return;
			busy = true;
			controls.inert = true;
			try {
				await api("termClose", { projectId, handle });
				if (active()) close();
			} catch (error) {
				if (error.status === 410 && active()) close();
				else info.textContent = error.message;
			} finally { busy = false; controls.inert = false; }
		}, "outline danger");
		controls.replaceChildren(el("div", "row", el("span", "grow", "结束此终端及命令？"), cancel, confirm));
		cancel.focus();
	}, "danger");
	const history = [];
	let index = 0, draft = "";
	function recall(step) {
		if (index === history.length) draft = field.value;
		index = Math.min(history.length, Math.max(0, index + step));
		field.value = history[index] ?? draft;
		field.focus();
	}
	field.onkeydown = e => {
		if (e.isComposing || !["ArrowUp", "ArrowDown"].includes(e.key)) return;
		e.preventDefault();
		recall(e.key === "ArrowUp" ? -1 : 1);
	};
	const keys = el("div", "row", button("上一条", () => recall(-1)), button("下一条", () => recall(1)),
		button("清屏", () => output.replaceChildren()), end);
	const controls = el("div", "stack", keys, form);
	const shell = clip("");
	const sheet = panel(project.name + " · 终端", el("div", "row", shell, info), output, controls,
		el("p", "meta", "按行执行，关闭面板后保留 15 分钟。请勿输入密码。"));
	sheet.classList.add("browser", "console");
	let revision = 0, handle, cursor = 0, sequence = 0, running = false, busy = false, polling = false, paused = false, timer, uncertain;
	const active = () => sheet.isConnected && project.terminal;
	const watch = new MutationObserver(() => {
		if (active()) return;
		clearTimeout(timer);
		window.removeEventListener("connectionpaused", pause);
		window.removeEventListener("connectionready", resume);
		watch.disconnect();
	});
	watch.observe(dialog, { childList: true });
	function pause() {
		paused = true;
		running = false;
		revision++;
		clearTimeout(timer);
		info.textContent = "正在核验连接…";
		enable();
	}
	function resume() { paused = false; poll(); }
	function enable() {
		field.disabled = send.disabled = paused || !running || busy || uncertain != null;
		keys.inert = paused || busy || uncertain != null;
		end.disabled = paused || !handle || busy;
	}
	function accepted(line) {
		if (line && line !== history.at(-1)) history.push(line);
		if (history.length > 30) history.shift();
		index = history.length;
		draft = field.value = "";
	}
	async function poll() {
		clearTimeout(timer);
		if (paused || document.hidden || !active() || polling || busy) return;
		polling = true;
		const request = revision;
		let delay = 1000;
		try {
			const data = await api(handle ? "termPoll" : "termOpen", { projectId, handle, since: cursor });
			if (!active() || revision !== request) return;
			handle = data.handle;
			cursor = data.cursor;
			shell.textContent = data.shell;
			const bottom = output.scrollHeight - output.clientHeight - output.scrollTop <= 32;
			if (data.dropped) output.textContent = "…较早的输出已截断…\n";
			if (data.data) {
				output.textContent = (output.textContent + data.data).slice(-180000);
				if (bottom) output.scrollTop = output.scrollHeight;
			}
			running = data.running;
			if (uncertain != null && data.sequence > uncertain) {
				accepted(field.value);
				info.textContent = "输入已接收，请核对输出";
			} else info.textContent = !running ? "进程已退出" : uncertain != null ? "未确认接收，请核对后操作" : "已连接";
			uncertain = null;
			sequence = data.sequence;
			if (!running) delay = 0;
		} catch (error) {
			if (revision !== request) return;
			running = false;
			delay = error.disconnected ? 3000 : 0;
			info.textContent = delay ? "连接中断，正在恢复…" : error.message;
		} finally {
			polling = false;
			enable();
			if (!paused && active() && delay) timer = setTimeout(poll, revision === request ? delay : 0);
		}
	}
	form.onsubmit = async event => {
		event.preventDefault();
		if (!active() || send.disabled || !field.isConnected) return;
		const line = field.value;
		if (new TextEncoder().encode(line).length > 4096) { info.textContent = "命令超过 4096 字节"; return; }
		revision++;
		busy = true;
		enable();
		try {
			const result = await api("termInput", { projectId, handle, line, sequence });
			sequence = result.sequence;
			accepted(line);
		} catch (error) {
			info.textContent = error.message;
			uncertain = sequence;
		} finally {
			busy = false;
			enable();
			if (active()) { field.focus(); poll(); }
		}
	};
	window.addEventListener("connectionpaused", pause);
	window.addEventListener("connectionready", resume);
	enable();
	poll();
}
