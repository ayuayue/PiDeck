# Contributing

Thanks for your interest in contributing to PiDeck.

## Choose a version / 选择版本

| Edition / 版本 | Branch to start from and PR base / 开发与 PR 目标分支 | Checks / 验证 |
| --- | --- | --- |
| PiDeck 0.x (Electron) | [`dev`](https://github.com/ayuayue/PiDeck/tree/dev) | `npm run typecheck` and relevant tests/build |
| PiDeck 1.x (NSH) | [`nsh`](https://github.com/ayuayue/PiDeck/tree/nsh) | See the [NSH setup](https://github.com/ayuayue/PiDeck/tree/nsh/nsh-app); run `nsh check` and relevant Rust or UI tests from `nsh-app/` |

- [Open an issue / 提交反馈](https://github.com/ayuayue/PiDeck/issues/new/choose): pick the edition and copy the app version from Settings → About. For migration, side-by-side installs or updates across editions, use **Migration or coexistence**.
- Open your PR with the corresponding **base** (not `main`) and use `Refs #123` to connect it to an issue. The same issue can track both versions; say which edition your PR fixes. Confirm the base with a maintainer for shared changes; use separate PRs if each codebase needs a fix.
- A PR to the wrong base can normally be retargeted in place. If unrelated commits appear after switching base, start a new branch from the intended base and apply only your own commits. The existing `main` guard still closes outside PRs to `main`; retarget and reopen the same PR if GitHub allows it.

### Maintainer views / 维护视图

- Issues: [0.x](https://github.com/ayuayue/PiDeck/issues?q=is%3Aissue+is%3Aopen+label%3Aapp%3Aelectron) · [1.x](https://github.com/ayuayue/PiDeck/issues?q=is%3Aissue+is%3Aopen+label%3Aapp%3Ansh) · [Both](https://github.com/ayuayue/PiDeck/issues?q=is%3Aissue+is%3Aopen+label%3Aapp%3Ashared) · [Needs version](https://github.com/ayuayue/PiDeck/issues?q=is%3Aissue+is%3Aopen+label%3Aneeds%3Aversion)
- PRs: [`dev`](https://github.com/ayuayue/PiDeck/pulls?q=is%3Apr+is%3Aopen+base%3Adev) · [`nsh`](https://github.com/ayuayue/PiDeck/pulls?q=is%3Apr+is%3Aopen+base%3Ansh) · [Needs retarget](https://github.com/ayuayue/PiDeck/pulls?q=is%3Apr+label%3Aneeds%3Aretarget)
- Before enabling routing, create these repository labels in GitHub: `app:electron`, `app:nsh`, `app:shared`, `needs:version`, `needs:retarget`, `area:migration`. Land the templates, workflows and `.github/scripts/contribution-triage.mjs` on `main` first, then sync the PR routing workflow to `dev` and `nsh`—do not merge one app into the other. The workflow reads only GitHub metadata and the routing code on the default branch, never code from the PR head.
- The bot reevaluates its routing labels when the form or PR changes. To correct issue routing permanently, update the edition in the issue body. It does not close issues or retroactively scan history. Verify routing with an issue and a test PR after rollout.
- Local check: `node --test .github/scripts/contribution-triage.test.mjs .github/scripts/preview-contribution-history.test.mjs` from the repository root.

### Historical triage and linked fixes

Preview a bounded batch of past Issues and PRs without writing anything to GitHub. From the repository root:

```bash
gh issue list --repo ayuayue/PiDeck --state all --limit 100 --json number,body,labels > issues.json
gh pr list --repo ayuayue/PiDeck --state all --limit 100 --json number,baseRefName,labels > prs.json
node .github/scripts/preview-contribution-history.mjs issues.json prs.json
```

`suggest` is an unambiguous candidate with no existing edition label, `keep` already matches, and `review` needs a maintainer decision (missing evidence or conflicting labels). Old PRs to `main` are not guessed from the date. Review before applying labels in GitHub; do not commit exports containing issue bodies.

Use `Refs #123` in PRs. Put each reference on a separate line (up to five per PR). After merging into `dev` or `nsh`, the bot comments once per PR on open, unlocked, same-repository Issues with a matching edition or `app:shared`. It records the target edition, not a resolution or release. Missing or conflicting labels require manual follow-up. For a shared or migration Issue, leave it open until the other affected edition or the complete migration path is verified. A merge alone does not prove that an installer or update containing the fix has shipped.

## Electron Development Setup

Node 24.x with **npm 11.x**. `.npmrc` sets `engine-strict=true` because the npm major version
changes how the lock file is written, and other versions silently rewrite `package-lock.json`.

The failure on npm 12 is misleading: it claims `npm ci` is out of sync with the lock file and
reports `Missing: @emnapi/runtime@1.11.3 from lock file`. The lock file is fine — that is npm 12
resolving optional peers differently. Use the versions above.

```bash
npm install
npm run make-icon
npm run dev
```

Before opening a pull request, run:

```bash
npm run typecheck
npm run build
```

## Guidelines

- Keep pi itself responsible for agent behavior, tools, sessions, model calls, and context management.
- Prefer RPC integration over reimplementing pi internals.
- Avoid directly mutating pi session JSONL files.
- Keep Electron IPC narrow and typed through `src/shared`.
- Add comments for non-obvious business logic, boundary cases, and process/session state transitions.

## Commit Style

Use clear, conventional-style commits where possible:

```txt
feat: add session status bar
fix: restore active agent when switching projects
chore: update docs
```
