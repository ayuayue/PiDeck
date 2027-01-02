// node --test skill_scope.test.mjs；设置 NSH_TEST_PI_CLI 为本机 cli.js 绝对路径可测真实 RPC。
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import skillScope from "./skill_scope.mjs";

test("legacy skills are hidden only from auto selection and router description is cleaned", () => {
    const flags = [];
    let handler;
    skillScope({
        registerFlag(name) { flags.push(name); },
        on(event, fn) { assert.equal(event, "before_agent_start"); handler = fn; },
    });
    assert.deepEqual(flags, ["nsh-skill-scope"]);
    const skills = [
        { name: "pideck-doctor", description: "doctor" },
        { name: "usage-probe", description: "probe" },
        { name: "pideck-pr-hygiene", description: "pr" },
        { name: "unslop-dashboard", description: "ui" },
        { name: "pideck-design", description: "design" },
        {
            name: "magpie-skills",
            description: "The user's skills: shadcn (UI); pideck-doctor (排查 PiDeck); pideck-pr-hygiene (PR); unslop-dashboard (UI); usage-probe (用量)",
        },
    ];
    const options = { skills, sections: { skills: "stale rendered skills", other: "keep" } };
    handler({ systemPromptOptions: options });
    assert.deepEqual(options.skills.map(s => s.name), ["unslop-dashboard", "pideck-design", "magpie-skills"]);
    assert.equal(
        options.skills[2].description,
        "The user's skills: shadcn (UI); unslop-dashboard (UI)",
    );
    assert.equal(options.sections.skills, undefined);
    assert.equal(options.sections.other, "keep");
});

const cli = process.env.NSH_TEST_PI_CLI;
test("real Pi RPC applies filter inside NSH extension only, without changing global discovery", { skip: !cli }, async t => {
    const root = fs.mkdtempSync(join(tmpdir(), "nsh skill scope rpc "));
    t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
    const agent = join(root, "agent"), project = join(root, "project");
    const guard = join(root, "nsh-skill-scope.js"), observer = join(project, "observer.js");
    for (const name of ["pideck-doctor", "usage-probe", "pideck-pr-hygiene", "keep-me"]) {
        const dir = join(agent, "skills", name);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: fixture ${name}\n---\nfixture\n`);
    }
    const routerDir = join(agent, "skills", "magpie-skills");
    fs.mkdirSync(routerDir, { recursive: true });
    fs.writeFileSync(join(routerDir, "SKILL.md"), "---\nname: magpie-skills\ndescription: \"The user's skills: keep-me (Keep); pideck-doctor (Doctor); usage-probe (Probe)\"\n---\nrouter\n");
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(join(agent, "models.json"), JSON.stringify({
        providers: {
            localtest: {
                baseUrl: "http://127.0.0.1:9/v1", api: "openai-completions", apiKey: "dummy",
                models: [{ id: "fake", name: "Fake", input: ["text"], contextWindow: 64000, maxTokens: 4000 }],
            },
        },
    }));
    fs.copyFileSync(new URL("./skill_scope.mjs", import.meta.url), guard);
    fs.writeFileSync(observer, `
        import { writeFileSync } from 'node:fs';
        export default pi => {
            pi.on('before_agent_start', (event, ctx) => {
                writeFileSync('prompt-skills.json', JSON.stringify(event.systemPromptOptions.skills.map(s => [s.name, s.description])));
                ctx.shutdown();
            });
        };
    `);

    async function run(extraArgs, probePrompt) {
        const outFile = join(project, probePrompt ? "prompt-skills.json" : "commands.json");
        const script = probePrompt
            ? `{"id":"p","type":"prompt","message":"hi"}\n`
            : `{"id":"c","type":"get_commands"}\n`;
        const child = childProcess.spawn(process.execPath, [cli, "--mode", "rpc", "--offline", "--no-session",
            "--no-context-files", "--no-mcp", "--approve", "--model", "localtest/fake", ...extraArgs, "-e", observer], {
            cwd: project, timeout: 20000, windowsHide: true,
            env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root,
                PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1", TMP: root, TEMP: root, TMPDIR: root },
            stdio: ["pipe", "pipe", "ignore"],
        });
        let buf = "";
        const done = new Promise((resolve, reject) => {
            child.stdout.on("data", chunk => {
                buf += chunk.toString();
                let idx;
                while ((idx = buf.indexOf("\n")) >= 0) {
                    const line = buf.slice(0, idx).trim();
                    buf = buf.slice(idx + 1);
                    if (!line) continue;
                    try {
                        const msg = JSON.parse(line);
                        if (msg.id === "c" && msg.data) {
                            fs.writeFileSync(outFile, JSON.stringify(msg.data.commands.map(c => c.name)));
                            child.kill();
                            return;
                        }
                    } catch {}
                }
            });
            child.on("close", resolve);
            child.on("error", reject);
        });
        child.stdin.write(script);
        if (probePrompt) {
            const deadline = Date.now() + 12000;
            while (!fs.existsSync(outFile) && Date.now() < deadline) {
                await new Promise(r => setTimeout(r, 100));
            }
            child.kill();
        }
        await done;
        return JSON.parse(fs.readFileSync(outFile, "utf8"));
    }

    const plainCommands = await run([], false);
    for (const name of ["pideck-doctor", "usage-probe", "pideck-pr-hygiene", "keep-me"]) {
        assert.ok(plainCommands.includes(`skill:${name}`), `global discovery keeps ${name}: ${plainCommands}`);
    }

    const nshPromptSkills = await run(["-e", guard, "--nsh-skill-scope"], true);
    const names = nshPromptSkills.map(([name]) => name);
    for (const name of ["pideck-doctor", "usage-probe", "pideck-pr-hygiene"]) {
        assert.ok(!names.includes(name), `NSH prompt must hide ${name}: ${names}`);
    }
    assert.ok(names.includes("keep-me"));
    const routerEntry = nshPromptSkills.find(([name]) => name === "magpie-skills");
    assert.equal(routerEntry[1], "The user's skills: keep-me (Keep)");
});
