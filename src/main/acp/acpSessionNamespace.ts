import { win32 } from "node:path";
import { availableAcpTools, findAcpTool, LOCAL_ACP_PRESETS } from "../../shared/acpToolPresets";
import type { AcpToolConfig } from "../../shared/types/acp";

export function acpSessionNamespace(tool: AcpToolConfig): string {
	const isolated = `tool:${tool.id}`;
	if (Object.keys(tool.env ?? {}).some((key) => /^(HOME|USERPROFILE|CODEX_HOME|CLAUDE_CONFIG_DIR)$/i.test(key))) return isolated;
	const command = win32
		.basename(tool.command)
		.toLowerCase()
		.replace(/\.(?:exe|cmd|bat|ps1)$/, "");
	if (tool.protocol === "codex-app-server") {
		return command === "codex" && tool.args.length === 1 && tool.args[0] === "app-server" && !process.env.CODEX_HOME ? "codex" : isolated;
	}
	const isCodeBuddy = (command === "codebuddy" && tool.args.length === 1 && tool.args[0] === "--acp") || (command === "npx" && tool.args.length === 3 && tool.args[0] === "-y" && /^@tencent-ai\/codebuddy-code(?:@[^\s]+)?$/.test(tool.args[1]) && tool.args[2] === "--acp");
	if (isCodeBuddy) {
		const customHome = Object.keys(tool.env ?? {}).some((key) => /^CODEBUDDY_(?:HOME|CONFIG_DIR)$/i.test(key)) || process.env.CODEBUDDY_HOME || process.env.CODEBUDDY_CONFIG_DIR;
		return customHome ? isolated : "codebuddy";
	}
	const adapter = command === "npx" && tool.args.length === 2 && tool.args[0] === "-y" && /^@agentclientprotocol\/(?:codex-acp|claude-agent-acp)(?:@[^\s]+)?$/.test(tool.args[1]) ? tool.args[1].split("/")[1].split("@")[0] : tool.args.length === 0 ? command : undefined;
	if (adapter === "codex-acp" && !process.env.CODEX_HOME) return "codex";
	if (adapter === "claude-agent-acp" && !process.env.CLAUDE_CONFIG_DIR) return "claude";
	return isolated;
}

export function acpSessionNamespaces(tools: readonly AcpToolConfig[]): ReadonlyMap<string, string> {
	const namespaces = new Map(tools.map((tool) => [tool.id, acpSessionNamespace(tool)]));
	const available = availableAcpTools(tools, LOCAL_ACP_PRESETS);
	for (const { id } of LOCAL_ACP_PRESETS) {
		if (namespaces.has(id)) continue;
		const tool = findAcpTool(available, id);
		if (tool) namespaces.set(id, acpSessionNamespace({ ...tool, id }));
	}
	return namespaces;
}
