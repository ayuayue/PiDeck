import { action, api, button, clip, close, display, el, failure, icon, input, panel, remoteCaps, search, uid } from "./ui.js";
import { composerTools } from "./composer.js";
import { files } from "./files.js";
import { prepareImages, previewImage } from "./images.js";
import { timeline } from "./timeline.js";

const levels = { off: "关闭", minimal: "极低", low: "低", medium: "中", high: "高", xhigh: "极高", max: "最大" };

function sameModel(a, b) {
	return !!a?.provider && !!a.id && a.provider === b?.provider && a.id === b?.id;
}

function modelSource(m) {
	return [m.providerName || m.provider, m.groupName, m.groupDisabled && "已禁用"].filter(Boolean).join(" · ");
}

function promptCard(request, send) {
	const plan = request.kind === "plan";
	const box = el("div", "stack", el("strong", "", plan ? request.title : "需要你的回答"));
	const answers = [];
	if (plan) box.append(el("ol", "", ...request.steps.map(step => el("li", "", step))));
	else for (const q of request.questions) {
		const group = el("fieldset", "", el("legend", "", q.question));
		const name = uid();
		const other = input("自定义回答");
		other.maxLength = 500;
		const choices = q.options.map(value => {
			const control = Object.assign(el("input"), { name, type: q.multiple ? "checkbox" : "radio", value });
			control.onchange = () => { if (!q.multiple) other.value = ""; };
			group.append(el("label", "row", control, value));
			return control;
		});
		other.oninput = () => { if (!q.multiple) for (const c of choices) c.checked = false; };
		group.append(other);
		answers.push(() => [...choices.filter(c => c.checked).map(c => c.value), other.value.trim()].filter(Boolean));
		box.append(group);
	}
	const error = el("p", "danger");
	const submit = button(plan ? "批准计划" : "提交回答", () => {
		const answer = answers.map(read => read());
		if (answer.some(values => !values.length)) { error.textContent = "请回答所有问题"; return; }
		send(plan ? true : answer);
	}, "primary");
	box.append(error, el("div", "row", button("取消", () => send(null), "outline"), submit));
	return box;
}

function encodeImage(file) {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve({ type: "image", mimeType: file.type, data: String(reader.result).split(",")[1] });
		reader.onerror = () => reject(new Error("无法读取图片"));
		reader.readAsDataURL(file);
	});
}

