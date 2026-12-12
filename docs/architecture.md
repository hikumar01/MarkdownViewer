# Markdown Viewer — Technical Architecture

An onboarding guide to the implemented system. Product behavior is described in
[product-overview.md](product-overview.md); proposals belong in
[backlog.md](backlog.md), not in the runtime contract below.

This guide retains the project's architectural decision history as well as its
current implementation. **Accepted** describes a design choice, not proof that
every proposed feature under that choice has shipped. Historical decisions are
updated explicitly when the product evolves; implementation status is stated
separately.

## Contents

- [System overview](#system-overview) and [source layout](#source-layout)
- [Key architectural decisions — quick reference](#key-architectural-decisions--quick-reference)
- [Document lifecycle](#document-lifecycle)
- [Folder browsing and plain-text documents](#folder-browsing-and-plain-text-documents)
- [Rendering pipeline](#rendering-pipeline) and [Mermaid rendering](#mermaid-rendering)
- [Technology decisions](#technology-decisions)
- [Runtime surface and capabilities](#runtime-surface-and-capabilities)
- [IPC command reference](#ipc-command-reference)
- [Security model](#security-model), including [access grants](#access-grants)
- [State and filesystem watching](#state-and-filesystem-watching)
- [Theme system](#theme-system), [navigation history](#navigation-history),
  [TOC](#table-of-contents-system), [search](#in-document-search), [Open Recent](#open-recent),
  [reading positions](#reading-positions) and [Maintenance](#maintenance)
- [Build, packaging, and extension workflow](#build-packaging-and-extension-workflow)
- [Testing strategy](#testing-strategy)

## Start here

1. Follow [README setup](../README.md#setup) and run the checks.
2. Read the system diagram and module map.
3. Trace document opening in `ui/main.ts` and `commands/document.rs`.
4. Read the security model before changing rendering, paths, or IPC.
5. Add a regression test for behavior changed; see [Testing strategy](#testing-strategy).

## System overview

```mermaid
flowchart TB
    subgraph WebView["OS WebView: TypeScript, HTML, CSS"]
        Main["main.ts: document lifecycle"]
        Explorer["explorer.ts: independent folder session"]
        Virtual["virtualTree.ts: mounted viewport rows"]
        Editor["editor/editor.ts: CodeMirror"]
        View["preview.ts and document.ts"]
        Events["events: navigation, search, theme, TOC"]
        Settings["settings.ts: validated local persistence"]
        Worker["renderWorker.ts: unified and Shiki"]
        Main --> Editor
        Main --> View
        Main --> Events
        Main --> Settings
        Main --> Explorer
        Explorer --> Virtual
        Explorer --> Settings
        View --> Worker
    end
    subgraph Backend["Rust and Tauri"]
        Shell["main.rs and app_menu.rs: plugins, menu bar, launch routing, navigation guard"]
        Access["access.rs: access grants and native confirmation"]
        Documents["commands/document.rs, recovery.rs and disk.rs: typed document I/O, atomic saves, unsaved-edit journal"]
        Folders["commands/folder.rs: listings, search, root checks"]
        Watch["commands/file.rs: active-document watcher"]
        System["commands/system.rs and menu.rs"]
        Images["protocol.rs: image-only custom protocol"]
    end
    Main <-->|"typed invoke and events"| Documents
    Main <-->|"watch events"| Watch
    Main <-->|"dialogs and menus"| System
    Explorer <-->|"session-scoped invoke and events"| Folders
    Shell --> Documents
    Documents --> Access
    Folders --> Access
    Watch --> Access
    System --> Access
    Images --> Access
    View --> Images
    Backend --> OS["Local filesystem and native OS APIs"]
```

The packaged app has no Node.js backend. Vite compiles browser assets into
`dist/`; Tauri embeds them and hosts them in WKWebView on macOS or WebView2 on
Windows. Node.js/pnpm/Python are development tools.

## Source layout

| Path | Responsibility |
|---|---|
| `index.html` | App shell, search/explorer/editor/view containers, hashed startup theme script, app stylesheet link |
| `ui/main.ts` | Bootstrap, shared open/reload/edit/save lifecycle, dirty guards, history/menu coordination |
| `ui/appState.ts` | Active path/kind, baseline source, dirty/edit state, history, reload suppression |
| `ui/document.ts` | Document IPC types, access-decline detection and literal plain-text view |
| `ui/explorer.ts` | Folder session, cached pages, expansions, name search, recent-folder recording and per-folder state restoration |
| `ui/virtualTree.ts` | Fixed-height viewport rows, overscan, keyboard focus retention |
| `ui/history.ts` | Pure Back/Forward stack |
| `ui/settings.ts` | Typed persisted-key registry and input validation |
| `ui/dom.ts`, `ui/debounce.ts` | Shared DOM/layout toggles and cancellable debounce |
| `ui/errors.ts` | Last-resort logging and reporting of errors no local handler caught |
| `ui/recovery.ts` | Recovery journal of unsaved edits: writes at most once a second, deletes in call order |
| `ui/shellReport.ts` | Reports what is open (document, folder, edit state, theme, text-field focus) to Rust through `sync_shell`, only when it changes |
| `ui/editor/editor.ts` | CodeMirror wrapper; configurable language/theme, text search |
| `ui/preview.ts` | Shared rendered-preview lifecycle and stale-result guard |
| `ui/renderer/` | Worker/client, unified pipeline, bundles, sanitizers, Mermaid, path resolution, code-copy helpers |
| `ui/renderer/renderClient.ts`, `renderWorker.ts` | Correlated render requests, worker lifecycle, in-thread fallback |
| `ui/renderer/pipeline.ts`, `bundles.ts` | Frozen processor cache and R1–R4 extension registry |
| `ui/renderer/resolvePath.ts` | Shared lexical path normalization for relative images and Markdown links; `localImageUrl` builds protocol URLs |
| `ui/renderer/sanitize.ts`, `purify.ts`, `svgSanitize.ts` | AST HTML policy, final HTML boundary, separate Mermaid SVG boundary |
| `ui/renderer/mermaid.ts`, `codeBlocks.ts` | Diagram rendering/re-theming and code-copy DOM enhancement |
| `ui/events/` | Search, TOC, theme, links, images, drag/drop, recent files, guarded storage |
| `ui/events/storage.ts` | Best-effort low-level localStorage access, consumed through `settings.ts` |
| `ui/styles/app.css` | Layout, responsive explorer, prose/editor/diagram states, themes |
| `ui/__tests__/` | Vitest suites and Tauri stubs |
| `app/src/main.rs` | Native app, state registration, command list, menu wiring, launch/deep-link routing, navigation guard, native drag recording |
| `app/src/app_menu.rs` | The menu bar in one table: each item's enabled/checked rule, platform layout, click dispatch and the About commit |
| `app/src/access.rs` | Access grants: persisted document/folder grants, session scope, native confirmation, Save As target, drag paths |
| `app/src/commands/document.rs` | Shared Markdown/text classification, authorized bounded reads, Save/Save As |
| `app/src/commands/recovery.rs` | The unsaved-edits journal file in the app data directory |
| `app/src/disk.rs` | Disk helpers shared by documents and recovery: the 50 MB `MAX_BYTES` limit, `blocking` (off-runtime file work), atomic `replace_file` |
| `app/src/commands/folder.rs` | Root/session state, lazy listings, recursive search, symlink checks, drop classification |
| `app/src/commands/file.rs` | Active-document watching for granted documents |
| `app/src/commands/menu.rs` | `sync_shell` (stores the report and re-applies the menu rules) and the File → Open Recent submenu (files and folders) |
| `app/src/commands/system.rs` | Native dialogs (which create grants), title, external URL validation, pending-open handoff, forgetting grants |
| `app/src/protocol.rs` | Image-only `markdownviewer://localhost` handler scoped to the current document's directory |
| `app/build.rs`, `app/icons/icon.svg` | Generate platform icons, embed the short git commit shown in About, invoke Tauri build support |
| `app/tauri.conf.json`, `app/capabilities/` | Packaging, custom scheme, window, CSP, plugin permissions |
| `setup.py`, `tests/test_setup.py` | Onboarding checks/preparation and mocked setup regressions |
| `vite.config.ts`, `vitest.config.ts`, `tsconfig.json` | Frontend build, test environments/stubs, strict TypeScript |

Generated directories (`dist/`, `node_modules/`, `app/target/`, `app/gen/`) are not
source. PNG/ICO/ICNS icons are generated from the committed SVG.

## Key architectural decisions — quick reference

| Decision | Choice and invariant | Detailed rationale |
|---|---|---|
| Desktop framework | Rust + OS WebView; no packaged Node backend | [Tauri v2](#framework-tauri-v2) |
| Markdown parsing | One extensible AST pipeline, not HTML-string rewriting | [remark/unified](#markdown-parser-remarkunified) |
| Code highlighting | Local TextMate grammars, dual-theme output | [Shiki](#syntax-highlighter-shiki) |
| Diagrams | Local asynchronous SVG rendering with its own sanitizer | [Mermaid.js](#diagram-renderer-mermaidjs) |
| Syntax organization | Domain bundles; current plugin lists are empty | [Plugin bundles](#plugin-bundle-architecture) |
| Product boundary | Viewer-first; one document; independent explorer; optional editing | [Product scope](#product-scope-v1) |
| Platforms | Shared baseline before explicitly additive native enhancements | [Cross-platform strategy](#cross-platform-strategy) |
| Writes | Operation-specific typed Rust commands, explicit errors | [File-write IPC](#file-write-ipc-design) |
| Local access | Rust holds the grants; webview content cannot nominate an arbitrary path | [Access grants](#access-grants) |
| Editing | CodeMirror wrapper and one shared preview lifecycle | [Editor and split view](#editor-and-split-view) |
| UI visibility | Semantic classes for layout-bearing app panels | [Class-based toggles](#class-based-ui-toggle-pattern) |
| Native dispatch | Async menu reconstruction and dialogs | [Async menu commands](#async-menu-commands) |
| Recents and resets | Files and folders in one File → Open Recent; bounded Maintenance actions instead of deleting app data | [Native Open Recent and Maintenance menus](#native-open-recent-and-maintenance-menus) |
| Reading positions | Per-document hint anchored to a heading in the preview, character offsets in the editor | [Heading-anchored reading positions](#heading-anchored-reading-positions) |
| Unsaved edits | Leaving a dirty document asks Save, Don't Save or Cancel; Close Folder closes a document inside it | [Save, Don't Save or Cancel](#save-dont-save-or-cancel-before-leaving-unsaved-edits) |

## Document lifecycle

```mermaid
sequenceDiagram
    actor User
    participant UI as main.ts
    participant Rust as document commands
    participant Render as preview or literal text
    participant State as AppState and settings
    User->>UI: Open file / select explorer entry
    UI->>User: If unsaved, ask Save, Don't Save or Cancel
    UI->>Rust: read_document(path, optional folderId)
    Rust->>Rust: Resolve and check folder session or access grant
    opt Unfamiliar standalone path
        Rust->>User: Native "Open File?" confirmation
    end
    Rust->>Rust: Bound bytes, decode, record grant and image scope
    Rust-->>UI: Canonical path, kind, text or error
    UI->>UI: Ignore stale request generations
    UI->>Render: Render Markdown or assign literal text
    UI->>State: Commit successful document
    UI->>Rust: Start active-document watch
    UI->>State: Update recents, history, title and menus
```

Folder selection is not document selection; root and document state are kept
separately. Opening a folder (picker, drop or Open Recent) keeps a document
inside it. A document outside it closes after the Unsaved Changes prompt;
Cancel or a failed save keeps it open beside the new folder, and a folder that
fails to open changes nothing. File → Close Folder and the explorer's close button also close the document when
`explorer.contains` reports it is inside the folder, after the Unsaved Changes
prompt below; Cancel or a failed save keeps both open.
Standalone documents need not be inside the open folder.

### Types and content policy

`DocumentKind` is `markdown` or `text`. Classification uses the resolved target's
extension: `.md` / `.markdown`, `.txt`, or extensionless. Other extensions are
unsupported even if the bytes might be textual.

Reads require a regular file, check metadata, and also bound the actual read to
50 MiB plus one sentinel byte. Full-content UTF-8 validation rejects invalid
encoding and disallowed controls/known binary signatures. An optional UTF-8 BOM
is retained. There is no lossy conversion, automatic legacy encoding detection,
or infallible binary classification.

Plain text uses `textContent`, never the Markdown pipeline or `innerHTML`.
Document kind controls language mode, split preview, TOC enablement, and Find.

### Editing and saving

Markdown uses CodeMirror plus a 150 ms debounced preview; text uses CodeMirror
without a language extension or preview split. Dirty state compares editor text
against the last loaded/saved baseline. Save and Save As share the typed
document commands. `write_document` only writes a granted document;
`write_document_as` only writes the exact destination that the native Save
dialog returned, and that target is used once.

The frontend snapshots path/generation/content before asynchronous saves and
does not adopt a response into a newer document. Edits typed during a write
remain dirty. Save As preserves document kind, canonicalizes the destination
parent, validates its extension, and rejects existing non-regular/symlink
destinations. Markdown names without an extension default to `.md`.

Both commands save through `replace_file`: the content is written and flushed
to a hidden temp file beside the document, which is then renamed over it, so a
crash, power loss or full disk during a save leaves the previous version intact
instead of a truncated file. The temp file starts as a copy of the original, so
it keeps the original's permissions (a read-only file still cannot be saved)
and, on macOS and Windows, its extended attributes, ACLs and alternate data
streams, such as Finder tags. Rust falls back to the plain in-place write when a
rename would change the file's identity (a hard-linked file, or one owned by
another user or group), when the directory is not writable, or when the rename
is refused, as Windows does while another program holds the file open. Saving
through a symlink replaces its target and keeps the link.

Before replacing, `write_document` checks that the file still holds the version
the app last read or wrote. The version is a hash of the content, so a program
that only touches the file is not a conflict. If the content differs, the file
has grown past the size limit or it can no longer be read, Rust refuses with a
fixed message and the UI asks **File Changed on Disk** (Overwrite or Cancel).
Overwrite saves again without a version; Cancel keeps the edits, and discarding
them later reloads the file. A write in the moment between the check and the
rename is not detected. Save As does not check: the native dialog has already
confirmed replacing its destination.

When a dirty file disappears, the frontend offers Save As. Canceling that picker
or encountering a write error retains the in-memory document; only explicit
discard closes it.

Leaving unsaved edits — Close File, Close Folder for a document inside it,
opening another document, Back/Forward and native exit — goes through
`confirmSaveIfDirty`: **Unsaved Changes** with Save, Don't Save or Cancel. Save
runs the normal save, File Changed on Disk included, and continues only if the
document is clean afterwards. Don't Save drops the edits; the recovery journal
is deleted when the next document loads, the welcome view shows or the app
exits. Leaving Edit Mode keeps a Discard/Keep Editing prompt because the
document stays open. See
[Save, Don't Save or Cancel](#save-dont-save-or-cancel-before-leaving-unsaved-edits).
The `sync_shell` report carries `dirty`, which Rust's quit guard reads; a
confirmed `request-exit` invokes `exit_application`. On macOS, closing the native window hides it rather
than quitting, preserving the session; `RunEvent::Reopen` (a Dock-icon click)
shows it again. Forced termination cannot be intercepted.

The watcher suppression interval is one second after an own save. A change
another program makes in that second is not reloaded, but the version check
still catches it at the next save.

Unsaved edits survive a crash or forced quit through a recovery journal.
While the document is dirty, `ui/recovery.ts` writes its path, the version the
edits started from and the edited text through `save_recovery`, at most once a
second. It deletes the journal through `clear_recovery` once the document is
clean again: Save, Save As, discarding, opening another document, closing, a
confirmed exit and Reset All App Data. Writes and deletes run one at a time in
call order, so a slow write cannot recreate a journal that was just deleted.
`commands/recovery.rs` keeps one `unsaved-edits` file in the app data
directory: a JSON line with the path and version, then the raw text. It is
written by the same atomic replacement as saves and read with a 50 MiB limit;
a journal that cannot be read is deleted.

At launch, **Restore Unsaved Changes** offers the journal before the pending or
last document. Restore opens the document through the normal access checks,
enters Edit Mode with the kept text and restores the starting version, so Save
still asks before overwriting changes another program made since. Discard
deletes the journal. If the document no longer opens, the journal stays for the
next launch; if the file already holds the kept text, it is deleted. Up to one
second of typing can still be lost, and only one document's edits are kept,
matching the single open document.

Proportional editor/preview scroll synchronization uses one-shot echo suppression.
An in-flight render counter prevents preview replacement from pulling the editor
to the top while typing.

### Navigation and startup

`NavigationHistory` owns a path stack; new opens truncate the forward branch.
Back/Forward and reload avoid adding another history entry. Relative Markdown
links are normalized against the document directory; unknown link types are
prevented from navigating the app shell, and the native
[navigation guard](#path-navigation-and-command-invariants) cancels anything
that still tries.

Startup registers native listeners, then consumes a pending cold-launch file
before trying the saved last document. It never reopens a folder: the explorer
appears only once a folder is opened, and recent folders wait in
[File → Open Recent](#open-recent). Restoring the last document is best-effort;
unreadable paths must not silently replace a working document. A restored path
without a grant asks once (see
[access grants](#access-grants)); declining is a silent cancel. If the saved
last document fails to open (missing, unreadable or declined), the normal error
handling runs once and `lastFilePath` is cleared so later launches do not retry
it, unless a newer open has already replaced it.
The pending native-file handoff is populated by the macOS open event and by
confirmed deep links. The
single-instance callback handles subsequent CLI paths, but ordinary first-launch
positional arguments are not read, which is
[deferred](backlog.md#deferred-scope); keep that gap separate from implemented
native-open restoration.

## Folder browsing and plain-text documents

### Listings and symlinks

`open_folder` canonicalizes a readable root and creates a monotonically changing
folder session. A folder that has no grant (it did not come from the native
picker, a native drop or an earlier confirmation) first shows a native
"Open Folder?" confirmation. `list_directory` returns immediate children, folders first with
deterministic name ordering, in pages of 1,000. Hidden entries are included.
Enumeration never reads document contents; open-time validation is authoritative.

```mermaid
flowchart TD
    Path["Explorer path and session ID"] --> Session{"Current session?"}
    Session -->|No| Reject["Explicit error"]
    Session -->|Yes| Lexical{"Lexically beneath root?"}
    Lexical -->|No| Reject
    Lexical -->|Yes| Resolve["Resolve path components"]
    Resolve --> Boundary{"Targets inside root and no ancestor cycle?"}
    Boundary -->|No| Disabled["Visible disabled entry or access error"]
    Boundary -->|Yes| Read["List directory / read supported document"]
```

Internal symlinks retain their alias path in the tree and expose their canonical
target for document highlighting. Broken links, outside-root targets, and
ancestor-directory cycles are disabled. Search additionally deduplicates
canonical directories, so an alias does not multiply the traversal.

Root containment is an application policy, not an OS sandbox. Canonicalization
checks do not by themselves eliminate concurrent rename/symlink races. Treat
attacker-writable directories as untrusted; do not broaden these APIs without
reviewing handle-based filesystem access.

### Viewport and scale

`VirtualTree` mounts 32px rows for the viewport plus six overscan rows on either
side. A key-to-index map resolves focused rows without a linear scan on every
scroll. An offscreen focused row remains mounted. Keyboard movement uses the
complete flattened model and scrolls the target into view before focusing it.

Flattening is iterative, so browsing depth does not consume JavaScript recursion
stack. Refreshed directories retain previously loaded page counts and active
selection; non-advancing offsets produce an error rather than a request loop.
DOM virtualization does not make enumeration constant-space: Rust still lists
and sorts the immediate directory, and the frontend caches loaded entries.

### Search and filesystem changes

Name search is recursive, case-insensitive, off-thread, cancellable on query or
session changes, and bounded to 500 matches. It includes hidden/unexpanded
directories and reports partial results/errors. It is not an index or content
search and has no hard runtime bound for a huge tree with few matches.

The explorer has its own `notify` watcher, separate from the active document
watcher. Loaded canonical directory targets are watched non-recursively; 300 ms
debouncing coalesces changes. Up to four refresh workers reload expanded
directories. Watch errors expose manual Refresh; listing errors show Retry
without pretending an inaccessible directory is empty.

### Layout and persistence

The fixed-width 240px explorer sits outside the editor/preview split with its own
scroll container. Below 1100px, TOC yields to explorer/editing; below 760px the
explorer is a toggleable overlay. Saved TOC preference is not overwritten.

`settings.ts` keeps explorer state — expanded paths, selected file, focused tab
stop and scroll offset — per folder, for the five folders File → Open Recent
lists, and drops a folder's state when it leaves that list. The explorer saves
state only while its folder is in that list, so a folder left open after Clear
Recent Items is not remembered again until it is reopened. Opening a folder
again, from any entry point, restores its state, loading ancestor pages as
necessary without opening a document. Selection follows the open document, so
the saved file is revealed only if it is still the one open. Closing a folder
saves its state and keeps its [File → Open Recent](#open-recent) entry; nothing
reopens it at launch.

## Rendering pipeline

```mermaid
flowchart LR
    Source["Markdown string"] --> Parse["remark-parse and remark-gfm"]
    Parse --> BundleRemark["Enabled remark extension hooks"]
    BundleRemark --> HAST["remark-rehype and rehype-raw"]
    HAST --> Prepare["Extract Mermaid, resolve images, heading slugs"]
    Prepare --> BundleRehype["Enabled rehype extension hooks"]
    BundleRehype --> Sanitize["rehype-sanitize"]
    Sanitize --> Highlight["Shiki dual-theme highlighting"]
    Highlight --> HTML["rehype-stringify"]
    HTML --> Final["DOMPurify HTML boundary"]
    Final --> DOM["Preview DOM"]
    DOM --> Images["Image error handlers"]
    Images --> Mermaid["Mermaid SVG and SVG sanitizer"]
    Mermaid --> Enhance["Copy buttons, TOC and Find"]
```

The unified/Shiki work runs in a module worker. `renderClient.ts` correlates
requests and falls back to in-thread rendering when workers are unavailable or
fail. Mermaid and DOM-dependent enhancements run on the UI thread after layout.
The fallback preserves functionality but can block the UI for large input.

The worker has no DOM, so nothing it imports may touch `document` or `window`.
`vite.config.ts` puts the `worker` export condition before `browser`: the
browser build of `decode-named-character-reference` (used by the Markdown
parser) calls `document.createElement` when it loads, which killed the worker
and surfaced as an Unexpected Error ("Can't find variable: document"). Worker
builds also run in the window.

Processors are frozen and cached per canonical enabled-bundle set. Per-render
base path travels through VFile data, not mutable plugin options. Shiki grammars,
themes, and WASM are bundled locally; `Response.bytes()` compatibility is supplied
when the WebView lacks that newer API.

Mermaid is initialized explicitly and rendered asynchronously. Diagram source is
retained for theme re-rendering; render IDs are session-unique. Invalid/empty
diagrams get text placeholders. SVG sanitization is a separate boundary from HTML
sanitization because diagram labels can include foreignObject HTML.

### Pipeline ordering and extension rules

Raw HTML must become HAST before image resolution and sanitization; otherwise
author-written `<img>`/`<code>` nodes bypass the same transformations as Markdown.
Mermaid extraction works at the HAST level to avoid nested `<pre>` wrappers from
MDAST code-handler overrides. It removes the Mermaid language marker and marks
the `<pre>` so Shiki does not process diagram source as code.

Heading IDs are generated before AST sanitization. Bundle output is also
sanitized. Shiki runs after the AST boundary and emits trusted generated
highlight markup; the final DOMPurify HTML boundary still runs **before**
`preview.ts` assigns the result to the live DOM. Do not describe this as a
post-insertion security pass.

The worker receives enabled bundle IDs per request; it cannot read localStorage.
Adding a plugin must preserve worker/browser compatibility. A frozen processor
avoids rebuilding the plugin chain, but parsing and rendering still allocate per
document; freezing does not make rendering allocation-free.

## Mermaid rendering

`mermaid.ts` initializes with `startOnLoad: false`, then awaits
`mermaid.render(id, source)` after preview layout exists. Session-unique
`mermaid-` IDs avoid stale render identifiers and heading-ID collisions without
calling private cache-reset APIs. A successful block becomes
`figure.mermaid-diagram`; its source is stored in `data-mermaid-src`.

The current configuration uses `securityLevel: 'loose'` to preserve HTML labels.
It is **not** the iframe-based `sandbox` mode; `strict` should not be described
as inherently iframe-based. Generated SVG is untrusted and passes through
`sanitizeSvgFragment` before preview insertion.

The custom sanitizer exists to preserve HTML label nodes inside SVG
`foreignObject`: Mermaid renders labels as `<foreignObject><div><span>`, and
DOMPurify's namespace validation strips HTML-namespace children (`div`, `span`,
`p`) from SVG-namespace `foreignObject` regardless of `ADD_TAGS`/`ADD_ATTR`, so
configuration alone could not keep labels. It parses with `DOMParser`, removes
script, frame, object, embed, form, meta, base and link elements, strips event
attributes and dangerous-scheme values, and drops every anchor target that is
not an in-page `#fragment`, whether written as `href` or Mermaid's `xlink:href`.
A diagram `click … href` therefore cannot navigate the app window.
Parsing is script-inert, but is not a universal guarantee against resource
loading: SVG/HTML resource behavior must also be constrained by CSP and tested.
The Markdown DOMPurify pass does not sanitize diagrams rendered afterward.

Empty sources become neutral placeholders without calling Mermaid. Parse/render
errors produce DOM-built error figures with the message and raw source assigned
as text, not interpolated HTML. Theme re-render errors leave the existing diagram
in place; ordinary render failures are logged and shown inline.

## Technology decisions

Each decision records context, choice, rationale, alternatives and consequences.
Retain this history when replacing a technology: explicitly supersede the
decision instead of silently erasing its motivation. Dates below are the
original decision dates, not claims that all later features existed then.

### Framework: Tauri v2

**Date:** 2026-05-16 · **Status:** Accepted

**Context.** The app needs rich HTML/CSS rendering, Mermaid's JavaScript/DOM
environment, local file watching, native menus/dialogs, and desktop bundles. It
should be practical to leave open alongside an editor.

**Decision.** Use Tauri v2 with a Rust backend and TypeScript frontend. macOS uses
WKWebView; Windows uses WebView2. All filesystem and OS integration crosses
explicit Rust commands rather than exposing a Node runtime or frontend fs API.

**Rationale and alternatives.**

| Alternative | Why the project chose Tauri instead | Trade-off retained |
|---|---|---|
| Electron | Avoid bundling Chromium and a Node backend for a focused viewer | Electron can offer a more uniform browser runtime; Tauri must handle OS WebView differences |
| Native Rust UI / egui | Mermaid and rich document layout already depend on browser JS/DOM/CSS | A native UI would need a separate renderer or embedded browser/JS integration |
| Wails | Reuse Rust and the Tauri dialog, state, deep-link and packaging ecosystem | A Go/WebView architecture is viable; this is a project-fit decision, not a general safety ranking |
| Tauri v1 | Use v2's current plugin/capability model | Capabilities still do not replace validation in custom application commands |

Using the OS WebView avoids shipping another browser engine, but exact startup,
RAM and installer-size claims require project measurements. Earlier illustrative
framework numbers are not app benchmarks and are not release guarantees.

**Consequences.** Keep plugin permissions minimal; test WKWebView and WebView2.
Browser-compatible ESM libraries can run in the frontend; packages needing Node
APIs cannot be used as if the packaged app had a Node backend. Signing, native
prerequisites and installers remain platform-specific responsibilities.

### Markdown Parser: remark/unified

**Date:** 2026-05-16 · **Status:** Accepted

**Context.** CommonMark/GFM rendering needs source positions and safe extension
points for proposed syntax such as definition lists, abbreviations, math,
superscript/subscript, highlights and callouts.

**Decision.** Use `unified`, `remark-parse`, `remark-gfm`, `remark-rehype`, rehype
transforms and `rehype-stringify`. Add remark plugins before HAST conversion and
rehype plugins before sanitization. Do not add a parallel HTML-string parser.

**Rationale.** MDAST/HAST make document transformations explicit and testable.
Micromark provides tokenizer-level extension points, and every AST node carries
`position.start.line` / `position.end.line`. That source information can support
future targeted writes: proposed task write-back could annotate rendered
checkboxes with a `data-line` attribute and write only that source line after
re-verifying the line still matches. For example, proposed `~text~`
subscript must coexist with GFM `~~text~~` strikethrough at the delimiter level,
not through regex rewriting of serialized HTML.

This is an extension design requirement, not a claim that arbitrary plugins
automatically compose or that subscript already works. A chosen plugin still
needs delimiter, nesting, escaping and registration-order tests. Source
positions also require care after transformations and external file changes.

| Alternative | Trade-off behind the choice |
|---|---|
| markdown-it | A viable renderer, but the project prefers structural AST transforms and one extension model over managing token/plugin interactions |
| pulldown-cmark | Would move Markdown rendering into Rust and require a different frontend extension/highlighting integration |
| Marked | Its lexer/token extension model differs from the MDAST/HAST ecosystem chosen here |
| commonmark.js | CommonMark baseline alone does not supply the desired GFM and extension pipeline |

**Consequences.** One shared pipeline serves open/reload/live preview. Candidate
plugins (`remark-definition-list`, `remark-abbr`, `remark-supersub`, math and
frontmatter plugins) remain proposals until reviewed, added, sanitized and
tested. Do not claim browser compatibility or maintenance status for an untested
candidate package merely because it appears in the roadmap.

### Syntax Highlighter: Shiki

**Date:** 2026-05-16 · **Status:** Accepted

**Context.** Code-heavy documents need local syntax highlighting and light/dark
switching without re-highlighting every block.

**Decision.** Use `@shikijs/rehype` with bundled `github-light` and `github-dark`
themes, generating both palettes during Markdown rendering.

**Rationale.** Shiki uses TextMate grammars, familiar to VS Code users, and
integrates directly with HAST. Generated spans expose `--shiki-light` and
`--shiki-dark`; CSS selects the palette from `html.dark`. No highlight stylesheet
or grammar is fetched from a CDN. This does not promise pixel-identical VS Code
output across grammar/theme versions.

| Alternative | Trade-off |
|---|---|
| highlight.js / rehype-highlight | Heuristic tokenization diverges from VS Code-style TextMate output on edge cases such as template literals, JSX, complex regular expressions and Rust lifetimes; would also require separate output/theme integration |
| Prism | Another viable grammar/plugin ecosystem, but not the TextMate path selected here |
| CodeMirror highlighting | Appropriate for the editor; do not mount editor machinery for every read-only code block |

**Consequences.** Bundle grammar/WASM cost is paid locally. The app pre-warms
rendering at startup; unsupported code languages should remain readable rather
than fail the document. Code themes switch with CSS; Mermaid uses a separate
re-render path. Keep style allowance narrow and re-test the final HTML boundary
when generated Shiki markup changes. A compatibility shim supplies
`Response.bytes()` through `arrayBuffer()` in older WebViews.

### Diagram Renderer: Mermaid.js

**Date:** 2026-05-16 · **Status:** Accepted

**Context.** Markdown diagram fences should work offline without asking users
to install Java, a separate diagram executable, or a rendering server.

**Decision.** Bundle Mermaid and use its asynchronous SVG render API, explicit
initialization, unique IDs, separate sanitizer and source-retaining figures.
The implementation details are in [Mermaid rendering](#mermaid-rendering).

**Rationale.** One browser library covers flowcharts, sequence/class/state/ER
diagrams, Gantt, git graphs, pie, mindmaps and other upstream dialects. SVG keeps
vector quality and offers future export/inspection/accessibility hooks. A
Promise-based API fits the existing lifecycle, but does not itself move DOM
layout off-thread or guarantee responsive rendering of a complex diagram.

| Alternative | Why it is not the current engine |
|---|---|
| PlantUML | Adds a Java/native or remote-service integration path |
| Graphviz / viz.js | Adds a distinct native/WASM format and distribution/rendering surface |
| D2 | Adds another authoring dialect, toolchain and maintenance commitment |

These are scope choices, not claims that alternative projects are immature or
incapable. Upstream Mermaid support does not guarantee identical layout to every
hosting platform or certify every diagram type in this app.

**Consequences.** Mermaid stays locally bundled. Invalid diagrams have visible
source/error fallbacks. Theme changes re-render SVG from retained source without
re-reading the file. New diagram features must be reviewed against sanitization,
resource loading, accessibility and main-thread cost.

### Plugin bundle architecture

**Date:** 2026-05-16 · **Status:** Accepted design; syntax implementation pending

**Context.** Future syntax needs configuration without an unmanageable list of
independent toggles or an unavoidable all-on parser. Some delimiters appear in
ordinary prose: `==` is equality in pseudocode and `^text^` can appear in shell
commands, so users must be able to disable the syntax that would misread them.

**Decision.** Group related syntax by domain. `ui/renderer/bundles.ts` defines:

| Slot | Intended features and grouping rationale | Current status |
|---|---|---|
| R1 — Extended Inline | Superscript, subscript, highlight; related delimiter behavior | Empty |
| R2 — Block Extensions | Definition lists and abbreviations; related documentation constructs | Empty; footnotes already come from core GFM, not a future toggle |
| R3 — Callouts | Styled alert blockquotes with their own transform | Empty |
| R4 — Image Enhancements | Captions and dimensions both change image rendering | Empty |

The registry, validation, persistence and processor-cache plumbing are implemented,
but no preferences panel exposes them. Do not market slot labels as shipped
features. Settings store a canonical enabled-ID list, not one persisted boolean
per individual syntax feature. The worker receives that list with each request.

**Rationale and alternatives.** Individual feature toggles increase settings and
combination-testing cost; all-on syntax can reinterpret existing documents.
Bundles are the chosen middle ground. Some groupings also follow package shape:
the candidate `remark-supersub` provides superscript and subscript together, so
splitting them into separate toggles would require a custom fork. Disk-writing task toggles, collapsible
frontmatter and diagram-theme menus have distinct safety/UI semantics and remain
standalone proposals, not reasons to overload these bundles.

**Consequences and extension procedure.**

1. Review the candidate package and add a direct dependency only when used.
2. Populate its bundle's remark/rehype plugin factory.
3. Extend the sanitizer narrowly for any new output.
4. Test feature behavior, disabled behavior and interactions with existing syntax.
5. Rebuild/cache a processor for the enabled set; never mutate a frozen chain.

### Product Scope (v1)

**Date:** 2026-05-16 · **Status:** Accepted, evolved by later editor/explorer work

**Context.** Editing, folder browsing, remote previews, export and additional
diagram engines could each turn a dedicated reader into a much larger product.
Keep the original viewer-first purpose visible as scope evolves.

**Decision.** The current baseline is offline-first, one active document,
optional editing and an independent folder explorer.

| Boundary | Current decision | Motivation / evolution |
|---|---|---|
| Viewer-first | Reading is the default; editing is opt-in | The original viewer-only restriction was superseded by [Editor and split view](#editor-and-split-view), not by an IDE roadmap |
| Single active document | Folder navigation shares one open/save/history lifecycle | Changing a root is not permission to discard the document |
| Offline-first | No remote Markdown fetching or cloud renderer | Avoid network/auth/CORS requirements in the core reading path |
| Export later | PDF/self-contained HTML remain proposals | Print quality, assets and platform behavior need their own acceptance |
| Mermaid only | No PlantUML/Graphviz/D2 integration | Keep runtimes and maintenance proportional to the product |

**Rationale.** A dedicated reading surface is useful alongside an editor. Local
diagrams, search, hierarchy and quick corrections support that position without
requiring accounts, background network workspaces or a multi-tab IDE.

**Consequences.** Keep root-scoped folder operations separate from document
state. Prefer clean structured output that could support export later, without
advertising export as implemented. Cloud collaboration, remote preview and tabs
require explicit product/security decisions, not incidental dependency additions.

### Cross-platform Strategy

**Date:** 2026-05-16 · **Status:** Accepted

**Context.** macOS and Windows share the viewer workflow but differ in WebViews,
native associations, file events, window behavior, accessibility and packaging.

**Decision.** Cross-platform baseline first. Explicitly labeled platform
enhancements are additions, never replacements for baseline functionality.

| Feature | Shared baseline | Optional platform enhancement |
|---|---|---|
| Window title | Native filename/dirty title | macOS represented-file proxy icon and Finder breadcrumb |
| Recents | Guarded settings plus native app menu | Dock recent documents or Windows Jump Lists |
| Associations | Tauri bundle configuration | Platform-specific shell integration beyond basic association |
| Watching | `notify` with shared document/folder policy | Native event-sequence workarounds where necessary |
| Accessibility | Semantic HTML, keyboard flow and ARIA | VoiceOver/NVDA acceptance on their respective platforms |
| File previews | Core app remains usable without shell previews | Quick Look or Windows Preview Pane integration |

**Rationale.** Empty Windows stubs for core behavior would quietly degrade one
target. Design the common feature first; use `#[cfg(target_os = ...)]` only for
genuinely platform-specific behavior. Quick Look can remain an explicitly
macOS-only bonus rather than pretending to be a shared preview feature.

**Consequences.** Run build/tests and native acceptance on both release targets.
The gate runs locally on each OS (there is no CI server); a macOS pass cannot
certify Windows.
Do not infer minimum OS versions from historical framework defaults. Native
enhancements must document fallback behavior and cannot block shared reading,
editing or browsing.

### File-write IPC Design

**Date:** 2026-05-16 · **Status:** Accepted; full-document writes implemented

**Context.** The original read-only app anticipated task checkbox writes, editor
saves, diagram-block replacement and pasted images. These operations need
reviewable validation rather than generic filesystem access.

**Decision.** One typed Rust command per operation, with explicit result/error
handling. The frontend owns save/reload coordination; Rust owns filesystem I/O.

| Operation | Status | Required contract |
|---|---|---|
| `write_document` | Implemented | Require an access grant; validate an existing supported document, byte limit and expected content version |
| `write_document_as` | Implemented | Require the one-shot native Save dialog target; validate parent/name/kind, reject unsuitable destinations, return adopted path and content version |
| `toggle_task` | Proposed | Validate source position, expected task marker and file version before targeted mutation |
| `write_range` | Proposed | Validate range and baseline before replacing a diagram/source region |
| `write_binary` | Proposed | Restrict destination/type/size for explicit paste-image behavior |

The earlier Markdown-only `read_file`/`write_file`/`write_file_as` commands were
removed. They accepted any path from the webview, so they bypassed both the
document validator and the access grants.

**Rationale.** Static command names and Rust argument types are easier to inspect
than a generic `{type, path, payload}` message bag. Serialization/type checking
does not authorize a path or establish that a write was user-approved; backend
validation remains mandatory.

Read-modify-write is a clearer model for future targeted edits than seeking and
overwriting bytes of a different length. It can reuse the save's content-version
check, but still needs line-ending preservation and UTF-8 byte/character-position rules. The original
illustrative line-toggle sketch was not an atomic/conflict-safe implementation.

**Consequences.** Never grant broad frontend write access just to add one feature.
Future source-line contracts should state 1-based versus 0-based indexing
explicitly. Current frontend suppression is a one-second timestamp window, not
a one-event flag. Saves replace the file atomically and ask before overwriting
another program's changes, and a recovery journal keeps unsaved edits across a
crash or forced quit (see [Editing and saving](#editing-and-saving)).

### Editor and Split View

**Date:** 2026-07-05 · **Status:** Accepted; supersedes the original viewer-only limit

**Context.** Readers need quick corrections without leaving the app, while the
default experience remains focused on reading.

**Decision.** Wrap CodeMirror 6 behind `ui/editor/editor.ts`. Markdown editing
shows editor and preview; plain text editing is full-width and literal.
`main.ts` coordinates text/state without depending on CodeMirror internals.

The editor provides line numbers, wrapping, Markdown language support when
appropriate, and search. Theme/language compartments allow reconfiguration
without rebuilding the entire editing session. App CSS tokens style editor
chrome; the dark syntax theme is layered without overriding the app background.

Use the same `renderPreview` path for loaded Markdown and live edits. Preview
updates trail typing by 150 ms. Save is explicit and enabled when text differs
from the loaded/saved baseline; Save As is available for any open document.
Adopting a saved-as path updates base path, watcher, recents, title and history.

**Rationale and alternatives.** A textarea is simpler but lacks the selected
editing affordances. A full IDE is outside the product goal. CodeMirror runs
locally without JavaScript eval; its generated styles are covered by the
existing inline-style policy, which must remain a deliberate CSP trade-off.

**Consequences.** Navigation/close/discard and native exit protect dirty buffers.
External file changes do not replace dirty editor text. Delete recovery keeps
the buffer when Save As is canceled or fails. Edits during an async save remain
dirty after the saved snapshot is acknowledged.

Scroll synchronization uses proportional positions and one-shot echo guards.
While a live render resets preview scroll, an in-flight depth counter prevents
that reset from pulling the editor to the top. A counter, unlike a boolean,
handles overlapping renders; release is delayed by one animation frame.
Edit mode is not persisted; only restoring kept unsaved edits reopens it.

### Class-based UI Toggle Pattern

**Date:** 2026-05-17 · **Status:** Accepted for layout-bearing app panels

**Context.** Author CSS declaring `display: flex/block` can override the browser's
user-agent `[hidden]` rule. The app encountered this with its WebView panels.
This is a CSS-cascade interaction, not a universal WKWebView-only rule.

**Decision.** Default app panels to hidden in author CSS and expose semantic
state classes: `.search-open`, `.toc-visible`, `#app.has-file`,
`.edit-mode`, `.has-folder` and explorer overlay/visibility classes.

```css
#search-bar { display: none; }
#search-bar.search-open { display: flex; }
#content { display: none; }
#app.has-file #content { display: block; }
```

**Rationale.** State is visible in the selector and can coordinate sibling layout
without JS geometry calculations. This avoids mixing UA visibility assumptions
with author layout declarations.

**Consequences.** Follow the existing class pattern for new layout panels and
test their closed/welcome states. Some ordinary controls currently use `hidden`;
do not falsely claim the attribute is absent everywhere. Hiding also needs
keyboard/focus/accessibility handling, not only a visual CSS rule.

### Async Menu Commands

**Date:** 2026-05-17 · **Status:** Accepted

**Context.** Recent-menu rebuilding creates/removes native items and dispatches
work to the main thread. Blocking that thread while waiting for dispatched work
can deadlock.

**Decision.** Keep menu reconstruction such as `sync_recent_menu` async; native
picker commands and the `access::confirm` prompt use async dispatch/channel
handoff as well. `sync_shell` stays synchronous, so Tauri runs it on the main
thread, where menu items must be changed; an async command that changes a
menu fact, such as `sync_recent_menu`, re-applies the rules through
`run_on_main_thread`.

**Rationale.** Avoid blocking the thread required to complete the operation.
The underlying dispatch behavior, not an arbitrary number of menu calls,
determines safety. Do not assume every method is safe synchronously just because
only one item is touched, or that `async` alone makes blocking filesystem work
nonblocking.

**Consequences.** Use `spawn_blocking` for blocking filesystem work, keep
main-thread dispatch and waiting separate, and exercise dynamic menus/pickers
in native acceptance. Recent-menu removal uses a bounded item count, not an
unbounded retry-until-error loop. Overlapping `sync_recent_menu` calls are
serialized by a rebuild lock that is never taken on the main thread; the menu
click handler takes only the short-lived path lock, so a rebuild waiting on the
main thread can never block it.

### Native Open Recent and Maintenance menus

**Date:** 2026-12-11 · **Status:** Accepted; supersedes the explorer's Recent
folders dropdown

**Context.** Recent files lived in File → Open Recent, while recent folders
were a dropdown inside the explorer. Folders were therefore split from files,
had a separate clear action, and Close Folder had no shortcut. Clearing
caches or grants meant deleting app-data folders by hand, which is
error-prone and can touch other apps' data.

**Decision.** List files and folders in one File → Open Recent submenu (ten
files, five folders, headings when both appear, one Clear Recent Items). An
item is listed the moment it opens successfully, including the document and
folder open now, as in other desktop apps.
Give Close Folder Cmd/Ctrl+Shift+W, the conventional "close the container"
companion to Cmd/Ctrl+W. Add a Maintenance submenu with four bounded actions:
Clear Recent Items, Reset Preferences…, Forget Granted Locations… and Reset All
App Data…. On macOS it sits in the app menu, where app-wide settings live; on
Windows and Linux at the end of the File menu, which has no app menu.

**Rationale and alternatives.** One native menu is keyboard- and screen-reader
accessible on every platform and keeps the toolbar uncluttered. Keeping the
dropdown alongside the menu was rejected as two places for one concept. A single "Clear
caches and settings" action was rejected: users usually want one of the
narrower resets, and a one-shot wipe would also close their work. A settings
window was rejected as heavier than four menu items.

**Consequences.**

- Clear Recent Items removes only convenience data and runs without
  confirmation, like the platform's own Clear Menu; the other three confirm
  first.
- Forget Granted Locations… keeps the open document (saving requires its grant),
  the open folder, and session denials, so it can only remove access.
- Reset All App Data keeps window bounds — they are not personal and resetting
  them only moves the window — and does not clear the WebView's HTTP cache,
  because local images are served `Cache-Control: no-store` and bundled UI
  assets contain no user data.
- Recent-menu rebuilds grow by one heading pair; the stale-id and async rules in
  [Async Menu Commands](#async-menu-commands) still apply.
- `settings.ts` alone sets how many files and folders are kept, and the menu
  shows them all; Rust only rejects an oversized list (more than 100 paths).
- Close File and Close Folder sit together at the end of the File menu's main
  group, so both close actions are found in one place.

### Rust-owned menu state

**Date:** 2026-12-12 · **Status:** Accepted; supersedes the per-area menu sync
commands

**Context.** Each part of the frontend enabled and checked its own menu items
through a separate command (`sync_nav_menu`, `sync_doc_menu`,
`sync_folder_menu`, `sync_edit_menu`, `sync_theme_menu`, `sync_toc_menu`).
The rules were spread across TypeScript and Rust, so a new condition was easy
to miss: Undo, Cut, Copy and Paste stayed enabled with nothing open, and on
macOS document commands stayed enabled after the window was closed (hidden).

**Decision.** `app/src/app_menu.rs` declares every app-defined item once as a
`Spec`: id, label, shortcut, click action and `enabled`/`checked` rules over
`Facts`. `layout` places the specs for each platform. The facts are the
frontend's `ShellReport`, which `ui/shellReport.ts` sends whole through
`sync_shell` when it changes, plus what only Rust knows: whether the window is
shown and focused, and whether Open Recent has items. `apply` re-evaluates
every rule after a report, a window focus or visibility change, a menu click
and an Open Recent rebuild. Items that don't apply are disabled, never hidden.

**Rationale and alternatives.**

- Disabling rather than hiding keeps each menu's shape and its shortcuts
  discoverable, as the macOS and Windows guidelines ask. A disabled item's
  shortcut does not fire either, so hiding would gain nothing.
- Undo, Redo, Cut, Copy, Paste and Select All must be muda's predefined items
  to reach the webview's text fields on macOS, and those cannot be disabled.
  `apply` swaps a predefined item for an identical-looking plain item while
  its rule is false, and back.
- Text commands are enabled while a text field has focus (`typing`: the
  editor, Find or explorer search) or the window is not focused, so the
  filename field of a native Open or Save dialog keeps Cmd/Ctrl+C and V. Copy
  and Select All are also enabled while a document is open.
- Keeping the rules in TypeScript, with Rust only setting items, was rejected:
  only Rust knows window visibility and focus, and the quit guard needs `dirty`
  in Rust anyway.
- The report is strict: every field is required, unknown fields are rejected,
  and both test suites parse the same `ui/__tests__/fixtures/shell-report.json`,
  so the two sides cannot drift apart silently.

**Consequences.**

- To add an item, declare its `Spec` and place it in `layout`; clippy rejects
  an unplaced spec as dead code. A new frontend fact goes in `ShellReport`,
  `ui/shellReport.ts` and the fixture.
- With the window hidden or minimized, document, folder, navigation and text
  commands are disabled. Open File, Open Folder, Open Recent, Theme and
  Maintenance stay enabled; those that open something or ask first show the
  window.
- Choosing a theme briefly re-applies the old check mark until the frontend
  reports the new theme.
- The swap of predefined items, focus changes and the hidden-window rules need
  the native app; they are [native acceptance](release-checklist.md#5-native-acceptance-matrix)
  rows.
- About (macOS only) shows `Version <version> (<commit>)`. `app/build.rs`
  embeds `git rev-parse --short=7 HEAD` as `MARKDOWNVIEWER_COMMIT`; the commit
  is not the bundle version, because `CFBundleVersion` may hold only digits and
  dots. A build outside a git checkout shows the version twice.

### Heading-anchored reading positions

**Date:** 2026-12-11 · **Status:** Accepted

**Context.** Documents opened at the top even when returning with Back or after
a restart. Before that, a bug carried one document's scroll offset into the
next, so simply keeping the previous offset was not an option.

**Decision.** Remember a position for each of the last 100 documents. In the
preview, store the last heading at or above the top of the pane plus the pixel
offset below it, with the scroll ratio as a fallback. In the editor, store the
first visible line and cursor as character offsets. Capture when scrolling
settles and when leaving, closing or quitting; restore only when a different
document is loaded, never on reload.

**Rationale and alternatives.** Images, diagrams and code blocks often render
at a different height on the next visit, which shifts a raw pixel offset; a
heading moves with its content. A ratio alone drifts the same way in long
documents. Storing positions in Rust was rejected: they are UI state, already
covered by the guarded `settings.ts` store, and need no file access.

**Consequences.** Positions are hints: a renamed heading or edits above it move
the restore point, and values are clamped to the current document. They are
path-based and unencrypted, and Clear Recent Items removes them.

### Save, Don't Save or Cancel before leaving unsaved edits

**Date:** 2026-12-11 · **Status:** Accepted; supersedes the Discard/Cancel
confirmation

**Context.** Closing the document, opening another, Back/Forward and quitting
with unsaved edits asked only "Discard them?" (Discard or Cancel); keeping the
edits meant cancelling, saving and repeating the action. Close Folder left a
document from that folder open after its folder was gone.

**Decision.** Ask **Unsaved Changes** with Save, Don't Save and Cancel, the
desktop convention. Save runs the normal save and continues only if the
document is clean afterwards. Close Folder closes the open document when it is
inside the folder; a document opened from elsewhere stays open. Leaving Edit
Mode keeps Discard/Keep Editing, since the document stays open.

**Rationale and alternatives.** Saving automatically on leave was rejected: the
app writes only when asked ([Editor and split view](#editor-and-split-view)).
Keeping Discard/Cancel was rejected as an extra round trip for the common case.

**Consequences.** A failed save, or Cancel in File Changed on Disk, cancels the
action. The prompt uses the dialog plugin's `message` with three labelled
buttons, which reports the chosen label; tests stub that label. A dropped file
still asks "Open Dropped File?" before this prompt.

## Runtime surface and capabilities

Custom application commands are registered in `app/src/main.rs`. Tauri's plugin
capabilities do not automatically authorize arbitrary application paths: each
filesystem command owns its validation.

### Current Rust dependencies and Tauri plugins

| Dependency | Role / permission boundary |
|---|---|
| `tauri` | WebView host, custom commands/protocol, menus, state and events |
| `tauri-plugin-dialog` | Rust-side file/folder/save pickers and access confirmations; frontend confirm/message only |
| `tauri-plugin-window-state` | Native size/position persistence |
| `tauri-plugin-single-instance` | Forward additional CLI opens to the running app |
| `tauri-plugin-deep-link` | Receive registered URLs, then apply application validation and confirmation |
| `notify` | Separate active-document and folder watchers |
| `serde`, `serde_json` | Typed IPC serialization, native deep-link payload decoding and the access-grant store |
| `mime_guess`, `urlencoding` | Image protocol MIME selection; image and deep-link URL-path decoding |
| `open` | System-browser opening behind outbound URL validation |

**Off-screen window guard.** Window-state restoration is followed by
`ensure_window_on_screen` in `main.rs`. It validates restored position/size
against the current monitor, falling back to the primary monitor, and clamps
coordinates into its bounds. This protects against monitor removal and the
title-bar-offset drift previously observed on macOS. Already valid bounds stay
unchanged. This is application-side clamping, not a promise that the plugin
auto-centers every invalid window.

### Capability file

`app/capabilities/default.json` applies to the `main` window and currently grants
`core:default`, `deep-link:default`, the two restore/save window-state
permissions, and `dialog:allow-confirm` / `dialog:allow-message`. There are no
fs, shell, store or frontend dialog-open grants. Native pickers remain Rust-side.

Application command registration and path authorization are distinct from
plugin capabilities. Do not label every custom command "capability-gated" as if
the capability file supplied document/root authorization automatically; path
authorization comes from [access grants](#access-grants) and folder sessions.

### Future plugin candidates

These are design options, not unused dependencies to preinstall:

| Candidate | Possible use | Prerequisite |
|---|---|---|
| fs plugin | A future direct frontend filesystem use case | Prefer narrow Rust operations; justify any broader grant |
| store plugin | More structured preferences | Demonstrate why the current typed settings façade is insufficient |
| shell plugin | Open-in-editor / file-manager integration | Define allowed operations; do not broaden `open_url` implicitly |
| global-shortcut plugin | A genuinely system-wide shortcut | Current menu/keyboard shortcuts are window-scoped |
| updater plugin | Automatic updates | Signing, distribution, update-origin and rollback decisions |
| notification plugin | Native notifications | A specified feedback UX; ordinary in-app status needs no OS notification permission |

### Dependency roles

Runtime Rust crates implement Tauri/plugins, serialization, watching, MIME/path
decoding and browser opening. `tauri-build`, `resvg`, `ico`, and `icns` are build
dependencies; `tempfile` is test-only. Node runtime dependencies are bundled UI
libraries; TypeScript, Vite, Vitest, DOM test environments, types and the Tauri CLI
are development dependencies. Keep direct declarations for direct imports even
when another dependency also happens to bring them transitively.

Both lockfiles are committed. `pnpm-lock.yaml` may contain separate package-manager
and application documents; do not hand-delete platform artifacts or rewrite it
with a parser that assumes one document.

## IPC command reference

Parameters below use frontend `invoke` argument names (camelCase); Rust
implementations use snake_case. Tauri injects handles/window/state arguments.
Frontend interfaces and serialized Rust structs must stay aligned.

### Frontend to Rust

| Command | Frontend arguments | Result / purpose |
|---|---|---|
| `read_document` | `path`, optional `folderId` | Canonical `path`, `kind`, `text` and content `version`. With a session: validate the current root. Without one: needs a grant, a Markdown file in the current document's directory, or native confirmation |
| `write_document` | `path`, `content`, optional `expectedVersion` | Save an existing granted document by atomic replacement; refuse if the file no longer holds `expectedVersion`; return the new version |
| `write_document_as` | `path`, `content`, `kind` | Save to the exact one-shot target from `save_file_dialog` by atomic replacement; return adopted `path` and `version` |
| `save_recovery` | `path`, `version`, `text` | Replace the unsaved-edits journal in the app data directory; text up to 50 MiB |
| `read_recovery` | — | Kept `path`, `version` and `text`, or `null`; a journal that cannot be read is deleted |
| `clear_recovery` | — | Delete the journal |
| `open_folder` | `path` | Root `id`, canonical `path`, optional `watchError`; unfamiliar folders need native confirmation |
| `list_directory` | `id`, `path`, `offset` | `entries`, `nextOffset`, optional `watchError` |
| `close_folder` | — | Cancel search and release root/watch session |
| `search_folder` | `id`, `request`, `query` | Matching `entries`, `truncated`, `warnings` |
| `cancel_folder_search` | `id`, `request` | Advance cancellation token for that session |
| `classify_drop` | `paths` | First supported file/directory candidate, or null. Paths must match the latest native drag; a completed drop grants the candidate. Rejects over 100 paths |
| `watch_file` / `unwatch_file` | `path` / — | Replace / stop the active-document watcher; `watch_file` requires a grant |
| `open_file_dialog` | optional `startDir` | Canonical picked file (granted) or null; Markdown/Text/All Files filters |
| `open_folder_dialog` | optional `startDir` | Canonical picked directory (granted) or null |
| `save_file_dialog` | optional `startDir`, `defaultName`, `kind` | Chosen destination or null; recorded as the next Save As target, and write validation still follows |
| `set_window_title` | `filename` | Set filename/dirty title, or application title when empty |
| `sync_shell` | `report`: `document` (`markdown`, `text` or null), `dirty`, `editMode`, `canBack`, `canForward`, `hasFolder`, `explorerShown`, `tocVisible`, `theme`, `typing` | Store the facts and re-apply every [menu rule](#rust-owned-menu-state); `dirty` also guards native quit. A missing or unknown field is an error |
| `sync_recent_menu` | `files`, `folders` | Async File → Open Recent rebuild from the stored lists (ten files, five folders, open items included); more than 100 paths is an error |
| `forget_access_grants` | `keepDocument` | Forget persisted grants except the open folder and, when `keepDocument`, the current document; session denials are kept. Can only remove access |
| `get_pending_open` | — | Take-once cold-launch path or null |
| `open_url` | `url` | Validated HTTP(S) system-browser launch |
| `exit_application` | — | Complete a frontend-confirmed native exit |

A declined confirmation returns the error text `Access was not granted`. The
frontend's `isAccessDeclined` treats it as a silent cancel rather than an open
failure.

Folder entries expose `name`, alias `path`, `kind`, disabled `reason`,
`targetPath`, and `isSymlink`. Kinds are directory/Markdown/text/unsupported.
The shared read result, rather than a stale listing, determines actual content
kind when opening.

### Rust to frontend

| Event | Payload | Meaning |
|---|---|---|
| `open-file` | document path | Native/CLI/confirmed deep-link open (already granted); use shared dirty guard |
| `menu-open-file` | — | Frontend supplies current/last location to native picker |
| `open-folder` | — | Pick a folder; a document outside it then closes after the Unsaved Changes prompt |
| `explorer-toggle` | — | Show or hide the explorer panel |
| `close-folder` | — | Close the folder, and the document if it is inside it, after the Unsaved Changes prompt |
| `close-file` | — | Close the document after the Unsaved Changes prompt |
| `menu-save`, `menu-save-as`, `toggle-edit` | — | Shared document editing actions |
| `file-changed`, `file-deleted` | watched canonical path | Ignore if it is not the active document |
| `folder-changed`, `folder-watch-error` | session ID | Refresh/report only for the current root |
| `theme-set` | `system` / `light` / `dark` | Manual theme selection |
| `nav-back`, `nav-forward`, `toc-toggle`, `find-in-doc` | — | Native navigation/view actions |
| `open-recent-file` | document path | Same guarded open as other interactive entry points |
| `open-recent-folder` | folder path | `open_folder`, which asks first if the folder is not granted |
| `clear-recent` | — | Clear recent files, recent folders and reading positions; rebuild the menu |
| `reset-preferences`, `forget-grants`, `reset-app-data` | — | [Maintenance](#maintenance) actions; the frontend confirms first |
| `request-exit` | — | Unsaved Changes prompt before native exit |

Native drag events are consumed separately by `events/drag.ts`; metadata
classification is not an extension-only filename guess. Rust records the same
native drag paths in `AccessState` before the frontend can call
`classify_drop`. Session IDs, render
tokens and document generations reject obsolete asynchronous results; an event
being well-typed does not make it current.

## Security model

### Trust boundaries

Markdown/text bytes, filenames, persisted settings, deep links, filesystem events,
and SVG output are untrusted. So is any path the webview sends: rendered content
runs in the same webview as the app code, so a path in an IPC call is not proof
that the user chose it. Rust runs as the current OS user; this application
is not a privilege boundary against another process using that same account.

- No frontend filesystem or shell plugin permission.
- Native pickers and narrow typed commands rather than generic file dispatch.
- Rust-held [access grants](#access-grants) decide which paths commands may
  read, write, watch or list.
- Bounded content reads, regular-file/type checks, and explicit error responses.
- Explorer root containment and cycle checks on open, not only enumeration.
- `textContent` for plain text and error labels; no untrusted HTML interpolation.
- Prevent default navigation before routing content links, and cancel any
  non-app navigation natively. HTTP(S) browser launch rejects credentials,
  controls, whitespace, and excessive URL length.

```mermaid
flowchart LR
    subgraph Untrusted["Untrusted input"]
        Content["Markdown, HTML and SVG"]
        Links["Deep links"]
        IPCPaths["Paths in IPC calls"]
    end
    subgraph Trusted["Trusted native sources"]
        Pickers["Native pickers"]
        OSOpen["Finder / Explorer / CLI"]
        Drops["Native drag and drop"]
    end
    Content --> Sanitizers["Sanitizers and CSP"]
    Content --> NavGuard["Navigation guard"]
    Links --> Confirm["Native confirmation"]
    IPCPaths --> Grants{"Access grant?"}
    Pickers --> Store["Grant store"]
    OSOpen --> Store
    Drops --> Store
    Confirm --> Store
    Store --> Grants
    Grants -->|Yes| FS["Filesystem command"]
    Grants -->|No| Confirm
```

### Access grants

`app/src/access.rs` owns `AccessState`. It records which documents and folders
the user has chosen, so commands act on those paths and not on whatever the
webview asks for.

**How a path becomes granted.** Only native flows create grants: the Open
File/Open Folder pickers, Finder or Explorer opens, single-instance CLI
forwarding, a completed native drop, a confirmed deep link, a confirmed
"Open File?"/"Open Folder?" prompt, a successful document read and Save As.
Grants are stored as canonical paths in `access-grants.json` in the app data
directory: up to 500 documents and 100 folders, most recent first. A missing or
corrupt store starts empty, which only means the user sees confirmations again.

**Decisions.** For a standalone document read, `document_decision` returns:

| Condition | Decision |
|---|---|
| Document is granted | Allow |
| Markdown file lexically inside the current document's directory (a relative link) | Allow |
| User already declined this path in this session | Deny |
| Anything else | Ask with a native "Open File?" confirmation |

`open_folder` follows the same allow / deny / ask pattern for folders. Reads
through an explorer session use the folder session's root checks instead.
Only one confirmation shows at a time (`begin_prompt`); a request that arrives
while one is open is declined. Declining records the
path as denied for the session and returns `Access was not granted`, which the
frontend treats as a silent cancel.

**Session scope.** Each read gets a sequence number from `begin_read`. Only the
newest read may set the current document, and that document's directory becomes
the scope for the [image protocol](#local-image-serving). Without this, a slower
superseded read could widen the image scope to a document the frontend had
already discarded. Save As updates the scope unconditionally.

**Writes, watches and drops.** `write_document` and `watch_file` need a grant.
`save_file_dialog` records the chosen destination, and `write_document_as`
accepts only that exact path, once. `main.rs` records native drag
enter/drop/leave paths before the frontend sees the event, and `classify_drop`
rejects paths that do not match the latest native drag.

**Trade-offs.**

- Recent files and session restore depend on persisted grants. Paths that were
  recent before grants existed prompt once after upgrading.
- Native Recent-menu clicks do not create grants, because the menu entries
  originate in the webview.
- Grants are local, unencrypted path lists. **Maintenance → Forget Granted
  Locations…** removes them all except the open document and folder; there is
  no UI to review or revoke individual paths, and Clear Recent Items does not
  revoke them (see the [backlog](backlog.md#release-validation-and-reliability)).
- Forgetting keeps the open document's grant because `write_document` and
  `watch_file` require one, and keeps the open folder so the explorer keeps
  working. It keeps session denials, so content cannot re-prompt for a path the
  user already declined. Because it only removes access, the command is safe
  to expose to the webview.
- This is an application policy, not an OS sandbox. A grant is checked by path,
  so it does not remove concurrent rename/symlink races.

### Sanitization and CSP

Markdown HTML is sanitized at AST and DOM boundaries. Mermaid output is sanitized
again as SVG. Do not rely on CSP as a replacement for sanitization or enable
document-controlled executable scripts.

1. **`rehype-sanitize`** (`sanitize.ts`) cleans the HAST before stringification.
   Its schema uses HAST property names (`className`, not `class`).
2. **DOMPurify** (`purify.ts`) runs on the final HTML string before insertion,
   in default string-in/string-out mode with only a custom `ALLOWED_URI_REGEXP`
   (no `IN_PLACE`, config mutation, hooks, Trusted Types or
   `SAFE_FOR_TEMPLATES`). The regexp is DOMPurify's default plus the
   `markdownviewer` scheme: the default list rejects unknown schemes and would
   strip every renderer-generated local image `src` on macOS. (The Windows form
   `http://markdownviewer.localhost` is already allowed.) `javascript:` and
   other unknown schemes remain blocked.
3. **SVG sanitizer** (`svgSanitize.ts`) is the only sanitizer for Mermaid output.
   Before testing a URL scheme it removes C0 controls, whitespace and DEL, because
   browsers ignore them when resolving schemes: `java\tscript:` and
   `\x01javascript:` both execute as `javascript:`, so a naive prefix check could
   be bypassed by a crafted diagram label. Anchors keep only `#fragment`
   targets, including the `xlink:href` form Mermaid emits.

The production CSP (`app/tauri.conf.json`) allows scripts only from the app and
the hashed theme bootstrap. It includes `wasm-unsafe-eval` for Shiki WASM
without JavaScript eval. Scripts and workers no longer allow `blob:`: the render
worker and Mermaid's ELK layout both load from bundled `/assets/` files.
`img-src` allows the app, `markdownviewer:`, `http://markdownviewer.localhost`
(Windows), `data:` and `blob:`. `connect-src` is limited to Tauri IPC.
`object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'self'` and
`form-action 'none'` block plugins, framing, base-URL changes and form
submission. Styles allow inline declarations for rendering/editor libraries.
Any CSP change must be reviewed together with rendering and protocol behavior;
development-server behavior is not proof of production CSP compatibility. For
example, without `wasm-unsafe-eval` the production WebView throws
`CompileError: Refused to create a WebAssembly object` and highlighting fails,
while `pnpm dev` hides the problem because Tauri injects a permissive development
CSP.

The capability file grants core/deep-link/window-state operations and dialog
confirm/message, but no broad fs, shell, or frontend file-picker permission.

### Local image serving

`file://` is never used for document images: it would let untrusted Markdown
reference arbitrary local files. The frontend resolves supported relative image
paths and strips unsupported schemes. `localImageUrl` then builds the same URL
form as Tauri's `convertFileSrc`: `markdownviewer://localhost/<encoded path>` on
macOS/Linux, `http://markdownviewer.localhost/<encoded path>` on Windows.
Because author-written absolute paths and URI schemes, including
`markdownviewer://`, are rejected by the resolver, raw Markdown cannot opt into
the custom protocol; only renderer-created URLs are expected to load.

> **Fixed bug.** Earlier builds requested `markdownviewer:///abs/path`. wry turns
> each request into an `http::Request`, and the `http` crate rejects a URI with
> an empty authority, so wry answered 404 before the handler ran. Local images
> therefore never loaded on macOS. The `localhost` host fixes this.

`protocol::respond` checks each request in this order:

```mermaid
flowchart TD
    Req["Image request"] --> Dest{"Sec-Fetch-Dest is a document or frame?"}
    Dest -->|Yes| FB["403"]
    Dest -->|No| Decode{"Percent-decodes?"}
    Decode -->|No| NF["404"]
    Decode -->|Yes| Scope{"Lexically inside the current document's directory?"}
    Scope -->|No, or no document open| FB
    Scope -->|Yes| Canon{"Canonicalizes?"}
    Canon -->|No| NF
    Canon -->|Yes| Kind{"Regular file with an image extension?"}
    Kind -->|No| FB
    Kind -->|Yes| OK["200 with MIME type"]
```

Every response, including errors, carries
`Content-Security-Policy: default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox`,
`X-Content-Type-Options: nosniff` and `Cache-Control: no-store`. The `sandbox`
directive without `allow-scripts` stops a served SVG from running script if it
is ever loaded as a document. WebView2 sends `Sec-Fetch-Dest`, so frame and
document loads are refused there. WebKit sends no `Sec-Fetch-Dest` for custom
schemes, so on macOS and Linux the response CSP and the navigation guard are the
protection.

The allowlist is PNG, JPG/JPEG, GIF, WebP, SVG, AVIF, BMP, TIFF and ICO;
extension checking is not content sniffing. Images over 50 MiB are refused,
because each one is read into memory whole. The custom protocol must never
become a general document or filesystem endpoint.

The scope check is lexical, so a symlink inside the document directory may
resolve to an image elsewhere, but never to a non-image file. This is a
deliberate decision: projects often link shared asset folders, and a served
image is only displayed, never sent anywhere, because the app makes no network
requests. Requiring the target inside the directory was rejected because it
breaks those projects without protecting anything that leaves the machine.

### Path, navigation and command invariants

The shared `resolveWithinBase` rejects an empty base, invalid percent encoding,
decoded absolute/scheme paths, NUL and lexical traversal above the document
directory. Both relative-image and Markdown-link helpers use it, so they do not
grow separate normalization policies. It is not a filesystem canonicalizer.

Deep-link routing requires `markdownviewer:///absolute/path`: empty authority,
not `markdownviewer://host/path`, which prevents hostname injection. The path is
percent-decoded exactly once, so `%20` becomes a space and a double-encoded
`%252E` stays the literal name `%2E` rather than `.`. Any website or app can
launch such a link, so after validation a native "Open Linked File?" dialog
shows the decoded path and nothing opens unless the user confirms.

Native document opens (argv, deep links, file associations and frontend IPC)
share `canonical_document`, in this order: OS canonicalization (resolves
symlinks and real `..` components, rejects missing paths), regular-file check,
then document kind from the resolved extension. `canonical_document` does no
percent-decoding of its own. Explorer
access adds root/session and symlink-cycle policy; standalone file opening
intentionally remains independent of the selected root.

All content-anchor clicks are default-prevented before routing, including SVG
anchors whose target is in `xlink:href`. Defaulting to
prevented is required: an unrouted link (a relative non-document path, absolute
path, or `mailto:`/`tel:`/`ftp:` scheme) would otherwise make the WebView
navigate away from `index.html` and tear down the running app. In-page anchors,
supported relative Markdown links and validated HTTP(S) launches are the explicit
cases. In-page lookup tries the literal ID, then the `user-content-`-prefixed ID
that `rehype-sanitize` applies to generated headings, then `[name]`; without
that bridge, author-written `#heading` links would not scroll. The browser
launcher rejects controls/whitespace (CRLF and argument-injection vectors),
credentialed authorities such as `https://user@example.com` (deceptive URLs),
non-HTTP(S) schemes and strings over 2,048 bytes.

The **navigation guard** in `main.rs` is a Tauri plugin `on_navigation` hook. It
is the second line of defence if content manages to navigate anyway, for
example through a scripted location change or a link that slipped past the
click handler. Without it, content could replace the app page with one the app
did not author, inside the window that holds the app's IPC capability.
`is_app_url` allows only `tauri://localhost`,
`http(s)://tauri.localhost`, `about:blank`/`about:srcdoc`, and the Vite dev
origin in debug builds. Everything else is cancelled and logged as
`Blocked navigation to …`.

Keep error handling explicit and avoid exposing unnecessary OS details. Errors
that escape every local handler reach `ui/errors.ts`, which logs each one and
shows an Unexpected Error dialog at most once every 30 seconds. It cannot undo a
partially applied UI update, so local `try`/`catch` stays the primary mechanism. Most
document I/O uses stable generic messages; some watcher/search/drop/system
errors currently include OS text or paths. Do not claim universal redaction.

Open Recent clicks carry only a generation-tagged menu id. Rust maps it to a
path recorded by the latest complete rebuild and ignores stale, malformed or
unrelated ids, so a click never opens whatever later took the same position.
The resulting `open-recent-file`/`open-recent-folder` events go through the
same grant checks as any other webview request. Saved reading positions are
validated field by field — ratio within 0–1, safe non-negative integer offsets,
anchors of at most 512 characters — and malformed entries are dropped. Anchors
are compared with heading `id`s, never used as CSS selectors, so tampered
storage can only change a scroll offset. `forget_access_grants` takes no paths
from the webview and only removes grants.

State commits follow successful reads/renders, and stale responses cannot
replace a newer document. Future write commands must enforce their own size,
path, destination and conflict rules. A native picker result is consumed once
through `AccessState`; it is never inferred from a path the webview sends later.

### Dependency advisories

Audit alerts require package, locked version, dependency chain, target and actual
advisory classification. Keep runtime vulnerabilities, development-tool alerts,
informational maintenance notices and static-analysis findings distinct. Do not
copy old version-floor or "safe because unused" claims across package upgrades.

The maintenance audit found no npm advisories at the time checked. OSV returned
four Rust **unmaintained** notices, not four verified exploitable vulnerabilities:
`chrono` (RUSTSEC-2026-0543), `zbus_names` (RUSTSEC-2026-0371), `zvariant`
(RUSTSEC-2026-0370), and `zvariant_derive` (RUSTSEC-2026-0372).
`chrono` is recorded under `serde_with` in the lock graph but absent
from the enabled all-target Cargo tree. The D-Bus crates arrive through
`tauri-plugin-single-instance` on Linux and are absent from the macOS/Windows
target trees checked. Their migration belongs with compatible upstream updates,
not forced transitive major-version overrides.

These are point-in-time results, not a clean-bill-of-health guarantee.
Historical DOMPurify/Vite/glib alert explanations must be revalidated against
current locks and targets. Parsing SVG with `DOMParser` avoids one live-HTML
insertion pattern; it does not certify the entire SVG/resource policy.

### Data protection and operational limits

There is no telemetry, remote document renderer, or application cloud sync.
External links open the user's browser; development installation can access
registries. Local storage contains paths, reading positions (path plus heading
id or offsets) and preferences, and is neither encrypted nor a recovery vault.
Use Maintenance → Clear Recent Items if sensitive path names should not
persist. `access-grants.json` in the app data directory also lists granted
paths in plain text; Clear Recent Items does not remove them, but Forget
Granted Locations… does. The recovery journal, `unsaved-edits` in the same
directory, holds an unencrypted copy of unsaved edits until they are saved or
discarded; Reset All App Data deletes it.

The 50 MiB cap limits file bytes, not render complexity or expanded AST/DOM size.
Tree virtualization limits DOM rows, not disk enumeration or all cached data.
There is no render time/memory sandbox or externally measured performance budget.
Report remaining hardening separately from implemented guarantees.

## State and filesystem watching

| State owner | Lifetime / contents |
|---|---|
| `AppState` | Active document, baseline/dirty text, editor mode, navigation history |
| `FolderExplorer` | Root session, pages, expansion, search, row model |
| Rust `FolderState` | Root, session ID, directory watcher, search cancellation token |
| Rust `WatcherState` | One active-document watcher |
| Rust `AccessState` | Persisted document/folder grants; session image scope, read sequence, Save As target, drag paths, denials and prompt guard |
| Rust `ShellState` | Last `sync_shell` report (its `dirty` intercepts ordinary native exit) and the built menu items |
| Rust `PendingOpen` | Take-once cold-launch file path |
| Rust `RecentPaths` | Paths behind the Open Recent items (files, folders), generation counter and rebuild lock |
| `settings.ts` | Guarded best-effort localStorage |
| Window-state plugin | Native window bounds |

Persisted keys are `theme`, `toc`, `recent`, `lastFilePath`,
`lastOpenFilePath`, `bundles`, `recentFolders`, `explorerSession`, and
`documentPositions`. The
pre-paint theme script intentionally reads `theme` directly; keep it consistent
with settings and update its CSP hash when changing the script.

Document change notifications are debounced by 300 ms, preserve view scroll on
reload, and are ignored while the editor is dirty. Directory events update the
explorer, not the document renderer. File watches must cope with rename-based
atomic saves and deleted files; test native event behavior instead of assuming
all platforms emit the same sequence.

## File watching

The active-document watcher stores one `RecommendedWatcher` in a mutex.
Construction and initial `watch()` must succeed before it replaces the previous
watcher. Dropping/replacing the stored watcher stops the old watch; document
close explicitly unwatches. The folder watcher is independent.

```mermaid
flowchart TD
    OS["Native file event"] --> Kind{"Event kind"}
    Kind -->|Rename or Remove| Exists{"Watched path still a file?"}
    Exists -->|Yes| Changed["file-changed"]
    Exists -->|No| Deleted["file-deleted"]
    Kind -->|Modify or Create| Changed
    Changed --> Guard{"Current path, clean, outside save suppression?"}
    Guard -->|Yes| Debounce["300 ms trailing debounce"]
    Debounce --> Reload["Reload without history push; restore scroll"]
    Guard -->|No| Ignore["Do not overwrite editor"]
    Deleted --> Recover["Dirty buffer: Save As or explicit discard"]
```

Rename and remove events are handled alike. If the watched path is still a
file, another file was renamed over it (how this app, VS Code and Vim save), so
it changed; otherwise it was moved away or deleted. Windows reports a file
replaced by a rename as removed, so a removal alone does not mean deletion.
This is intended atomic-save compatibility,
not certification of every editor/filesystem event sequence; native testing
must cover re-arming and repeated replacement on each target.

Coalescing remains in the frontend beside rendering. Closing cancels queued
reloads. Auto-reload captures `#content.scrollTop`, waits for rendering including
diagrams, and restores it clamped to the new content; manual navigation does not
use that restoration. A future heading-based anchor could improve reading-place
preservation after large edits. Backend coalescing could reduce IPC traffic but
is not required for the existing debounce.

## Theme system

```mermaid
flowchart LR
    Stored["Stored system / light / dark"] --> Boot["Pre-paint theme script"]
    Boot --> Class["html.dark and app CSS"]
    OS["OS appearance change"] --> System{"Preference is system?"}
    System -->|Yes| Apply["Apply effective theme"]
    Menu["View Theme selection"] --> Save["Persist preference"]
    Save --> Apply
    Apply --> Class
    Apply --> Diagram["Initialize Mermaid; re-render retained sources"]
    Class --> Code["Select Shiki palette without code re-render"]
```

`theme.ts` owns preference/effective-theme handling through `settings.ts`.
System changes are ignored for pinned Light/Dark choices. The preference is
part of the `sync_shell` report, which sets the View → Theme check mark at
startup and after every change.

The synchronous theme bootstrap in `index.html` reads `theme` before paint and
adds `html.dark` when needed. Its exact source is allowed by a CSP SHA-256 hash;
changing the script requires updating that hash. Storage failure must not stop
startup. This minimizes theme flash; do not turn it into an unconditional
zero-flicker performance claim.

`ui/styles/app.css` is linked from the `index.html` head rather than imported
by `main.ts`. A linked stylesheet blocks the first paint until it loads, so the
first frame is the styled shell in the right theme. Imported CSS arrives only
with the script graph, which during `pnpm dev` left the window blank for
seconds. The window still opens immediately, and before the WebView's first
paint the platform's default (white) background can show briefly.

Shiki palettes are already in the generated code markup and switch through
CSS custom properties. Mermaid colors are baked into SVG, so diagrams render
again from `data-mermaid-src`; source files are not re-read. Editor chrome follows
app tokens and its syntax theme is reconfigured separately.

## Navigation history

`NavigationHistory` in `history.ts` owns the in-memory stack and cursor.
`AppState.navigatingHistory` suppresses new entries for Back/Forward and reload;
new interactive opens truncate the forward branch. Closing resets the stack.
The stack is not persisted across restarts.

`canBack` and `canForward` in the `sync_shell` report enable Back and Forward.
Open failures are handled without committing a new active document; history
cursor/error behavior should be covered when extending navigation.

`links.ts` delegates content clicks once. `resolveMdHref` removes query/fragment
from a relative Markdown destination before shared path resolution; it does not
implement cross-file fragment positioning. In-page heading lookup tries the
literal ID, then the sanitizer's `user-content-` prefix, then a matching named
anchor. Without that bridge, ordinary authored `#heading` links would miss
sanitized heading IDs. External-link hover shows a text-only URL tooltip after
450 ms; clicking still passes through Rust URL validation.

## Table of contents system

`events/toc.ts` owns a lazily created semantic navigation panel. After preview
rendering, `updateToc` extracts H1–H6 elements with IDs from the actual content,
retains heading levels for indentation, and creates click-to-scroll links.
Documents without headings show "No headings found".

The observer is disconnected/rebuilt for each preview. `IntersectionObserver`
uses the document scroll container as root and
`rootMargin: '-10% 0px -85% 0px'` to highlight one heading near the reading zone.
The active entry is kept in view inside the panel.

`toggleToc` persists open/closed state; `.toc-visible` and `#app.toc-open`
coordinate visibility/layout. `clearToc` hides/empties it on document close;
plain text disables the menu action. Responsive CSS can suppress the panel
without rewriting the saved preference. `tocVisible` in the `sync_shell`
report sets the check mark.

## In-document search

`events/search.ts` maintains one mark.js instance for the current content
container. Input first removes prior marks, then runs case-insensitive
whole-query matching (`separateWordSearch: false`, partial accuracy). Results
are collected from generated `mark` elements and the current match receives
`.search-current`. Mermaid figures/error contents are excluded.

Enter/Down and Shift+Enter/Up move cyclically through matches; the counter shows
the current/total or "No matches". Escape, the close control or click-outside
closes the bar and removes marks. A visible query is reapplied after reload.
`.search-open` controls visibility and `#app.search-active` offsets the TOC.

The native Find event and keyboard fallback share dispatch. Plain text in edit
mode uses CodeMirror search; rendered Markdown/literal reading uses mark.js.
This is different from explorer name search: neither is a repository content
index, and the rendered search is not a promise to find hidden source syntax
or every match spanning arbitrary DOM boundaries.

## Open Recent

File → Open Recent shows recent files and recent folders in one native
submenu. `settings.ts` owns the lists and their limits: ten files and five
folders, newest first, deduplicated, and trimmed on read so longer lists from
earlier releases shrink. `events/recent.ts` sends them to the menu. A document
is recorded the moment it opens successfully (`main.ts`), and so is a folder
(`explorer.ts`); what is open now is listed too. Failed opens add nothing.

```mermaid
sequenceDiagram
    participant UI as Frontend
    participant Menu as menu.rs
    participant Main as main.rs menu handler
    UI->>Menu: sync_recent_menu(files, folders) — the stored lists
    Menu->>Menu: bump generation, clear paths, rebuild items
    Main->>Menu: RecentPaths.action("rd-7-0")
    Menu-->>Main: OpenFolder(path) only if generation 7 is current
    Main->>UI: open-recent-folder(path)
    UI->>UI: explorer.open(path) → open_folder asks if ungranted
```

See the [Native Open Recent and Maintenance menus](#native-open-recent-and-maintenance-menus)
decision for why folders share this submenu.

`sync_recent_menu` asynchronously finds the submenu, removes a bounded number of
old items, and appends the files then the folders. When both lists are
non-empty each has a disabled *Files*/*Folders* heading; an empty menu shows a
disabled *No Recent Items*. Clear Recent Items always comes last and, like
its Maintenance twin, is disabled while both lists are empty. Labels are the
name and abbreviated parent. IDs embed a generation — `rf-{gen}-{idx}`,
`rd-{gen}-{idx}`, `rfc-{gen}` — so reused IDs never collide with items Tauri
still holds, and a click on a stale item is ignored rather than opening
whatever now sits at its index. The paths are recorded only after a complete
rebuild of the same generation.

`open-recent-file` and `open-recent-folder` use the ordinary guarded open. Menu
clicks never create grants because the paths originate in the webview; an
ungranted entry (for example, one recorded before grants existed) shows a
one-time "Open File?"/"Open Folder?" confirmation. A missing entry offers
Remove/Keep rather than silently disappearing. Clear Recent Items removes both
lists, the [reading positions](#reading-positions) and saved explorer state. Native recents do not
integrate with Dock recent documents or Windows Jump Lists.

## Reading positions

`settings.ts` stores `documentPositions`: the last 100 documents, most recent
first, each with a scroll `ratio` (0–1) plus either a heading `anchor` and pixel
`offset` below it (preview) or `top`/`cursor` character offsets (editor).

| Moment | Behavior |
|---|---|
| Scrolling settles (250 ms), leaving a document, closing it, quitting, `pagehide` | Capture the place of the document on screen |
| `loadFile` for a different path | Capture the old document after the read succeeds, stop tracking while panes swap, restore the new one after rendering |
| Reload of the same path | No restore; `reloadCurrentFile` keeps the current offset |
| Save As | The place is captured for the old path and tracking moves to the new one |

The preview restores to the saved heading when it still exists, otherwise to
the ratio; plain text and documents without headings use the ratio. A preview
position restored in Edit Mode uses the ratio. Editor offsets are clamped to the
current text. See the
[Heading-anchored reading positions](#heading-anchored-reading-positions)
decision and, for storage validation, the
[command invariants](#path-navigation-and-command-invariants).

## Maintenance

The **Maintenance** submenu (app menu on macOS, end of File elsewhere) replaces
deleting app-data folders by hand:

| Item | Frontend | Rust |
|---|---|---|
| Clear Recent Items | `clearRecentItems()` (recent files and folders, reading positions, explorer state) and menu rebuild; no confirmation | — |
| Reset Preferences… | Confirm; remove `theme`, `toc`, `bundles`; apply the system theme and TOC default live and report both to the menu | — |
| Forget Granted Locations… | Confirm | `forget_access_grants(keepDocument: true if a document is open)` |
| Reset All App Data… | Confirm (mentions unsaved changes when dirty); close folder, delete the recovery journal, show welcome, then clear every `settings.ts` key and apply default preferences | `close_folder`, `clear_recovery`, then `forget_access_grants(keepDocument: false)` |

Reset All App Data closes the folder and document before clearing so that
nothing still open writes its state back afterwards. Failures are reported in a
dialog rather than dropped. What each item deliberately keeps is recorded in
the [Native Open Recent and Maintenance menus](#native-open-recent-and-maintenance-menus)
decision.

## Build, packaging, and extension workflow

Use the versions in `.node-version`, `package.json`, and
`app/rust-toolchain.toml`. `setup.py` reads these pins, validates platform tools,
installs locked project dependencies, fetches locked crates, and refreshes the
frontend. User-level tool installation is opt-in with `--install-tools`.

`pnpm dev` runs Vite and Tauri together. `pnpm bundle` builds frontend assets and
native bundles for the host. Standalone Cargo checks need an existing frontend
build; do not run Vite's output-clearing build concurrently with Tauri embedding.
`app/build.rs` generates stale/missing platform icons from `app/icons/icon.svg`
and embeds the short git commit that About shows on macOS.

When adding a feature:

1. Define product behavior, error/cancellation semantics and capability needs.
2. Reuse shared document state or keep truly independent explorer state separate.
3. Add typed Rust operations for filesystem work; move blocking I/O off the UI thread.
4. Check every webview-supplied path against `AccessState` or a folder session;
   create grants only from native flows.
5. Preserve dirty edits and reject stale async results before committing state.
6. Add focused happy/error/race tests plus [release checklist](release-checklist.md) steps.
7. Update product, architecture and backlog together; remove obsolete promises.

## Testing strategy

### What passing tests mean

The suites exercise pure state, DOM behavior with native stubs, filesystem
fixtures, rendering boundaries, and mocked setup actions. They do not execute
every possible input or certify native WebViews/platforms. Add a focused
regression for a fixed bug, including its failure path, rather than tests that
only duplicate implementation constants. Unautomated platform checks are tracked
in the [release checklist](release-checklist.md#5-native-acceptance-matrix).

### Running the gate

Run the [README verification commands](../README.md#verify) from the root, with
the project Node runtime selected. They may run in parallel, except that
`pnpm build` finishes before the cargo test, clippy and build steps: Tauri
embeds `dist/`, which Vite replaces
([parallel verification](../AGENTS.md#parallel-verification)). No dependencies should be installed for a test-only
edit unless the validation actually reports missing tooling.

Vitest uses happy-dom by default. Rendering-pipeline tests use Node's native Web
APIs; DOMPurify, SVG and mark.js-specific tests use jsdom where inert parsing or
DOM text rewriting requires it. The shared setup supplies deterministic storage
and browser stubs. Tauri command/event/dialog stubs are under
`ui/__tests__/stubs/`; they cannot validate native permission wiring by themselves.
Rust tests use temporary directories and are embedded alongside source.
Python tests use standard `unittest` with subprocess/installers mocked.

### Scenario ownership

| Area | Automated coverage / suite |
|---|---|
| Document classification | Rust `commands::document::tests`: case-insensitive Markdown, `.txt`, extensionless text, unsupported types |
| Content validation | UTF-8/BOM, literal markup, invalid bytes/controls and known binary signatures, actual read-size cap |
| Writes | Rust document tests: Save/Save As, matching kind/extension, Markdown names without an extension, new/existing/missing parents, content size; atomic replacement that keeps permissions, read-only protection, hard links, symlinks and (macOS) extended attributes and leaves no temp files; refusing to overwrite another program's changes (different content, grown past the limit) unless no version is given, while a touched but unchanged file saves |
| Folder listings | Rust folder tests: nested/hidden/unsupported entries, folders-first order, pages, root/sibling boundaries |
| Symbolic links | Unix Rust folder tests: aliases, target classification, outside-root/broken links, ancestor cycles, search deduplication |
| Recursive name search | Hidden/unexpanded matches, case folding, 500-result notice, cancellation during traversal, deep accessible trees |
| Drop classification | Rust folder tests: dotted directory names and extensionless files |
| Tree behavior | `explorer.test.ts`: lazy expand/collapse, unsupported entries, active selection, keyboard navigation, Retry, stale session results |
| Paging/refresh | Loaded pages and selection survive refresh; invalid/non-advancing offsets stop with a visible error |
| Virtualization | Large listings mount bounded rows; keyboard End reaches an unmounted row; mouse scroll retains offscreen focus |
| Virtualized lifecycle | `virtualTree.test.ts`: refreshing focused rows, shrinking/clamping, preferred tab stop without stealing focus, closing |
| Search UI | Relative paths, limit/errors, query cancellation and stale-result rejection |
| Explorer persistence | Reopening a folder restores its expansion (including later-page ancestors) without opening a document; selection follows the open document; one folder's state never applies to another; closing keeps the state and the recent entry; a folder left open after Clear Recent Items is not remembered again until reopened; a folder is listed in Open Recent as soon as it opens; a folder that no longer opens can be removed |
| Settings | `settings.test.ts`, `storage.test.ts`: malformed values, safe defaults, bounded deduplicated recent files and folders (trimming longer lists from earlier releases), per-folder explorer state (earlier single-folder format, malformed entries, dropped with its recent folder), storage failures, reading-position caps/validation/write normalization, Reset Preferences and Clear App Data key scopes |
| Mixed-document lifecycle | `documentLifecycle.test.ts`: literal text, edit/Save/Save As, dirty cancellation, retained canceled/failed deleted-file recovery, duplicate exit-request suppression, Markdown transitions, history, opening a folder (picker, drop, Open Recent) closing a document outside it but not one inside it or when the folder fails to open, starting a never-seen document at the top (including drops), preserving the reading position on reload, startup without reopening a folder and forgetting a last document that no longer opens; a document listed in Open Recent as soon as it opens; File Changed on Disk (Cancel keeps the edits, Overwrite saves, the next save does not ask) and discarding edits that held back a reload shows the file on disk; reading positions restored by heading, ratio and editor cursor across navigation and restart; Open Recent folders; Maintenance confirmations, cancel paths, errors and Reset All App Data; Unsaved Changes (Save, Don't Save, Cancel, failed save) for Close File, Close Folder with a document inside or outside the folder, opening another document, Back and quitting |
| IPC error texts | `document.test.ts`: the Rust error constants the UI acts on (`CHANGED_ON_DISK`, `FILE_NOT_FOUND`, `NOT_GRANTED`) still match its checks |
| Unsaved-edit recovery | Rust `recovery::tests`: round trip with newlines and quotes in the path, clearing, unreadable and oversized journals deleted, oversized edits refused. `recovery.test.ts`: only the newest edits written per interval, a delete waits for a write under way, an earlier session's journal kept until discarded. `documentLifecycle.test.ts`: restore at launch with the starting version; journal deleted on Save, Discard, confirmed exit and when the file already holds the edits |
| Editor | `editor.test.ts`: language/text/theme, editor lifecycle and clamped position get/set |
| Uncaught errors | `errors.test.ts`: every uncaught error or rejection is logged, the user is told at most once per 30 seconds, browser ResizeObserver notices are ignored, and a failing report does not loop |
| Rendering | `pipeline.test.ts`: representative GFM/code/paths and WebView `Response.bytes()` compatibility |
| HTML/SVG boundaries | `purify.test.ts`, `svgSanitize.test.ts`, `resolvePath.test.ts`: unsafe content/URLs, fragment-only diagram links (`href` and `xlink:href`), local path policy, `localImageUrl` encoding per platform, literal error output |
| Navigation/UI | `history`, `links` (including SVG `xlink:href` anchors), `toc` (including preference refresh), `search`, `recent` (full lists including open items, file/folder caps, Clear Recent Items), `theme`, `dom`, `images`, `codeBlocks` suites |
| Open Recent menu | Rust `menu::tests`: home shortening at path boundaries, labels, item ids mapped to current paths; stale, malformed and unrelated ids ignored |
| Menu rules | Rust `app_menu::tests`: unique ids; only always-available items enabled with nothing open; document, Save, folder and navigation rules; text commands need a focused text field or a native dialog; a hidden window leaves only items that show it or need no window; check marks; the About commit matches `git rev-parse` |
| Shell report | `shellReport.test.ts` and Rust `app_menu::tests` parse the same `fixtures/shell-report.json`; only changes are sent, a failed send is retried, text-field focus sets `typing`. `documentLifecycle.test.ts` and `explorer.test.ts`: the report follows the document, unsaved and edit state, theme, TOC and explorer |
| App version | `version.test.ts`: `Cargo.toml`, `Cargo.lock`, `tauri.conf.json` and `package.json` carry the same version |
| Access grants | Rust `access::tests`: MRU-capped persisted grants, corrupt store, denial until a trusted grant, document decisions, one prompt at a time, one-shot Save As target, native drag paths, superseded reads, lexical scope, forgetting all but open locations while keeping declines |
| Image protocol | Rust `protocol::tests`: extension allowlist; security headers on success and refusal; document/frame destinations refused; out-of-scope, no-scope and `..` requests; non-image, directory and missing files; images over 50 MiB; symlinked asset folders; image-named symlinks to other files |
| Native URL helpers | Rust system/main tests: URL schemes/credentials/controls, deep-link authority, single percent-decoding and missing paths, navigation allowlist |
| Setup | `tests/test_setup.py`: platform failure, opt-in tools, missing Node, failed steps, version parsing, pinned working directory, locked installs, fresh builds, Corepack failure and Windows command shims |

Unix symlink tests do not certify Windows reparse-point behavior. Protocol
response tests call the handler directly, so they do not prove WKWebView or
WebView2 request behavior; those checks are in the
[release checklist](release-checklist.md#4-security-hardening-checks).
When a suite lacks a proposed scenario, describe it as a gap until it is added.

### Test conventions

Use temporary fixtures, resolve asynchronous work deterministically, and restore
spies/global descriptors after each test. Test cancellation with pending promises,
not only synchronous mocks. Keep tests hermetic: no production credentials,
external document uploads, or real OS/tool installation. Screenshots may support
manual results but must not be presented as evidence for untested behavior.
