import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyIssue, classifyPaths, planPull, triageIssue, triagePull } from "./contribution-triage.mjs";

const edition = (value) => `### PiDeck edition / PiDeck 版本系列\n\n${value}`;
const version = (value) => `### PiDeck app version / PiDeck 应用版本号\n\n${value}`;
const legacy = "## Environment\n- PiDeck 0.16.1 (installed)\n- OS: Windows (x64)\n- Electron 43.8.7 / Chrome 150.0 / Node 24.0";

function mock({ issue, pr, files = [], refs = {} } = {}) {
  const calls = [];
  const comments = [];
  const labels = (item) => item.labels.map((label) => label.name);
  const subject = pr ?? issue;
  const github = {
    paginate: (get, args) => get(args),
    rest: {
      issues: {
        get: async ({ issue_number }) => {
          if (issue_number === 7) return { data: issue };
          if (refs[issue_number]) return { data: refs[issue_number] };
          throw Object.assign(new Error("not found"), { status: 404 });
        },
        addLabels: async ({ labels: added }) => {
          calls.push(["add", ...added]);
          subject.labels.push(...added.map((name) => ({ name })));
        },
        removeLabel: async ({ name }) => {
          calls.push(["remove", name]);
          subject.labels = subject.labels.filter((item) => item.name !== name);
        },
        listComments: async ({ issue_number }) => comments.filter((comment) => comment.issue_number === issue_number),
        createComment: async ({ issue_number, body }) => {
          comments.push({ id: comments.length + 1, issue_number, body, user: { login: "github-actions[bot]" } });
          calls.push(["comment"]);
        },
        updateComment: async ({ comment_id, body }) => {
          comments.find(({ id }) => id === comment_id).body = body;
          calls.push(["update-comment"]);
        },
      },
      pulls: {
        get: async () => ({ data: pr }),
        listFiles: async () => files.map((filename) => ({ filename })),
        update: async ({ state }) => {
          pr.state = state;
          calls.push(["state", state]);
        },
      },
    },
  };
  const context = { repo: { owner: "ayuayue", repo: "PiDeck" }, issue: { number: 7 }, payload: { action: "opened" } };
  return { github, context, calls, comments, labels: () => labels(subject) };
}

const pull = (base, attrs) => ({
  state: "open", base: { ref: base }, head: { sha: "example" }, author_association: "CONTRIBUTOR", labels: [], changed_files: 1, ...attrs,
});

test("recognizes form editions, ambiguous development versions, and legacy feedback", () => {
  assert.equal(classifyIssue(edition("PiDeck 1.x (NSH)")), "nsh");
  assert.equal(classifyIssue(edition("PiDeck 0.x (Electron)")), "electron");
  assert.equal(classifyIssue(edition("Both versions / 两个版本")), "shared");
  assert.equal(classifyIssue(`${edition("Not sure / 不确定")}\r\n${version("1.0.0-beta.1")}`), "nsh");
  assert.equal(classifyIssue(legacy), "electron");
  assert.equal(classifyIssue("## Environment\n- PiDeck 0.1.0\n- Architecture: NSH"), "nsh");
  assert.equal(classifyIssue(version("0.1.0")), null);
  assert.equal(classifyIssue(`${edition("PiDeck 1.x (NSH)")}\n${legacy}`), null);
  assert.equal(classifyIssue(`### Logs\n\n\`\`\`text\n${version("1.0.0")}\n\`\`\`\n\nPi 1.0.0`), null);
});

test("labels an existing issue in place, prompts only once, and preserves unrelated labels", async () => {
  const issue = { state: "open", labels: [{ name: "bug" }], body: "Broken" };
  const env = mock({ issue });
  await triageIssue(env.github, env.context);
  await triageIssue(env.github, env.context);
  assert.deepEqual(env.labels(), ["bug", "needs:version"]);
  assert.equal(env.comments.length, 1);
  issue.body += `\n${version("0.16.1")}`;
  await triageIssue(env.github, env.context);
  assert.deepEqual(env.labels(), ["bug", "app:electron"]);
  assert.equal(issue.state, "open");
});

