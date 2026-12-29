import { action, button, close, dialog, el, panel } from "./ui.js";

// The remote gateway doesn't expose a command catalog. Use ordinary messages for both pi and ACP.
const shortcuts = [
	["继续上一步", "请继续上一步未完成的工作。"],
	["总结进度", "请总结当前进度，列出已完成和待办事项。"],
	["解释原因", "请解释原因，并举一个具体例子。"],
];
const templates = [
	["排查问题", "请分析可能的原因，给出复现步骤和最小修复方案。\n问题描述：\n"],
	["审查代码", "请按严重程度列出代码中的问题、影响和修复建议。\n待审查内容：\n"],
	["制定计划", "请先列出实现步骤、风险和验收标准，暂不修改文件。\n目标：\n"],
	["补充测试", "请为以下功能设计正常、边界和失败用例，说明预期结果。\n功能：\n"],
];
const keyboardHint = "点按消息框，再点系统键盘上的麦克风听写。若没有麦克风，请在系统或输入法设置中开启听写。";

function microphone() {
	const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
	svg.setAttribute("viewBox", "0 0 24 24");
	svg.setAttribute("aria-hidden", "true");
	const path = document.createElementNS(svg.namespaceURI, "path");
	path.setAttribute("d", "M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 10v2a7 7 0 0 0 14 0v-2M12 19v3");
	svg.append(path);
	return svg;
}

// Each invocation owns its selection and its sheet. A late event cannot close another chat's dialog.
export function composerTools(text) {
	let dismiss;
	function reset() { dismiss?.(); }
	function open(title, draw) {
		if (text.disabled || !text.isConnected || document.hidden) return;
		reset();
		const start = text.selectionStart, end = text.selectionEnd;
		const content = el("div", "scroll");
		const sheet = panel(title, content);
		const listeners = new AbortController();
		const { signal } = listeners;
		const current = () => !signal.aborted && dialog.open && sheet.isConnected && text.isConnected && !document.hidden && !text.disabled;
		const observer = new MutationObserver(() => { if (!current()) reset(); });
		observer.observe(dialog, { childList: true, attributes: true, attributeFilter: ["open"] });
		dismiss = () => {
			dismiss = null;
			observer.disconnect();
			listeners.abort();
			if (sheet.isConnected) close();
		};
		document.addEventListener("visibilitychange", reset, { signal });
		document.addEventListener("freeze", reset, { signal });
		window.addEventListener("pagehide", reset, { signal });
		text.addEventListener("input", reset, { signal });
		function insert(value) {
			if (!current()) return;
			reset();
			text.focus();
			if (value) {
				text.setRangeText(value, start, end, "end");
				text.dispatchEvent(new Event("input", { bubbles: true }));
			} else text.setSelectionRange(start, end);
		}
		draw(content, insert, current, signal);
	}
	const quick = action("tool", "快捷指令与常用提示词", () => open("插入到消息", suggestions));
	const voice = button("语音输入", () => open("语音输入", dictation), "square compose-action", microphone());
	quick.classList.add("compose-action");
	for (const control of [quick, voice]) control.setAttribute("aria-haspopup", "dialog");
	return { quick, voice, reset, disable(value) {
		quick.disabled = voice.disabled = value;
		if (value) reset();
	} };
}

function suggestions(content, insert) {
	content.classList.add("compose-list");
	content.append(el("h3", "", "快捷指令"), el("div", "row", ...shortcuts.map(([label, value]) => button(label, () => insert(value)))),
		el("h3", "", "常用提示词"), ...templates.map(([label, value]) => button(label, () => insert(value), "wide stack tight",
			el("strong", "", label), el("span", "meta", value.split("\n")[0]))), el("p", "meta", "插入光标处或替换选中文字，编辑后手动发送。"));
}

function dictation(content, insert, current, signal) {
	content.classList.add("stack", "inset");
	const keyboard = button("使用系统键盘", () => insert(), "outline");
	const hint = el("p", "meta", keyboardHint);
	const unavailable = (message = "当前环境不支持网页听写。") => content.replaceChildren(el("p", "", message), hint, keyboard);
	const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
	if (!window.isSecureContext || !Speech) return unavailable();
	let recognition;
	try { recognition = new Speech(); } catch { return unavailable(); }
	// Never check server availability or install language packs. Local mode must be explicitly supported.
	const local = "processLocally" in recognition;
	function offerBrowser() {
		content.replaceChildren(el("p", "", "本机听写不可用。浏览器可能将麦克风音频发送到第三方语音服务进行识别。"),
			el("p", "meta", "仅本次启用。识别文字会插入草稿，由你确认后发送。"),
			button("同意并开始本次听写", () => start(false), "primary"), hint, keyboard);
	}
	if (local) content.append(el("p", "", "使用本机中文听写，识别结果会插入草稿。"),
		button("开始本机听写", () => start(true), "primary"), hint, keyboard);
	else offerBrowser();

	function start(onDevice) {
		if (!current()) return;
		let finished = false, timer;
		const status = el("p", "", onDevice ? "正在本机听写…" : "正在使用浏览器听写…");
		status.role = "status";
		const stop = button("结束听写", () => {
			stop.disabled = true;
			status.textContent = "正在识别…";
			clearTimeout(timer);
			timer = setTimeout(() => fail("timeout"), 8000);
			try { recognition.stop(); } catch { fail("stop"); }
		}, "primary");
		content.replaceChildren(status, el("p", "meta", "说完后点「结束听写」，关闭面板可取消。"), stop);
		function cancel() {
			finished = true;
			clearTimeout(timer);
			signal.removeEventListener("abort", cancel);
			recognition.onresult = recognition.onerror = recognition.onend = null;
			try { recognition.abort(); } catch { /* The browser may already have ended the session. */ }
		}
		function fail(error) {
			if (finished || !current()) return;
			cancel();
			if (onDevice && error === "language-not-supported") {
				try { recognition = new Speech(); } catch { return unavailable(); }
				offerBrowser();
			} else unavailable(error === "not-allowed" ? "未获得麦克风权限。" : "未能识别语音，请重试或使用系统键盘。");
		}
		signal.addEventListener("abort", cancel, { once: true });
		recognition.onresult = event => {
			if (finished || !current()) return;
			const value = Array.from(event.results).filter(result => result.isFinal).map(result => result[0].transcript).join("").trim();
			if (value) insert(value);
		};
		recognition.onerror = event => fail(event.error);
		recognition.onend = () => fail("no-speech");
		try {
			recognition.lang = "zh-CN";
			if (local) recognition.processLocally = onDevice;
			if (onDevice && recognition.processLocally !== true) return fail("language-not-supported");
			timer = setTimeout(() => fail("timeout"), 60000);
			recognition.start();
		} catch { fail("start"); }
	}
}
