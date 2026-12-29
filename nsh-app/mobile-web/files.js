import { action, api, button, clip, el, failure, icon, input, panel } from "./ui.js";

import { editor } from "./editor.js";
import { gitSync } from "./git-sync.js";

// Project objects belong to one paired workbench. IDs can recur on another host.
const recentFiles = new WeakMap();
const LIMIT = 8 * 1024 * 1024;
const TOO_LARGE = "文件超过 8 MiB，无法传输";
const BROWSER_HINT = "当前应用可能限制下载，请在系统浏览器中打开此页面后下载。";

// Keep host paths intact. Reject paths that could be ambiguous on a confirmation screen.
function relative(path) {
	return typeof path === "string" && path.trim() === path && !/[\\:\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(path)
		&& path.split("/").every(part => part && !/^(?:\.{1,2}|\.git)$/i.test(part));
}

function encode(file) {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(reader.result.split(",")[1]);
		reader.onerror = reader.onabort = () => reject(new Error("无法读取文件，请重新选择"));
		reader.readAsDataURL(file);
	});
}

async function download(projectId, path) {
	const file = await api("download", { projectId, path });
	const { data } = file;
	if (typeof data !== "string" || data.length % 4) throw new Error("文件数据无效");
	const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
	if (data.length / 4 * 3 - padding > LIMIT) throw new Error(TOO_LARGE);
	return file;
}

// Never open host content as a document. Some WebViews silently ignore download clicks.
function save(file) {
	const link = el("a");
	if (!("download" in link) || !URL.createObjectURL) throw new Error(BROWSER_HINT);
	const raw = atob(file.data);
	const bytes = new Uint8Array(raw.length);
	for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
	link.download = file.name;
	link.href = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
	try {
		document.body.append(link);
		link.click();
	} finally {
		link.remove();
		setTimeout(() => URL.revokeObjectURL(link.href), 30000);
	}
}

function diff(text) {
	const pre = el("pre", "source diff");
	for (const line of text.split("\n")) {
		const tone = line.startsWith("+") ? "insert" : line.startsWith("-") ? "remove" : line.startsWith("@@") ? "hunk" : "";
		pre.append(el("span", tone, line || " "));
	}
	return pre;
}

// Offsets refer to the displayed text, including any local path replacements made by el().
function offsets(text, term) {
	const result = [];
	if (term) for (let i = text.indexOf(term); i >= 0; i = text.indexOf(term, i + term.length)) result.push(i);
	return result;
}

