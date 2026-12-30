import { action, api, button, clip, el, failure, icon, panel } from "./ui.js";

function restriction(project, info, commits) {
	if (!project.gitSync) return "仅查看。同步需在电脑上单独授权。";
	if (!info.branch) return "当前未检出可同步的分支。";
	if (!info.head) return "请先在电脑上创建提交。";
	if (!info.upstream) return "请先在电脑上配置上游分支。";
	if (info.clean !== true) return "工作区有变更，请先在电脑上处理。";
	if (commits[0]?.id !== info.head) return "分支已变化，请刷新核对。";
	if (info.ahead && info.behind) return "分支已分叉，请在电脑上处理。";
	if (typeof info.snapshot !== "string" || !info.snapshot.trim()) return "此上游暂不支持同步，请在电脑上检查。";
	return "";
}

function history({ commits, truncated }) {
	const list = el("section", "sync-log", el("h3", "", "提交历史"));
	for (const { id, date, subject } of commits) {
		list.append(el("div", "stack tight", el("p", "", subject || "无提交摘要"),
			el("div", "row meta", el("code", "", id.slice(0, 8)), el("time", "", date))));
	}
	if (!commits.length) list.append(el("p", "empty", "暂无提交"));
	if (truncated) list.append(el("p", "meta", `仅显示最近 ${commits.length} 条提交`));
	return list;
}

function branches(info) {
	const list = el("details", "sync-branches", el("summary", "row", clip("本地分支"), info.branches.length, icon("down")));
	for (const name of info.branches) list.append(el("div", "row", el("code", "grow", name), name === info.branch ? "当前" : null));
	if (info.truncated) list.append(el("p", "meta", "仅显示部分分支"));
	if (!info.branches.length) list.append(el("p", "meta", "暂无可显示的分支"));
	return list;
}

export function gitSync(project, back) {
	const projectId = project.id;
	const body = el("div", "scroll grow stack wrap sync-body");
	const refresh = action("refresh", "刷新", () => load());
	const nav = el("div", "row crumbs", action("back", "返回 Git 面板", () => back()), clip("分支与同步"), refresh);
	const sheet = panel(project.name, nav, body);
	sheet.classList.add("browser", "git-sync");
	let revision = 0;

	function review(info, op, label) {
		const old = [...body.childNodes];
		const cancel = button("取消", () => {
			body.replaceChildren(...old);
			refresh.disabled = false;
		}, "outline grow");
		const submit = button(`确认${label}`, async () => {
			if (!submit.isConnected) return;
			body.replaceChildren(el("p", "empty", `正在${label}…`));
			nav.inert = true;
			try {
				if (!project.gitSync) throw new Error("同步权限已关闭");
				const result = await api(op, { projectId, snapshot: info.snapshot, confirm: true });
				if (result.ok !== true) throw new Error("电脑未确认同步结果");
				if (sheet.isConnected) load(result.upToDate ? "当前分支已包含上游最新提交" : `${label}完成`);
			} catch (error) {
				body.replaceChildren(el("p", "danger", error.message), el("p", "meta", "请刷新核对最新状态，不会自动重试。"));
			} finally {
				nav.inert = false;
				refresh.disabled = false;
			}
		}, "primary grow");
		refresh.disabled = true;
		const push = op === "gitPush";
		body.replaceChildren(el("h3", "", `${label}到${push ? "上游" : "当前分支"}`),
			el("div", "stack tight sync-target", el("span", "meta", "当前分支"), el("code", "", info.branch),
				el("span", "meta", "上游分支"), el("code", "", info.upstream), el("span", "meta", "当前提交"), el("code", "", info.head.slice(0, 12))),
			el("p", "", push ? `向上游推送 ${info.ahead} 条提交。仅允许快进，不会强制推送。` : "获取上游最新提交并快进当前分支。不会合并分叉或暂存本地改动。"),
			el("div", "row", cancel, submit));
		body.scrollTop = 0;
		cancel.focus({ preventScroll: true });
	}

	async function load(notice) {
		const current = ++revision;
		body.replaceChildren(el("p", "empty", "正在读取分支和提交…"));
		body.scrollTop = 0;
		try {
			const [info, log] = await Promise.all([api("gitInfo", { projectId }), api("gitLog", { projectId })]);
			if (!sheet.isConnected || current !== revision) return;
			const summary = el("div", "stack tight", el("h3", "row", icon("git"), el("span", "", info.branch || "未检出分支")),
				el("p", "muted", info.upstream ? `上游 ${info.upstream}` : "无上游分支"));
			if (Number.isInteger(info.ahead) && Number.isInteger(info.behind)) {
				summary.append(el("p", "meta", `按本地记录，领先 ${info.ahead} 条，落后 ${info.behind} 条`));
			}
			const reason = restriction(project, info, log.commits);
			if (reason) summary.append(el("p", "meta", reason));
			else {
				const push = button("推送", () => review(info, "gitPush", "推送"), "outline grow");
				push.disabled = !(info.ahead > 0);
				summary.append(el("div", "row sync-actions", button("拉取", () => review(info, "gitPull", "拉取"), "outline grow"), push));
			}
			body.replaceChildren(summary, branches(info), history(log));
			if (notice) body.prepend(el("p", "sync-done", notice));
		} catch (error) {
			if (sheet.isConnected && current === revision) body.replaceChildren(failure(error, () => load()));
		}
	}
	load();
}