export function chat(stage, project, session, readOnly, back, refresh, report, notify, changed, switchChat) {
	const projectId = project.id;
	let id = session.id, loaded = false;
	const { draftId, backend, acpToolId } = session;
	const title = clip(session.title || "未命名会话");
	const subtitle = clip("");
	let log = timeline(readOnly ? undefined : reuse);
	const latest = action("up", "回到最新", () => { log.finder.close(false); bottom(); });
	latest.classList.add("latest-message");
	latest.hidden = true;
	function goBack() { tools.reset(); log.finder.close(false); back(); }
	const header = el("header", "bar chat-head", action("back", "返回会话", goBack),
		button("切换对话", switchChat, "grow", el("span", "grow", title, subtitle), icon("chevrons")), latest, log.finder.toggle,
		action("git", "Git 变更", () => files(project, "git")), action("folder", "项目文件", () => files(project)));
	function reuse(value) {
		if (readOnly || text.disabled || composer.classList.contains("waiting")) {
			warning.textContent = "当前暂时无法编辑，请稍后重试";
			return;
		}
		text.value += (text.value ? "\n" : "") + value;
		text.oninput();
		text.focus();
		text.setSelectionRange(text.value.length, text.value.length);
	}
	const earlier = button("更早消息", () => loadEarlier(), "wide muted");
	earlier.hidden = true;
	const emptyTitle = el("h2", "", readOnly ? "暂无消息" : "开始对话");
	const empty = el("div", "center empty", icon("chat"), emptyTitle, el("p", "meta", project.name));
	empty.hidden = true;
	const steps = el("details", "steps");
	const thread = el("div", "scroll thread grow", el("div", "column", earlier, empty, log.feed));
	const warning = el("div", "feedback danger");
	warning.role = "alert";
	const prompt = el("div", "prompt scroll");
	const status = el("div", "meta status");
	status.role = "status";
	const text = el("textarea");
	text.setAttribute("aria-label", "消息");
	Object.assign(text, { placeholder: "输入消息…", rows: 1 });
	const images = input("选择图片", "file");
	Object.assign(images, { hidden: true, accept: "image/png,image/jpeg,image/webp", multiple: true });
	function pick(camera) {
		close();
		images.multiple = !camera;
		images.accept = camera ? "image/*" : "image/png,image/jpeg,image/webp";
		if (camera) images.setAttribute("capture", "environment");
		else images.removeAttribute("capture");
		images.click();
	}
	const add = action("image", "添加图片", () => {
		const choices = el("div", "stack inset", button("从相册选择", () => pick(false), "outline"));
		if (/ PiDeckRemote\/[12]\b/.test(navigator.userAgent) || "capture" in images && !/; wv\)/.test(navigator.userAgent)) choices.append(button("拍照", () => pick(true), "outline"));
		choices.append(el("p", "meta", "最多 4 张，支持 PNG、JPEG 和 WebP。超过单张 4 MiB 或合计 8 MiB 时会尝试压缩新图片。"));
		panel("添加图片", choices);
	});
	const previews = el("div", "previews row");
	const modelLabel = clip("");
	const modelGroup = clip("");
	modelGroup.classList.add("meta");
	const model = button("选择模型", modelsPanel, "model", el("span", "grow", modelLabel, modelGroup), icon("down"));
	model.removeAttribute("title");
	const modelTip = el("span", "model-tip wrap");
	modelTip.setAttribute("aria-hidden", "true");
	const thinking = button("思考强度", thinkingPanel, "thinking");
	const send = action("up", "发送", submit);
	const stop = action("stop", "停止生成", () => command("abort", {}, () => { stopping = state.streaming; }));
	stop.hidden = true;
	send.classList.add("primary");
	stop.classList.add("primary");
	const tools = composerTools(text, reuse);
	log.feed.after(tools.replies);
	const controls = el("div", "row tools", add, tools.quick, model, modelTip, thinking, tools.voice, send, stop);
	const composer = el("div", "composer", previews, images, text, controls);
	const viewer = el("p", "meta empty", "只读 · 仅可查看历史消息");
	const dock = el("footer", "column dock", warning, steps, status, prompt, readOnly ? viewer : composer);
	stage.replaceChildren(header, log.finder.bar, thread, dock);

	let preparing = false, disposed = false, background = false, savedScroll = 0;
	let generation = 0, mutation = 0, pendingPoll, timer, cursor, handle, start, models = [], state = {}, todos = [], answered;
	const permissions = new Map();
	let paused = false, opening = false, offline = false, sending = false, stopping = false, busy = false;
	let picked = [], request, retry, chosenLevel, lastPrompt;
	let failures = 0, retryOpen = false, uncertainPrompt, pendingSend = false, slow = false, liveStream = false;
	let missedSettlement;
	let es = null, esQueue = [], esFails = 0, esCooldownUntil = 0, esBeat = 0, esRecovering = false, esReady = false;
	// Only read layout on scroll or resize. An idle poll must not measure the entire thread.
	let following = true;
	function bottom() {
		following = true;
		if (!latest.hidden) latest.hidden = true;
		thread.scrollTop = thread.scrollHeight;
	}
	function trackPosition() {
		if (background || !thread.clientHeight) return;
		following = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 80;
		if (latest.hidden !== following) latest.hidden = following;
	}
	thread.onscroll = trackPosition;
	const resizeObserver = new ResizeObserver(() => {
		if (following && !log.finder.active) bottom();
		else trackPosition();
	});
	resizeObserver.observe(thread);
	function resize() {
		text.rows = 1;
		if (text.value) text.rows = Math.min(5, Math.max(1, Math.ceil((text.scrollHeight - 8) / 24)));
	}
	text.oninput = () => { resize(); update(); };
	text.onkeydown = event => {
		if (event.key === "Enter" && !event.isComposing && !event.shiftKey && (event.ctrlKey || event.metaKey || matchMedia("(pointer:fine)").matches)) {
			event.preventDefault(); submit();
		}
	};
	images.onchange = async () => {
		const files = [...images.files];
		images.value = "";
		if (add.disabled || !files.length) return;
		preparing = true;
		warning.replaceChildren();
		update();
		try {
			const next = await prepareImages(files, picked);
			if (!disposed) setImages(next);
		} catch (error) { warning.textContent = display(error.message); }
		finally { preparing = false; if (!disposed) update(); }
	};
	function release() {
		for (const img of previews.querySelectorAll("img")) URL.revokeObjectURL(img.src);
	}
	function setImages(next) {
		release();
		picked = next;
		previews.replaceChildren(...picked.map(file => {
			const img = Object.assign(el("img"), { src: URL.createObjectURL(file), alt: "附图" });
			return el("div", "attachment", button("预览图片", () => previewImage(img.src), "square", img),
				action("close", "移除图片", () => setImages(picked.filter(item => item !== file))));
		}));
		update();
	}
	function modelRate(m) {
		if (!m.rate) return "";
		if (m.rate.free) return "免费";
		return typeof m.rate.rate === "number" ? `${m.rate.rate}×` : "";
	}
	function applyModelState(data) {
		if (Array.isArray(data.models)) models = data.models;
		if (!data.state) return;
		state = data.state;
		// Older runtimes and polls may return only the exact identity. Never join by name or id alone.
		const current = state.model;
		const entry = models.find(m => sameModel(m, current));
		if (!entry) return;
		if (current.groupName || current.groupDisabled) {
			entry.providerName = current.providerName;
			entry.groupName = current.groupName;
			entry.groupDisabled = current.groupDisabled === true;
		}
		state.model = { ...entry, ...current };
		if (entry.name && (!current.name || current.name === current.id)) state.model.name = entry.name;
	}
	function modelsPanel() {
		const key = generation;
		const list = el("div", "scroll rows model-options");
		const ordered = [...models].sort((a, b) => Number(!!b.favorite) - Number(!!a.favorite));
		function filter(query) {
			list.replaceChildren();
			for (const m of ordered) {
				const detail = [modelSource(m), modelRate(m)].filter(Boolean).join(" · ");
				if (![m.provider, m.name, m.id, m.description, detail].join(" ").toLowerCase().includes(query.toLowerCase())) continue;
				const active = sameModel(m, state.model);
				const name = m.name || m.id;
				const id = name !== m.id ? m.id : "";
				const label = [m.favorite && "已收藏", name, detail, id].filter(Boolean).join(" · ");
				const choice = button(label, () => {
					close();
					if (key !== generation || model.disabled || !models.includes(m) || m.groupDisabled) return;
					command("model", { provider: m.provider, modelId: m.id });
				}, "row wide", el("span", "stack tight grow", el("span", "row", m.favorite ? icon("star") : null, el("span", "grow", name)),
					detail && el("span", "meta", detail), id && el("span", "meta model-id", id)), active ? icon("check") : null);
				choice.disabled = !!m.groupDisabled || !m.provider || !m.id;
				choice.setAttribute("aria-pressed", String(active));
				list.append(choice);
			}
			if (!list.childElementCount) list.append(el("p", "empty", "没有匹配模型"));
		}
		filter("");
		panel("选择模型", search("搜索模型", filter), list);
	}
	function thinkingPanel() {
		panel("思考强度", el("div", "scroll rows", ...Object.entries(levels).map(([level, name]) => button(name, () => {
			close();
			command("thinking", { level }, result => { chosenLevel = state.thinkingLevel = result.state?.thinkingLevel || level; });
		}, "row wide", clip(name), level === (state.thinkingLevel || chosenLevel) ? icon("check") : null))));
	}
	function progress(list) {
		if (JSON.stringify(list) === JSON.stringify(todos)) return;
		todos = list;
		steps.replaceChildren();
		if (!todos.length) return;
		const done = todos.filter(item => item.status === "completed").length;
		const active = todos.find(item => item.status === "running");
		steps.append(el("summary", "row", icon("down"), clip(active?.text || "任务进度"), `${done}/${todos.length}`));
		for (const task of todos) steps.append(el("p", "row", task.status === "completed" ? icon("check") : task.status === "running" ? "进行中" : "待办", el("span", "grow", task.text)));
	}
	function approval() {
		const task = state.streaming && state.dialog?.id !== answered ? state.dialog : null;
		const permission = permissions.values().next().value;
		const key = task ? `task:${task.id}` : permission ? `permission:${permission.id}` : "";
		if (prompt.key !== key) {
			prompt.key = key;
			prompt.status = task?.kind === "ask" ? "等待回答" : key ? "等待确认" : "";
			prompt.replaceChildren();
			if (task) prompt.append(promptCard(task, answer => command("answer", { id: task.id, answer }, () => { answered = task.id; })));
			else if (permission) {
				const { id, title, options, toolCall } = permission;
				prompt.append(el("strong", "", title || toolCall?.title || "工具请求授权"));
				const choices = el("div", "row choices");
				for (const opt of options || []) {
					if (!opt.optionId) continue;
					choices.append(button(opt.name || opt.kind || opt.optionId, () => command("permission", { id, optionId: opt.optionId }, () => {
						permissions.delete(id);
					}), "outline"));
				}
				prompt.append(choices);
			}
		}
		composer.classList.toggle("waiting", !!task);
		for (const control of prompt.querySelectorAll("button")) control.disabled = busy || offline || !handle;
	}
	function update() {
		approval();
		const running = !!(state.streaming || sending || permissions.size || retry);
		const locked = busy || pendingSend || !handle || offline || running || readOnly;
		empty.hidden = opening || !!log.feed.childElementCount || !handle && !readOnly;
		subtitle.textContent = display(`${project.name} · ${backend === "acp" ? "ACP" : backend}`);
		const current = state.model;
		const name = current?.name || current?.id || "默认模型";
		const group = [current?.groupDisabled && "已禁用", current?.groupName].filter(Boolean).join(" · ");
		modelLabel.textContent = display(name);
		modelGroup.hidden = !group;
		modelGroup.textContent = display(group);
		const info = [name, current && modelSource(current), current?.id !== name && current?.id].filter(Boolean);
		modelTip.textContent = info.map(display).join("\n");
		model.setAttribute("aria-description", modelTip.textContent);
		model.disabled = locked || !models.length;
		thinking.replaceChildren(icon("think"), levels[state.thinkingLevel || chosenLevel] || "思考");
		thinking.disabled = locked || backend === "pi" && state.model?.reasoning === false;
		text.disabled = readOnly || busy && !running;
		tools.disable(text.disabled || composer.classList.contains("waiting"));
		tools.suggest(locked || opening || preparing || stopping || prompt.key || state.error ? undefined : log.lastReply());
		add.disabled = readOnly || preparing || busy || backend === "acp" || state.model?.supportsImages === false;
		for (const btn of previews.querySelectorAll("button")) btn.disabled = busy || preparing;
		stop.hidden = !running;
		send.hidden = running;
		stop.disabled = busy || stopping || offline || !handle;
		send.disabled = preparing || locked || (!text.value.trim() && !picked.length) || picked.length && add.disabled;
		changed();
		status.textContent = slow ? "网络不稳定，正在检测…" : preparing ? "正在处理图片…" : opening ? "正在连接…" : offline ? "连接中断，正在自动重连…" : stopping ? "正在停止…" : retry ? `正在重试 ${retry.attempt}/${retry.maxAttempts}` :
			prompt.status || (running ? state.planning ? "正在规划…" : "正在回复…" : display(state.error || ""));
	}
	function historyPage(beforeIndex) { return api("history", { projectId, sessionId: id, beforeIndex }); }
	async function loadEarlier() {
		const key = generation;
		earlier.disabled = true;
		try {
			const page = await historyPage(start);
			if (key !== generation) return;
			following = false;
			const old = thread.scrollHeight;
			start = page.start;
			earlier.hidden = !page.hasMore;
			const jumped = log.prepend(page.items);
			if (!jumped) thread.scrollTop += thread.scrollHeight - old;
			trackPosition();
		} catch (e) { if (key === generation) warning.textContent = display(e.message); }
		finally { earlier.disabled = false; }
	}
	function snapshot(data) {
		const events = data.events || [];
		const settled = events.findLast(ev => ev.kind === "settled") || missedSettlement;
		missedSettlement = undefined;
		const wasStreaming = state.streaming;
		applyModelState(data);
		const ended = !state.streaming && (wasStreaming || !!settled);
		cursor = data.cursor;
		if (!id && state.sessionId && (sending || state.streaming || ended || log.feed.childElementCount)) id = state.sessionId;
		if (state.todos) progress(state.todos);
		if (state.retry !== undefined) retry = state.retry;
		for (const ev of events) {
			if (ev.kind === "permission_request") permissions.set(ev.id, ev);
			if (ev.kind === "permission_resolved") permissions.delete(ev.id);
			// A lost HTTP acknowledgement can be followed by a successful user echo.
			if (ev.kind === "user_message" && request?.awaitEcho && !busy && request.message === text.value.trim() && request.files === picked &&
				(ev.imageCount || 0) === picked.length && String(ev.text || "").replace(/(?:\s*\[图片\])+$/, "").trim() === request.message) {
				clearDraft();
				warning.replaceChildren();
			}
			if (ev.kind === "thinking_changed") chosenLevel = state.thinkingLevel = ev.level;
			if (ev.kind === "session_renamed") title.title = title.textContent = display(ev.name);
			if (ev.kind === "retry") retry = ev;
			if (ev.kind === "retry_end") retry = null;
		}
		const exited = ["stopped", "idle", "error"].includes(state.status) && !state.streaming;
		pendingSend = false;
		if (state.streaming || events.length || state.error || state.status === "ready") sending = false;
		if (ended || exited) {
			permissions.clear();
			retry = null;
			stopping = sending = false;
			refresh(data.sessionRef);
		}
		if (exited) {
			handle = null;
			warning.replaceChildren(failure(new Error(state.error || "会话已断开"), attach));
		}
		log.apply(events, ended || exited);
		update();
		if (uncertainPrompt && uncertainPrompt.key !== prompt.key) {
			uncertainPrompt.message.remove();
			uncertainPrompt = null;
		}
		if (prompt.key && prompt.key !== lastPrompt) notify(prompt.status);
		else if (ended || exited) {
			const failed = exited || state.error || events.some(ev => ev.kind === "stream_error" || ev.errorMessage);
			notify(settled?.aborted ? "已停止生成" : failed ? "回复中断" : "回复已完成");
		} else if (lastPrompt && !prompt.key) notify("");
		lastPrompt = prompt.key;
		if (events.length && following && !log.finder.active && !background) bottom();
	}
	function closeEs() {
		if (es) { es.close(); es = null; }
		esReady = false;
		esQueue = [];
	}
	function sseAvailable() {
		// ACP send receipts are checked through HTTP poll's requestId; hand over until confirmed.
		return typeof EventSource === "function" && !readOnly && Date.now() >= esCooldownUntil && !(backend === "acp" && request?.awaitEcho);
	}
	function applyEs(data) {
		if (data.skipped) {
			esRecovering = true;
			closeEs();
			const key = generation, before = mutation;
			recoverSkipped(data, key, before).finally(() => {
				esRecovering = false;
				schedule(0);
			});
			return;
		}
		liveStream = true;
		snapshot(data);
	}
	function drainEs() {
		while (es && !esRecovering && !busy && esQueue.length) {
			// Frames queued during a write may carry state from before it finished; replay events only.
			const item = esQueue.shift();
			applyEs(item.state ? { ...item, state: undefined } : item);
		}
	}
	function startEs() {
		if (!handle || es || esRecovering || !sseAvailable()) return false;
		// Switch from an in-flight HTTP poll to SSE without overlapping cursor replay.
		mutation++;
		pendingPoll?.abort();
		pendingPoll = null;
		const key = generation;
		let conn;
		try {
			conn = new EventSource(`/api/stream?handle=${encodeURIComponent(handle)}&since=${cursor || 0}`);
		} catch { return false; }
		es = conn;
		esBeat = Date.now();
		esReady = false;
		let opened = false;
		conn.onopen = () => {
			if (es !== conn || generation !== key) return;
			opened = true;
			esReady = true;
			liveStream = true;
			connected();
		};
		conn.addEventListener("ping", () => { if (es === conn) esBeat = Date.now(); });
		conn.onmessage = event => {
			if (es !== conn || generation !== key) return;
			esBeat = Date.now();
			esFails = 0;
			let data;
			try { data = JSON.parse(event.data); } catch { return; }
			if (typeof data.cursor === "number" && typeof cursor === "number" && data.cursor < cursor && !data.skipped) return;
			if (busy || esRecovering) esQueue.push(data);
			else applyEs(data);
		};
		conn.addEventListener("close", event => {
			if (es !== conn || generation !== key) return;
			closeEs();
			let code = 0;
			try { code = JSON.parse(event.data || "{}").status || 0; } catch { /* Fall back to HTTP poll. */ }
			if (code === 410 && handle) { attach(); return; }
			esCooldownUntil = Date.now() + 15000;
			schedule(200);
		});
		conn.onerror = () => {
			if (es !== conn || generation !== key) return;
			closeEs();
			if (generation !== key || paused || disposed) return;
			esCooldownUntil = opened ? Date.now() + 3000 : Date.now() + (esFails >= 1 ? 120000 : 5000);
			if (!opened) esFails++;
			schedule();
		};
		schedule();
		return true;
	}
	function checkStream() {
		if (!es || paused || disposed) return;
		const limit = esReady ? (document.hidden || background ? 25000 : 16000) : 8000;
		if (!busy && Date.now() - esBeat > limit) {
			closeEs();
			esCooldownUntil = Date.now() + 5000;
			schedule(0);
			return;
		}
		schedule();
	}
	// SSE pushes incremental batches over one persistent connection when supported; otherwise
	// fall back to throttled HTTP long-poll. The two never poll concurrently.
	function schedule(override) {
		clearTimeout(timer);
		if (paused || (!handle && !retryOpen)) { if (es) closeEs(); return; }
		// Foreground-only SSE: never hold HTTP/1 connections open from background chats.
		if (background || document.hidden) { if (es) closeEs(); }
		if ((background || document.hidden) && !active() && !retryOpen) return;
		if (esRecovering) return;
		if (es && !sseAvailable()) closeEs();
		if (es) { timer = setTimeout(checkStream, 8000); return; }
		if (!background && !document.hidden && sseAvailable() && startEs()) return;
		const delay = override !== undefined ? override : failures ? Math.min(10000, 400 * 2 ** (failures - 1)) :
			liveStream && !background && !document.hidden ? 120 :
			document.hidden ? 4000 : background ? (state.streaming || sending ? 2000 : 4000) : state.streaming || sending ? 650 : 1800;
		timer = setTimeout(resume, delay);
	}
	function resume() {
		if (disposed || paused || opening || pendingPoll || busy || esRecovering || background && !active() && !retryOpen) return;
		clearTimeout(timer);
		if (retryOpen) attach();
		else if (handle) {
			if (es || (!background && !document.hidden && sseAvailable())) schedule(0);
			else poll();
		} else { offline = false; update(); }
	}
	function connected() {
		if (paused) return;
		failures = 0;
		offline = false;
		report(true);
	}
	async function poll() {
		if (!handle || pendingPoll) return;
		if (busy) { schedule(); return; }
		const key = generation;
		const before = mutation;
		const controller = pendingPoll = new AbortController();
		let nextDelay;
		try {
			const requestId = backend === "acp" && request?.awaitEcho ? request.requestId : undefined;
			const body = { handle, since: cursor, requestId };
			if (!background && !document.hidden) Object.assign(body, { waitMs: 5000, throttleMs: 50 });
			const data = await api("poll", body, controller.signal);
			// A poll started before a write can report stale model, dialog and stream state.
			// Discard it without advancing the cursor; the next batch still contains its events.
			if (generation !== key || before !== mutation) return;
			liveStream = data.longPoll === true;
			if (requestId && data.pendingRequestId === requestId) {
				pendingSend = true;
				nextDelay = 250;
				connected();
				update();
				return; // Keep the cursor until the write is confirmed or rejected.
			}
			if (requestId && data.acceptedRequestId === requestId) accepted(request);
			if (data.skipped) {
				await recoverSkipped(data, key, before);
				return;
			}
			connected();
			snapshot(data);
		} catch (e) {
			if (generation !== key || before !== mutation) return;
			if (e.status === 410) { attach(); return; }
			failures++;
			offline = true;
			update();
		} finally {
			if (generation === key && pendingPoll === controller) { pendingPoll = null; schedule(nextDelay); }
		}
	}
	// Cursor fell out of the event ring: keep the live handle and recover from one history page
	// plus the server live-turn snapshot, instead of reopening and reading history twice.
	async function recoverSkipped(data, key, before) {
		try {
			const page = await historyPage();
			if (disposed || generation !== key || before !== mutation) return;
			start = page.start;
			earlier.hidden = !page.hasMore;
			log.reset(page.items, data.liveMessages || []);
			progress(page.todos || state.todos || []);
			connected();
			const meta = (data.events || []).filter(ev => ["permission_request", "permission_resolved", "settled", "retry", "retry_end"].includes(ev.kind));
			snapshot({ ...data, events: meta });
			if (following && !log.finder.active && !background) bottom();
		} catch (e) {
			if (disposed || generation !== key) return;
			if (e.status === 410) { attach(); return; }
			failures++;
			offline = true;
			update();
		}
	}
	async function attach() {
		const key = ++generation;
		clearTimeout(timer);
		closeEs();
		esRecovering = false;
		handle = null;
		models = [];
		permissions.clear();
		retry = null;
		pendingPoll?.abort();
		pendingPoll = null;
		busy = sending = stopping = false;
		offline = paused;
		opening = true;
		retryOpen = false;
		warning.replaceChildren();
		update();
		try {
			const target = id ? { sessionId: id } : { draftId, backend, acpToolId };
			if (readOnly) {
				const history = id ? await historyPage() : null;
				if (key !== generation) return;
				if (history) {
					start = history.start;
					earlier.hidden = !history.hasMore;
					progress(history.todos || []);
					log.reset(history.items);
				}
				loaded = true;
				connected();
				return;
			}
			let history, data;
			if (id && remoteCaps.combinedOpen) {
				// 服务端一次请求先读历史再打开运行时；老服务未返回 history 时本地兜底补一次。
				data = await api("open", { projectId, ...target, withHistory: true });
				if (key !== generation) return;
				history = data.history || (await historyPage());
			} else {
				if (id) {
					history = await historyPage();
					if (key !== generation) return;
				}
				data = await api("open", { projectId, ...target, historyLoadedAt: history?.loadedAt });
			}
			if (key !== generation) return;
			if (!data.history && data.staleHistory && id) history = await historyPage();
			if (key !== generation) return;
			if (history) {
				start = history.start;
				earlier.hidden = !history.hasMore;
				progress(history.todos || []);
			}
			if (history || data.staleHistory || data.liveMessages?.length) log.reset(history?.items || [], data.liveMessages || []);
			handle = data.handle;
			loaded = true;
			connected();
			snapshot(data);
			bottom();
			schedule();
		} catch (e) {
			if (key !== generation) return;
			if (e.disconnected) {
				offline = retryOpen = true;
				failures++;
				schedule();
			} else warning.replaceChildren(failure(e, attach));
		}
		finally { if (key === generation) { opening = false; update(); } }
	}
	async function command(op, params, done) {
		if (disposed || busy || !handle || readOnly || offline) return;
		const key = generation;
		mutation++;
		busy = true;
		warning.replaceChildren();
		update();
		try {
			const payload = typeof params === "function" ? await params() : params;
			if (key !== generation) return;
			const result = await api(op, { handle, ...payload });
			if (key !== generation) return;
			if (op === "model" && (result.ok === false || result.state?.model?.groupDisabled ||
				!sameModel(result.state?.model, { provider: payload.provider, id: payload.modelId }))) {
				throw new Error("电脑未确认目标模型，请核对当前模型后再试");
			}
			applyModelState(result);
			done?.(result, payload);
		} catch (e) {
			if (key !== generation) return;
			if (e.status === 410) { attach(); return; }
			if (e.disconnected) {
				offline = true;
				const message = el("span", "", "未收到电脑确认，请核对结果后再操作");
				warning.replaceChildren(message);
				if (op === "send") pendingSend = true;
				if (op === "permission" || op === "answer") uncertainPrompt = { message, key: prompt.key };
			} else warning.textContent = display(e.message);
		} finally {
			if (key === generation) { busy = false; drainEs(); update(); schedule(); }
		}
	}
	function clearDraft() {
		tools.reset();
		request = null;
		text.value = "";
		resize();
		setImages([]);
	}
	function accepted({ message, requestId, images }) {
		log.finder.close(false);
		log.append({ kind: "user", id: requestId, text: message, pending: true, imageCount: images?.length || 0, images });
		if (!id && message) title.title = title.textContent = display(message.split("\n")[0].slice(0, 48));
		if (backend === "acp" && !id) id = state.sessionId;
		sending = true;
		warning.replaceChildren();
		if (request.message === text.value.trim() && request.files === picked) clearDraft();
		else request = null;
		bottom();
	}
	function submit() {
		if (send.disabled || send.hidden) return;
		const message = text.value.trim();
		if (!request || request.message !== message || request.files !== picked) request = { requestId: uid(), message, files: picked };
		request.awaitEcho = true;
		const { requestId } = request;
		command("send", async () => ({ message, requestId, images: picked.length ? await Promise.all(picked.map(encodeImage)) : undefined }), (_, payload) => accepted(payload));
	}
	// attach invalidates in-flight reads and writes. Keep local draft data and the request ID for manual retries only.
	function setReadOnly(next) {
		if (disposed || !!readOnly === next) return;
		readOnly = next;
		tools.reset();
		if (request) request.awaitEcho = false;
		pendingSend = false;
		state = {};
		missedSettlement = undefined;
		answered = lastPrompt = uncertainPrompt = undefined;
		progress([]);
		log.reset([]);
		const previous = log;
		log = timeline(readOnly ? undefined : reuse);
		previous.feed.replaceWith(log.feed);
		previous.finder.bar.replaceWith(log.finder.bar);
		previous.finder.toggle.replaceWith(log.finder.toggle);
		earlier.hidden = true;
		emptyTitle.textContent = readOnly ? "暂无消息" : "开始对话";
		if (readOnly) composer.replaceWith(viewer);
		else { viewer.replaceWith(composer); resize(); }
		attach();
	}
	function active() { return !!(state.streaming || sending || permissions.size || retry || stopping || pendingSend); }
	attach();
	return {
		back() {
			if (!log.finder.bar.hidden) log.finder.close();
			else goBack();
		},
		// A new ACP archive can appear in the list before the first send returns.
		get id() { return id || (backend === "acp" && request?.awaitEcho ? state.sessionId : undefined); },
		get loaded() { return loaded; },
		get running() { return active(); },
		get notificationTitle() { return title.textContent; },
		get title() {
			if (!id && text.value.trim()) return display(text.value.trim().split("\n")[0].slice(0, 48));
			return title.textContent;
		},
		get draft() { return !!(text.value || picked.length || preparing); },
		get waiting() { return !!prompt.key; },
		get syncing() { return busy || !prompt.key && active(); },
		get activity() { return prompt.status || (active() ? "正在回复" : opening ? "正在连接" : busy ? "处理中" : ""); },
		get offline() { return offline; },
		hide() {
			tools.reset();
			log.finder.close(false);
			savedScroll = thread.scrollTop;
			background = true;
			resizeObserver.disconnect();
			schedule();
		},
		show() {
			if (!background) return;
			background = false;
			resizeObserver.observe(thread);
			resize();
			if (following) bottom(); else thread.scrollTop = savedScroll;
			resume();
		},
		resume() {
			paused = false;
			if (background && !active() && !retryOpen) { offline = false; update(); }
			else resume();
		},
		setReadOnly,
		setSlow(value) { slow = value; update(); },
		disconnect() {
			// Ignore any outstanding poll, but let an in-flight write acknowledge its own result.
			paused = offline = true;
			mutation++;
			pendingPoll?.abort();
			pendingPoll = null;
			closeEs();
			clearTimeout(timer);
			update();
		},
		dispose() { disposed = true; generation++; pendingPoll?.abort(); closeEs(); log.finder.close(false); tools.reset(); tools.suggest(); clearTimeout(timer); resizeObserver.disconnect(); release(); },
	};
}
