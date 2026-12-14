import { join } from "node:path";
import type { PiSkillLocation } from "../../shared/types";
import { pideckBundledSkillsDir } from "./pideckSkillsPath";

/** 全局技能根分别来自 pi 配置、用户 home 与 PiDeck 的随包技能目录。 */
export function globalSkillLocations(home: string, agentDir: string): PiSkillLocation[] {
	const piSkills = join(agentDir, "skills");
	return [
		{
			id: "pi-global",
			label: agentDir === join(home, ".pi", "agent") ? "~/.pi/agent/skills" : piSkills,
			path: piSkills,
			rootMarkdownEnabled: true,
		},
		{
			id: "agents-global",
			label: "~/.agents/skills",
			path: join(home, ".agents", "skills"),
			rootMarkdownEnabled: false,
		},
		{
			id: "pideck-global",
			label: "~/.pi/agent/pideck-skills",
			path: pideckBundledSkillsDir(home),
			rootMarkdownEnabled: true,
		},
	];
}
