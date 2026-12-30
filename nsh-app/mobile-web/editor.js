import { api, button, dialog, el, panel } from "./ui.js";

const LIMIT = 256 * 1024;
const keywords = new Set("as async await break case catch class const continue def default do else enum export extends false fn for foreach from func function if impl import in interface let match mod mut new null None of package pub return self static struct switch this throw true try type use var while yield".split(" "));

// The normal UI label helper masks absolute paths. Source and diff must be literal text nodes.
function literal(tag, cls, text) {
	const node = el(tag, cls);
	node.textContent = text;
	return node;
}

function highlight(pre, text, path) {
	const parts = document.createDocumentFragment();
	const hash = /\.(py|sh|rb|ya?ml|toml|ps1)$/i.test(path);
	const pattern = hash ? /#[^\n]*|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|\b\w+\b/g
		: /\/\/[^\n]*|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?|`(?:\\.|[^`\\\n])*`?|\b\w+\b/g;
	let start = 0, count = 0;
	for (const match of text.matchAll(pattern)) {
		const word = match[0];
		const kind = keywords.has(word) ? "keyword" : /^[#\/]/.test(word) ? "comment" : /^["'`]/.test(word) ? "string" : /^\d/.test(word) ? "number" : "";
		if (!kind) continue;
		parts.append(text.slice(start, match.index), literal("span", `edit-${kind}`, word));
		start = match.index + word.length;
		// Bound DOM work even on minified input. Always display the complete remaining text.
		if (++count === 5000) break;
	}
	parts.append(text.slice(start), "\n");
	pre.replaceChildren(parts);
}

