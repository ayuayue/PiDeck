import { action, api, button, clip, el, failure, icon, panel } from "./ui.js";

// Only host-provided project-relative paths are navigable; never resolve a path as a URL.
function relative(path) {
	return !!path && !/^(?:[\\/]|[a-z]:)|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(path);
}

export function files(project, initial = "tree") {
	const body = el("div", "scroll rows grow");
	const tabs = el("div", "row tabs");
	const crumb = el("div", "row crumbs");
	const sheet = panel(project.name, tabs, crumb, body);
	sheet.classList.add("browser");
	let seq = 0;
	const tree = button("文件", () => load("tree"), "grow", icon("folder"), "文件");
	const git = button("Git", () => load("git"), "grow", icon("git"), "Git");
	tabs.append(tree, git);
	async function load(op, path) {
		const key = ++seq;
		const changes = op === "git" || op === "diff";
		git.classList.toggle("active", changes);
		tree.classList.toggle("active", !changes);
		crumb.replaceChildren();
		if (path) crumb.append(action("back", "返回上级", () => {
			if (changes) load("git");
			else load("tree", path.split(/[\\/]/).slice(0, -1).join("/") || undefined);
		}));
		crumb.append(clip(path || (changes ? "工作区变更" : project.name)), action("refresh", "刷新", () => load(op, path)));
		body.replaceChildren(el("p", "empty", "加载中…"));
		try {
			const data = await api(op, { projectId: project.id, path });
			if (!sheet.isConnected || key !== seq) return;
			body.replaceChildren();
			if (op === "tree") {
				for (const file of data.entries) {
					if (!relative(file.path)) continue;
					body.append(button(file.name, () => load(file.isDir ? "tree" : "read", file.path), "row wide", icon(file.isDir ? "folder" : "file"), clip(file.name)));
				}
				if (!body.childElementCount) body.append(el("p", "empty", "空目录"));
			} else if (op === "read") {
				body.append(data.binary ? el("p", "empty", "无法预览二进制文件") : el("pre", "source", data.content));
			} else if (op === "git") {
				if (!data.isRepo) { body.append(el("p", "empty", "此项目不是 Git 仓库")); return; }
				body.append(el("div", "row branch", icon("git"), clip(data.branch || "HEAD"), `${data.files.length} 个文件`));
				if (!data.files.length) body.append(el("p", "empty", "工作区没有变更"));
				for (const file of data.files) {
					if (!relative(file.path)) continue;
					body.append(button(file.path, () => load("diff", file.path), "row wide", el("code", "", file.status || file.index + file.worktree), clip(file.path)));
				}
			} else if (data.diff) {
				const pre = el("pre", "source diff");
				for (const line of data.diff.split("\n")) {
					const tone = line.startsWith("+") ? "insert" : line.startsWith("-") ? "remove" : line.startsWith("@@") ? "hunk" : "";
					pre.append(el("span", tone, line || " "));
				}
				body.append(pre);
			} else body.append(el("p", "empty", "没有可显示的差异"));
			if (data.truncated) body.prepend(el("p", "meta inset", "内容较长，仅显示前一部分"));
		} catch (error) { if (key === seq) body.replaceChildren(failure(error, () => load(op, path))); }
	}
	load(initial);
}
