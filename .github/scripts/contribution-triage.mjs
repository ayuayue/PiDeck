const APP = {
  electron: "app:electron",
  nsh: "app:nsh",
  shared: "app:shared",
};
const NEEDS_VERSION = "needs:version";
const NEEDS_RETARGET = "needs:retarget";
const ISSUE_MARKER = "<!-- pideck:issue-version -->";
const PR_MARKER = "<!-- pideck:pr-routing -->";

// Only read headings and metadata outside fenced code; logs often contain unrelated versions.
function visibleLines(body) {
  let fence;
  return (body ?? "").split(/\r?\n/).filter((line) => {
    const token = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (token && token[1][0] === fence[0] && token[1].length >= fence.length && !token[2].trim()) fence = null;
      return false;
    }
    if (token) fence = token[1];
    return !fence;
  });
}

function versionLine(version) {
  const match = version.match(/^v?([01])\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.+-]+)?$/);
  if (!match) return null;
  if (match[1] === "1") return "nsh";
  // The unpublished NSH development builds used 0.1.0 too.
  return match[2] === "1" && match[3] === "0" ? null : "electron";
}

export function classifyIssue(body) {
  const selected = new Set();
  const detected = new Set();
  let section = "";
  for (const line of visibleLines(body)) {
    const heading = line.match(/^ {0,3}#{1,6}\s+(.*?)\s*$/);
    if (heading) {
      section = heading[1];
      continue;
    }
    const value = line.trim();
    if (section === "PiDeck edition / PiDeck 版本系列") {
      if (value === "PiDeck 0.x (Electron)") selected.add("electron");
      if (value === "PiDeck 1.x (NSH)") selected.add("nsh");
      if (value === "Both versions / 两个版本") selected.add("shared");
    } else if (section === "PiDeck app version / PiDeck 应用版本号") {
      const app = versionLine(value);
      if (app) detected.add(app);
    } else if (section === "Environment") {
      const electron = /^- Electron \S+ \/ Chrome \S+ \/ Node \S+$/.test(value);
      const nsh = /^- Architecture: NSH$/i.test(value);
      if (electron) selected.add("electron");
      if (nsh) selected.add("nsh");
      const app = versionLine(value.match(/^- PiDeck (\S+)(?: \([^)]*\))?$/)?.[1] ?? "");
      if (app) detected.add(app);
    }
  }
  const hints = selected.size ? selected : detected;
  return hints.size === 1 ? [...hints][0] : null;
}

export function classifyPaths(files, complete = true) {
  if (!complete) return null;
  let electron = false;
  let nsh = false;
  for (const file of files) {
    for (const path of [file.filename, file.previous_filename].filter(Boolean)) {
      if (path.startsWith("nsh-app/")) nsh = true;
      if (/^(?:src\/(?:main|preload|renderer)\/|electron\.vite\.config\.)/.test(path)) electron = true;
    }
  }
  return nsh && electron ? "shared" : nsh ? "nsh" : electron ? "electron" : null;
}

export function planPull({ base, association, paths }) {
  const edition = base === "dev" ? "electron" : base === "nsh" ? "nsh" : paths;
  const expectedBase = paths === "nsh" ? "nsh" : paths === "electron" ? "dev" : null;
  const closeMain = base === "main" && !["OWNER", "COLLABORATOR"].includes(association);
  const wrongBase = Boolean(expectedBase && expectedBase !== base && (base !== "main" || closeMain));
  return { edition, expectedBase, closeMain, wrongBase };
}

function referencedIssues(body, standalone = false) {
  // Don't treat the PR template example or code samples as references.
  const lines = visibleLines((body ?? "").replace(/<!--[\s\S]*?(?:-->|$)/g, ""));
  const pattern = standalone
    ? /^ {0,3}(?:refs?|fix(?:es)?|clos(?:e|es)|resolv(?:e|es))\s+#([1-9]\d{0,8})\s*$/gi
    : /(?:^|\s)(?:refs?|fix(?:es)?|clos(?:e|es)|resolv(?:e|es))\s+#([1-9]\d{0,8})\b/gi;
  const refs = lines.flatMap((line) => Array.from(line.matchAll(pattern), (match) => Number(match[1])));
  return [...new Set(refs)].slice(0, 5);
}

async function syncLabels(github, id, current, managed, desired) {
  const existing = new Set(current.map((label) => label.name));
  const add = desired.filter((name) => !existing.has(name));
  if (add.length) await github.rest.issues.addLabels({ ...id, labels: add });
  for (const name of managed) {
    if (!existing.has(name) || desired.includes(name)) continue;
    try {
      await github.rest.issues.removeLabel({ ...id, name });
    } catch (error) {
      if (error.status !== 404) throw error;
    }
  }
}

async function note(github, id, marker, message, { once = false, onlyExisting = false } = {}) {
  const comments = await github.paginate(github.rest.issues.listComments, { ...id, per_page: 100 });
  const current = comments.find(({ user, body }) => user?.login === "github-actions[bot]" && body?.startsWith(marker));
  const body = `${marker}\n${message}`;
  if (current) {
    if (!once && current.body !== body) {
      const { owner, repo } = id;
      await github.rest.issues.updateComment({ owner, repo, comment_id: current.id, body });
    }
  } else if (message && !onlyExisting) {
    await github.rest.issues.createComment({ ...id, body });
  }
}

