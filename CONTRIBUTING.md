# Contributing

Follow the implementation and test conventions when contributing code. Coding agents also follow the repository rules. [Coding and test standards](docs/CODING-STANDARDS.md) · [AGENTS.md](AGENTS.md)

Read the architecture before changing package boundaries or shared behavior. [ARCHITECTURE.md](ARCHITECTURE.md)

## Workflow

1. Check the branch and existing changes with `git status --short --branch`. When work is running in parallel, use `git worktree list` and confirm which checkout and paths each task owns. Coordinate before editing a path already in use. Use a dedicated branch and worktree from the agreed base when the task needs sustained isolation.
2. Define the expected outcome, affected packages or targets, and how to verify the change. Read the relevant architecture and follow an existing implementation in the owning package.
3. Format changed Go files with `gofmt` and run the applicable [local verification](#local-verification). Review the diff and run `git diff --check`.
4. Stage and commit by explicit path after checking for concurrent edits. Keep each [commit](#commits) independently verifiable and revertible. Before pushing, check the destination branch and verify that the outgoing commits belong to the task. Follow the [code review process](#code-review) for pull requests.
5. Report the commands run, their results, and any relevant coverage gaps.

### Local verification

Start with the smallest check that exercises the change. Replace `<package>` with a package path such as `./internal/workbench` and `<TestRegexp>` with a pattern matching the relevant tests.

| Change | Local verification |
| --- | --- |
| Documentation | Check facts, links, and `git diff --check`. |
| Go behavior, including shared behavior | Run `go test <package> -run '<TestRegexp>' -count=1` for the changed package and directly affected callers. |
| Workbench UI | Run the relevant package tests. Use `go tool nsgo test -run '<TestRegexp>' ./internal/workbench -- -count=1` when the test needs NSGo catalog or build-tag setup. |
| Package boundaries, desktop build tags, or file size rules | Run `go test ./internal/architecture -count=1`. |
| Application text or translations | Run `go test ./internal/apptext -count=1`. |
| Platform-specific build or packaging behavior | Build the affected target only. For example, `go tool nsgo build -target windows_x64 -installers=false` checks the Windows application build. See [development and packaging](docs/DEVELOPMENT.md) for platform commands. |
| Web target or desktop embedding | Use `go tool nsgo build -target web` to check the Web target. Use `go run ./scripts web` when you need the compressed Web assets embedded in the current desktop host. |

Run NSGo build/check/test commands serially in one checkout. A Windows build writes and removes a temporary `.syso` in the module root, and the Web packaging script regenerates `webassets/site/`. Separate worktrees and CI jobs have separate output directories.

[CI](.github/workflows/ci.yml) runs the repository-wide NSGo checks and short test suite, the platform build matrix, and the Brotli WebAssembly budget on pushes and pull requests for `nsgo`. Run repository-wide checks or all-platform builds locally only when the task explicitly calls for them.

## Code review

Native app pull requests target `nsgo` on GitHub. AtomGit `main` receives changes from that branch. [Mirror workflow](.github/workflows/sync-atomgit.yml)

### PR description

Copy this outline into the pull request.

```markdown
## Change
<!-- Describe the problem and expected behavior. Link a related issue if available. -->

## Impact
<!-- List affected packages and targets. Note overlapping work, compatibility changes, migration, and rollback when applicable. -->

## Verification
<!-- List commands or manual steps, results, and coverage gaps. Include the platform and screenshots when they help verify a UI change. -->
```

### Review and merge

1. Confirm the scope and target branch. Read the full diff and the relevant callers. If another change
   touches the same behavior or contract, agree on the merge order and review how the changes interact.
2. Trace the normal entry point and the affected failure, cancellation, retry, and compatibility paths.
   Check package boundaries and state ownership. For changes to file access, credentials, subprocesses,
   or remote access, inspect validation and permissions at the point of use.
   [Architecture](ARCHITECTURE.md) · [Coding and test standards](docs/CODING-STANDARDS.md)
3. Check that the verification covers what changed. A bug regression test should reproduce the failure
   on the base and pass with the fix. Reproduce a finding or rerun focused checks when the evidence leaves
   a gap. [Local verification](#local-verification)
4. Give each finding a file and line, a triggering scenario, and its impact. Request changes for defects,
   violated repository rules, or missing evidence for changed behavior. Label optional improvements as suggestions.
5. Maintainers merge once blocking findings are resolved and CI passes for the current revision. After
   new commits or conflict resolution, the author updates the verification and the reviewer rechecks the
   affected findings. If related work lands on `nsgo`, verify the combined behavior against the updated base.
   [NSGo CI](.github/workflows/ci.yml)

## Driving the real app (optional)

NSGo 0.3.0 ships an automation server: an agent can press, type, scroll, screenshot and read the running app's windows the way a user would. It is a development tool, not part of the product.

```sh
# terminal A: the app, with automation on
go tool nsgo dev -automation

# terminal B or your agent: the MCP server that drives it
pi mcp add nsgo -- go tool nsgo mcp     # claude mcp add nsgo -- go tool nsgo mcp
```

This repository ships both ends of the agent tooling, so a trusted checkout needs no setup:
`.pi/mcp.json` registers the `nsgo` MCP server (pi loads it once the project is trusted), and
`.pi/skills/nsgo/SKILL.md` points at the NSGo app skill inside the module `go.mod` pins, so the API
facts follow the version we build against instead of a copy that drifts. Other harnesses still
register the server themselves: `claude mcp add nsgo -- go tool nsgo mcp`.

`go tool nsgo mcp` uses the `dev -automation` session running in this directory, or starts one with the same flags and stops it when the client leaves. Only automation builds carry it, and only tools on this machine holding `.nsgo/automation.yaml` can connect.

The app's own tools ride along: `pideck_state` reads the open session, the page and the counts; `pideck_open_page` opens a workbench page; `pideck_seed_turns` fills a transcript without asking pi. They are registered in `internal/workbench/automation_tools.go` and are a no-op in release builds, so a test can call the same handlers through `automation.Call` instead of pressing its way to a state.

Two cautions. It drives the app with real data: a real `~/.pi`, real projects, and a real pi process that spends tokens if a step sends a prompt — drive UI-only flows, or point `PIDECK_V2_HOME` at a scratch folder. And saving a Go file reloads the app, which invalidates every `view:` reference the snapshot printed.

## Commits

Use the [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) format `<type>(<scope>): <中文一句话>`.
The type is what puts a change into the generated changelog; a subject without one is invisible there.

| type | 用于 |
| --- | --- |
| `feat` | 用户可见的新能力 |
| `fix` | 修好的缺陷 |
| `perf` | 更快或更省 |
| `refactor` | 不改行为的重写 |
| `docs` | README、docs 与注释 |
| `test` | 只动测试 |
| `build` / `ci` | 构建、依赖、流水线 |
| `chore` | 其余杂务 |
| `style` | 只动格式 |
| `revert` | 撤销已有提交 |

Scope is a stable English area name (`workbench`, `client`, `remote`, `apptext`, `import`, `ci`, `deps`,
`docs`); drop it when a change spans areas. Mark a breaking change with `!` after the type and explain it in
a `BREAKING CHANGE:` footer. One commit holds one verifiable, revertable unit.

Generate the changelog from those prefixes:

```sh
npx changelogithub --output CHANGELOG.md   # needs a logged-in `gh` or GITHUB_TOKEN
```

`changelogithub.config.json` decides which types reach the output and how the sections are titled. The command
only writes a file: it creates no tag and no release.
