# PiDeck architecture

PiDeck has one Go program with two hosts. The desktop host owns pi, native Codex and ACP processes, files, Git, terminals and the HTTP service. Android, iOS and Web run the client host and use that HTTP API. Both hosts render with NSGo.

## Package boundaries

Dependencies point down this list. A package may import a package below it when the table allows it; sibling hosts never import each other.

| Package | Role | Local dependencies |
| --- | --- | --- |
| module root | NSGo bootstrap, platform-specific `Root`, window frame and shutdown | `client`, `crashlog`, `locales`, `workbench` |
| `scripts` | Build and packaging commands, with the shared application version as fallback | `appinfo` |
| `cmd/pideck` | Command-line client for the desktop host's loopback workflow endpoint | standard library |
| `locales` | App languages, native permission prompts and dependency translation registration | `locales/fr`, `locales/ja`, `locales/ko`, `locales/ru`, `locales/zhhant` |
| `locales/fr`, `locales/ja`, `locales/ko`, `locales/ru`, `locales/zhhant` | Language-specific translations supplied to NSGo dependency catalogs | none |
| `internal/client` | Android, iOS, Web and desktop mobile preview | `alerts`, `assets`, `appinfo`, `apptext`, `remotewire`, `viewkit`, `viewkit/brands` |
| `internal/workbench` | Desktop application and loopback server | shared packages, `sessionimport`, `schedule`, `orchestration`, `orchstore` |
| `internal/mobilehost` | Headless pi host inside the optional Android Linux runtime; no UI or desktop services | `appinfo`, `apptext`, `remotewire` |
| `internal/sessionimport` | External transcript readers and pi JSONL writer | `apptext` |
| `internal/alerts` | Notification sounds: embedded sounds, default per moment, one decoded player | `assets`, NSGo |
| `internal/officedoc` | Read-only words and cells of .docx and .xlsx files | standard library |
| `internal/viewkit` | Display helpers shared by the hosts | `apptext`, `viewkit/brands`, NSGo |
| `internal/viewkit/brands` | the mark of a provider, model or agent, drawn from the embedded monochrome set | NSGo |
| `internal/crashlog` | Crash reports | `appinfo` |
| `internal/remotewire` | JSON transport types | standard library |
| `internal/relaywire` | pairing link for the outbound relay | standard library |
| `internal/relay` | WebSocket relay pairing one desktop and one phone | `relaywire` |
| `internal/schedule` | cron parsing and occurrence calculation | standard library |
| `internal/orchestration` | Desktop delegated-task state, frozen execution configuration, cancellation and dispatch budgets | standard library |
| `internal/orchstore` | Desktop orchestration SQLite snapshots, profile revisions and exclusive host ownership | `orchestration`, existing SQLite driver |
| `internal/apptext` | language selection and embedded catalogs | standard library |
| `internal/appinfo` | application version | standard library |
| `assets`, `extensions`, `webassets` | embedded resources and Web asset adapter | acyclic |

`cmd/pideck-mobile-host` builds the headless Linux service used by the optional Android local build. `android/runtime` owns Linux, child processes and runtime installation; `android/local/RuntimeControlView.java` exposes an app-private native status/control component to NSGo. `scripts/build_android_local.py` packages that component and a non-exported Android service into the ARM64 sideload APK. It embeds only a runtime manifest endpoint; the service downloads the bounded manifest and ZIP on first installation, verifies size and SHA-256, then extracts the environment. The Go client still uses HTTP for all host operations and does not execute processes. The original companion APK additionally owns Android accessibility. Both runtime APIs bind loopback, require separate per-start credentials and reject browser origins. Runtime installation replaces only its environment, keeping workspaces, pi configuration and sessions separate. Local mode persistence keeps remote connection details and excludes transient local tokens from remote history. iOS and Web do not contain the runtime.

