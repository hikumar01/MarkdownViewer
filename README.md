# Markdown Viewer

Read local documentation, browse a project folder, and make quick edits without
uploading files or opening a full IDE. A Tauri desktop app with a Rust backend,
TypeScript frontend, and the OS WebView.

## Features

- Read GitHub-flavored Markdown: tables, task lists, strikethrough, footnotes,
  links and sanitized inline HTML.
- Render Mermaid diagrams locally as SVG; invalid diagrams retain readable
  source/error feedback rather than breaking the document.
- Read Shiki-highlighted code with both light/dark palettes, horizontal scrolling
  and a **Copy** button on highlighted blocks.
- Show relative local images from the document's folder with loading/broken-image
  states; production CSP excludes remote image/font origins.
- Open files through the native picker, drag-and-drop, native association or
  validated `markdownviewer:///absolute/path` deep links (confirmed before
  opening); additional CLI instances forward a supported path to the running app.
- Open folders through the native picker (Cmd/Ctrl+Shift+O), directory drop,
  or File → Open Recent, which closes a document from outside the folder
  (asking to save edits first); close one with Cmd/Ctrl+Shift+W.
- Navigate a collapsible, virtualized explorer with hidden files, internal
  symlinks, recursive name search, and independently scrolling rows.
- View/edit UTF-8 `.txt` and extensionless text literally; unsupported files stay visible.
- Opt into Markdown split editing or full-width plain-text editing; Save/Save As
  explicitly. Closing, opening another document or quitting with unsaved edits
  asks Save, Don't Save or Cancel.
- Use Back/Forward, relative Markdown links, TOC, Find, and light/dark themes.
- Follow heading anchors, inspect external-link URL tooltips, and launch HTTP(S)
  links in the system browser rather than navigating the app shell.
- Reload clean documents after native file-change events with 300 ms debouncing
  and reading-position preservation; external changes do not replace dirty text,
  and Save asks before overwriting them. Unsaved edits survive a crash or forced
  quit and are offered back at the next launch.
- Use an H1–H6 scroll-spy TOC and case-insensitive Find with match counts/navigation.
- Follow OS appearance or pin Light/Dark; a hashed pre-paint bootstrap minimizes
  theme flash.
- Resume the last document; reopening a folder restores its expansion and
  selection; retain recent files/folders and window bounds. File → Open Recent
  lists up to ten files and five folders.
- Return to where you were reading in each of the last 100 documents, across
  navigation and restarts.
- Clear recents, reset preferences, forget granted locations or reset all app
  data from **Maintenance** (app menu on macOS, File menu elsewhere).
- Menu items that don't apply are greyed out rather than hidden; on macOS,
  About shows the version and the commit it was built from.

