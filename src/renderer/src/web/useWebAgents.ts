/**
 * Web 端智能体目录（AgentProfileStore 投影）的持有者。
 *
 * 只拉一次；弹窗每次打开再刷一次（角色设定多在桌面端改）。目录同时供
 * 「智能体」弹窗与会话页的已绑定提示条使用——两处共用一份，避免各拉一次。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchAgents } from "./webApi";
import type { WebAgentsPhase } from "./WebAgentsDialog";
import type { WebAgentProfile } from "./webTypes";

export function useWebAgents() {
	const revision = useRef(0);
	const [agents, setAgents] = useState<WebAgentProfile[]>([]);
	const [phase, setPhase] = useState<WebAgentsPhase>("loading");

	const reload = useCallback(() => {
		const request = ++revision.current;
		// 已有目录时后台刷新，不把列表打回转圈（打开弹窗不该闪一下 loading）。
		setPhase((current) => (current === "ready" ? current : "loading"));
		void fetchAgents()
			.then((next) => {
				if (request !== revision.current) return;
				setAgents(next);
				setPhase("ready");
			})
			.catch(() => {
				if (request === revision.current) setPhase("error");
			});
	}, []);

	useEffect(() => reload(), [reload]);

	function applyChange(id: string, agent: WebAgentProfile | null) {
		revision.current++;
		setAgents((current) => {
			if (!agent) return current.filter((row) => row.id !== id);
			return current.some((row) => row.id === id) ? current.map((row) => (row.id === id ? agent : row)) : [agent, ...current];
		});
		setPhase("ready");
	}

	return { agents, phase, onReload: reload, onChanged: applyChange };
}
