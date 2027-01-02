import { action, button, clip, display, el, icon, input, uid } from "./ui.js";

// Small, non-HTML Markdown dialect. Even links/images stay inert: no automatic network access.
function inline(node, text) {
	const tags = { "`": "code", "**": "strong", "~~": "del", "*": "em" };
	let start = 0;
	for (const match of text.matchAll(/(`|\*\*|~~|\*)([^`*~\n]+?)\1/g)) {
		node.append(display(text.slice(start, match.index)), el(tags[match[1]], "", match[2]));
		start = match.index + match[0].length;
	}
	node.append(display(text.slice(start)));
	return node;
}
function copyButton(label, read) {
	let timer;
	const copy = button(label, async () => {
		clearTimeout(timer);
		copy.disabled = true;
		try {
			await navigator.clipboard.writeText(read());
			copy.textContent = "已复制";
			copy.className = "copied";
		} catch {
			copy.textContent = "请手动复制";
			copy.className = "copy-failed";
		}
		copy.disabled = false;
		timer = setTimeout(() => { copy.textContent = "复制"; copy.className = ""; }, 1800);
	}, "", "复制");
	copy.setAttribute("aria-live", "polite");
	return copy;
}

// Keep each fence's controls across deltas, including while the code itself is still growing.
function codeBlock(language, text, previous) {
	const title = language || "code";
	if (previous && previous.querySelector(".clip").title === title) {
		const code = previous.querySelector("code");
		if (code.textContent !== text) code.textContent = text;
		return previous;
	}
	const code = el("code", "", text);
	const pre = el("pre", "", code);
	const wrap = button("自动折行", () => wrap.setAttribute("aria-pressed", String(pre.classList.toggle("wrap"))), "", "折行");
	wrap.setAttribute("aria-pressed", "false");
	const copy = copyButton("复制代码", () => code.textContent);
	return el("div", "snippet", el("div", "row tight", clip(title), wrap, copy), pre);
}
function markdown(source, snippets) {
	const body = el("div", "markdown");
	let snippet = 0;
	const lines = display(source).split(/\r?\n/);
	let group;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const fence = /^\s*(```|~~~)(.*)/.exec(line);
		if (fence) {
			const start = ++i;
			while (i < lines.length && !lines[i].trimStart().startsWith(fence[1])) i++;
			body.append(codeBlock(fence[2].trim(), lines.slice(start, i).join("\n"), snippets?.[snippet++]));
			group = null;
			continue;
		}
		if (!line.trim()) { group = null; continue; }
		if (line.includes("|") && /^\s*\|?\s*:?-{3,}:?\s*\|/.test(lines[i + 1] || "")) {
			const table = el("table");
			const row = (src, tag) => table.append(el("tr", "", ...src.trim().replace(/^\||\|$/g, "").split("|").map(cell => inline(el(tag), cell.trim()))));
			row(line, "th");
			i++;
			while (lines[i + 1]?.includes("|")) row(lines[++i], "td");
			body.append(el("div", "table", table));
			group = null;
			continue;
		}
		const prefix = /^\s*(#{1,6}|[-*+]|\d+\.|>)\s+/.exec(line);
		const mark = prefix?.[1] || "";
		const tag = !mark ? "p" : mark === ">" ? "blockquote" : mark.startsWith("#") ? "h3" : mark.endsWith(".") ? "ol" : "ul";
		if (group?.localName !== tag || tag === "h3") {
			group = el(tag);
			body.append(group);
		}
		const list = tag === "ul" || tag === "ol";
		const parent = list ? el("li") : group;
		if (list) group.append(parent);
		else if (group.childNodes.length) group.append(el("br"));
		inline(parent, line.slice(prefix?.[0].length || 0));
	}
	return body;
}

// A closed thought can receive hundreds of deltas before its first expansion.
function renderThought(details, block) {
	const content = details.lastChild;
	if (details.open) {
		content.replaceChildren(markdown(block.text, details.snippets || content.querySelectorAll(".snippet")));
		details.snippets = undefined;
	} else if (content.firstChild) {
		details.snippets = detachSnippets(content);
		content.replaceChildren();
	}
}

function disclosure(block, previous) {
	const think = block.type === "thinking";
	if (think && previous) {
		renderThought(previous, block);
		return previous;
	}
	const title = think ? "思考过程" : block.name || "工具";
	const status = think ? "" : block.isError ? "失败" : !block.done ? "执行中" : block.durationMs != null ? `${block.durationMs} ms` : "完成";
	const description = !think && block.summary !== title ? block.summary : "";
	const summary = el("summary", "row", icon(think ? "think" : "tool"), el("strong", "", title),
		clip(description || ""), el("span", block.isError ? "danger" : !think && !block.done ? "running" : "", status), icon("down"));
	const content = el("div", "detail");
	const details = el("details", think ? "thought" : "tool", summary, content);
	if (think) {
		details.ontoggle = () => renderThought(details, details.block);
	} else {
		if (block.args != null) content.append(el("div", "detail-label", "参数"), el("pre", "", JSON.stringify(block.args, null, 2)));
		if (block.result) content.append(el("div", "detail-label", "结果"), el("pre", "", block.result));
		if (!content.childElementCount) content.append(el("p", "", block.summary || title));
		if (previous?.open) details.open = true;
	}
	return details;
}

// Live echoes encode attachments as separate lines. Keep literal mentions in the user's prose.
function userText(item) {
	const text = display(item.text);
	let remaining = item.imageCount || item.images?.length;
	if (!remaining || !text.includes("[图片]")) return text;
	return text.split(/\r?\n/).filter(line => {
		if (!remaining || line.trim() !== "[图片]") return true;
		remaining--;
		return false;
	}).join("\n");
}

// Decide before parsing Markdown. A delta beyond the preview need not touch the DOM.
function updateFold(item) {
	const { fold, expanded, copyText } = item;
	const label = expanded ? "收起" : "展开全文";
	if (fold.title !== label || !fold.hasAttribute("aria-expanded")) {
		fold.title = fold.textContent = label;
		fold.setAttribute("aria-label", label);
		fold.setAttribute("aria-expanded", String(expanded));
	}
	if (expanded) return;
	const preview = item.preview ||= el("div", "message-preview");
	const prefix = copyText.slice(0, 600);
	if (preview.textContent !== prefix) preview.textContent = prefix;
	return preview;
}

// Actions read the latest full text, never DOM labels, image captions or the clamped preview.
function actions(item, text, reuse) {
	item.copyText = text;
	if (!text.trim()) {
		item.actions?.remove();
		return;
	}
	if (!item.actions) {
		item.actions = el("div", "row tight message-actions", copyButton("复制消息", () => item.copyText));
		if (typeof reuse === "function") item.actions.append(button("重新编辑", () => reuse(item.copyText)));
	}
	if (item.kind === "user" && !item.actions.parentNode) item.node.append(item.actions);
	if (text.length > 600 || text.split("\n", 13).length > 12) {
		if (!item.fold) {
			item.expanded = !!item.streaming;
			item.fold = button("展开全文", () => {
				item.openedByFind = false;
				toggleFold(item);
			});
			item.actions.prepend(item.fold);
		}
		if (item.fold.hidden) item.fold.hidden = false;
		return updateFold(item);
	}
	if (item.fold && !item.fold.hidden) item.fold.hidden = true;
}

function toggleFold(item) {
	item.expanded = !item.expanded;
	if (item.kind === "user") item.bubble.firstChild.replaceWith(updateFold(item) || el("div", "", item.copyText));
	else {
		renderAssistant(item);
		item.layout();
	}
}

// Keep only the fence controls while folded, not the old Markdown tree or code payload.
function detachSnippets(part) {
	const snippets = part.querySelectorAll(".snippet");
	if (!snippets.length) return;
	for (const snippet of snippets) {
		snippet.remove();
		snippet.querySelector("code").textContent = "";
	}
	return snippets;
}

// Reconcile in place: replacing the whole row on every delta loses focus and selection.
function place(parent, children) {
	children.forEach((child, i) => {
		if (parent.children[i] !== child) parent.insertBefore(child, parent.children[i] || null);
	});
	while (parent.childElementCount > children.length) parent.lastChild.remove();
}

function processGroup(steps, used) {
	if (steps.length === 1) return steps[0];
	let group, thoughts = 0, failed = 0, running = false;
	for (const step of steps) {
		const parent = step.parentElement;
		if (!group && parent?.classList.contains("process") && !used.has(parent)) group = parent;
		if (step.block.type === "thinking") thoughts++;
		else if (step.block.isError) failed++;
		else if (!step.block.done) running = true;
	}
	if (!group) {
		const summary = el("summary", "row", icon("tasks"), el("span", "clip"), el("span", "danger"), el("span", "running"), icon("down"));
		group = el("details", "process", summary);
		// A new step can arrive while the reader has the first one open.
		group.open = steps.some(step => step.open && !step.parentElement?.classList.contains("process"));
	}
	used.add(group);
	const tools = steps.length - thoughts;
	const title = [thoughts && `${thoughts} 次思考`, tools && `${tools} 次工具调用`].filter(Boolean).join(" · ");
	const summary = group.firstChild;
	const labels = [title, failed ? `${failed} 次失败` : "", running ? "执行中" : ""];
	labels.forEach((label, i) => {
		const span = summary.children[i + 1];
		if (span.textContent !== label) span.textContent = label;
	});
	place(group, [summary, ...steps]);
	return group;
}

// A single run of steps can span several assistant messages, even across a history page.
// Only change visual placement; each message still owns its blocks, search and copy actions.
function layoutRows(rows, start, end = start + 1) {
	while (rows[start - 1]?.kind === "assistant") start--;
	while (rows[end]?.kind === "assistant") end++;
	const used = new Set();
	const targets = new Map();
	let steps;
	for (let i = start; i < end; i++) {
		const item = rows[i];
		if (item.kind !== "assistant") { steps = null; continue; }
		const children = [];
		targets.set(item.node, children);
		for (const part of item.content) {
			if (part?.block && part.block.type !== "text") {
				if (!steps) children.push(steps = []);
				steps.push(part);
			} else {
				steps = null;
				if (part) children.push(part);
			}
		}
		if (item.copyText) children.push(item.actions);
	}
	for (const [node, children] of targets) {
		place(node, children.map(child => Array.isArray(child) ? processGroup(child, used) : child));
	}
}

function renderAssistant(item) {
	const { blocks = [] } = item;
	const text = blocks.filter(b => b.type === "text").map(b => display(b.text)).filter(value => value.trim()).join("\n\n");
	const preview = actions(item, text);
	// Snapshots may insert tools or thinking ahead of already interactive prose.
	const previous = item.parts || new Map();
	const counts = new Map();
	item.parts = new Map();
	item.content = [];
	for (const block of blocks) {
		const { type } = block;
		if (type === "text" && !block.text?.trim()) continue;
		const ordinal = counts.get(type) || 0;
		counts.set(type, ordinal + 1);
		if (preview && type === "text") {
			// Hidden prose is still a boundary between processes.
			item.content.push(ordinal ? null : preview);
			continue;
		}
		const key = type === "tool" && block.id ? `tool-id:${block.id}` : `${type}:${ordinal}`;
		const old = previous.get(key);
		previous.delete(key);
		let next = old;
		if (old?.block !== block) {
			if (type === "text") {
				next = old && old.block.text === block.text ? old : markdown(block.text, old?.querySelectorAll(".snippet") || item.snippets?.get(key));
			} else {
				next = disclosure(block, old);
			}
			next.block = block;
			if (old !== next) old?.replaceWith(next);
		}
		item.content.push(next);
		item.parts.set(key, next);
	}
	for (const [key, old] of previous) {
		if (preview && old.block.type === "text") {
			const snippets = detachSnippets(old);
			if (snippets) (item.snippets ||= new Map()).set(key, snippets);
		}
		old.remove();
	}
	if (!preview) {
		item.preview?.remove();
		item.snippets = undefined;
	}
	if (item.errorMessage !== item.error?.message) {
		item.error?.remove();
		item.error = undefined;
		if (item.errorMessage) {
			item.error = el("p", "danger", item.errorMessage);
			item.error.message = item.errorMessage;
		}
	}
	if (item.error) item.content.push(item.error);
}

// Final assistant blocks replace deltas, but tool execution may finish before OR after them.
function mergeBlocks(previous, incoming) {
	if (!incoming?.length) return previous;
	const tools = new Map(previous.filter(b => b.type === "tool").map(b => [b.id, b]));
	const merged = incoming.map(block => {
		const prior = block.type === "tool" && tools.get(block.id);
		if (!prior) return block;
		tools.delete(block.id);
		return { ...prior, ...block, result: block.result || prior.result, done: block.done || prior.done, isError: block.isError || prior.isError };
	});
	previous.forEach((block, index) => { if (block.type === "tool" && tools.delete(block.id)) merged.splice(index, 0, block); });
	return merged;
}
// Inspect only the selected message's rendered prose. Markdown syntax may span nodes, so the row is always marked too.
function revealMatch(item, query, jump = true) {
	if (jump && item.fold && !item.fold.hidden && !item.expanded) {
		item.openedByFind = true;
		toggleFold(item);
	}
	item.node.classList.add("find-current");
	const walker = document.createTreeWalker(item.node, NodeFilter.SHOW_TEXT);
	for (let node; (node = walker.nextNode());) {
		if (node.parentElement.closest("details, .danger, button, .snippet .row")) continue;
		const index = node.data.toLowerCase().indexOf(query);
		if (index < 0 || index + query.length > node.length) continue;
		const range = new Range();
		range.setStart(node, index);
		range.setEnd(node, index + query.length);
		if (CSS.highlights) CSS.highlights.set("message-hit", new Highlight(range));
		if (!jump) return;
		const thread = item.node.closest(".thread");
		const target = range.getBoundingClientRect();
		const viewport = thread.getBoundingClientRect();
		thread.scrollTop += target.top - viewport.top - Math.max(0, (viewport.height - target.height) / 2);
		return;
	}
	if (jump) item.node.scrollIntoView({ block: "start" });
}

// Keep matches as row references, never extra previews, DOM copies, or a persistent index of conversation text.
function messageFinder(getRows) {
	const field = input("查找已加载消息", "search");
	Object.assign(field, { maxLength: 128, spellcheck: false, enterKeyHint: "search", autocapitalize: "off" });
	const count = el("span", "meta");
	count.role = "status";
	const previous = action("down", "上一条匹配", () => move(-1));
	previous.classList.add("find-previous");
	const next = action("down", "下一条匹配", () => move(1));
	const toggle = action("search", "查找消息", () => {
		if (!bar.hidden) return close();
		bar.hidden = false;
		toggle.setAttribute("aria-expanded", "true");
		field.focus();
	});
	const bar = el("div", "row message-find", field, count, previous, next, action("close", "关闭查找", () => close()));
	bar.role = "search";
	let query = "", matches = [], selected;
	function clear(collapse) {
		if (!selected) return;
		selected.node.classList.remove("find-current");
		CSS.highlights?.delete("message-hit");
		if (collapse && selected.openedByFind && selected.expanded) toggleFold(selected);
		selected.openedByFind = false;
		selected = undefined;
	}
	function status() {
		previous.disabled = next.disabled = matches.length < 2;
		count.textContent = !query ? "" : matches.length ? `${matches.indexOf(selected) + 1}/${matches.length}` : "无匹配";
	}
	function select(item) {
		if (item !== selected) clear(true);
		selected = item;
		if (selected) revealMatch(selected, query);
		status();
	}
	function move(step) {
		if (matches.length) select(matches[(matches.indexOf(selected) + step + matches.length) % matches.length]);
	}
	const matchesQuery = item => item.copyText?.toLowerCase().includes(query);
	// Streaming updates should only search changed bodies, without moving the reader.
	function refresh(changed) {
		if (!query) return;
		let modified = false;
		const hits = new Set(matches);
		for (const item of changed) {
			if (hits.has(item) === !!matchesQuery(item)) continue;
			modified = true;
			if (!hits.delete(item)) hits.add(item);
		}
		if (modified) {
			matches = getRows().filter(item => hits.has(item));
			if (!hits.has(selected)) {
				select(matches.at(-1));
				return !!selected;
			}
			status();
		}
		if (selected && changed.has(selected)) revealMatch(selected, query, false);
	}
	function close(focus = true) {
		clear(false);
		matches = [];
		query = field.value = "";
		bar.hidden = true;
		toggle.setAttribute("aria-expanded", "false");
		status();
		if (focus) toggle.focus();
	}
	field.oninput = event => {
		if (event.isComposing) return;
		const value = field.value.trim().toLowerCase();
		if (query === value) return;
		query = value;
		matches = query ? getRows().filter(matchesQuery) : [];
		select(matches.at(-1));
	};
	field.oncompositionend = field.oninput;
	bar.onkeydown = event => {
		if (event.isComposing) return;
		if (event.key === "Escape") { event.preventDefault(); close(); }
		if (event.key === "Enter" && event.target === field) { event.preventDefault(); move(event.shiftKey ? -1 : 1); }
	};
	close(false);
	return { toggle, bar, close, refresh, get active() { return !!query; } };
}

const normalize = text => (text || "").replace(/\[图片\]/g, "").trim();
export function timeline(reuse) {
	const feed = el("div", "messages");
	let rows = [];
	const finder = messageFinder(() => rows);
	const dirty = new Set();
	let observer;
	function attachment(image) {
		const img = Object.assign(el("img"), { alt: "附图", decoding: "async", loading: "lazy" });
		const restore = () => { img.src = `data:${image.mimeType};base64,${image.data}`; };
		restore();
		if (typeof IntersectionObserver !== "function" || !("aspectRatio" in img.style)) return img;
		observer ||= new IntersectionObserver(entries => {
			for (const { target, isIntersecting } of entries) {
				const img = target.firstChild;
				img.hidden = !isIntersecting;
				if (!isIntersecting) img.removeAttribute("src");
				else if (!img.hasAttribute("src")) target.restore();
			}
		}, { root: feed.closest(".thread"), rootMargin: "480px 0px" });
		// An img without src can become square. Keep the original capped box across resizes.
		const box = el("span", "", img);
		box.restore = restore;
		img.onload = () => {
			img.onload = null;
			if (!feed.contains(box)) return;
			box.style.setProperty("--image-width", `${img.naturalWidth}px`);
			box.style.setProperty("--image-ratio", String(img.naturalWidth / img.naturalHeight));
			observer.observe(box);
		};
		return box;
	}
	function row(item) {
		const node = el("article", ["user", "assistant"].includes(item.kind) ? item.kind : "notice");
		const message = { ...item, node };
		if (item.kind === "assistant" && !item.blocks?.length && item.text) message.blocks = [{ type: "text", text: item.text }];
		if (item.kind === "user") {
			const text = userText(item);
			const bubble = message.bubble = el("div", "bubble");
			node.append(bubble);
			bubble.append(actions(message, text, reuse) || el("div", "", text));
			for (const image of item.images || []) {
				if (/^image\/(png|jpeg|webp)$/.test(image.mimeType)) bubble.append(attachment(image));
			}
			if (item.imageCount && !item.images?.length) bubble.append(el("p", "meta", `${item.imageCount} 张图片`));
		} else if (item.kind === "notice") node.append(el("p", item.tone === "danger" ? "danger" : "meta", item.text));
		else {
			message.layout = () => layoutRows(rows, rows.lastIndexOf(message));
			renderAssistant(message);
		}
		return message;
	}
	function append(item) {
		const next = row(item);
		rows.push(next);
		feed.append(next.node);
		if (next.content?.length) next.layout();
		return next;
	}
	function reset(items, live = []) {
		if (live.length) {
			const first = live[0];
			const cut = items.findLastIndex(item => item.id && item.id === first.id || item.kind === "user" && first.kind === "user");
			if (cut >= 0 && (items[cut].id === first.id || normalize(items[cut].text) === normalize(first.text) && (items[cut].imageCount || 0) === (first.imageCount || 0))) items = items.slice(0, cut);
		}
		observer?.disconnect();
		finder.close(false);
		rows = [...items, ...live].map(row);
		layoutRows(rows, 0, rows.length);
		feed.replaceChildren(...rows.map(item => item.node));
	}
	function prepend(items) {
		const more = items.map(row);
		feed.prepend(...more.map(item => item.node));
		rows = more.concat(rows);
		layoutRows(rows, 0, more.length);
		return finder.refresh(new Set(more));
	}
	function current(match) {
		for (let i = rows.length - 1; i >= 0 && rows[i].kind !== "user"; i--) {
			if (rows[i].kind === "assistant" && match(rows[i])) return rows[i];
		}
	}
	function assistant(id) {
		const found = (id && current(m => m.id === id)) || current(m => m.streaming);
		const item = found || append({ kind: "assistant", id: id || uid(), streaming: true, blocks: [] });
		item.blocks ||= [];
		dirty.add(item);
		return item;
	}
	function tool(ev) {
		const id = ev.toolCallId || ev.id;
		if (!id) return;
		const match = b => b.type === "tool" && b.id === id;
		const message = current(m => m.blocks?.some(match)) || current(() => true) || assistant();
		const blocks = message.blocks ||= [];
		const prior = blocks.find(match);
		const next = { type: "tool", id, ...prior, name: ev.toolName || ev.name || prior?.name,
			args: ev.args ?? prior?.args, summary: ev.summary || prior?.summary, result: ev.preview || prior?.result };
		if (ev.kind === "tool_end") Object.assign(next, { done: true, durationMs: ev.durationMs, isError: ev.isError });
		if (prior) blocks[blocks.indexOf(prior)] = next;
		else blocks.push(next);
		dirty.add(message);
	}
	function finish() {
		current(item => {
			item.streaming = false;
			item.blocks = item.blocks?.map(block => {
				if (block.type !== "tool" || block.done) return block;
				dirty.add(item);
				return { ...block, done: true };
			});
			return false;
		});
	}
	function apply(events, settled = false) {
		const added = rows.length;
		for (const ev of events) {
			switch (ev.kind) {
				case "user_message": {
					const local = rows.findLast(m => m.kind === "user");
					if (local?.pending && normalize(local.text) === normalize(ev.text) && (local.imageCount || 0) === (ev.imageCount || 0)) {
						local.pending = false;
						local.id = ev.id || local.id;
					} else if (!ev.id || ev.id !== local?.id) append({ ...ev, kind: "user" });
					break;
				}
				case "assistant_start": assistant(ev.id); break;
				case "thinking_delta": case "text_delta": {
					const { blocks } = assistant();
					const type = ev.kind === "text_delta" ? "text" : "thinking";
					const last = blocks.at(-1);
					if (last?.type === type) blocks[blocks.length - 1] = { type, text: last.text + ev.delta };
					else blocks.push({ type, text: ev.delta });
					break;
				}
				case "assistant_end": {
					const m = assistant(ev.id);
					m.streaming = false;
					m.errorMessage = ev.errorMessage;
					m.stopReason = ev.stopReason;
					m.blocks = mergeBlocks(m.blocks, ev.blocks);
					break;
				}
				case "toolcall_start": case "toolcall": case "tool_start": case "tool_update": case "tool_end": tool(ev); break;
				case "notice": append(ev); break;
				case "stream_error": append({ kind: "notice", tone: "danger", text: ev.error || "输出失败" }); break;
				case "retry_end": if (ev.success === false) append({ kind: "notice", tone: "danger", text: ev.finalError || "重试失败" }); break;
				case "settled":
					finish();
					if (ev.aborted) append({ kind: "notice", text: "已停止生成" });
					break;
			}
		}
		if (settled) finish();
		let start = rows.length;
		for (const m of dirty) {
			renderAssistant(m);
			start = Math.min(start, rows.lastIndexOf(m));
		}
		if (dirty.size) layoutRows(rows, start, rows.length);
		if (finder.active && (dirty.size || rows.length !== added)) {
			for (let index = added; index < rows.length; index++) dirty.add(rows[index]);
			finder.refresh(dirty);
		}
		dirty.clear();
	}
	function lastReply() {
		const item = rows.at(-1);
		if (item?.kind !== "assistant" || item.streaming || item.errorMessage || item.stopReason && !["stop", "end_turn"].includes(item.stopReason)) return;
		const last = item.blocks?.at(-1);
		if (last?.type === "text") return last.text;
	}
	return { feed, reset, prepend, append, apply, finder, lastReply };
}
