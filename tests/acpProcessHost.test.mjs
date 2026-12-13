import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";
import { loadTsCommonJs } from "./helpers/loadTsCommonJs.mjs";

test("ACP discovery children receive an explicit marker; foreground children do not", () => {
	const spawnCalls = [];
	const spawned = [];
	const { spawnAcpProcess } = loadTsCommonJs("src/main/acp/AcpProcessHost.ts", {
		stubs: {
			"node:child_process": {
				spawn(command, args, options) {
					spawnCalls.push({ command, args, options });
					const proc = Object.assign(new EventEmitter(), {
						stdin: new PassThrough(),
						stdout: new PassThrough(),
						stderr: new PassThrough(),
					});
					spawned.push(proc);
					return proc;
				},
			},
			"../process/managedProcessOwner": { managedProcessEnv: (env) => env },
			"./AcpConnection": { AcpConnection: class {} },
			"../codex/CodexAppServerConnection": { CodexAppServerConnection: class {} },
		},
	});
	const tool = { id: "local", name: "Local ACP", command: "local-acp", args: [], enabled: true, env: { PIDECK_ACP_DISCOVERY_ONLY: "tool-value" } };
	const deps = {
		piLocator: {
			createInvocation: (command, args) => ({ command, args, shell: false, pathPrefix: [] }),
			createProcessEnv: () => ({ PATH: "test", PIDECK_ACP_DISCOVERY_ONLY: "inherited-value" }),
		},
	};

	spawnAcpProcess(tool, "/work", { ...deps, discoveryOnly: true });
	spawnAcpProcess(tool, "/work", deps);

	assert.equal(spawnCalls[0].options.env.PIDECK_ACP_DISCOVERY_ONLY, "1");
	assert.equal(spawnCalls[1].options.env.PIDECK_ACP_DISCOVERY_ONLY, undefined);
	for (const proc of spawned) {
		proc.stdin.destroy();
		proc.stdout.destroy();
		proc.stderr.destroy();
	}
});
