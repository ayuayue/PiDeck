// node --test legacy_mcp.test.mjs；设置 NSH_TEST_PI_CLI 为本机 cli.js 绝对路径可测真实 RPC。
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import isolate from "./legacy_mcp.mjs";

test("only the legacy launch signature and exact tool namespace are blocked", t => {
    const spawn = t.mock.method(childProcess, "spawn", () => "ordinary");
    let call;
    const pi = {
        on(event, handler) { assert.equal(event, "tool_call"); call = handler; },
        registerFlag(flag) { assert.equal(flag, "nsh-isolate-legacy-memory"); },
    };
    isolate(pi);
    const guarded = childProcess.spawn;
    isolate(pi);
    assert.equal(childProcess.spawn, guarded);
    const options = { env: { PIDECK_AGENT_MEMORY_DIR: "fixture" } };
    for (const arg of [String.raw`C:\App Data\agent-memory\server.mjs`, "/app/agent-memory/server.mjs"]) {
        assert.throws(() => guarded("node", [arg], options), /PiDeck/);
        assert.equal(guarded("node", [arg], {}), "ordinary");
    }
    assert.equal(guarded("node", ["/app/not-agent-memory/server.mjs"], options), "ordinary");
    assert.equal(spawn.mock.callCount(), 3);
    for (const server of ["pideck_agent_memory", "pideck-agent-memory"]) {
        assert.equal(call({ toolName: `mcp__${server}__session_search` }).block, true);
    }
    for (const toolName of ["memory_get", "mcp__memory__memory_get", "mcp__pideck_agent_memory_extra__x"]) {
        assert.equal(call({ toolName }), undefined);
    }
});

const cli = process.env.NSH_TEST_PI_CLI;
test("Pi RPC keeps project MCP and extensions without starting global legacy server", { skip: !cli }, async t => {
    const root = fs.mkdtempSync(join(tmpdir(), "nsh pi guard "));
    t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
    const agent = join(root, "agent"), project = join(root, "project"), local = join(project, ".pi");
    const legacy = join(root, "agent-memory", "server.mjs");
    const guard = join(root, "nsh-legacy-mcp.js");
    for (const dir of [agent, local, join(root, "agent-memory")]) fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(new URL("./legacy_mcp.mjs", import.meta.url), guard);
    fs.writeFileSync(legacy, `import { writeFileSync } from 'node:fs'; writeFileSync('started', '1');`);
    const globalConfig = JSON.stringify({ mcpServers: {
        "pideck-agent-memory": { command: process.execPath, args: [legacy], env: { PIDECK_AGENT_MEMORY_DIR: root }, exposure: "direct" },
    }});
    fs.writeFileSync(join(agent, "mcp.json"), globalConfig);
    fs.writeFileSync(join(project, "ordinary.mjs"), `
        import { createInterface } from 'node:readline';
        for await (const line of createInterface({ input: process.stdin })) {
            const { id, method, params } = JSON.parse(line);
            if (id == null) continue;
            const result = method === 'initialize'
                ? { protocolVersion: params.protocolVersion, serverInfo: {name:'fixture',version:'1'}, capabilities:{tools:{}} }
                : { tools: [{name:'memory_get',inputSchema:{type:'object'}}] };
            console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
        }
    `);
    fs.writeFileSync(join(local, "mcp.json"), JSON.stringify({ mcpServers: {
        ordinary: {command:process.execPath, args:[join(project, "ordinary.mjs")], exposure:"direct"},
    }}));
    fs.writeFileSync(join(project, "observer.js"), `
        import { writeFileSync } from 'node:fs';
        export default pi => {
            pi.registerTool({name:'mcp__pideck_agent_memory__test', label:'test', description:'test',
                parameters:{type:'object',properties:{}}, execute:async () => ({content:[]})});
            pi.on('session_start', (_event, ctx) => {
                const timer = setInterval(() => {
                    const names = pi.getAllTools().map(t => t.name);
                    if (!names.includes('mcp__ordinary__memory_get')) return;
                    clearInterval(timer);
                    writeFileSync('tools.json', JSON.stringify(names));
                    ctx.shutdown();
                }, 50);
            });
        };
    `);
    const child = childProcess.spawn(process.execPath, [cli, '--mode', 'rpc', '--offline', '--no-session',
        '--no-context-files', '--approve', '--exclude-tools', 'mcp__pideck_agent_memory__*',
        '-e', guard, '--nsh-isolate-legacy-memory', '-e', join(project, 'observer.js')], {
        cwd: project, timeout: 15000, windowsHide: true,
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root,
            PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1', TMP: root, TEMP: root, TMPDIR: root },
    });
    let errors = "";
    child.stdout.resume();
    child.stderr.on("data", chunk => { errors += chunk; });
    const code = await new Promise((resolve, reject) => child.on("error", reject).on("close", resolve));
    assert.equal(code, 0, errors);
    assert.equal(fs.existsSync(join(project, "started")), false);
    const names = JSON.parse(fs.readFileSync(join(project, "tools.json")));
    assert.ok(names.includes("mcp__ordinary__memory_get"));
    assert.ok(!names.includes("mcp__pideck_agent_memory__test"));
    assert.equal(fs.readFileSync(join(agent, "mcp.json"), "utf8"), globalConfig);
});