// Trim the common edges before a bounded LCS. Large rewrites show the entire changed range.
function differences(before, after) {
	const lines = text => text.match(/[^\n]*\n|[^\n]+$/g) || [];
	const a = lines(before), b = lines(after);
	let i = 0, j = 0, endA = a.length, endB = b.length;
	while (i < endA && j < endB && a[i] === b[j]) { i++; j++; }
	while (endA > i && endB > j && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
	const cols = endB - j + 1, cells = (endA - i + 1) * cols;
	const table = cells <= 1_000_000 ? new Uint16Array(cells) : null;
	const index = (x, y) => (endA - x) * cols + endB - y;
	if (table) {
		for (let x = endA - 1; x >= i; x--) {
			for (let y = endB - 1; y >= j; y--) {
				const k = index(x, y);
				table[k] = a[x] === b[y] ? 1 + table[k - cols - 1] : Math.max(table[k - cols], table[k - 1]);
			}
		}
	}
	const view = el("pre", "edit-diff");
	function block(rows, from, to, sign, tone) {
		if (from === to) return;
		const body = rows.slice(from, to).map(line => {
			const text = line.endsWith("\n") ? line.slice(0, -1) : line;
			let end = text.length;
			while (end && (text[end - 1] === " " || text[end - 1] === "\t")) end--;
			const visible = text.slice(0, end) + text.slice(end).replaceAll(" ", "·").replaceAll("\t", "→");
			return `${sign} ${visible}\n${line === text ? "\\ 文件末尾无换行\n" : ""}`;
		}).join("");
		view.append(literal("span", tone, body));
	}
	while (i < endA || j < endB) {
		if (i < endA && j < endB && a[i] === b[j]) { i++; j++; continue; }
		const x = i, y = j;
		if (!table) { i = endA; j = endB; }
		while (i < endA || j < endB) {
			if (i < endA && j < endB && a[i] === b[j]) break;
			const k = index(i, j);
			if (j === endB || (i < endA && table[k - cols] >= table[k - 1])) i++;
			else j++;
		}
		view.append(el("span", "hunk", `@@ -${x + (i > x ? 1 : 0)},${i - x} +${y + (j > y ? 1 : 0)},${j - y} @@`));
		block(a, x, i, "-", "remove");
		block(b, y, j, "+", "insert");
	}
	return view;
}

export async function editor(project, path, done) {
	const projectId = project.id;
	const message = el("p", "edit-message wrap", "正在读取文件…");
	message.role = "status";
	const filename = literal("p", "edit-path scroll", path);
	const body = el("div", "edit-body grow");
	const actions = el("div", "row edit-actions");
	const sheet = panel("编辑文件", filename, body, message, actions);
	sheet.classList.add("browser", "editor");
	const title = sheet.querySelector("h2");
	const field = el("textarea");
	field.setAttribute("aria-label", "文件内容");
	Object.assign(field, { wrap: "off", autocomplete: "off", autocapitalize: "off", spellcheck: false });
	field.setAttribute("autocorrect", "off");
	const layer = el("pre");
	layer.setAttribute("aria-hidden", "true");
	const surface = el("div", "edit-source", layer, field);
	let original = "", saving = false, revoked = false;
	const active = () => sheet.isConnected && dialog.open && !revoked;
	const dirty = () => active() && field.value !== original;
	const events = new AbortController();
	const options = { signal: events.signal, capture: true };
	// The shared dialog can also be replaced by the host on logout or a permission refresh.
	const observer = new MutationObserver(() => {
		if (!sheet.isConnected) { events.abort(); observer.disconnect(); }
	});
	observer.observe(dialog, { childList: true });

	let cancelDiscard;
	function leave() {
		if (!sheet.isConnected || saving) return;
		if (cancelDiscard) return cancelDiscard();
		if (!dirty()) return finish();
		// WKWebView may suppress JavaScript dialogs. Keep the underlying view and its scroll position.
		const previous = [...actions.childNodes];
		const prompt = message.textContent;
		const focus = document.activeElement;
		body.inert = true;
		cancelDiscard = () => {
			cancelDiscard = null;
			body.inert = false;
			message.textContent = prompt;
			actions.replaceChildren(...previous);
			focus?.focus({ preventScroll: true });
		};
		message.textContent = "放弃未保存的草稿并返回文件？";
		const cancel = button("取消", cancelDiscard, "outline");
		actions.replaceChildren(cancel, button("放弃草稿", finish, "outline danger"));
		cancel.focus({ preventScroll: true });
	}
	function finish() {
		events.abort();
		observer.disconnect();
		done();
	}
	sheet.querySelector(".bar button").onclick = leave;
	const back = button("返回文件", leave, "outline");
	function dismiss(event) {
		if (!sheet.isConnected || event.target !== dialog) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		leave();
	}
	dialog.addEventListener("click", dismiss, options);
	dialog.addEventListener("cancel", dismiss, options);
	window.addEventListener("beforeunload", event => {
		if (dirty()) { event.preventDefault(); event.returnValue = true; }
	}, options);

	function deny() {
		cancelDiscard = null;
		revoked = true;
		saving = false;
		body.replaceChildren();
		field.value = original = layer.textContent = "";
		message.classList.add("danger");
		message.textContent = "编辑权限已失效，请返回文件。";
		actions.replaceChildren(back);
	}
	window.addEventListener("unauthorized", deny, options);
	window.addEventListener("permissionchange", deny, options);
	if (project.edit !== true) return deny();
	let data;
	try {
		data = await api("editRead", { projectId, path });
		if (!active()) return;
		if (project.edit !== true) return deny();
		if (typeof data.content !== "string" || data.content.includes("\r") || typeof data.version !== "string" || !data.version.trim()
			|| !["LF", "CRLF", "CR", "mixed"].includes(data.eol) || typeof data.bom !== "boolean") throw new Error("文件版本无效，请重新打开");
	} catch (error) {
		if (!active()) return;
		message.classList.add("danger");
		message.textContent = error.message;
		actions.replaceChildren(back);
		return;
	}
	const { version, eol, bom } = data;
	original = field.value = data.content;
	const format = `UTF-8${bom ? " BOM" : ""} · ${eol === "mixed" ? "混合换行" : eol}`;
	const review = button("查看差异", preview, "primary");
	const state = el("span", "meta grow");
	const sync = () => { layer.scrollTop = field.scrollTop; layer.scrollLeft = field.scrollLeft; };
	field.onscroll = sync;
	function update() {
		if (!active()) return;
		if (project.edit !== true) return deny();
		const text = field.value;
		const tooLarge = text.length > LIMIT || new TextEncoder().encode(text).length + (bom ? 3 : 0) + (eol === "CRLF" ? text.split("\n").length - 1 : 0) > LIMIT;
		const changedLines = eol === "mixed" && text.split("\n").length !== original.split("\n").length;
		message.textContent = tooLarge ? "文件超过 256 KiB，无法保存" : changedLines ? "混合换行文件不能增删行" : "";
		message.classList.toggle("danger", !!message.textContent);
		state.textContent = dirty() ? "未保存" : format;
		review.disabled = !dirty() || !!message.textContent;
		if (tooLarge) layer.textContent = text + "\n";
		else highlight(layer, text, path);
		sync();
	}
	field.oninput = update;
	function edit() {
		title.textContent = "编辑文件";
		surface.hidden = false;
		body.replaceChildren(surface);
		actions.replaceChildren(state, back, review);
		update();
	}
	function preview() {
		if (!active() || review.disabled || !review.isConnected) return;
		if (project.edit !== true) return deny();
		const content = field.value;
		const cancel = button("继续编辑", () => { edit(); field.focus(); }, "outline");
		const submit = button("确认保存", async () => {
			if (!active() || !submit.isConnected || saving) return;
			if (project.edit !== true) return deny();
			saving = true;
			actions.replaceChildren();
			message.textContent = "正在保存，请稍候…";
			try {
				const result = await api("editSave", { projectId, path, version, content });
				if (!active()) return;
				if (project.edit !== true) return deny();
				if (result.ok !== true) throw new Error("电脑未确认保存结果");
			} catch (error) {
				if (!active()) return;
				saving = false;
				title.textContent = "核对保存结果";
				message.classList.add("danger");
				message.textContent = `${error.message}。不会自动重试，请复制草稿后返回核对。`;
				field.readOnly = true;
				surface.hidden = false;
				body.replaceChildren(surface);
				sync();
				actions.replaceChildren(button("选中草稿", () => { field.focus(); field.select(); }), back);
				return;
			}
			saving = false;
			original = content;
			leave();
		}, "primary");
		title.textContent = "确认文件差异";
		surface.hidden = true;
		body.append(differences(original, content));
		message.textContent = `${format} · 确认后将覆盖此文件`;
		actions.replaceChildren(cancel, submit);
		cancel.focus({ preventScroll: true });
	}
	edit();
}
