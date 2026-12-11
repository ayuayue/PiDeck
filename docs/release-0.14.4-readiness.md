# v0.14.4 Release Readiness

> 2026-12-11 progress update: the committed `dev` baseline is `a4e686f38` (including #650 and #704). Local ACP/session-startup changes remain uncommitted and are not included in this baseline. No new tag or Release was created by this documentation update.
>
> Historical verification candidate: `97a7ae144c6c894a579c8ae91e901819ded6ba31` (2026-12-10). The evidence below applies to that candidate, not automatically to the newer application code.

## Scope

- `0.14.4` version, lockfile, changelogs, README and release choices are synchronized.
- Windows release-gate regressions, Codex app-server branding, session atoms sandbox resolution and sidecar contracts are covered.
- #700 forward history paging, anchor restoration and large-session regression are fixed. The issue's separate 32 MiB RPC frame limit remains outside this fix and must not be closed as fully resolved.
- #681 remains unmerged and is not part of this release.

## Progress since the verified candidate

- #650: linked sessions inherit the parent's explicit model and thinking level (`c898894f9`, included in `a4e686f38`). Targeted linked-session tests passed 23/23, typecheck and preCommitGate passed. Installer verification is still pending; the issue remains open.
- #704 / #705: local pi automation preserves the leading plan/goal mode marker (`4b5a1246e`). The PR's Dev Guard passed before merge. This does not establish current-candidate installer or full-preflight results.
- Additional committed changes include native ACP session discovery/resume, runtime activity phases, pi-ai 1.9.1 alignment, and renderer/cache/virtual-list lifecycle improvements. These application-code changes require fresh release evidence.
- Uncommitted ACP/session-startup work must be reviewed and either included in a newly verified candidate or left out of the release. It is not recorded as shipped functionality here.

## Historical candidate evidence

| Gate | Result |
| --- | --- |
| Full preflight | Candidate `97a7ae144` passed typecheck, all 18,505 tests (18,137 passed, 368 skipped, zero failed), format and release consistency; report `release-preflight/report-2026-12-10T08-31-58-048Z.json`. The worktree had one unrelated untracked user file, `.tmp-startup-plan.md`; no tracked files were dirty. |
| Core E2E and timeline regression | Release-core plus dense timeline 12/12; long-jump/settle 5/5; real-scale timeline 19/19; temporary timeline acceptance 4/4. |
| Linux remote/SSH | GitHub CI run `48505610258` succeeded for the candidate. |
| Windows installer smoke | Build Windows run `48500413546` installed and smoke-tested x64; revised-candidate Windows full shards run `48505722918` both succeeded. |
| macOS signing/notarization | Build macOS run `48500418625` passed strict arm64 and x64 signing/notarization and uploaded artifacts. |
| Dev Guard and format | Dev Guard run `48505610553`, documentation-only candidate Dev Guard run `48511626274`, and local `npm run check:format` succeeded. |

## Remaining external checks

The historical candidate's automated gates and artifacts were green. **The current `dev` code has changed since that candidate and is not yet certified by those results.** Before publishing, freeze the intended application changes at a new candidate SHA and rerun full preflight, release-core/timeline checks, Linux remote/SSH CI and target-platform installer/signing checks against that SHA.

Also perform the documented manual checks that require external state: installation on target platforms, real provider credentials, SSH/WSL, and first-launch macOS TCC behavior. These cannot be truthfully replaced by local automation. No new full-preflight, installer, signing, tag or Release result is claimed by this progress update.
