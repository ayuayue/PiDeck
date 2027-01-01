import assert from "node:assert/strict";
import { test } from "node:test";
import { previewHistory } from "./preview-contribution-history.mjs";

test("suggests only missing edition labels with evidence, across historical issues and PRs", () => {
  const issue = (number, body, labels = []) => ({ number, body, labels: labels.map((name) => ({ name })) });
  const pr = (number, baseRefName) => ({ number, baseRefName, labels: [] });
  const nsh = "### PiDeck edition / PiDeck 版本系列\n\nPiDeck 1.x (NSH)";
  assert.deepEqual(previewHistory([
    issue(5, nsh, ["app:electron"]),
    issue(7, null),
    issue(9, nsh, ["bug"]),
    issue(13, nsh, ["app:nsh"]),
  ], [pr(6, "main"), pr(8, "dev"), pr(10, "nsh")]), [
    { kind: "issue", number: 5, action: "review", current: ["app:electron"], candidate: "app:nsh" },
    { kind: "pr", number: 6, action: "review", current: [], candidate: null },
    { kind: "issue", number: 7, action: "review", current: [], candidate: null },
    { kind: "pr", number: 8, action: "suggest", current: [], candidate: "app:electron" },
    { kind: "issue", number: 9, action: "suggest", current: [], candidate: "app:nsh" },
    { kind: "pr", number: 10, action: "suggest", current: [], candidate: "app:nsh" },
    { kind: "issue", number: 13, action: "keep", current: ["app:nsh"], candidate: "app:nsh" },
  ]);
});

test("rejects exports missing their classification fields", () => {
  assert.throws(() => previewHistory([{ number: 1, labels: [] }], []), /Invalid issue export/);
  assert.throws(() => previewHistory([], [{ number: 1, labels: [] }]), /Invalid pr export/);
});
