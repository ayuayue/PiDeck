import { button, clip, display, el, icon, uid } from "./ui.js";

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
function markdown(source, previous) {
	const body = el("div", "markdown");
	const snippets = previous?.querySelectorAll(".snippet");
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

function disclosure(block, previous) {
	const think = block.type === "thinking";
	const title = think ? "思考过程" : block.name || "工具";
	const status = think ? "" : block.isError ? "失败" : !block.done ? "执行中" : block.durationMs != null ? `${block.durationMs} ms` : "完成";
	const summary = el("summary", "row", icon(think ? "think" : "tool"), el("strong", "", title),
		clip(!think && block.summary !== title ? block.summary : ""), el("span", block.isError ? "danger" : "", status), icon("down"));
	const content = el("div", "detail");
	if (think) content.append(markdown(block.text, previous));
	else {
		if (block.args != null) content.append(el("pre", "", JSON.stringify(block.args, null, 2)));
		if (block.result) content.append(el("pre", "", block.result));
		if (!content.childElementCount) content.append(el("p", "", block.summary || title));
	}
	return el("details", think ? "thought" : "tool", summary, content);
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

function updateFold(item) {
	const expanded = item.expanded;
	const label = expanded ? "收起" : "展开全文";
	item.fold.title = item.fold.textContent = label;
	item.fold.setAttribute("aria-label", label);
	item.fold.setAttribute("aria-expanded", String(expanded));
	if (expanded) item.preview.remove();
	else {
		item.preview.textContent = item.copyText.slice(0, 600);
		item.prose[0].before(item.preview);
	}
	for (const part of item.prose) part.hidden = !expanded;
}

// Actions read the latest full text, never DOM labels, image captions or the clamped preview.
function actions(item, text, reuse) {
	item.copyText = text;
	if (!text.trim()) {
		item.actions?.remove();
		item.preview?.remove();
		return;
	}
	if (!item.actions) {
		item.actions = el("div", "row tight message-actions", copyButton("复制消息", () => item.copyText));
		if (typeof reuse === "function") item.actions.append(button("重新编辑", () => reuse(item.copyText)));
	}
	if (!item.actions.parentNode) item.node.append(item.actions);
	if (text.length > 600 || text.split("\n", 13).length > 12) {
		if (!item.fold) {
			item.expanded = !!item.streaming;
			item.fold = button("展开全文", () => { item.expanded = !item.expanded; updateFold(item); });
			item.actions.prepend(item.fold);
			item.preview = el("div", "message-preview");
		}
		item.fold.hidden = false;
		updateFold(item);
	} else if (item.fold) {
		item.fold.hidden = true;
		item.preview.remove();
		for (const part of item.prose) part.hidden = false;
	}
}

function render(item, reuse) {
	const { node } = item;
	if (item.kind === "user") {
		const text = userText(item);
		const body = el("div", "", text);
		const bubble = el("div", "bubble", body);
		node.append(bubble);
		for (const image of item.images || []) {
			if (!/^image\/(png|jpeg|webp)$/.test(image.mimeType)) continue;
			bubble.append(Object.assign(el("img"), { alt: "附图", src: `data:${image.mimeType};base64,${image.data}` }));
		}
		if (item.imageCount && !item.images?.length) bubble.append(el("p", "meta", `${item.imageCount} 张图片`));
		item.prose = [body];
		actions(item, text, reuse);
	} else if (item.kind === "notice") node.append(el("p", item.tone === "danger" ? "danger" : "meta", item.text));
	else {
		const blocks = item.blocks || [];
		// A final snapshot can insert thinking or tool blocks ahead of an already interactive reply.
		item.preview?.remove();
		const previous = item.parts || new Map();
		const counts = new Map();
		item.parts = new Map();
		item.prose = [];
		blocks.forEach((block, index) => {
			const { type } = block;
			const ordinal = counts.get(type) || 0;
			counts.set(type, ordinal + 1);
			const key = type === "tool" && block.id ? `tool-id:${block.id}` : `${type}:${ordinal}`;
			const old = previous.get(key);
			previous.delete(key);
			let next = old;
			if (old?.block !== block) {
				next = type === "text" ? markdown(block.text, old) : disclosure(block, old);
				if (old?.open) next.open = true;
				next.block = block;
				old?.replaceWith(next);
			}
			if (node.children[index] !== next) node.insertBefore(next, node.children[index] || null);
			item.parts.set(key, next);
			if (type === "text") item.prose.push(next);
		});
		for (const old of previous.values()) old.remove();
		item.error?.remove();
		if (item.errorMessage) {
			item.error = el("p", "danger", item.errorMessage);
			node.insertBefore(item.error, node.children[blocks.length] || null);
		}
		actions(item, item.prose.map(p => display(p.block.text)).filter(text => text.trim()).join("\n\n"));
	}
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
const normalize = text => (text || "").replace(/\[图片\]/g, "").trim();
export function timeline(reuse) {
	const feed = el("div", "messages");
	let rows = [];
	const dirty = new Set();
	function row(item) {
		const node = el("article", ["user", "assistant"].includes(item.kind) ? item.kind : "notice");
		const message = { ...item, node };
		if (item.kind === "assistant" && !item.blocks?.length && item.text) message.blocks = [{ type: "text", text: item.text }];
		render(message, reuse);
		return message;
	}
	function append(item) {
		const next = row(item);
		rows.push(next);
		feed.append(next.node);
		return next;
	}
	function reset(items, live = []) {
		if (live.length) {
			const first = live[0];
			const cut = items.findLastIndex(item => item.id && item.id === first.id || item.kind === "user" && first.kind === "user");
			if (cut >= 0 && (items[cut].id === first.id || normalize(items[cut].text) === normalize(first.text) && (items[cut].imageCount || 0) === (first.imageCount || 0))) items = items.slice(0, cut);
		}
		rows = [...items, ...live].map(row);
		feed.replaceChildren(...rows.map(item => item.node));
	}
	function prepend(items) {
		const more = items.map(row);
		feed.prepend(...more.map(item => item.node));
		rows = more.concat(rows);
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
		for (const m of dirty) render(m);
		dirty.clear();
	}
	return { feed, reset, prepend, append, apply };
}