function lowerBound(values, target) {
	let lo = 0, hi = values.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (values[mid] < target) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

function textPreview(body, content, query, target) {
	const source = el("pre", "source", content);
	const text = source.textContent;
	const breaks = offsets(text, "\n");
	const total = breaks.length + 1;
	const digits = el("span");
	const gutter = el("pre", "file-lines muted", digits);
	gutter.setAttribute("aria-hidden", "true");
	gutter.style.width = `calc(${String(total).length}ch + 16px)`;
	const toggle = button("行号", () => {
		gutter.hidden = !gutter.hidden;
		toggle.setAttribute("aria-pressed", String(!gutter.hidden));
		paintLines();
	}, "outline");
	toggle.setAttribute("aria-pressed", "true");
	const search = input("文件内搜索", "search");
	search.value = query || "";
	search.spellcheck = false;
	search.autocapitalize = "off";
	const previous = action("down", "上一处", () => select(previousIndex));
	const next = action("down", "下一处", () => select(nextIndex));
	const status = el("span", "meta grow");
	status.setAttribute("role", "status");
	const line = input("跳至行");
	line.inputMode = "numeric";
	const go = button("跳转", null, "outline");
	go.type = "submit";
	const jump = el("form", "row tight file-jump", status, line, go);
	body.append(el("div", "file-navigation", el("div", "row tight", toggle, search, previous, next), jump), el("div", "file-code", gutter, source));

	// Keep one pre for selection/copy. Only the visible strip of numbers is laid out.
	const style = getComputedStyle(source);
	const height = parseFloat(style.lineHeight), padding = parseFloat(style.paddingTop);
	function paintLines() {
		if (gutter.hidden) return;
		const top = source.scrollTop;
		const first = Math.max(0, Math.floor((top - padding) / height));
		const end = Math.min(total, first + Math.ceil(source.clientHeight / height) + 1);
		digits.textContent = Array.from({ length: end - first }, (_, i) => first + i + 1).join("\n");
		digits.style.transform = `translateY(${first * height - top}px)`;
	}
	source.onscroll = paintLines;
	let hits = [], activeLine = 0, previousIndex = -1, nextIndex = 0;
	function reveal() {
		if (!activeLine) return;
		const top = (activeLine - 1) * height;
		source.style.setProperty("--line-top", `${top + padding}px`);
		source.scrollTop = top - (source.clientHeight - height) / 2 + padding;
		const mark = source.querySelector("mark");
		source.scrollLeft = mark ? mark.offsetLeft - Math.max(padding, (source.clientWidth - mark.offsetWidth) / 2) : 0;
	}
	new ResizeObserver(() => { reveal(); paintLines(); }).observe(source);

	function select(index) {
		if (!hits.length) return;
		const current = (index + hits.length) % hits.length;
		previousIndex = current - 1;
		nextIndex = current + 1;
		const start = hits[current], end = start + search.value.length;
		activeLine = lowerBound(breaks, start) + 1;
		const mark = el("mark");
		mark.textContent = text.slice(start, end);
		source.replaceChildren(text.slice(0, start), mark, text.slice(end));
		status.textContent = `${current + 1}/${hits.length} · 第 ${activeLine} 行`;
		reveal();
	}
	function locate(at) {
		if (at === undefined && hits.length) { select(0); return; }
		if (source.childElementCount) source.textContent = text;
		activeLine = nextIndex = 0;
		previousIndex = -1;
		source.style.removeProperty("--line-top");
		if (at === undefined) {
			status.textContent = search.value ? "没有匹配" : `共 ${total} 行`;
			return;
		}
		if (!Number.isInteger(at) || at < 1 || at > total) {
			status.textContent = `第 ${at} 行不在预览范围内`;
			return;
		}
		nextIndex = lowerBound(hits, at === 1 ? 0 : breaks[at - 2] + 1);
		if (hits[nextIndex] < (breaks[at - 1] ?? text.length)) { select(nextIndex); return; }
		// A jump between matches leaves both neighbours reachable.
		previousIndex = nextIndex - 1;
		activeLine = at;
		status.textContent = `第 ${at} 行${search.value ? " · 本行无匹配" : ""}`;
		reveal();
	}
	function find(at) {
		hits = offsets(text, search.value);
		previous.disabled = next.disabled = !hits.length;
		locate(at);
	}
	search.oninput = () => find();
	search.onkeydown = event => {
		if (event.key !== "Enter" || event.isComposing) return;
		event.preventDefault();
		select(event.shiftKey ? previousIndex : nextIndex);
	};
	jump.onsubmit = event => {
		event.preventDefault();
		const value = Number(line.value);
		if (!/^\d+$/.test(line.value) || value < 1 || value > total) {
			status.textContent = `请输入 1–${total} 的行号`;
			return;
		}
		line.value = "";
		locate(value);
	};
	find(target);
}

export function files(project, initial = "tree", filePath) {
	const projectId = project.id;
	const body = el("div", "scroll rows grow");
	const tabs = el("div", "row tabs");
	const crumb = el("div", "row crumbs");
	const sheet = panel(project.name, tabs, crumb, body);
	sheet.classList.add("browser");
	let seq = 0;
	const tree = button("文件", () => load("tree"), "grow", icon("folder"), "文件");
	const git = button("Git", () => load("git"), "grow", icon("git"), "Git");
	tabs.append(tree, git);

	// Cancel restores the original controls and draft. Once sent, only a fresh read can restore them.
	function review(op, label, paths, detail, payload, directory) {
		const key = ++seq;
		const current = () => sheet.isConnected && key === seq;
		const previous = [...body.childNodes];
		const top = body.scrollTop;
		const cancel = button("取消", () => {
			body.replaceChildren(...previous);
			body.scrollTop = top;
		}, "outline");
		const submit = button(`确认${label}`, async () => {
			if (!submit.isConnected || !current()) return;
			body.replaceChildren(el("p", "empty", `正在${label}…`));
			tabs.inert = crumb.inert = true;
			try {
				const args = op === "upload" ? { path: paths[0], data: await encode(payload) } : payload;
				if (!current()) return;
				if (!(op === "upload" ? project.upload : project.gitWrite)) throw new Error("没有写入权限");
				const result = await api(op, { projectId, ...args });
				if (result.ok !== true) throw new Error("电脑未确认写入结果");
				if (current()) load(op === "upload" ? "tree" : "git", directory);
			} catch (error) {
				if (current()) body.replaceChildren(el("p", "danger wrap inset", error.message), el("p", "meta inset", "请刷新核对最新状态，不会自动重试。"));
			} finally {
				tabs.inert = crumb.inert = false;
			}
		}, "primary");
		body.replaceChildren(el("div", "stack file-review", el("h3", "", `${label} ${paths.length} 个文件`),
			el("ul", "", ...paths.map(path => el("li", "", path))), el("p", "", detail), el("div", "row", cancel, submit)));
		body.scrollTop = 0;
		cancel.focus({ preventScroll: true });
	}

	function upload(dir, entries, notice) {
		const picker = input("选择上传文件", "file");
		picker.hidden = true;
		picker.onchange = () => {
			const file = picker.files[0];
			picker.value = "";
			if (!file || !picker.isConnected) return;
			const path = dir ? `${dir}/${file.name}` : file.name;
			if (file.size > LIMIT) notice.textContent = TOO_LARGE;
			else if (!relative(path) || file.name.includes("/")) notice.textContent = "文件名无效";
			else if (entries.some(entry => entry.name === file.name)) notice.textContent = "同名文件已存在，不能覆盖";
			else review("upload", "上传", [path], "上传到当前目录，不覆盖同名文件。", file, dir);
		};
		return [picker, button("上传文件", () => picker.click(), "outline", icon("up"), "上传")];
	}

	function directory(dir, query, data) {
		const field = input("搜索当前目录代码", "search");
		field.placeholder = "搜索代码";
		field.value = query || "";
		const submit = action("search", "搜索", null);
		submit.type = "submit";
		const form = el("form", "row file-tools", field, submit);
		form.onsubmit = event => {
			event.preventDefault();
			const term = field.value.trim();
			if (term) load("search", dir, term);
			else if (query) load("tree", dir);
		};
		const notice = el("p", "file-notice danger");
		notice.setAttribute("role", "alert");
		if (!query && project.upload) form.append(...upload(dir, data.entries, notice));
		body.append(form, notice);
		if (query) {
			const matches = data.matches.filter(match => relative(match.path) && (!dir || match.path.startsWith(`${dir}/`)));
			for (const match of matches) {
				const label = `${match.path}:${match.line}`;
				body.append(button(label, () => load("read", match.path, query, dir, match.line), "wide file-match", el("span", "wrap", label), el("code", "muted", match.text)));
			}
			if (!matches.length) body.append(el("p", "empty", "没有匹配的代码"));
		} else {
			const recent = recentFiles.get(project);
			if (!dir && recent?.length) {
				const list = el("details", "file-recent", el("summary", "row", icon("down"), "最近文件"));
				for (const path of recent) list.append(button(`打开最近文件 ${path}`, () => load("read", path), "row wide", icon("file"), el("span", "wrap", path)));
				body.append(list);
			}
			const entries = data.entries.filter(file => relative(file.path));
			for (const file of entries) {
				body.append(button(file.name, () => load(file.isDir ? "tree" : "read", file.path), "row wide", icon(file.isDir ? "folder" : "file"), clip(file.name)));
			}
			if (!entries.length) body.append(el("p", "empty", "空目录"));
		}
	}

	function preview(path, data, image, query, target) {
		const notice = el("p", "file-notice meta");
		notice.setAttribute("role", "status");
		const get = button("下载", async () => {
			if (/ PiDeckRemote\/2\b/.test(navigator.userAgent)) {
				location.href = "pideck-download://save?projectId=" + encodeURIComponent(projectId) + "&path=" + encodeURIComponent(path);
				return;
			}
			get.disabled = true;
			notice.textContent = "正在准备下载…";
			try {
				const file = image ? data : await download(projectId, path);
				if (!get.isConnected) return;
				save(file);
				notice.textContent = "若未开始下载，请在系统浏览器中打开此页面。";
			} catch (error) {
				notice.textContent = error instanceof DOMException ? BROWSER_HINT : error.message;
			} finally { get.disabled = false; }
		});
		if (data.size > LIMIT) {
			get.disabled = true;
			notice.textContent = TOO_LARGE;
		}
		if (project.edit && !image && !data.binary) {
			crumb.insertBefore(button("编辑文件", () => editor(project, path, () => files(project, "read", path)), "", "编辑"), crumb.lastChild);
		}
		crumb.insertBefore(get, crumb.lastChild);
		body.append(notice);
		if (image && /^image\/(png|jpeg|gif|webp)$/i.test(data.mime)) {
			const img = el("img", "file-preview");
			img.alt = data.name;
			img.onerror = () => img.replaceWith(el("p", "empty", "无法预览图片"));
			img.src = `data:${data.mime};base64,${data.data}`;
			body.append(img);
		} else if (image || data.binary) body.append(el("p", "empty", "无法预览二进制文件"));
		else textPreview(body, data.content, query, target);
		if (relative(path)) {
			const recent = recentFiles.get(project) || [];
			recentFiles.set(project, [path, ...recent.filter(item => item !== path)].slice(0, 8));
		}
	}

	function changes(data) {
		if (!data.isRepo) { body.append(el("p", "empty", "此项目不是 Git 仓库")); return; }
		body.append(el("div", "row branch", icon("git"), clip(data.branch || "HEAD"), `${data.files.length} 个文件`,
			button("分支与同步", () => gitSync(project, () => files(project, "git")), "outline")));
		if (!data.files.length) body.append(el("p", "empty", "工作区没有变更"));
		const { write, writeError } = data;
		// Never filter a staged list down to the visible rows: the tree identifies the entire snapshot.
		const writable = project.gitWrite && !writeError && typeof write?.tree === "string" && write.tree.trim()
			&& Array.isArray(write.staged) && write.staged.every(relative);
		if (project.gitWrite && (writeError || (write && !writable))) body.append(el("p", "file-notice danger", writeError || "暂存清单无效，请刷新"));
		const staged = new Set(writable ? write.staged : []);
		for (const file of data.files) {
			const { path } = file;
			if (!relative(path)) continue;
			const row = el("div", "row git-change", button(path, () => load("diff", path), "row wide grow", el("code", "", file.status || file.index + file.worktree), clip(path)));
			if (writable) {
				if (!staged.has(path) || file.worktree?.trim()) row.append(button(`暂存 ${path}`, () => review("stage", "暂存", [path], "将此文件的全部工作区变更加入暂存区。", { path }), "", "暂存"));
				if (staged.has(path)) row.append(button(`取消暂存 ${path}`, () => review("unstage", "取消暂存", [path], "保留工作区中的文件改动。", { path }), "", "取消暂存"));
			}
			body.append(row);
		}
		if (!staged.size) return;
		const field = input("提交信息");
		const commit = button("提交", () => {
			const message = field.value.trim();
			if (message) review("commit", "提交", write.staged, message, { message, tree: write.tree });
		}, "primary");
		commit.disabled = true;
		field.oninput = () => { commit.disabled = !field.value.trim(); };
		body.append(el("div", "stack git-commit", el("strong", "", `已暂存 ${staged.size} 个文件`), el("div", "row", field, commit)));
	}

	async function load(op, path, query, searchDir, target) {
		const key = ++seq;
		const isGit = op === "git" || op === "diff";
		const image = op === "read" && /\.(png|jpe?g|gif|webp)$/i.test(path);
		git.classList.toggle("active", isGit);
		tree.classList.toggle("active", !isGit);
		const refresh = () => load(op, path, query, searchDir, target);
		crumb.replaceChildren();
		if (path || query) crumb.append(action("back", "返回上级", () => {
			if (isGit) load("git");
			else if (op === "search") load("tree", path);
			else if (query) load("search", searchDir, query);
			else load("tree", path.split("/").slice(0, -1).join("/") || undefined);
		}));
		crumb.append(clip(path || (isGit ? "工作区变更" : project.name)), action("refresh", "刷新", refresh));
		body.replaceChildren(el("p", "empty", "加载中…"));
		body.scrollTop = 0;
		try {
			const data = image ? await download(projectId, path) : await api(op, op === "search" ? { projectId, path: path || "", query } : { projectId, path });
			if (!sheet.isConnected || key !== seq) return;
			body.replaceChildren();
			if (op === "tree" || op === "search") directory(path, query, data);
			else if (op === "read") preview(path, data, image, query, target);
			else if (op === "git") changes(data);
			else body.append(data.diff ? diff(data.diff) : el("p", "empty", "没有可显示的差异"));
			if (data.truncated) body.prepend(el("p", "meta file-notice", op === "search" ? "仅显示部分结果，请缩小搜索范围" : "内容较长，仅显示前一部分"));
		} catch (error) { if (key === seq) body.replaceChildren(failure(error, refresh)); }
	}
	load(initial, filePath);
}
