import { action, button, close, dialog, display, el, panel } from "./ui.js";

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

// Mirror ui/quickReplies.ts and ui/quickReplyRules.ts in the standalone mobile client.
// Only fixed prompts leave the matcher. Never turn words from the conversation into controls.
const offer = /是否|要不要|要我|需要我|需不需要|想让我|可以帮你|我可以|要继续|接下来可以|(?:^|[，,]\s*)(?:要|需要|继续)|\b(?:shall i|should i|would you like me to|do you want me to|i can)\b/i;
function quickReplies(markdown) {
	// Avoid matching an incomplete excerpt from inside a long code fence or thought.
	if (!markdown || markdown.length > 65536) return [];
	const text = display(markdown).replace(/<think(?:ing)?\b[^>]*>[\s\S]*?(?:<\/think(?:ing)?>|$)/gi, " ")
		.replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)/g, " ").replace(/^[ \t]*>.*$/gm, " ")
		.replace(/`[^`\n]+`|\]\([^\n)]*\)/g, " ").replace(/[*_~]/g, "").trim().slice(-600);
	const ending = text.split(/[。！？!?\n]|\.\s/).map(part => part.trim()).filter(Boolean).at(-1);
	if (!ending) return [];
	const clause = ending.split(/[，,；;]/).at(-1).trim().replace(/要不要|需不需要/g, "是否");
	if ((offer.test(clause) || /^(?:提交|推送).{0,12}吗$/.test(clause)) &&
		!/不(?:要|用|需要|提交|推送)|暂不|别提交|禁止|已(?:经)?(?:提交|推送)|如何|怎么|解释|检查是否|提交(?:表单|申请|订单|反馈|材料|任务)|通知|消息|\b(?:not|already|explain|how)\b/i.test(clause)) {
		if (/提交|\bcommit\b/i.test(clause)) return [["提交", "请检查并仅提交本次任务的改动，不要推送。"],
			["提交并推送", "请检查并仅提交本次任务的改动，确认分支和远端后推送。如有无关提交，请先停下确认。"]];
		if (/推送|\bpush\b/i.test(clause)) return [["推送", "请核对分支、远端和待推送的提交，只在确认均属于本次任务后推送。"]];
	}
	const proposed = offer.test(ending);
	if (/测试失败|验证未通过|仍然报错|未能复现|tests? failed/i.test(ending)) return [["排查原因", "请先复现问题，定位原因并说明最小修复方案。"]];
	if (/尚未测试|未跑测试|未运行测试|未验证|not tested/i.test(ending) || proposed && /测试|验证|\btests?\b/i.test(ending))
		return [["运行测试", "请运行与本次改动直接相关的测试，说明结果和未覆盖的部分。"], ["补充用例", "请针对这次改动补充关键边界和回归用例，并运行验证。"]];
	if (/选哪|倾向哪|更喜欢哪|偏好哪|哪个方案|which (?:one|option|approach)/i.test(ending))
		return [["帮我推荐", "请根据我的目标推荐一个方案，简要说明理由。"], ["对比优缺点", "请对比这些方案的优缺点、成本和适用场景。"]];
	if (/配色|排版|布局|视觉|设计稿|界面|原型|深色模式|浅色模式|\b(?:layout|mockup|ui)\b/i.test(text) && /预览|效果图|一版|换个风格|调整|细化|优化|设计稿|preview|variant/i.test(ending))
		return [["看预览", "请展示当前设计的实际预览，标出关键变化。"], ["换个风格", "请保留功能和信息层级，再给一版视觉风格不同的方案供对比。"]];
	if (proposed && /实施|实现|执行计划|开始动手|开始修改|按.{0,12}方案|implement|proceed/i.test(ending))
		return [["按方案实施", "请按上述方案实施，完成后验证并说明结果。"], ["先评估风险", "先不要改动，请说明方案的主要风险和回退方式。"]];
	if (/润色|改写|调整语气|精简文案|rewrite|rephrase/i.test(ending))
		return [["更简洁", "请保留关键信息，改写得更简洁。"], ["更自然", "请保持原意，把语气改得更自然、口语化。"]];
	if (proposed && /举例|例子|示例|展开|详细解释|example|explain/i.test(ending))
		return [["举个例子", "请用一个具体例子说明。"], ["展开讲讲", "请展开讲讲关键步骤和背后的原因。"]];
	if (proposed && /总结|提炼|整理成|列个清单|summarize|checklist/i.test(ending))
		return [["总结要点", "请用三句话总结最重要的结论。"], ["列成清单", "请把下一步整理成可执行的清单，按优先级排序。"]];
	if (/是否继续|要不要继续|需要我继续|要我继续|继续吗|shall i continue/i.test(ending)) return [["继续", "请从刚才停下的地方继续。"]];
	return [];
}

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
export function composerTools(text, appendDraft) {
	let dismiss, source;
	const replies = el("div", "row quick-replies");
	function suggest(markdown) {
		if (source === markdown && (text.value || !replies.hidden)) return;
		replies.hidden = false;
		source = markdown;
		const choices = quickReplies(markdown);
		replies.replaceChildren(...choices.map(([label, value]) => {
			const choice = button(`快捷回复：${label}`, () => {
				if (replies.hidden || !choice.isConnected || !text.isConnected || text.disabled || document.hidden) return;
				replies.hidden = true;
				appendDraft(value);
			}, "outline", label);
			return choice;
		}));
	}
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
	return { quick, voice, reset, replies, suggest, disable(value) {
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
