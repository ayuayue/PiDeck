import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyIssue } from "../../.github/scripts/contribution-triage.mjs";
import { nshFeedbackUrl, NSH_KNOWN_ISSUES_URL } from "../ui/nshFeedback.ts";

test("NSH feedback opens a draft with only app and platform metadata recognized by triage", () => {
  const draft = new URL(nshFeedbackUrl("1.0.0-beta.1+local", "windows", "10.0.22631"));
  assert.equal(draft.origin + draft.pathname, "https://github.com/ayuayue/PiDeck/issues/new");
  assert.deepEqual([...draft.searchParams.keys()], ["body"]);
  const body = draft.searchParams.get("body");
  assert.match(body, /- PiDeck 1\.0\.0-beta\.1\+local\n- Architecture: NSH\n- OS: Windows 10\.0\.22631$/);
  assert.equal(classifyIssue(body), "nsh");
});

test("feedback omits invalid inputs and does not guess the build version", () => {
  for (const [platform, name] of [["darwin", "macOS"], ["linux", "Linux"]]) {
    const draft = new URL(nshFeedbackUrl(undefined, platform));
    assert.match(draft.searchParams.get("body"), new RegExp(`- OS: ${name}$`));
  }
  const draft = new URL(nshFeedbackUrl("1.0.0\nsecret", "C:\\Users\\private", "my-host"));
  assert.match(draft.searchParams.get("body"), /- PiDeck unknown/);
  assert.doesNotMatch(draft.searchParams.get("body"), /secret|private|my-host|- OS:/);
});

test("known issues include both NSH and shared reports, not Electron-only issues", () => {
  const known = new URL(NSH_KNOWN_ISSUES_URL);
  assert.equal(known.origin + known.pathname, "https://github.com/ayuayue/PiDeck/issues");
  assert.equal(known.searchParams.get("q"), 'is:issue is:open label:"app:nsh","app:shared"');
});
