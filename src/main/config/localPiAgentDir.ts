import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PI_CODING_AGENT_DIR_ENV = "PI_CODING_AGENT_DIR";

/** Resolve the native profile before launching pi in a different working directory. */
export function resolveLocalPiAgentDir(home = homedir(), override = process.env[PI_CODING_AGENT_DIR_ENV]): string {
	if (!override) return join(home, ".pi", "agent");
	if (override === "~") return home;
	if (override.startsWith("~/") || (process.platform === "win32" && override.startsWith("~\\"))) return join(home, override.slice(2));
	if (override.startsWith("file://")) return fileURLToPath(override);
	return resolve(override);
}

/** An explicit home belongs to its own environment, such as a WSL distro. */
export function resolvePiAgentDirForHome(home?: string): string {
	return home === undefined ? resolveLocalPiAgentDir() : join(home, ".pi", "agent");
}
