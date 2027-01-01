// Offline preview: no GitHub connection, comments, edits or label writes.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { classifyIssue } from "./contribution-triage.mjs";

export function previewHistory(issues, pulls) {
  if (!Array.isArray(issues) || !Array.isArray(pulls)) throw new Error("Expected two arrays exported by gh issue list and gh pr list");
  return [...issues.map((item) => ["issue", item]), ...pulls.map((item) => ["pr", item])]
    .map(([kind, item]) => {
      if (!Number.isSafeInteger(item.number) || item.number < 1 || !Array.isArray(item.labels) ||
          (kind === "issue" ? !Object.hasOwn(item, "body") : typeof item.baseRefName !== "string")) {
        throw new Error(`Invalid ${kind} export: expected number, labels and ${kind === "issue" ? "body" : "baseRefName"}`);
      }
      const labels = item.labels.map(({ name }) => name);
      const current = labels.filter((label) => ["app:electron", "app:nsh", "app:shared"].includes(label));
      const issueBody = item.body ?? "";
      if (kind === "issue" && typeof issueBody !== "string") throw new Error("Invalid issue body");
      const edition = kind === "issue" ? classifyIssue(issueBody) : item.baseRefName === "dev" ? "electron" : item.baseRefName === "nsh" ? "nsh" : null;
      const candidate = edition ? `app:${edition}` : null;
      const matches = candidate && current.length === 1 && current[0] === candidate;
      const action = matches ? "keep" : current.length || !candidate ? "review" : "suggest";
      return { kind, number: item.number, action, current, candidate };
    }).sort((a, b) => a.number - b.number);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [issues, pulls] = process.argv.slice(2);
    if (!issues || !pulls) throw new Error("Usage: node .github/scripts/preview-contribution-history.mjs issues.json prs.json");
    const read = (path) => JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
    console.log(JSON.stringify(previewHistory(read(issues), read(pulls)), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
