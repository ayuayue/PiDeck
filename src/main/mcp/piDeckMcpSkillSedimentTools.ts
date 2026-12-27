/**
 * 技能沉淀 MCP 工具面（只在 allowSkillSedimentPropose 打开时注册）。
 *
 * 边界铁律：
 * - skill_sediment_list 只返回授权项目或全局的元数据（绝不含磁盘路径或 Markdown 原文）；
 * - skill_sediment_propose 仅写入待审提案（经格式与安全扫描），绝不直接写入磁盘技能目录。
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { SKILL_SEDIMENT_MAX_REFERENCES, type SkillSedimentManagedEntry, type SkillSedimentProposal, type SkillSedimentProposalAction, type SkillSedimentReferenceFile, type SkillSedimentResult } from "../../shared/types/skillSediment";
import { scanSkillContent } from "../skillSediment/contentScan";
import { registerPiDeckMcpTool } from "./piDeckMcpToolKit";

export type PiDeckMcpSkillSedimentPort = {
	listProposals: (filter?: { status?: "active" | "all" }) => SkillSedimentProposal[];
	listManaged: () => SkillSedimentManagedEntry[];
	proposeFromMcp: (input: {
		name: string;
		description: string;
		whenToUse: string;
		procedure: string[];
		pitfalls?: string[];
		verification?: string[];
		scope?: "project" | "global";
		projectId?: string;
		action?: SkillSedimentProposalAction;
		targetSkill?: string;
		reason?: string;
		references?: SkillSedimentReferenceFile[];
	}) => SkillSedimentResult<SkillSedimentProposal>;
};

export type PiDeckMcpSkillSedimentToolDeps = {
	skillSediment: () => PiDeckMcpSkillSedimentPort | null;
	authorize: (projectId?: string) => void;
	isProjectAuthorized: (projectId: string) => boolean;
	enabled: () => boolean;
};

const shortText = z.string().trim().min(1).max(200);
const longText = z.string().trim().min(1).max(4000);

function projectProposalMeta(item: SkillSedimentProposal) {
	return {
		id: item.id,
		name: item.name,
		action: item.action,
		status: item.status,
		scope: item.scope,
		...(item.projectId ? { projectId: item.projectId } : {}),
		// 旧提案也可能带路径或敏感片段。整句隐藏，避免带空格的路径被部分回显。
		description: /[\\/]/.test(item.description) || scanSkillContent(item.description) ? "" : item.description,
		sourceKind: item.sourceKind ?? "session",
		updatedAt: item.updatedAt,
	};
}

function projectManagedMeta(item: SkillSedimentManagedEntry) {
	return {
		id: item.id,
		name: item.name,
		scope: item.scope,
		...(item.projectId ? { projectId: item.projectId } : {}),
		useCount: item.useCount ?? 0,
		...(item.lastUsedAt !== undefined ? { lastUsedAt: item.lastUsedAt } : {}),
		...(item.archivedAt !== undefined ? { archivedAt: item.archivedAt } : {}),
		updatedAt: item.updatedAt,
	};
}

export function registerPiDeckMcpSkillSedimentTools(server: McpServer, deps: PiDeckMcpSkillSedimentToolDeps): void {
	const assertReady = (): PiDeckMcpSkillSedimentPort => {
		if (!deps.enabled()) throw new Error("skill-sediment-write-disabled");
		const port = deps.skillSediment();
		if (!port) throw new Error("skill-sediment-unavailable");
		return port;
	};
	const tool = <S extends z.ZodRawShape>(name: string, description: string, shape: S, run: (args: z.output<z.ZodObject<S>>) => unknown | Promise<unknown>, options?: { write?: boolean; idempotentHint?: boolean }): void => registerPiDeckMcpTool(server, deps.authorize, name, description, shape, run, options);

	tool(
		"skill_sediment_list",
		"List skill distillation proposals and managed distilled skills visible to authorized projects or global scope. Metadata only: never includes filesystem paths or raw SKILL.md content.",
		{
			projectId: shortText.optional(),
			status: z.enum(["active", "all"]).optional(),
		},
		({ projectId, status }) => {
			const port = assertReady();
			if (projectId) deps.authorize(projectId);
			const visible = (item: SkillSedimentProposal | SkillSedimentManagedEntry) => {
				if (projectId) return item.projectId === projectId;
				return item.projectId ? deps.isProjectAuthorized(item.projectId) : item.scope === "global";
			};
			const proposals = port
				.listProposals({ status: status ?? "active" })
				.filter(visible)
				.map(projectProposalMeta);
			const managed = port.listManaged().filter(visible).map(projectManagedMeta);
			return { proposals, managed };
		},
	);

	tool(
		"skill_sediment_propose",
		"Submit a reusable skill proposal for human review inside PiDeck. Never writes SKILL.md files to disk directly; the user must approve the proposal in Settings -> Skill Sedimentation or the preview dialog.",
		{
			name: shortText,
			description: z.string().trim().min(1).max(1024),
			whenToUse: longText,
			procedure: z.array(longText).min(1).max(20),
			pitfalls: z.array(longText).max(20).optional(),
			verification: z.array(longText).max(20).optional(),
			scope: z.enum(["project", "global"]).optional(),
			projectId: z.string().trim().max(200).optional(),
			action: z.enum(["create", "update"]).optional(),
			targetSkill: shortText.optional(),
			reason: z.string().trim().min(1).max(400).optional(),
			// SDK 校验结构，数量、文件名和 UTF-8 大小统一交给提案校验，保证返回明确错误码。
			references: z
				.array(z.object({ filename: z.string(), content: z.string() }).strict())
				.describe(`Up to ${SKILL_SEDIMENT_MAX_REFERENCES} files. Unsupported for SSH projects.`)
				.optional(),
		},
		(args) => {
			const port = assertReady();
			if (args.projectId) deps.authorize(args.projectId);
			else if (args.scope === "project" || args.projectId !== undefined) throw new Error("project-missing");
			const result = port.proposeFromMcp(args);
			if (!result.ok) throw new Error(result.code);
			if (args.projectId) deps.authorize(args.projectId);
			return { proposalId: result.value.id, name: result.value.name, action: result.value.action, status: result.value.status };
		},
		{ write: true, idempotentHint: false },
	);
}
