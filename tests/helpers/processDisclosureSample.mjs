export function processDisclosureSample(groupToolMessages, projectStoredHistory) {
	const model = projectStoredHistory(
		groupToolMessages([
			{ id: "user", role: "user", timestamp: 0, text: "start" },
			{ id: "note", role: "assistant", timestamp: 1, text: "progress", stopReason: "toolUse" },
			{ id: "tool", role: "tool", timestamp: 2, text: "result", meta: { toolName: "read", status: "done" } },
			{ id: "answer", role: "assistant", timestamp: 3, text: "done", stopReason: "stop" },
		]),
		true,
	);
	const toolRow = model.byMessage.get("tool");
	const groupRow = model.tree.parentOf(toolRow);
	const executionRow = model.tree.parentOf(groupRow);
	return { model, toolRow, groupRow, executionRow };
}
