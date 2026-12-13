/** Resolve and construct the CLI-native compaction command advertised by an ACP session. */
export function buildAcpCompactCommand(commands: readonly { name: string }[], toolName: string, prompt?: string): string {
	// CLI 命令名有差异：Gemini CLI 公开 /compress，Claude/Codex 常用 /compact。
	// 优先服从 ACP available_commands_update；未提供命令目录的 CLI 按通用 /compact 兼容。
	const advertised = commands.find((command) => {
		const name = command.name.trim().toLowerCase();
		return name === "compact" || name === "compress" || name === "/compact" || name === "/compress";
	});
	if (commands.length > 0 && !advertised) {
		throw new Error(`${toolName} does not advertise a native compaction command`);
	}
	const advertisedName = advertised?.name.trim() ?? "";
	const commandName = (advertisedName.startsWith("/") ? advertisedName.slice(1) : advertisedName) || "compact";
	return prompt?.trim() ? `/${commandName} ${prompt.trim()}` : `/${commandName}`;
}

export async function compactAcpAgent<T>(input: { runtime: { isCompacting?: boolean; cancelling: boolean }; commands: readonly { name: string }[]; toolName: string; prompt: string | undefined; send: (message: string) => Promise<{ accepted: boolean; error?: string }>; state: () => T; emit: () => void }): Promise<T> {
	return withAcpCompactState(input.runtime, input.emit, async () => {
		const result = await input.send(buildAcpCompactCommand(input.commands, input.toolName, input.prompt));
		if (!result.accepted) throw new Error(result.error);
		if (input.runtime.cancelling) throw new Error("Compaction cancelled");
		return input.state();
	});
}

export async function withAcpCompactState<T>(runtime: { isCompacting?: boolean }, emitRuntimeState: () => void, operation: () => Promise<T>): Promise<T> {
	if (runtime.isCompacting) throw new Error("already compacting");
	runtime.isCompacting = true;
	emitRuntimeState();
	try {
		return await operation();
	} finally {
		runtime.isCompacting = false;
		emitRuntimeState();
	}
}
