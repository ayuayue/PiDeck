/** Backends without forward IPC still retain their existing latest-window action. */
export function supportsTimelineNewerPage(input: { backend?: string; sshLocator: boolean }): boolean {
	return !input.sshLocator && input.backend !== "ssh" && input.backend !== "dsh";
}