`cmd/pideck-relay` builds a self-hosted relay, and `infra/relay-worker` is the same protocol
as a Cloudflare Worker (the recommended deployment: no server, no fixed IP). Neither is part
of the desktop or phone binaries. The relay copies bytes only: the desktop's TLS lives inside the
tunnel, so the relay never reads the token or a session.

`internal/architecture/structure_test.go` is the executable version of this table. Every package under `internal/` needs an explicit rule there. Add the rule and this table together before introducing a package. NSGo's generated `.nsgo` caches may sit beside an example; they are outside the source scan.

The workbench and client are separate application hosts. `client` must not import `workbench`, `sessionimport`, desktop services, SQLite, or process execution. Pure matching algorithms and DTOs move to packages below both hosts.

## Desktop platform isolation

Every Go file in `internal/sessionimport` and every production Go file in `internal/workbench` starts with a `//go:build` constraint that excludes `js`, `android`, and `ios`. Use this constraint for files shared by all desktop targets.

```go
//go:build !js && !android && !ios
```

`sessionimport` is desktop-only as a package, so its test helpers need the same tag as its production files. Workbench tests may omit it while every production file is excluded together. Shared code belongs in `remotewire`, `schedule`, `apptext`, `viewkit`, `appinfo` or `assets`, with its own platform restrictions. The structure test checks all source files, including files excluded by the current host build. A Windows-only test run therefore cannot hide a Web or phone build break.

`internal/client` is the code WebAssembly may contain. A desktop UI import there is a boundary violation even if an individual build currently tolerates it.

## State and concurrency

Signals are the source of truth for observable state. Each fact has one owner:

* `turn.running()` decides whether a turn is running.
* Session files, config and pi responses own their respective values. PiDeck keeps its config in app data and writes pi sessions into pi's default session directory, so other pi clients share the same files. ACP archives are a projection of backend state.
* Views may read signals; they do not own or mutate durable application state while constructing a tree.
* Read a signal inside `ContentFunc`, `StyleFunc`, `When`, `Count` or another reactive callback when it should update. A `Get()` in a one-shot component constructor captures one value.
* Use `Untracked()` in handlers only when intentionally avoiding a dependency.
* Do work outside the UI thread. Return to the graph with `cx.Post`; use `cx.Now()` for durations users experience.
* Keep keyed controls stable across rerenders. A selection or expansion state belongs to the domain object keyed by an ID, not an ephemeral component instance.

## Package and file organization

Keep bootstrap in the module root and application logic in `internal/`. `assets` and `extensions` own their embedded files. Commit the embedding Go sources under `webassets/`. The generated `webassets/site/` directory stays outside source control.

Create packages around a stable capability, protocol or host boundary. Keep private state private; move files inside a package when they share the same state and lifecycle. Export a type only when another package genuinely needs it.

Do not add generic `util`, `common`, `models`, `helpers` or `global` packages. A helper belongs next to its caller or in a narrowly named package such as `schedule`.

Split by responsibility, not by declaration count. Suggested names are:

* `*_state`, `*_events`, `*_actions`, `*_engine` for behavior and lifecycle.
* `ui_<area>` plus `_header`, `_list`, `_dialog`, `_row` for visual regions.
* `<source>` and `convert` for adapters and shared conversion.
* `<protocol>_wire` and `<domain>_types` for transport and domain contracts.

A production Go file may not exceed 800 lines; a test file may not exceed 1000. Aim to split before 400 lines when two recognizable responsibilities appear. Do not create one function per file.

## APIs and data formats

External interfaces such as pi session JSONL, `models.json`, the remote API and backups use JSON. Use YAML for human-maintained configuration when PiDeck defines the format. Follow the storage and migration requirements when touching existing formats. [Persistence and compatibility](docs/CODING-STANDARDS.md#持久化与兼容)

## Tests and commands

Follow the test conventions and select verification commands for the affected targets. [Test conventions](docs/CODING-STANDARDS.md#测试) · [Local verification](CONTRIBUTING.md#local-verification)
