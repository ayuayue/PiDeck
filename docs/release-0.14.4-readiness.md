# v0.14.4 Release Readiness

Status: Historical · 最后更新 2026-12-11（本次审查补登）

> 2026-12-10: Electron `dev` candidate `97a7ae144c6c894a579c8ae91e901819ded6ba31`. It is not merged to `main`, tagged, or published.

## Scope

- `0.14.4` version, lockfile, changelogs, README and release choices are synchronized.
- Windows release-gate regressions, Codex app-server branding, session atoms sandbox resolution and sidecar contracts are covered.
- #700 forward history paging, anchor restoration and large-session regression are fixed. The issue's separate 32 MiB RPC frame limit remains outside this fix and must not be closed as fully resolved.
- #681 remains unmerged and is not part of this release.

## Evidence

| Gate | Result |
| --- | --- |
| Full preflight | Candidate `97a7ae144` passed typecheck, all 18,505 tests (18,137 passed, 368 skipped, zero failed), format and release consistency; report `release-preflight/report-2026-12-10T08-31-58-048Z.json`. The worktree had one unrelated untracked user file, `.tmp-startup-plan.md`; no tracked files were dirty. |
| Core E2E and timeline regression | Release-core plus dense timeline 12/12; long-jump/settle 5/5; real-scale timeline 19/19; temporary timeline acceptance 4/4. |
| Linux remote/SSH | GitHub CI run `48505610258` succeeded for the candidate. |
| Windows installer smoke | Build Windows run `48500413546` installed and smoke-tested x64; revised-candidate Windows full shards run `48505722918` both succeeded. |
| macOS signing/notarization | Build macOS run `48500418625` passed strict arm64 and x64 signing/notarization and uploaded artifacts. |
| Dev Guard and format | Dev Guard run `48505610553`, documentation-only candidate Dev Guard run `48511626274`, and local `npm run check:format` succeeded. |

## Remaining external checks

Automated release gates and candidate artifacts are green. Before publishing, still perform the documented manual checks that require external state: installation on target platforms, real provider credentials, SSH/WSL, and first-launch macOS TCC behavior. These cannot be truthfully replaced by local automation.

If application code changes, generate a new candidate SHA and repeat the evidence collection. No tag or Release has been created in this task.
