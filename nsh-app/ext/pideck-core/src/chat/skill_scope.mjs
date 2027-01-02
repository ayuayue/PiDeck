// 仅随 NSH 会话以 -e 注入：隐藏 Electron 旧版遗留的全局独立技能，不写 settings.json、不改技能文件。
// 只影响模型自动选择（systemPromptOptions.skills）；用户显式 /skill:<name> 仍然可用。
const HIDDEN_FROM_AUTO = new Set(["pideck-doctor", "usage-probe", "pideck-pr-hygiene"]);

function cleanRouterDescription(description) {
    if (typeof description !== "string") return description;
    const parts = description.split("; ");
    const kept = parts.filter(part => !HIDDEN_FROM_AUTO.has(part.trim().replace(/\s*\(.*$/, "")));
    return kept.join("; ");
}

export default function skillScope(pi) {
    pi.registerFlag("nsh-skill-scope", { type: "boolean", description: "仅在 NSH 会话隐藏旧 Electron 专属全局技能" });
    pi.on("before_agent_start", event => {
        const options = event.systemPromptOptions;
        if (!options || !Array.isArray(options.skills)) return;
        options.skills = options.skills
            .filter(skill => !HIDDEN_FROM_AUTO.has(skill.name))
            .map(skill => skill.name === "magpie-skills"
                ? { ...skill, description: cleanRouterDescription(skill.description) }
                : skill);
        // sections.skills 若非空会覆盖按 skills 数组生成的段落，删掉让 pi 按过滤后的列表重建。
        if (options.sections) delete options.sections.skills;
    });
}
