import childProcess from "node:child_process";

// --exclude-tools 不阻止 MCP 后台连接，而旧 server.mjs 启动就可能迁移数据。
// Pi 1.12 的 stdio transport 经 cross-spawn 调用 child_process.spawn。仅在
// 此 Pi 进程拦截 agentMemoryMounts.ts 的脚本 + 专属环境变量，不读写 mcp.json。
const installed = Symbol.for("nsh.legacyMemoryGuard");
const reason = "NSH 已隔离旧版 PiDeck 记忆 MCP";

export default function isolate(pi) {
    if (!childProcess.spawn[installed]) {
        const spawn = childProcess.spawn;
        function guarded(command, args, options) {
            if (options?.env?.PIDECK_AGENT_MEMORY_DIR !== undefined && Array.isArray(args) &&
                args.some(arg => typeof arg === "string" && /(?:^|[\\/])agent-memory[\\/]server\.mjs$/i.test(arg))) {
                throw new Error(reason);
            }
            return Reflect.apply(spawn, this, arguments);
        }
        guarded[installed] = true;
        childProcess.spawn = guarded;
    }
    // 旧 Pi 不一定支持通配符或规范化服务器名。
    pi.on("tool_call", ({ toolName }) => {
        if (/^mcp__(?:pideck_agent_memory|pideck-agent-memory)__/.test(toolName)) {
            return { block: true, reason };
        }
    });
    pi.registerFlag("nsh-isolate-legacy-memory", { type: "boolean", description: reason });
}
