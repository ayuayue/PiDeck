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
function codeBlock(language, text) {
	const code = el("code", "", text);
	const copy = button("复制代码", async () => {
		try { await navigator.clipboard.writeText(code.textContent); copy.textContent = "已复制"; }
		catch { copy.textContent = "请手动复制"; }
	}, "", "复制");
	return el("div", "snippet", el("div", "row", clip(language || "code"), copy), el("pre", "", code));
}
function markdown(source) {
	const body = el("div", "markdown");
	const lines = display(source).split(/\r?\n/);
	let group;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const fence = /^\s*(```|~~~)(.*)/.exec(line);
		if (fence) {
			const start = ++i;
			while (i < lines.length && !lines[i].trimStart().startsWith(fence[1])) i++;
			body.append(codeBlock(fence[2].trim(), lines.slice(start, i).join("\n")));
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

function disclosure(block) {
	const think = block.type === "thinking";
	const title = think ? "思考过程" : block.name || "工具";
	const status = think ? "" : block.isError ? "失败" : !block.done ? "执行中" : block.durationMs != null ? `${block.durationMs} ms` : "完成";
	const summary = el("summary", "row", icon(think ? "think" : "tool"), el("strong", "", title),
		clip(!think && block.summary !== title ? block.summary : ""), el("span", block.isError ? "danger" : "", status), icon("down"));
	const content = el("div", "detail");
	if (think) content.append(markdown(block.text));
	else {
		if (block.args != null) content.append(el("pre", "", JSON.stringify(block.args, null, 2)));
		if (block.result) content.append(el("pre", "", block.result));
		if (!content.childElementCount) content.append(el("p", "", block.summary || title));
	}
	return el("details", think ? "thought" : "tool", summary, content);
}

function render(item, node) {
	if (item.kind === "user") {
		node.replaceChildren(el("div", "bubble", item.text));
		for (const image of item.images || []) {
			if (!/^image\/(png|jpeg|webp)$/.test(image.mimeType)) continue;
			node.firstChild.append(Object.assign(el("img"), { alt: "附图", src: `data:${image.mimeType};base64,${image.data}` }));
		}
		if (item.imageCount && !item.images?.length && !item.text?.includes("[图片]")) node.firstChild.append(el("p", "meta", `${item.imageCount} 张图片`));
	} else if (item.kind === "notice") node.replaceChildren(el("p", item.tone === "danger" ? "danger" : "meta", item.text));
	else {
		const blocks = item.blocks?.length ? item.blocks : item.text ? [{ type: "text", text: item.text }] : [];
		const previous = [...node.children];
		blocks.forEach((block, index) => {
			const old = previous[index];
			if (old?.block === block) return;
			const next = block.type === "text" ? markdown(block.text) : disclosure(block);
			if (old?.open && next.localName === "details") next.open = true;
			next.block = block;
			if (old) old.replaceWith(next);
			else node.append(next);
		});
		for (const old of previous.slice(blocks.length)) old.remove();
		if (item.errorMessage) node.append(el("p", "danger", item.errorMessage));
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
export function timeline() {
	const feed = el("div", "messages");
	let rows = [];
	const dirty = new Set();
	function row(item) {
		const node = el("article", ["user", "assistant"].includes(item.kind) ? item.kind : "notice");
		render(item, node);
		return { ...item, node };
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
		for (const m of dirty) render(m, m.node);
		dirty.clear();
	}
	return { feed, reset, prepend, append, apply };
}
