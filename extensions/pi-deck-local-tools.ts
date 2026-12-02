import { createWriteToolDefinition, generateUnifiedPatch, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { mkdir, open, writeFile } from "node:fs/promises";

const MAX_CHANGE_BYTES = 1 << 20;

// Read inside the built-in mutation queue, immediately before the write.
// A missing file is an addition; an unreadable/large file has no recorded
// patch rather than an invented empty original.
async function originalText(path: string): Promise<string | undefined> {
  let file;
  try {
    file = await open(path, "r");
    if ((await file.stat()).size > MAX_CHANGE_BYTES) return undefined;
    const buffer = Buffer.alloc(MAX_CHANGE_BYTES + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await file.read(buffer, size, buffer.length - size, size);
      if (bytesRead === 0) break;
      size += bytesRead;
    }
    if (size > MAX_CHANGE_BYTES || buffer.subarray(0, size).includes(0)) return undefined;
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "" : undefined;
  } finally {
    await file?.close().catch(() => {});
  }
}

function recordFileChanges(pi: ExtensionAPI) {
  pi.registerTool({
    ...createWriteToolDefinition(process.cwd()),
    async execute(id, params, signal, onUpdate, ctx) {
      let before: string | undefined;
      const tool = createWriteToolDefinition(ctx.cwd, { operations: {
        mkdir: async (dir) => { await mkdir(dir, { recursive: true }); },
        writeFile: async (path, content) => {
          if (Buffer.byteLength(content, "utf8") <= MAX_CHANGE_BYTES && !content.includes("\0")) {
            before = await originalText(path);
          }
          await writeFile(path, content, "utf8");
        },
      } });
      const result = await tool.execute(id, params, signal, onUpdate, ctx);
      // Diff enrichment must not turn a successful write into a tool error.
      if (before !== undefined && before !== params.content) {
        try {
          return { ...result, details: { patch: generateUnifiedPatch(params.path, before, params.content) } };
        } catch { /* keep the original write result */ }
      }
      return result;
    },
  });

  // Nested results do not get their own transcript entries. Retain their
  // existing patches in the wrapper result, so history can recover them.
  const nested = new Map<string, string[] | null>();
  pi.on("tool_result", (event) => {
    const saved = nested.get(event.toolCallId);
    const parts = saved ?? [];
    nested.delete(event.toolCallId);
    const details = event.details && typeof event.details === "object" ? event.details as Record<string, unknown> : {};
    const own = !event.isError && typeof details.patch === "string" ? details.patch : "";
    let patch = saved === null ? "" : [own, ...parts].filter(Boolean).join("\n");
    const overflow = saved === null || Buffer.byteLength(patch, "utf8") > 2 * MAX_CHANGE_BYTES;
    if (overflow) patch = "";
    if (event.parentToolCallId && (patch || overflow)) {
      const siblings = nested.get(event.parentToolCallId);
      const combined = [...(siblings ?? []), patch];
      // Discard an oversized group as a whole, so a partial group cannot
      // masquerade as all the changes to the same file.
      nested.set(event.parentToolCallId, siblings === null || !patch ||
        Buffer.byteLength(combined.join("\n"), "utf8") > 2 * MAX_CHANGE_BYTES ? null : combined);
    }
    if (parts.length || saved === null) return { details: { ...details, patch } };
  });
  pi.on("agent_end", () => { nested.clear(); });
}

export default function localTools(pi: ExtensionAPI) {
  recordFileChanges(pi);
  const url = process.env.PIDECK_V2_MEMORY_URL;
  const token = process.env.PIDECK_V2_MEMORY_TOKEN;
  if (url && token && typeof pi.registerMcpServer === "function") {
    pi.registerMcpServer("pideck-v2-memory", {
      url,
      headers: { Authorization: `Bearer ${token}` },
      exposure: "direct",
    });
  }
  const orchestrationURL = process.env.PIDECK_V2_ORCHESTRATION_URL;
  const orchestrationToken = process.env.PIDECK_V2_ORCHESTRATION_TOKEN;
  if (orchestrationURL && orchestrationToken && typeof pi.registerMcpServer === "function") {
    pi.registerMcpServer("pideck-v2-orchestration", {
      url: orchestrationURL,
      headers: { Authorization: `Bearer ${orchestrationToken}` },
      exposure: "direct",
    });
  }
  const browserURL = process.env.PIDECK_V2_BROWSER_URL;
  const browserToken = process.env.PIDECK_V2_BROWSER_TOKEN;
  if (browserURL && browserToken && typeof pi.registerMcpServer === "function") {
    pi.registerMcpServer("pideck-v2-browser", {
      url: browserURL,
      headers: { Authorization: `Bearer ${browserToken}` },
      exposure: "direct",
    });
  }

  if (process.env.PIDECK_V2_TRACE !== "1") return;
  let previous = "";
  pi.on("context_with_system", (event, ctx) => {
    const user = ctx.sessionManager.getBranch().findLast(
      (entry) => entry.type === "message" && entry.message.role === "user",
    );
    if (!user || user.type !== "message") return;
    const instructions: string[] = [];
    const sections = new Map<string, string>();
    for (const message of event.messages) {
      if (message.role !== "system") continue;
      const content = typeof message.content === "string" ? message.content :
        message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
      if (content) instructions.push(content);
      for (const [name, value] of Object.entries(message.sections ?? {})) {
        if (value === null) sections.delete(name);
        else sections.set(name, value);
      }
    }
    const text = [...instructions, ...sections.values()].join("\n\n").slice(0, 32_768);
    if (!text) return;
    const key = `${user.id}\n${text}`;
    if (key === previous) return;
    previous = key;
    pi.appendEntry("pideck-v2-trajectory", { entry: user.id, time: user.message.timestamp, system: text });
  });
}