test("checks PR paths conservatively, including both sides of a rename", () => {
  assert.equal(classifyPaths([{ filename: "nsh-app/a.ts", previous_filename: "src/renderer/a.ts" }]), "shared");
  assert.equal(classifyPaths([{ filename: "docs/readme.md" }]), null);
  assert.equal(classifyPaths([{ filename: "nsh-app/a.ts" }], false), null);
  assert.deepEqual(planPull({ base: "main", association: "OWNER", paths: "electron" }), {
    edition: "electron", expectedBase: "dev", closeMain: false, wrongBase: false,
  });
});

test("preserves the main guard, recommends nsh and clears retarget when reopened on nsh", async () => {
  const pr = pull("main");
  const env = mock({ pr, files: ["nsh-app/a.ts"] });
  await triagePull(env.github, env.context);
  assert.equal(pr.state, "closed");
  assert.deepEqual(env.labels(), ["app:nsh", "needs:retarget"]);
  assert.match(env.comments[0].body, /base 改成 `nsh`/);
  pr.base.ref = "nsh";
  pr.state = "open";
  env.context.payload.action = "reopened";
  await triagePull(env.github, env.context);
  assert.equal(pr.state, "open");
  assert.deepEqual(env.labels(), ["app:nsh"]);
  assert.equal(env.comments.length, 1);
  assert.match(env.comments[0].body, /未发现分流冲突/);
});

test("wrong dev/nsh target gets a nudge without closure; shared docs are not misrouted", async () => {
  const pr = pull("dev");
  const env = mock({ pr, files: ["nsh-app/a.ts"] });
  await triagePull(env.github, env.context);
  assert.equal(pr.state, "open");
  assert.deepEqual(env.labels(), ["app:electron", "needs:retarget"]);
  assert.match(env.comments[0].body, /base 改成 `nsh`/);
  const docs = mock({ pr: pull("nsh"), files: ["docs/readme.md"] });
  docs.context.payload.action = "synchronize";
  await triagePull(docs.github, docs.context);
  assert.deepEqual(docs.labels(), ["app:nsh"]);
  assert.equal(docs.comments.length, 0);
});

test("linked issue mismatch produces one warning, without editing or closing the issue", async () => {
  const env = mock({ pr: pull("dev", { body: "Refs #42\nRefs #43\nRefs #999" }), files: ["src/renderer/a.ts"], refs: {
    42: { labels: [{ name: "app:nsh" }] },
    43: { labels: [{ name: "app:shared" }] },
  } });
  await triagePull(env.github, env.context);
  await triagePull(env.github, env.context);
  assert.equal(env.comments.length, 1);
  assert.match(env.comments[0].body, /Issue #42/);
  assert.doesNotMatch(env.comments[0].body, /#43|#999/);
  assert.deepEqual(env.calls, [["add", "app:electron"], ["comment"]]);
});

test("merge notes are scoped, idempotent, and never close linked issues", async () => {
  const issue = (name, attrs = {}) => ({ state: "open", labels: [{ name }], ...attrs });
  const env = mock({ refs: {
    10: issue("app:nsh"), 11: issue("app:shared"), 12: issue("app:electron"),
    13: issue("app:nsh", { locked: true }), 14: issue("app:shared", { pull_request: {} }),
    123: issue("app:shared"),
  } });
  const pr = pull("nsh", { number: 7, merged: true, state: "closed", body: [
    "<!-- Use Refs #123. -->", "<!--", "Refs #123", "-->", "```", "Refs #123", "```", "Not Refs #123",
    "Refs #10", "Refs #11", "Fixes #12", "Refs #13", "Refs #14",
  ].join("\n") });
  env.context.payload = { action: "closed", pull_request: pr };
  await triagePull(env.github, env.context);
  await triagePull(env.github, env.context);
  assert.deepEqual(env.comments.map((c) => c.issue_number), [10, 11]);
  assert.match(env.comments[0].body, /#7 .*`nsh`.*1.x \(NSH\)/);
  assert.deepEqual(env.calls, [["comment"], ["comment"]]);
});

test("no merge note for ordinary closures, main, or closed/missing issues", async () => {
  const env = mock({ refs: { 10: { state: "closed" }, 11: { state: "open", labels: [{ name: "app:shared" }] } } });
  for (const [base, merged, body] of [["dev", false, "Refs #11"], ["main", true, "Refs #11"], ["dev", true, "Refs #10\nRefs #99"]]) {
    env.context.payload = { action: "closed", pull_request: pull(base, { merged, number: 7, body }) };
    await triagePull(env.github, env.context);
  }
  assert.deepEqual(env.calls, []);
});
