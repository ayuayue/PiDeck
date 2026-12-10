# v0.14.4 Release Preparation

> Status: metadata prepared only; no tag or Release has been created.
> Preparation date: 2026-12-10. Recheck the date and contents before publishing.

## Scope

- Candidate base: `69d92b169aaf30ef20fc21d713e553980517ff4a` (`dev`).
- Target version `0.14.4` follows the corrected version request. No `v0.14.4` release or tag exists yet.
- Candidate notes cover native Codex App Server sessions, startup activity, ACP todo derivation, queued prompt capacity, RPC ordering, atomic session-header repair, subagent projection, session cursor recovery and tray icons.
- This is not a narrow maintenance-only patch: native Codex App Server support adds a new protocol implementation. Review its platform and CLI prerequisites before describing the release as a small update.

## Preparation Checks

- `package.json` and `package-lock.json` are set to `0.14.4`.
- English and Chinese CHANGELOG sections and the README highlights are synchronized.
- Five release workflows include `v0.14.4` in their tag choices.
- The candidate base passed Dev Guard, native icon decoding and macOS signing policy checks before metadata changes.
- `npm run preflight -- --only release` passed, including release consistency, catalog and runtime archive checks.
- `node --test tests/syncWorkflowChoices.test.mjs` passed (9/9); `check-package-json`, release-note sync, workflow-choice sync and `git diff --check` passed.
- Full `npm run preflight`: typecheck, format and release-consistency lanes passed; unit tests failed in the current local dependency state (`Cannot find ./sessionRuntimeEquality`, followed by a stale source-shape assertion in `tests/sessionStoreChain.test.mjs`). Preflight suggests reinstalling with npm 11.6.2; this was not run because the worktree has a pre-existing lockfile edit. No test failures were waived.

## Release Blockers

1. Open issue [#700](https://github.com/ayuayue/PiDeck/issues/700) reports an unresolved 35 MB session timeline loading and viewport problem. Verify whether the candidate is acceptable with this known issue or wait for a fix and real viewport regression evidence.
2. PR [#681](https://github.com/ayuayue/PiDeck/pull/681) remains open with unresolved timeline feedback. It is not included in this candidate; do not imply it is fixed.
3. The candidate has no passing `CI / Linux unit tests (remote/SSH)` evidence yet. This is required by `docs/release-process.md` for the final candidate commit.
4. Rerun full release preflight from a clean dependency install, then run release-core E2E, timeline manual QA, and target-platform installer smoke on the final candidate.

No release tag, GitHub Release, AtomGit Release sync, or deployment was performed during preparation.