Use **Cmd** on macOS and **Ctrl** on Windows. The
[product guide](docs/product-overview.md) includes detailed workflows, benefits,
limits and the [shortcut reference](docs/product-overview.md#keyboard-shortcuts).

One active document and one independent explorer root; no autosave, cloud sync,
remote document fetching, or telemetry. The app is not a filesystem sandbox.
See [features and limits](docs/product-overview.md) and [security](#security).

## Documentation vs. implementation

The product overview describes the implemented baseline. The architecture guide
preserves accepted design rationale and states implementation status explicitly.
The backlog retains future feature specifications and open decisions; a proposed
bundle, shortcut or package is not a shipped feature merely because it appears
in those documents.

```mermaid
flowchart LR
    Open["File or folder"] --> Rust["Rust validates local access"]
    Rust --> View["Markdown or literal text"]
    View --> Read["Read, search and navigate"]
    Read --> Edit["Optional edit"]
    Edit --> Save["Explicit save to disk"]
```

## Prerequisites

Target desktops are **macOS and Windows**. Do not infer a supported minimum OS or
resource benchmark from framework defaults; validate the release on its target
OS/WebView. Installed users do not need Node.js, Python, or a Rust toolchain.

For contributors:

| Tool | Project version / source of truth | Install |
|---|---|---|
| Rust and Cargo | Rust 1.100.1, pinned by `app/rust-toolchain.toml`; Cargo must also run | [rustup](https://rustup.rs) (fetches the pinned toolchain) |
| Node.js | 26.15.0 or newer; `.node-version` selects the project version | [nodejs.org](https://nodejs.org) or a version manager such as NVS |
| pnpm | Exactly 12.28.0 from `package.json` `packageManager` | `npm install -g pnpm@12.28.0`, or Corepack where installed (Node 25+ no longer bundles it) |
| Python | 3.8+ for setup and setup tests; no third-party Python packages | [python.org](https://python.org) |

macOS needs Xcode Command Line Tools (`xcode-select --install`). Windows needs
MSVC C++ Build Tools, a Windows SDK and WebView2; setup reports these requirements
but does not certify their installation. See the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

## Setup

Run commands from the repository root. Select the installed Node runtime first;
for NVS:

```bash
nvs use 26.15.0
python3 setup.py --check
python3 setup.py
```

On Windows, use `python` instead of `python3` if appropriate.

Setup reads runtime/package-manager pins, validates tools/platform requirements,
runs `pnpm install --frozen-lockfile`, fetches locked Rust dependencies from
`app/`, and builds fresh assets into `dist/`. It does **not** silently skip the
build because old output exists. Dependency downloads can require network access.

Missing user-level tools are not installed unless explicitly requested:

```bash
python3 setup.py --install-tools
```

That option can install Rust via rustup or pinned pnpm through Corepack/npm and
therefore can change user-level tooling. Node and native platform prerequisites
must be installed/selected separately. `--check` does not install dependencies.
Rustup may download a missing pinned toolchain when a Rust check invokes it.

### Manual preparation

```bash
pnpm install --frozen-lockfile
cargo fetch --locked --manifest-path app/Cargo.toml
pnpm build
```

Frontend assets must exist before standalone Cargo commands embed the application
context. Do not run `pnpm build` concurrently with a native build: Vite replaces
`dist/` while Tauri reads it.

## Develop

```bash
pnpm dev
```

Tauri starts Vite on port 1420 and opens the native application. Frontend edits
hot-reload; Rust changes rebuild the app.

To debug, use the tool for each side:

- **TypeScript and UI:** View → Developer Tools (Cmd+Option+I on macOS,
  Ctrl+Shift+I on Windows/Linux) or right-click → Inspect Element opens the
  Web Inspector: DOM, CSS, console, network, and TypeScript sources with
  breakpoints. It cannot see Rust code. Both exist only in debug builds such as
  `pnpm dev`; release builds have no inspector.
- **Rust:** `eprintln!` output appears in the terminal running `pnpm dev`. To
  step through Rust, attach a native debugger (lldb, or CodeLLDB in VS Code) to
  the running `markdownviewer` process.

To also expose the Vite frontend to other devices on a trusted local network:

```bash
pnpm dev:host
```

This uses `app/tauri.host.conf.json` to pass `--host 0.0.0.0` to Vite, not
Tauri. Open `http://<your-computer-IP>:1420` from another device; firewall
settings may need to allow access. The desktop app still connects to localhost.
Use ordinary `pnpm dev` to keep the server local-only. Network browser access
does not provide native filesystem/dialog features. Anyone who can reach the
port can read the project's source files through the dev server (Vite still
refuses files outside the repository, `.git` and `.env*`), so do not use it on
shared or public Wi-Fi.

`pnpm dev:frontend` starts only the browser frontend. Filesystem/native workflows
need Tauri and will not work in an ordinary browser without the test stubs.

## Verify

```bash
python3 -m unittest discover -s tests -v
pnpm exec tsc --noEmit
pnpm test
pnpm build
cargo fmt --manifest-path app/Cargo.toml --check
cargo test --locked --manifest-path app/Cargo.toml
cargo clippy --locked --manifest-path app/Cargo.toml --all-targets -- -D warnings
cargo build --locked --manifest-path app/Cargo.toml
git diff --check
```

`pnpm build` must finish before the `cargo test`, `cargo clippy` and
`cargo build` steps, which embed `dist/`; the other steps are independent and
can run in parallel ([AGENTS.md](AGENTS.md#parallel-verification)). Tests use
temporary filesystem fixtures and
stubbed Tauri APIs; setup tests mock installers and never install tools.
Rust uses default `rustfmt` style (`cargo fmt` fixes what the check reports) on
edition 2024; TypeScript style is enforced by the strict compiler settings in
`tsconfig.json`. No Markdown lint/autofix feature or lint-rule toolchain is
installed. [AGENTS.md](AGENTS.md#coding-conventions) lists the coding conventions.

For frontend iteration, `pnpm test:watch` runs the existing watch-mode suite.
Vitest uses stubbed Tauri APIs, happy-dom by default, Node for the DOM-free
pipeline, and jsdom where DOMPurify/SVG/diagram tests need browser-style parsing.
Rust fixtures live alongside source; Python setup tests use standard
`unittest`. No actual installer runs inside setup tests.

The [architecture testing strategy](docs/architecture.md#testing-strategy) maps
scenarios to suites; the [release checklist](docs/release-checklist.md) lists
packaging, upgrade notes and native/manual checks. Unit tests are not proof of dialog, scrolling, screen-reader,
installer, or cross-platform watcher correctness. The gate runs locally on each
OS; there is no CI server.

## Build a native package

```bash
pnpm bundle
```

Tauri builds frontend/native assets and host-platform bundle targets into
`app/target/release/bundle/`. macOS packaging uses `.app`/`.dmg`; Windows targets
include NSIS `.exe` and `.msi`. Packaging/signing prerequisites are platform-specific;
a debug build is not an installer/signing validation. Linux packaging is not
validated by this repository's setup.

`app/icons/icon.svg` is the icon source. `app/build.rs` regenerates PNG/ICO/ICNS
outputs when missing or older than the SVG or generator. The committed artwork
uses paths for identical rendering across machines. Font loading is not enabled;
convert any new SVG text to paths before committing.
Cargo watches the icon directory, so deleting generated icons also triggers
regeneration on the next build, including with an existing build cache.
No manual icon-generation step or global icon package is required.

## Architecture

The [full architecture guide](docs/architecture.md) retains component workflows,
architectural decision records, rejected alternatives and consequences:

| Choice | Why it fits this product | Detail |
|---|---|---|
| Tauri v2 | Reuse Rust and the OS WebView instead of bundling another browser/Node backend | [Framework rationale](docs/architecture.md#framework-tauri-v2) |
| remark/unified | Structural Markdown/HTML transforms and source positions for future syntax/writes | [Parser rationale](docs/architecture.md#markdown-parser-remarkunified) |
| Shiki | Local TextMate grammars and dual-theme code output | [Highlighting rationale](docs/architecture.md#syntax-highlighter-shiki) |
| Mermaid | Local asynchronous SVG, with separate sanitization and error/source fallback | [Diagram rationale](docs/architecture.md#diagram-renderer-mermaidjs) |
| Separate explorer/document state | Browse inside the folder without losing the open file; opening another folder closes a document outside it, asking to save edits first | [Folder architecture](docs/architecture.md#folder-browsing-and-plain-text-documents) |
| Typed Rust writes | Narrow validation/error contracts instead of broad frontend fs grants | [Write design](docs/architecture.md#file-write-ipc-design) |
| Access grants | Paths from the webview are honored only if a native flow (picker, drop, OS open, confirmation) approved them | [Access grants](docs/architecture.md#access-grants) |

These are design trade-offs, not measured claims of a particular RAM/startup
advantage or guarantees that every plugin/diagram dialect composes automatically.

## Project map

| Location | Role |
|---|---|
| `ui/` | Document lifecycle, explorer, editor, rendering, events, styles and frontend tests |
| `app/src/` | Tauri startup, menu bar, navigation guard, native commands, access grants, filesystem policy and image protocol |
| `app/tauri.conf.json`, `app/capabilities/` | Build/bundle configuration, CSP and plugin permissions |
| `index.html` | Application containers and startup theme bootstrap |
| `setup.py`, `tests/` | Repeatable preparation and setup regressions |
| `docs/` | Product, architecture (including testing strategy), release checklist and backlog guides |
| `AGENTS.md`, `CLAUDE.md` | Standing instructions for AI coding assistants; `CLAUDE.md` imports `AGENTS.md` |

| Guide | Audience |
|---|---|
| [Product overview](docs/product-overview.md) | Users and evaluators: benefits, workflows, scope and limits |
| [Architecture](docs/architecture.md) | Engineers: modules, Mermaid workflows, design trade-offs, IPC, safeguards and testing strategy |
| [Release checklist](docs/release-checklist.md) | Release owners: automated gate, packaging, upgrade notes, security and native acceptance checks |
| [Backlog](docs/backlog.md) | Contributors: verified gaps, deferred ideas and open product decisions |

## Security

Local-first is a product property, not an absolute security guarantee. Rust
validates document paths/content; the frontend sanitizes HTML and SVG, uses
literal text for plain documents, and exposes no broad fs/shell plugin API.
Production CSP restricts network/resource loading and executable content.
Explorer symlinks must remain inside the selected root and cannot form ancestor
cycles. Review [the security model](docs/architecture.md#security-model) before
changing these boundaries.

- **Access grants.** Rust reads, writes, watches or lists a path only if a native
  flow approved it: a picker, a drop, an OS open, a forwarded CLI path, or an
  "Open File?/Open Folder?" confirmation. Approved paths persist in
  `access-grants.json` in the app data directory. Recent entries and restored
  sessions from before this release ask once. **Maintenance → Forget Granted
  Locations…** clears them, except the open document and folder.
- **Images.** The image protocol serves only image files inside the folder of
  the document currently on screen and refuses document/frame loads.
- **Deep links.** `markdownviewer:///…` paths are percent-decoded once and
  confirmed before opening.
- **Navigation guard.** The main window can only show the bundled app; other
  navigations are cancelled natively.

Recent paths, reading positions, preferences and access grants persist locally
without encryption; clearing recents does not revoke grants. Unsaved edits are
kept in a plain-text recovery journal until they are saved or discarded.
External links deliberately open the system browser.
Adversarial rendering complexity and concurrent filesystem mutation need separate
hardening from byte limits and canonicalization.

## LocalStorage keys

`ui/settings.ts` is the typed registry over best-effort storage. It validates
settings before use and lets a future storage migration stay behind one façade.
The pre-paint theme script intentionally reads its stable key directly.

| Key | Purpose |
|---|---|
| `theme` | `system` / `light` / `dark` preference |
| `toc` | Saved TOC `open` / `closed` preference |
| `recent` | Up to ten recent-file paths, newest first; File → Open Recent shows all of them, including the open document |
| `lastFilePath` | Last document to attempt restoring |
| `lastOpenFilePath` | Last successful document location used to initialize pickers |
| `bundles` | Canonically ordered enabled extension IDs; current syntax slots are empty |
| `recentFolders` | Up to five deduplicated recent roots, shown the same way |
| `explorerSession` | Per-folder explorer state (expanded paths, selected file, focused tab stop, scroll) for the recent folders; restored when a folder is reopened |
| `documentPositions` | Reading position of the last 100 documents: scroll ratio, plus the heading at the top of the preview or the editor's first visible line and cursor |

Navigation history is not persisted. Unsaved edits go to the recovery journal
in the app data directory, not localStorage.

**Maintenance** works on these keys and the access grants:

| Item | Clears | Keeps |
|---|---|---|
| Clear Recent Items | `recent`, `recentFolders`, `documentPositions`, `explorerSession` | Everything else; no confirmation |
| Reset Preferences… | `theme`, `toc`, `bundles` (defaults apply immediately) | Documents, recents, grants |
| Forget Granted Locations… | `access-grants.json` entries | The open document and folder; locations declined this session |
| Reset All App Data… | Closes the document and folder, then every key above, all grants and the recovery journal | Window size/position, files on disk |

### App data and preferences on macOS

| Data | Development (`pnpm dev`) | Production app |
|---|---|---|
| WebKit website data, including localStorage | Typically `~/Library/WebKit/markdownviewer/` | Typically `~/Library/WebKit/com.markdownviewer/` |
| WebKit caches | Typically `~/Library/Caches/markdownviewer/` | Typically `~/Library/Caches/com.markdownviewer/` |
| Native window bounds/state | `~/Library/Application Support/com.markdownviewer/.window-state.json` | Same path as development |
| Approved document/folder paths | `~/Library/Application Support/com.markdownviewer/access-grants.json` | Same path as development |
| Unsaved edits (recovery journal) | `~/Library/Application Support/com.markdownviewer/unsaved-edits` | Same path as development |
| macOS-managed preferences | Depends on process identity | May appear at `~/Library/Preferences/com.markdownviewer.plist` |

WebKit manages the exact website-data layout. localStorage may be under
`WebsiteData/LocalStorage/` or
`WebsiteData/Default/<hashed directories>/LocalStorage/localstorage.sqlite3`
within the WebKit directory; SQLite may also create `-wal` and `-shm` sidecars.
Locations vary with WebView/app identifiers and OS behavior. These are
troubleshooting hints, not a stable storage API.

Development and production currently use the same configured identifier,
`com.markdownviewer`, so native window state and access grants are **shared**,
not isolated development data. The window-state plugin writes window bounds;
the app writes `access-grants.json` when it remembers approved paths, and
`unsaved-edits` while a document has unsaved edits. Files and
directories may not exist until the corresponding feature has been used.
The preferences plist is OS-managed, not the app's localStorage/settings store.

Rebuilding or deleting generated icons/build outputs does not reset this data.
Removing the installed app bundle generally leaves user-library data behind.
Use **File → Close File** to clear the last document restored at startup without
clearing other preferences. Clearing recent lists does not revoke access grants;
use **Maintenance** (table above) instead of deleting files. Do not delete an
entire WebKit or Application Support directory to reset this app; those parent
directories also contain other applications' data.

## Dependency maintenance

Commit `pnpm-lock.yaml` and `app/Cargo.lock`; use frozen/locked commands for normal
preparation and checks. Update manifests and locks deliberately for upgrades,
then verify the full suite. Do not remove direct dependencies merely because
another package currently brings them transitively. Runtime UI libraries remain
runtime dependencies; compilers, bundlers, test DOMs/types and CLI stay development
dependencies; Rust build/test crates use their dedicated sections.

All current direct dependencies have runtime/build/test uses. Installed caches
may contain older versions not present in the active lock graph; cache cleanup is
not a source dependency removal and should not delete shared tooling.

| Lock file | Purpose |
|---|---|
| `pnpm-lock.yaml` | Exact package-manager/application dependency resolutions |
| `app/Cargo.lock` | Exact Rust crate resolutions, including platform/optional graph entries |

Never delete locks to make a build succeed. Deliberate upgrades use the relevant
package manager to update manifests/locks, followed by the full checks.
`cargo update` is an upgrade action, not part of routine locked setup.

## Contributing

1. Describe the user outcome, error cases and cancellation behavior first.
2. Inspect existing helpers before adding a dependency; declare every direct
   import as a direct dependency.
3. Route any new command that takes a path through `AccessState` or a folder
   session; grant access only from native flows.
4. Follow the [coding conventions](AGENTS.md#coding-conventions), add focused
   regression tests and run the [Verify](#verify) commands in order.
5. Update the [product overview](docs/product-overview.md),
   [architecture](docs/architecture.md) and [backlog](docs/backlog.md) only
   after the behavior ships; add manual checks to the
   [release checklist](docs/release-checklist.md).
6. Avoid illustrative pseudocode in docs that reads like a finished secure
   filesystem implementation.