export async function triageIssue(github, context) {
  const id = { ...context.repo, issue_number: context.issue.number };
  const { data: issue } = await github.rest.issues.get(id);
  if (issue.state !== "open" || issue.pull_request) return;
  const edition = classifyIssue(issue.body);
  await syncLabels(github, id, issue.labels, [...Object.values(APP), NEEDS_VERSION], [edition ? APP[edition] : NEEDS_VERSION]);
  if (!edition) {
    await note(github, id, ISSUE_MARKER,
      "感谢反馈！请在正文补充「设置 → 关于」中的 PiDeck 应用版本；不用另开 Issue。 / Please edit this issue (not a new issue) and add the app version shown in Settings → About.\n\n```markdown\n### PiDeck app version / PiDeck 应用版本号\n\n在这里填应用版本号 / Replace with your app version\n```",
      { once: true });
  }
}

async function recordMerge(github, context) {
  // Use the event snapshot, not later edits to the merged PR body.
  const pr = context.payload.pull_request;
  const base = pr?.base.ref;
  if (!pr?.merged || !["dev", "nsh"].includes(base)) return;
  const edition = base === "dev" ? APP.electron : APP.nsh;
  const version = base === "dev" ? "0.x (Electron)" : "1.x (NSH)";
  for (const number of referencedIssues(pr.body, true)) {
    const id = { ...context.repo, issue_number: number };
    const issue = await github.rest.issues.get(id).then(({ data }) => data, (error) => {
      if (error.status !== 404) throw error;
    });
    if (!issue || issue.pull_request || issue.state !== "open" || issue.locked) continue;
    const editions = issue.labels.map(({ name }) => name).filter((name) => Object.values(APP).includes(name));
    if (editions.length !== 1 || ![edition, APP.shared].includes(editions[0])) continue;
    await note(github, id, `<!-- pideck:merged-pr:${pr.number} -->`,
      `关联 PR #${pr.number} 已合入 \`${base}\`（PiDeck ${version}）。该版本尚需验证，合并不代表已经发布。\n\nRelated PR #${pr.number} merged into \`${base}\` (PiDeck ${version}). Verification pending; this is not a release notice.`,
      { once: true });
  }
}

export async function triagePull(github, context) {
  if (context.payload.action === "closed") return recordMerge(github, context);
  const issueId = { ...context.repo, issue_number: context.issue.number };
  const pullId = { ...context.repo, pull_number: context.issue.number };
  const { data: pr } = await github.rest.pulls.get(pullId);
  const base = pr.base.ref;
  if (pr.state !== "open" || !["main", "dev", "nsh"].includes(base)) return;
  const files = await github.paginate(github.rest.pulls.listFiles, { ...pullId, per_page: 100 });
  const paths = classifyPaths(files, files.length === pr.changed_files);
  const plan = planPull({ base, association: pr.author_association, paths });
  if (plan.closeMain) {
    // Preserve the existing main guard. A newer retarget/head edit must be handled on its own event.
    const { data: latest } = await github.rest.pulls.get(pullId);
    if (latest.state !== "open" || latest.base.ref !== base || latest.head.sha !== pr.head.sha ||
        !planPull({ base, association: latest.author_association, paths }).closeMain) return;
    await github.rest.pulls.update({ ...pullId, state: "closed" });
  }

  const messages = [];
  if (plan.closeMain || plan.wrongBase) {
    const target = plan.expectedBase ? `建议把 base 改成 \`${plan.expectedBase}\`。` : "请按改动内容选择 base。";
    messages.push(`${plan.closeMain ? "外部贡献者的 PR 不直接进入 `main`，已按原规则关闭。" : "PR 目标分支可能选错了。"}${target}经典版 → \`dev\`，新版 → \`nsh\`；共用文档或不确定时先请维护者确认。`);
    messages.push("如 GitHub 允许，改 base 后重新打开同一 PR，以保留讨论；若差异混入无关提交，请从正确分支重新应用自己的提交。\n\nPlease use `dev` for Electron changes or `nsh` for NSH changes. See [Contributing](https://github.com/ayuayue/PiDeck/blob/main/CONTRIBUTING.md).");
  }
  const baseEdition = base === "dev" ? "electron" : base === "nsh" ? "nsh" : null;
  if (baseEdition && !plan.wrongBase) {
    for (const number of referencedIssues(pr.body)) {
      try {
        const { data: issue } = await github.rest.issues.get({ ...context.repo, issue_number: number });
        if (issue.pull_request) continue;
        const editions = issue.labels.map(({ name }) => name).filter((name) => Object.values(APP).includes(name));
        const other = baseEdition === "nsh" ? APP.electron : APP.nsh;
        if (editions.length === 1 && editions[0] === other) messages.push(`关联的 Issue #${number} 属于另一版本，请确认是否选错 base 或关联编号。 / Linked issue #${number} targets the other edition.`);
      } catch (error) {
        if (error.status !== 404) throw error;
      }
    }
  }
  await syncLabels(github, issueId, pr.labels, [...Object.values(APP), NEEDS_RETARGET], [
    ...(plan.edition ? [APP[plan.edition]] : []),
    ...(plan.closeMain || plan.wrongBase ? [NEEDS_RETARGET] : []),
  ]);
  if (messages.length) await note(github, issueId, PR_MARKER, messages.join("\n\n"));
  else if (context.payload.action === "edited" || context.payload.action === "reopened" || context.payload.action === "synchronize") {
    await note(github, issueId, PR_MARKER, "当前未发现分流冲突。 / No current routing conflict.", { onlyExisting: true });
  }
}
