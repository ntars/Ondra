[简体中文](README.md) | [English](README_EN.md)

# Ondra (空谷)

**Let AI become anyone you long to see through Ondra — a lost loved one, someone out of reach, or any fictional character — with companionship that lasts and all data kept on your machine. Built for left-behind children, empty-nest elders and everyone who is lonely, Ondra is the answer to the companionship economy and the silver economy.**

Most "AI companion" products are a chat box plus a persona prompt. The persona is re-described every turn, memory means stuffing history into the context window, and emotion is an adjective. None of them accumulate, and all reset with a new session. Ondra is not another chatbot: it lets AI become the person you want to see, and that relationship grows with every conversation instead of starting over.

Technically, companionship is split into **separately engineered mechanisms**: emotion as a state variable with inertia, memory as a chained pipeline, and context as a budgeted assembly. The UI only reads state projected by plugins; capabilities, pages and services are all provided by plugins, and the implementations of emotion and memory can be replaced by third parties. All data stays on your machine — no account, no back end, no uploaded privacy.

That value is immediate for left-behind children, empty-nest elders and others who are lonely: a companion that understands you better over time, while the data stays at home. This is Ondra's answer to the loneliness economy, the companionship economy and the silver economy.

![Status](https://img.shields.io/badge/status-alpha-fb8500?style=flat-square)
[![Version](https://img.shields.io/badge/version-3.0.0--alpha.23-8957e5.svg?style=flat-square)](#)
[![GitHub license](https://img.shields.io/github/license/ntars/Ondra?style=flat-square)](./LICENSE)
[![Flutter](https://img.shields.io/badge/Flutter-desktop-02569B.svg?style=flat-square&logo=flutter&logoColor=white)](https://flutter.dev/)
[![Local](https://img.shields.io/badge/data-local--only-2ea44f.svg?style=flat-square)](#)
[![Tests](https://img.shields.io/badge/tests-96%20passing-2ea44f.svg?style=flat-square)](#)

---

## 1. Name and Positioning

**Name**: 空谷 Ondra. The application name (window title, web title, about page) uses the full form; the UI brand block uses the short form 空谷 because the sidebar is only 200 wide.

**One-line positioning**: Let AI become anyone you long to see through Ondra — a lost loved one, someone out of reach, or any fictional character — with lasting companionship and all data kept on your machine; for left-behind children, empty-nest elders and everyone who is lonely, Ondra is the answer to the loneliness economy, the companionship economy and the silver economy.

**Repository description**: `空谷 Ondra：让 AI 变成你想见的任何人——逝去的亲人、见不到的人或任意虚拟角色，长期陪伴且数据只留本机；面向留守儿童与空巢老人，孤独经济、陪伴经济与银发经济方案。 | Ondra: turn AI into anyone you long to see, with lasting companionship and all data kept on your own machine.`

**Topics** (20, English only): `affective-computing` `ai-companion` `ai-persona` `companionship` `dart` `desktop-app` `elderly-care` `emotional-ai` `emotion-model` `flutter` `llm` `local-first` `local-llm` `long-term-memory` `offline-ai` `plugin-architecture` `privacy-first` `silver-economy` `text-to-speech` `typescript`

| Item | Value |
|---|---|
| Version | 3.0.0-alpha.23 |
| Status | Internal alpha: macOS builds and runs, web builds, Windows builds but the release package does not yet bundle the runtime |
| Platforms | macOS (runs) · Web (builds) · Windows (builds, in progress) |
| Repository | <https://github.com/ntars/Ondra> |
| License | Apache-2.0 / MIT (layered by directory) |

**No back end, no invented data.** The list shows exactly as many plugins as exist; memory, sessions, backups and logs show empty states when there is no source, never a set of plausible-looking sample rows. The screenshots below use a fixed demo fixture that is off by default and documented as such.

---

## Screens

Every image below is a real render of the web build in **light mode** at a 1440×900 viewport: headless Chrome straight out of the page, no compositing, no retouching. The conversation, memories, sessions and backups in them are a **fixed demo fixture used only for screenshots** (`?demo=1`, off by default) — nobody's real data. The same code inside the desktop app shows real readings from `~/.ondra`.

Three columns are the shape of the interface: navigation (200) · current page (480+) · the conversation with them (280, collapsible). Collapse the right column and the middle one widens; collapse the left one and a rounded button in the top-left corner brings it back.

![Status: memory and session counts, vitals, three monitoring sources](docs/images/en/ui-status.png)

**Status** — the landing page. The middle column is their "now": memory points, sessions, backups, enabled plugins, plus vitals (memory settled rate, emotion intensity, context budget, backup freshness) and three monitoring sources (conversation, plugin events, host events). With no data source the four counters show `0` and one line of explanation rather than invented numbers. "Kernel assembly: clean" counts degraded items in this boot — whether the kernel is up is a different question from which model provider you picked.

![Memory graph: memory points rendered as neurons](docs/images/en/ui-memory.png)

**Memory graph** — memory is not a search box but a graph: nodes are facts, edges are the clues that led to them. The side panel gives the selected node's source counts, links, salience and last recall. The page reads a projection view only; when the store cannot be opened it says exactly that instead of drawing fake nodes.

![History: saved conversations](docs/images/en/ui-history.png)

**History** — session archives at a glance, one entry per conversation with message count and update time, replayable down to the original lines. An empty list stays empty and the copy tells you where the first session will come from.

![Plugins: the bundled plugin list, grouped by origin](docs/images/en/ui-plugins.png)

**Plugins** — the capability boundary lives here: 18 entries grouped by origin (`cordis/` host, `ondra-core/` UI layer, local models, web pages, chat column, persona, memory …), each with version, one-line responsibility and a "bundled" marker. What can be switched off and what cannot is stated on the page, not buried in a config file.

![Backup: local snapshots, timeline and deduplicated usage](docs/images/en/ui-backup.png)

**Backup** — local snapshots, never uploaded: a timeline grouped by day, a storage bar that separates on-disk from what dedupe saved and the raw total, auto backup with 12 / 24 / 48 retention (oldest go first), and an explicit list of what a backup holds and withholds (no plugin code, no kernel assembly layer, no keys). SQLite is copied consistently; a restore needs the maintenance flow that pauses the kernel.

![Transfer: four exits for memory, persona and preferences](docs/images/en/ui-transfer.png)

**Transfer** — memory, persona pack, preferences and full data, all as plaintext files you place yourself; the same memory never grows two copies, and a backup JSON is written before any import.

![Guide: how to use it in three minutes](docs/images/en/ui-guide.png)

**Guide** — five sections shipped in the product: what the three columns are, how to start a conversation, how memory forms, what plugins decide, and who holds the data.

![Logs: conversation log, the extraction chain line by line](docs/images/en/ui-log-dialog.png)

**Conversation log** — each turn's reasoning, tool calls and extraction results land line by line: how many lines came in, what extraction returned, which fact settled, how many parts and tokens the context assembly used. When a turn goes wrong, start here instead of guessing.

![Logs: plugin log, calls and timeouts](docs/images/en/ui-log-plugin.png)

**Plugin log** — every request, return and timeout, tagged with the plugin name. Which link is slow and which is degraded is visible without reading code.

![Logs: system log, boot and self-check](docs/images/en/ui-log-system.png)

**System log** — host and runtime state: which plugins the kernel assembled at boot, whether the store opened, whether the model gateway is ready, whether this boot degraded anything. On a clean start the page is quiet — which is exactly what it should look like.

---

## 2. Overview

### 2.1 Background

Most "AI companion" products are a chat box plus a persona prompt. The persona is re-described every turn, memory means stuffing history into the context window, and emotion is an adjective. None of them accumulate, and all reset with a new session.

### 2.2 The problem

Break companionship into **separately engineered mechanisms**: emotion as a state variable with inertia, memory as a pipeline, context as a budgeted assembly — and let third parties replace any of them as plugins.

### 2.3 Approach

The UI is a runtime client, not a plugin framework. There is exactly one plugin system (Cordis), and exactly one layer between UI and plugins: **projection**. Pages read projected state and never hold plugin internals.

### 2.4 Suitable for

- Local desktop companion apps whose data must not leave the machine;
- Architectures where third parties should be able to replace memory or emotion implementations;
- Reusing one plugin code base across desktop and mobile.

### 2.5 Not suitable for

- Multi-user accounts and cloud sync: data is local and there are no accounts;
- Turnkey public services: there is no back end;
- Full mobile experience: the three-column layout degrades to drawers on narrow screens, which is a non-goal.

### 2.6 Strengths and limitations

| Strength | Evidence |
|---|---|
| Everything is a plugin | Capabilities, pages and services all come from plugins; the core cannot be disabled but its implementations can be replaced |
| Data provably local | Routes through the local gateway `127.0.0.1:3425` by default, with no key and no external calls |
| Content-addressed backups | A second snapshot with identical content adds 0 bytes (measured locally) |
| Single UI exit | Pages never hard-code colours or sizes; everything comes from `lib/design/` |
| Honest empty states | With no data it says "emotion has not settled yet", not "waiting for a data source" |

| Limitation | Scope | Mitigation |
|---|---|---|
| Sandbox disabled on macOS | Cannot ship on the Mac App Store | Distribute a `.dmg` directly; documented in README and build script |
| No subprocess on web | The right pane cannot reach the local kernel and says so | Use the desktop build |
| Narrow screens are a non-goal | iOS / Android degrade to drawers | Preview targets only |
| Keychain write not implemented | Model keys come from environment variables | Inject `DEEPSEEK_API_KEY` / `MAGPIE_API_KEY` |

---

## 3. Core Features

| Feature | Trigger | Result |
|---|---|---|
| Three-column shell | Launch | 200 sidebar + 480 content + 280 chat, 960×600 content area |
| Right-pane chat | Send a message | Spawns `dsh --profile ondra`, JSON-RPC over stdio, routed to the local gateway |
| Plugin page | Open "Plugins" | Merges 18 bundled entries with 85 from the assembly layer; toggles apply on next kernel connection |
| Memory map | Open "Memory" | Reads `memory_fact` / `memory_link` from `~/.ondra/user/ondra.db`, laid out deterministically by id hash |
| History | Open "History" | Reads the kernel session store, titles from the first user message, newest activity first |
| Backups and timeline | Open "Backups" | Content-addressed snapshots; the timeline takes the window, wheel / arrow keys to travel, `⏎` restore, `esc` exit |
| Memory import/export | Open "Transfer" | Exports Markdown / JSON, imports really write to the database with id + text dedup |
| Status panel | Open "Status" | Three vitals, two emotion axes, three logs, gateway probe, kernel assembly check |
| Local deployment | Settings → "Model base" | Finds `llama-server`, downloads GGUF, starts/stops it, polls `/v1/models` |
| Web browsing | Allow-listed open request | System WKWebView platform view, no sidebar entry |

---

## 4. Core Characteristics

### 4.1 Everything is a plugin

The UI implements no capability. `ondra-core/` ships by default and cannot be disabled, `ondra-extensions/` can be toggled, `ondra-custom/` is user-installed; `cordis/` is the host, not a plugin.

### 4.2 Emotion is a state variable, not an adjective

Emotion carries inertia: the previous turn influences this one instead of being re-described. The two axes show settled values, and with no data they say "not settled yet".

### 4.3 Memory is a pipeline, not a vector store

Capture, distillation, deduplication, decay, recall and injection are one chain; every link is a separate plugin that can be replaced or disabled.

### 4.4 Context has a budget

Frozen prefix + incremental injection + budget packing. Reassembling the system prompt every turn multiplies cost, and freezing the prefix is the answer for the cost-sensitive part.

### 4.5 Content-addressed backups

`~/.ondra/backups` holds an object store and snapshot manifests only. Identical content is stored once: 32 files / 437 KB locally, with a second snapshot adding 0 bytes.

### 4.6 Boot-order self-healing

The kernel's thirty-odd plugins turn "unavailable" when a dependency is missing, and the loader applies them concurrently. `ondra-boot-settle` restarts the ones that raced ahead once dependencies are truly ready: measured startup degradation went **55 → 0**.

---

## 5. Design Details and Engineering Trade-offs

The full reasoning lives in [docs/design-notes.md](docs/design-notes.md) (Chinese); key decisions:

| Decision | Rationale |
|---|---|
| No system title bar, content exactly 960×600 | Each column has its own header; a system title bar would make two. `frameRect(forContentRect:)` converts content size to frame to avoid 32pt shrinkage |
| Paper with radius 12 and a 4px gap | The 4px gap is the entire sense of translucency: desktop shows through the seam. The paper must be opaque or seam and surface blur together |
| Four right-pane states on one width track | Collapse / expand / enter immersion / leave immersion can reverse mid-flight; the collapsed pane stays in the tree to keep scroll position and drafts, with `ExcludeFocus` blocking the keyboard |
| Local gateway magpie by default | No external calls; `apiKeyEnv` must be non-empty or the manual route fails at credential resolution |
| Toggle plugins by editing YAML comments | The assembly layer is the kernel's only entry; writes keep a `.bak` and rename a temp file into place |
| Restore overwrites but never deletes | "Not in the snapshot" may mean it did not exist or was out of scope; a `preRestore` snapshot is taken first |
| Font not committed | The MiSans subset licence forbids modification and redistribution; it can be generated locally, otherwise the app falls back to system fonts |

---

## 6. Technology Stack and Dependencies

| Layer | Technology | Version constraint |
|---|---|---|
| UI | Flutter (desktop + web) | Dart SDK ^3.14.0 |
| Plugin framework | Cordis (`@deepseek-ai/cordis`) | 4.1.0, vendored, MIT |
| Kernel | dsh (`@deepseek-ai/dsh`) | Global install, subprocess JSON-RPC over stdio |
| Plugin source | TypeScript | Under `~/.ondra/dsh/profiles/ondra` |
| Local storage | SQLite (read via `/usr/bin/sqlite3 -json`) | No native package |
| Model gateway | magpie (OpenAI-compatible) | `127.0.0.1:3425` |
| Tests | `flutter test` | 96 cases |

Full third-party disclosure (including fonts and icons) is in [NOTICE](NOTICE).

---

## 7. Installation and Deployment

### 7.1 Requirements

| Item | Requirement | Purpose |
|---|---|---|
| Flutter | 3.32+ (Dart 3.14+) | Desktop and web builds |
| Xcode | Full install | macOS build |
| Node.js | 18+ | Kernel and plugins |
| llama.cpp | Optional, `brew install llama.cpp` | Local model deployment |

### 7.2 Install and run

```sh
git clone https://github.com/ntars/Ondra.git
cd Ondra && flutter pub get
flutter run -d macos
```

### 7.3 Direct download

Installers for all three platforms live in [Releases](https://github.com/ntars/Ondra/releases), with `SHA256SUMS.txt`:

| Platform | File | Notes |
|---|---|---|
| macOS (Apple Silicon) | `Ondra-3.0.0-alpha.23-macos-arm64.dmg` | The `.zip` holds the same `.app` |
| Windows (x64) | `Ondra-3.0.0-alpha.23-windows-x64.zip` | Unzip, then run `ondra.exe`; extract the whole folder |
| Android | `Ondra-3.0.0-alpha.23-android-arm64.apk` | Regular phones; `-universal.apk` adds 32-bit and emulators |

Verify with `shasum -a 256 -c SHA256SUMS.txt`. None of the three is properly signed; see the release notes for bypassing each OS prompt.

### 7.4 Build and distribute

```sh
# macOS: a universal binary (x86_64 + arm64) straight from this machine
flutter build macos --release
# → build/macos/Build/Products/Release/空谷 Ondra.app
ditto -c -k --norsrc --noextattr --keepParent "空谷 Ondra.app" Ondra-macos.zip
hdiutil create -volname "空谷 Ondra" -srcfolder "空谷 Ondra.app" -ov -format UDZO Ondra-macos.dmg

# Android: 18.6 MB for arm64 alone, 52.7 MB for every ABI
flutter build apk --release --target-platform android-arm64

# Web: static output, cannot reach the local kernel
flutter build web --release     # → build/web
```

`ditto` must use `--norsrc --noextattr`. `--sequesterRsrc` stuffs extended attributes into `__MACOSX/`,
which lands hundreds of `._*` leaf files on the unpacking side; WinRAR and some extractors then flag the archive as corrupt.

**Windows can only be built on Windows** (no MSVC cross-compilation), via `.github/workflows/release.yml`:
Actions → Release build → Run workflow, then grab `ondra-windows` from Artifacts.

Four hard constraints: App Sandbox off (needed to spawn a local subprocess), no native plugins, the GUI locates `dsh` itself, and a separate data directory (`DSH_HOME=~/.ondra/dsh`).

### 7.5 Upgrade and uninstall

Upgrade: replace the `.app`, leave the data directory alone. Uninstall: delete the app and `~/.ondra/` (sessions, memory, backups, logs) — irreversible, so export a backup first.

### 7.6 Containerisation

A desktop app is not containerised; the web build is static output that can be hosted anywhere, but cannot reach the local kernel.

---

## 8. Quick Start

```sh
flutter run -d macos            # desktop: can spawn dsh, the right pane really talks
flutter run -d chrome           # browser preview: no subprocess, the right pane reports it honestly
tool/dev.sh                     # dev preview on 9060 with hot reload (r / R / q)
```

To get real replies on desktop:

```sh
npm i -g @deepseek-ai/dsh       # kernel
export DEEPSEEK_API_KEY=sk-...  # model key
```

Expected result: the boot screen shows "空谷 · 记得住，也帮得上", then the three-column shell; ten sidebar items switch pages; the right pane returns text and usage after sending a message.

Debug parameters (web only): `?page=plugins`, `?settings=1`, `?boot=hold`.

---

## 9. Configuration

| Key | Type | Default | Required | Purpose |
|---|---|---|---|---|
| `DEEPSEEK_API_KEY` | env | none | yes for chat | Model key |
| `MAGPIE_API_KEY` | env | `local-loopback` injected by the app | no | Local gateway credential; empty breaks the manual route |
| `DSH_HOME` | env (injected into subprocess) | `~/.ondra/dsh` | no | Kernel data directory |
| `ONDRA_DSH_HOME` | env | none | no | Overrides `DSH_HOME` |
| `--dart-define` | build flag | none | no | Compile-time constants |

Locations: `~/.ondra/user/ondra.db` (memory), `~/.ondra/dsh/` (sessions and assembly), `~/.ondra/backups/` (snapshots), `~/.ondra/logs/transport.log`, `ondra-code.log`, `window.log`.

Hot update: plugin toggles take effect on the next kernel connection; a running process does not re-read YAML, and the UI says so.

---

## 10. API and Module Reference

| Interface | Form | Note |
|---|---|---|
| `plugin.json` | manifest | Fields: `id` / `layer` / `closable` / `owner` / `provides` / `depends` |
| Plugin id rule | naming | `ondra-` prefix with hyphens; Dart files stay snake_case |
| Injection | `ctx.inject([...], cb)` | Callback injection runs when all services are ready; plain `inject` does not block on unprovided services |
| Projection | `*_client.dart` | The only layer between UI and plugins |
| Module registration | `OndraModule` | One module = one sidebar item + one page, registered in `ondra-ui/ui/registry.dart` |
| Kernel protocol | JSON-RPC over stdio | Subprocess `dsh --profile ondra` with handshake and message stream |

---

## 11. Repository Layout

```text
Ondra/
├── lib/
│   ├── main.dart                 single entry: persona / plugin list → kernel → runApp
│   ├── app/                      root widget, window capability, version, debug port
│   ├── design/                   colours, radius, spacing, theme, page frame, primitives
│   └── plugins/                  every capability is a Cordis plugin
│       ├── cordis/               framework (4.1.0, vendored)
│       ├── dsh-base/             kernel
│       ├── ondra-core/           bundled, not closable (UI under ondra-ui/)
│       ├── ondra-extensions/     bundled, closable
│       └── ondra-custom/         user-installed
├── macos/                        native window entry (no title bar, 960×600)
├── assets/                       brand, personas, icons
├── docs/                         design-notes.md, platforms.md
├── tool/                         dev.sh, icons.sh, subset_font.sh, typecheck_plugins.sh
└── test/                         96 tests
```

---

## 12. Performance

Measured locally on macOS:

| Item | Result | Condition |
|---|---|---|
| Startup degradation entries | 55 → 0 | After `ondra-boot-settle`; 18 plugins restarted |
| Backup deduplication | second snapshot added 0 bytes | 32 files / 437 KB, identical content |
| Memory import dedup | two imports added 0, skipped 10 | 10 memories / 55 source passages |
| Tests | 96 passing | `flutter test` |
| Plugin loading | 75 / 76 | The one failure needs `node:net` port probing |

Not measured: frame rate, memory footprint, cold start. No numbers are published before benchmarks exist.

---

## 13. Security and Privacy

- **No external network by default**: chat routes through the local gateway `127.0.0.1:3425`.
- **Credentials excluded from backups**: `.credentials.yaml` is explicitly out of scope, as are `logs/`, `cache/`, `tmp/` and `node_modules/`.
- **Cost of a disabled sandbox**: spawning a local subprocess and reading the user directory requires it, so the app ships directly and not via the Mac App Store.
- **Allow-listed browsing**: `ondra-browser` opens only allow-listed addresses and has no sidebar entry.
- **Third-party plugins are trusted code**: they run in-process and are not sandboxed.
- **Reporting**: see [SECURITY.md](SECURITY.md).

---

## 14. Compatibility

| Platform | Status | Note |
|---|---|---|
| macOS | builds, runs | Sandbox off; no title bar; 960×600 |
| Web | builds | Full UI, no subprocess |
| Windows / Linux | project generated | Window sizing not yet pushed to native entry; features unaffected |
| iOS / Android / HarmonyOS | project generated | Three columns degrade to drawers; non-goal form factor |

Runtime: Flutter 3.32+ / Dart 3.14+; the kernel needs Node.js 18+. Missing fonts fall back to PingFang / Hiragino Sans GB / Microsoft YaHei / Source Han Sans.

---

## 15. Known Issues and Limitations

### 15.1 Known issues

| Issue | Scope | Workaround | Tracking |
|---|---|---|---|
| Model keys only via environment | Keychain writing is unfinished | `export DEEPSEEK_API_KEY=...` | Platform layer pending |
| Web cannot reach the kernel | Right pane unusable in browsers | Use the desktop build | By design |
| Five plugins call `schema.register()` outside `ctx.effect` | Would collide on restart | Not in the restart list today | Logged |
| Narrow-screen degradation | Limited mobile experience | Preview only | Unscheduled |

### 15.2 Unimplemented features

| Feature | Reason | Status |
|---|---|---|
| Keychain storage | Needs platform layer | Planned |
| Native window sizing on Windows / Linux | Needs per-platform entry | Planned |
| `asr` / `vision` plugins | Privacy and manifest dependencies missing | Unscheduled |
| Multi-user and cloud sync | Conflicts with the local-data positioning | Not planned |

---

## 16. Changelog

Follows Keep a Changelog and semantic versioning.

### [3.0.0-alpha.23] - 2026-11-29

- Added: R3 remote kernel transport (`remote_transport`) for iOS and "phone driving a desktop"; the web build reports it honestly as unavailable.
- Added: local model warm-up (`ModelWarmupController` + `tool/warmup.mjs`) so the first turn does not pay the cold-start cost.
- Added: host capability probe (`OndraPlatformCapabilities`); embedded-browser style abilities stop scattering `Platform.is*` checks.
- Added: assembly-time security audit (`tool/runtime_security.mjs`) restoring sandbox / approval / permission files clobbered by `[dsh-purge]`.
- Added: debug chat probe and per-platform build evidence in `docs/kernel-replication-evidence.md`.
- Added: `docs/features.md` capability/licence/degradation register, `docs/decisions/D-001`–`D-010`, and `PROGRESS.md` phase state.
- Fixed: `Toast` overlay left a pending `Timer` after dispose.
- Fixed: stale "system keychain" strings left in `en.json` while the UI says local credential file.
- Tests: desktop cases now use `TargetPlatformVariant` instead of mutating `debugDefaultTargetPlatformOverride` (Flutter 3.50 foundation invariant).
- Tests: 589 `flutter test` cases passing (4 skipped), `flutter analyze` clean; 25 Node suite cases passing.

---

### [3.0.0-alpha.22] - 2026-11-18

- Changed: front end rewritten in Flutter; three-column shell, paper layer and four right-pane states complete.
- Added: `ondra-boot-settle` boot-order patch; startup degradation 55 → 0.
- Added: content-addressed backups and the timeline view; second snapshot adds 0 bytes.
- Added: memory import/export (Markdown / JSON) with real writes and double dedup.
- Added: plugin page merging 18 bundled entries with 85 assembly entries.
- Tests: 96 `flutter test` cases passing.

---

## 17. Roadmap

| Item | Target version | Status |
|---|---|---|
| Keychain storage and key management | 2.0.0-beta | Planned |
| Windows release package bundling the runtime (assembly and cache in workflow) | 2.0.0-beta | In progress |
| Native window entry for Windows | 2.0.0-beta | In progress |
| Native window entry for Linux | 2.0.0-beta | Planned |
| Wrap five `schema.register()` calls in `ctx.effect` | 2.0.1 | Planned |
| End-to-end memory pipeline visualisation | 2.1.0 | Planned |
| Frame-rate and cold-start benchmarks | 2.1.0 | Planned |

All non-commitments.

---

## 18. Contributing

- Environment: Flutter 3.32+ / Dart 3.14+ / Node.js 18+.
- Three checks: `flutter analyze`, `flutter test`, `tool/typecheck_plugins.sh`.
- Branches: `main` stays buildable; work on `feat/` or `fix/`.
- Commit messages: `<type>(<scope>): <subject>`, scope from `ui` / `plugin` / `core` / `design` / `docs`.
- New plugins need `plugin.json`, a README and a dependency entry in the assembly layer.
- Full process in [CONTRIBUTING.md](CONTRIBUTING.md); community expectations in [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
- Contributors and their scopes of responsibility: [CONTRIBUTORS.md](CONTRIBUTORS.md) (Chinese).

---

## 19. Copyright and License

Copyright © 2024-2026 星玖工作室 Ntarstudio. Licensed under Apache-2.0 / MIT.

| Path | License |
|---|---|
| `lib/plugins/ondra-core/` `ondra-extensions/` `ondra-custom/` `dsh-base/` | Apache-2.0 |
| `lib/app/` `lib/design/` `lib/main.dart` `tool/` `test/` | MIT |
| `assets/brand/` `assets/personas/` `assets/icons/` and the brand UI | All rights reserved |

`lib/plugins/cordis/` is a vendored copy of Cordis 4.1.0, MIT licensed, copyright its authors, not covered by this repository's layered licensing.

The names 空谷, Ondra, 星玖工作室 and Ntarstudio belong to the studio; the code licence grants no trademark rights. Copyleft components (GPL / LGPL / AGPL / MPL) are not permitted.

---

## 20. NOTICE and Open-Source Compliance

Third-party summary:

| Component | Purpose | License |
|---|---|---|
| Cordis 4.1.0 | Plugin framework (vendored) | MIT |
| dsh kernel | Chat and tool calls | Per upstream |
| Flutter runtime dependencies | UI and rendering | BSD-3-Clause |
| lucide icons | UI icons | ISC |
| MiSans subset | Chinese glyphs (not committed, optional) | MiSans font licence |

Full inventory, font restrictions and trademark terms are in [NOTICE](NOTICE).

---

## Related Files

- Platform support matrix: [`docs/platforms.md`](./docs/platforms.md)
- Feature list: [`docs/features.md`](./docs/features.md)
- Design notes: [`docs/design-notes.md`](./docs/design-notes.md)
- Kernel replication evidence: [`docs/kernel-replication-evidence.md`](./docs/kernel-replication-evidence.md)
- Architecture decision records (from D-001, 10 in total): [`docs/decisions/D-001.md`](./docs/decisions/D-001.md)
- Three-platform scenario audit: [`docs/audits/2026-11-22-three-platform-scenario-audit.md`](./docs/audits/2026-11-22-three-platform-scenario-audit.md)
- Progress: [`PROGRESS.md`](./PROGRESS.md)
- Contributing: [`CONTRIBUTING.md`](./CONTRIBUTING.md) · Contributors: [`CONTRIBUTORS.md`](./CONTRIBUTORS.md)
- Code of conduct: [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md) · Security policy: [`SECURITY.md`](./SECURITY.md)
- Licence layering and routing: [`LICENSING.md`](./LICENSING.md) · Third-party components: [`NOTICE`](./NOTICE)
- Chinese version: [`README.md`](./README.md)
