# Markdown Viewer — Product Overview

**A focused, offline-first home for local documentation, diagrams and quick edits.**

Read project notes, explore a documentation folder, understand a diagram, and make
a quick correction without opening a full IDE or uploading files. Markdown Viewer
is a local-first desktop application built around **one active document and an
independent folder explorer**. Reading is the default; editing is optional.

The target desktop platforms are macOS and Windows. Platform support is a release
validation obligation, not a claim that every OS version has been tested. There
are no published startup, memory, or installer-size benchmarks yet.

## Value proposition

- **Private by design:** local documents, no account, telemetry or cloud renderer.
- **Useful for real documentation:** prose, GFM tables/tasks/footnotes, diagrams
  and highlighted examples belong in the same reading workflow.
- **Read first, edit when needed:** keep the dedicated viewer experience while
  allowing explicit, small corrections.
- **A companion to your tools:** watch files saved by another editor, follow
  documentation links, or browse a project without turning the app into an IDE.

Using the OS WebView avoids bundling another browser engine. A small footprint
and responsive reading remain design goals, not unmeasured performance promises.

## How it works

```mermaid
flowchart LR
    Open["Open file or browse folder"] --> Validate["Rust validates paths and content"]
    Validate --> Kind{"Document kind"}
    Kind -->|Markdown| Render["Local parser, code highlighting and diagrams"]
    Kind -->|Plain text| Literal["Literal text view"]
    Render --> Read["Read and navigate"]
    Literal --> Read
    Read --> Edit["Optional editing"]
    Edit --> Save["Explicit Save or Save As"]
    Save --> Disk["Local disk"]
```

No Node.js runtime is needed by the installed application. Node.js, pnpm, Rust,
and Python are contributor tools; the packaged application uses Rust and the
operating system's WebView.

## Who it's for

| Use case | Benefit |
|---|---|
| An engineer exploring a repository | Browse nested folders, search names, and follow documentation links without leaving the viewer |
| A writer reviewing technical notes | Read formatted prose, tables, highlighted examples, and Mermaid diagrams together |
| A team reviewing version-controlled documentation | Open the same source locally without a hosted preview or sign-in; validate platform rendering differences rather than assuming pixel-identical output |
| Someone making a small correction | Switch to Edit Mode, inspect the preview, and explicitly save |
| Someone reading private local files | Document rendering stays on the machine; no account or cloud renderer is required |

## Key features at a glance

| Category | Implemented experience |
|---|---|
| Markdown | CommonMark/GFM rendering, sanitized HTML, tables, tasks, footnotes and links |
| Diagrams | Locally rendered Mermaid SVG with source/error fallback |
| Code | Shiki light/dark highlighting, horizontal overflow and one-click copy |
| Images | Relative local images from the document's folder, loading state and broken-image placeholder |
| Opening | Native file/folder pickers, drops, native association/deep-link entry points and CLI forwarding to a running instance; links from other apps ask before opening |
| Explorer | Collapsible hierarchy, hidden entries, supported internal links and independently scrolling virtual rows |
| Finding files | Recursive name search, relative results, and recent files and folders in File → Open Recent |
| Plain text | Literal UTF-8 `.txt`/extensionless viewing and editing |
| Editing | Opt-in CodeMirror, Markdown live preview and explicit Save/Save As |
| Live reload | Native filesystem notifications with debounced, scroll-preserving reload |
| Navigation | Back/Forward, relative Markdown links, heading anchors and external URL tooltip |
| TOC and Find | H1–H6 scroll-spy panel; rendered-text match highlighting/navigation |
| Theme | System/Light/Dark preference; local code palettes and diagram re-theming |
| Persistence | Window bounds, preferences, recents, last document, per-folder explorer state and per-document reading position |
| Maintenance | Clear recents, reset preferences, forget granted locations or reset all app data from the menu |
| Menus | Items that don't apply are greyed out, not hidden; About shows the version and build commit (macOS) |

These are the current baseline. Future syntax and product proposals remain in
[backlog.md](backlog.md), not hidden inside the feature list.

## Feature details

### GitHub-flavored Markdown

- CommonMark/GitHub-flavored Markdown: tables, task lists, strikethrough, links,
  footnotes, fenced code, and sanitized inline HTML.
- Syntax-highlighted code via Shiki, with light/dark palettes and copy buttons.
- Mermaid diagrams rendered locally as SVG. Invalid diagrams show an error and
  their source rather than stopping the document.
- Relative local images from the document's folder and its subfolders; remote
  image/font loads are blocked by the application's content security policy.
- Literal plain-text display: HTML and Markdown characters are not interpreted.

Supported candidates are `.md` / `.markdown` (case-insensitive), `.txt`, and
extensionless files. The backend validates the complete bounded content as UTF-8,
retains an optional UTF-8 BOM, and rejects invalid encoding, disallowed control
characters, and known binary signatures. Reads and saves have a **50 MiB** limit.
This conservative policy is not a universal binary detector. UTF-16, other legacy
encodings, and arbitrary source-code extensions are not currently supported.

Task checkboxes are display-only. Superscript, subscript, highlight syntax,
definition lists, styled callouts, image captions/sizing, and Markdown math are
not shipped merely because extension slots exist.

GFM tables retain alignment; task checkboxes display their checked state without
writing to disk. Autolinks and footnote references are navigable. Supported HTML
such as disclosure blocks is subject to the sanitizer policy, not unrestricted
raw-HTML passthrough. There is no "trust this document" switch that disables the
normal HTML sanitation path.

> **For engineers:** unified/remark/rehype supplies structural transformations
> and source positions. The unified/Shiki stage normally runs in a worker;
> Mermaid and DOM enhancements remain on the UI thread, and worker failure has
> an in-thread fallback. Frozen processors are cached per enabled extension set;
> per-document base paths travel through VFile data. See the
> [parser decision](architecture.md#markdown-parser-remarkunified) and
> [pipeline](architecture.md#rendering-pipeline) for ordering and limits.

### Mermaid diagrams

Mermaid fences render locally as inline SVG. The bundled engine supports familiar
families such as flowchart, sequence, class, state, entity-relationship, Gantt,
git graph, pie, user journey, mindmap and timeline. Support follows the bundled
engine and the app's sanitizer; not every upstream dialect/layout is individually
certified, and output need not exactly match another hosting platform.

Changing the application theme re-renders diagrams from retained source without
re-reading the file. Invalid diagrams show the error and original source in a
scrollable block; empty fences get a neutral placeholder. A bad diagram should
not prevent the rest of the document from being read.

> **For engineers:** Mermaid extraction precedes Shiki so diagram source is not
> highlighted as code. Rendering waits for visible preview layout, uses unique
> IDs, and inserts a sanitized fragment into a figure. Its SVG sanitizer is
> separate from the Markdown HTML boundary because labels can contain HTML
> inside `foreignObject`. See [Mermaid rendering](architecture.md#mermaid-rendering)
> and the [decision rationale](architecture.md#diagram-renderer-mermaidjs).

### Syntax-highlighted code

Shiki provides a broad bundled language set using TextMate grammars familiar
from VS Code. Both `github-light` and `github-dark` palettes are generated during
rendering and selected through CSS when the theme changes; code blocks do not
need to be parsed again just to switch colors. Unknown language labels remain
readable. Wide code blocks scroll horizontally.

Grammars, themes and highlighter assets are bundled locally, not fetched from a
CDN. Familiar grammar technology is a benefit, not a promise of exact VS Code
editor appearance. See the [Shiki decision](architecture.md#syntax-highlighter-shiki)
for bundle-size, compatibility and sanitizer trade-offs.

### Code block copy button

Each highlighted code block has a **Copy** button. It copies text, not the
highlighted HTML, and briefly changes to **Copied!** after success. Mermaid
fences are diagrams rather than code-copy targets.

> **For engineers:** `attachCopyButtons` in `ui/renderer/codeBlocks.ts` reads
> `code.textContent` after rendering. Clipboard failure currently leaves the
> viewer usable without a dialog or success label; richer failure feedback is
> a UX refinement, not a shipped guarantee.

### Local images

Relative images resolve from the open document's directory. Loading images show
a skeleton state; failed images get a placeholder and path tooltip. The renderer
rejects out-of-base relative paths and author-supplied remote/absolute/custom
protocol image URLs. Inline `data:`/`blob:` sources have a separate allowed path.
Remote image and font origins are excluded by production CSP. File names with
spaces or non-ASCII characters work, including on macOS, where an earlier URL
format made every local image fail to load.

> **For engineers:** approved relative paths are rewritten by `localImageUrl`
> to `markdownviewer://localhost/<path>` (WebView2:
> `http://markdownviewer.localhost/<path>`) for the image-only protocol
> handler. Rust serves only paths lexically inside the directory of the
> document currently on screen, then requires a canonical regular file with
> an allowed image extension and refuses document/frame loads. Every response
> carries a sandboxing CSP, `nosniff` and `no-store`. Images over 50 MiB are
> not shown. The scope is lexical, so a symlink inside the folder can reach an
> image elsewhere by design; see the
> [image boundary and limitations](architecture.md#local-image-serving).

### File opening

| Entry point | Behavior |
|---|---|
| File → Open File / Cmd/Ctrl+O | Native picker starts from the current or last successful location |
| File → Open Folder / Cmd/Ctrl+Shift+O | Native folder picker changes the browsing context; a document outside the new folder closes, after Unsaved Changes if it has edits |
| Drag-and-drop | A supported file opens directly when no document is open; replacing an open document first asks for confirmation, then the normal unsaved-changes guard applies; a directory becomes the explorer root, like File → Open Folder |
| Native association | Bundles register `.md` / `.markdown`; macOS Finder opens are handled on cold launch and while running |
| Additional-instance CLI path | A supported path is forwarded to the running instance; ordinary cold-start positional arguments are not consumed ([deferred](backlog.md#deferred-scope)) |
| Deep link | `markdownviewer:///absolute/path/to/file.md` uses an empty authority; the path is percent-decoded once, validated, and opened only after an "Open Linked File?" confirmation |
| File → Open Recent | Reopen one of the last ten documents or five folders without retyping the location |

Pickers may show unsupported files via All Files; backend validation still
decides whether they open. Multiple dropped items are not a multi-document
workspace: the backend chooses a supported candidate. A dotted directory name
is classified by filesystem metadata, not mistaken for a Markdown file.

Files and folders you choose yourself (picker, drop, Finder/Explorer open, CLI
path) open without extra questions. A path that reaches the app any other way,
such as a deep link or a recent entry saved before this release, is confirmed
once; after you accept, the app remembers it.

> **For engineers:** document reads share `canonical_document` plus bounded
> UTF-8 validation and an `AccessState` grant check. Explorer reads also
> validate their folder session/root. Single-instance routing forwards opens;
> macOS cold-start native opens use a take-once `PendingOpen`. The scheme is
> registered by the deep-link plugin; image requests and native deep-link
> routing have distinct responsibilities. See
> [access grants](architecture.md#access-grants).

### Folder browsing and plain text

Open a folder with the native picker, a directory drop, or File → Open Recent,
and close it with File → Close Folder (Cmd/Ctrl+Shift+W). Opening a folder
keeps a document inside it and closes one from elsewhere, first asking
**Unsaved Changes** (Save, Don't Save or Cancel) when it has edits; Cancel keeps
the document open beside the new folder. Closing the folder closes the document
if it is inside the folder, asking the same way; a document from elsewhere
stays open.

The explorer provides:

- Collapsible hierarchy with indentation, icons, tooltips, and selection.
- Hidden files included by default; unsupported entries stay visible but disabled.
- Independently scrolling, virtualized rows and keyboard tree navigation.
- Lazy child loading and **Load more** for directories over 1,000 entries.
- Recursive, case-insensitive folder/file-name search, including unexpanded
  directories. Results show relative paths and stop at 500 matches with an
  explicit limit notice; inaccessible locations are reported.
- Internal symbolic links with target tooltips. Broken links, outside-root
  targets, and ancestor cycles remain disabled.
- Manual Refresh and live updates for loaded directory targets.

The explorer is fixed-width. Narrow windows hide the TOC first, then make the
explorer a toggleable overlay. Search does not search file contents, and
`.gitignore` filtering is not applied.

Folder search reads names, not file contents. A folder result reveals its place
in the hierarchy; a file result uses the same open/dirty/type checks as the tree.
Unsupported entries explain why they cannot open. Following an internal symlink
preserves the alias location while canonical targets identify the active file.
Reopening a folder, from File → Open Recent or anywhere else, brings back its
expanded folders and scroll position for the last five folders. A folder never
reopens by itself at launch.

> **For engineers:** listings are lazy/paged, search is cancellable, and both
> use root/session guards. Virtualization limits mounted DOM rows, not disk
> enumeration or all cached data. A separate watcher refreshes loaded directory
> targets without reloading the document. See the
> [folder architecture](architecture.md#folder-browsing-and-plain-text-documents).

### Live reload

When a clean document changes on disk, native notifications trigger an automatic
reload. Bursts are coalesced by a 300 ms debounce, and reading position is restored
after rendering, clamped if the content shrinks. Dirty editor text is not
silently replaced by an external save.

The watcher distinguishes ordinary modifications, rename-over saves and a file
being removed. This is designed to work alongside external editors, including
atomic-save patterns, but native event/re-arm behavior still needs acceptance
on each release platform. Reload is not guaranteed within a fixed number of
milliseconds.

> **For engineers:** `notify` selects native backends such as FSEvents and
> ReadDirectoryChangesW. One document watcher is kept alive separately from the
> explorer watcher. Reload avoids adding navigation-history entries, and
> closing cancels pending reload work. See
> [File watching](architecture.md#file-watching).

### Editing (split view)

**Edit Mode** uses CodeMirror. Markdown has an editor/preview split, debounced live
preview, and proportional scroll synchronization. Plain text uses a full-width
editor without a Markdown preview.

Save writes to the current file; Save As chooses a new location and preserves the
document kind. A title marker indicates unsaved edits. With unsaved edits,
closing the document or its folder, opening another document, Back/Forward and
quitting ask **Unsaved Changes** (Save, Don't Save or Cancel); if the save fails,
nothing closes. Leaving Edit Mode asks to discard them instead.
External-change notifications do not silently replace a dirty editor. If another program changed the file while you
were editing, Save asks before overwriting it (**File Changed on Disk**:
Overwrite or Cancel); Cancel keeps your edits, and discarding them then shows
the other program's version. Saving replaces the file in one step, so a
crash or full disk during a save leaves the previous version rather than a
half-written file, and the file keeps its permissions and, on macOS, its Finder
tags. There is no autosave, but a crash or forced quit does not lose unsaved
edits: they are kept in a recovery journal, and the next launch asks **Restore
Unsaved Changes** (Restore or Discard). Restore reopens the file in Edit Mode
with your edits, and Save still asks if another program changed the file since.
Up to the last second of typing can be lost.

Markdown editing includes language highlighting, line numbers and wrapped prose.
The editor chrome follows the app theme. Save As is available from reading mode
as well as Edit Mode and defaults to the current file's folder/name.

If a dirty file disappears, Save As recovery is offered. Canceling the picker or
a failed recovery write keeps the buffer; explicit discard closes it. Ordinary
native quit and Windows window close ask the same Unsaved Changes question. On
macOS, closing the window hides it without discarding the session, and clicking
the Dock icon brings it back. A forced quit or crash cannot be
intercepted; the recovery journal covers it instead.

> **For engineers:** CodeMirror is behind a small text-in/text-out wrapper.
> Initial rendering and live Markdown preview share `renderPreview`. The active
> write commands are `write_document` (requires an existing grant and the
> content version last read or written) and
> `write_document_as` (accepts only the path the native Save As dialog just
> returned). Snapshot/generation guards preserve edits typed
> during a save and avoid adopting results into another document. The
> [editor decision](architecture.md#editor-and-split-view) explains the
> proportional scroll/depth-counter and reload-suppression design.

### Navigation

Back/Forward history, relative Markdown links, heading anchors, an H1-H6 TOC, and
Find in Document support reading. Find searches the literal view or rendered
document; editing plain text uses CodeMirror's search panel.

Opening a different document starts at the top in both reading and editing views.
New opens truncate forward history. Auto-reloads do not create duplicate history
entries. Relative `.md`/`.markdown` links open within the permitted document-base
path; `#heading` links jump within the document. Cross-file fragment positioning
is not implemented.

External HTTP(S) links show a URL tooltip on hover and open in the system browser
on activation. Unsupported schemes and non-Markdown content links remain inert
rather than replacing the application shell. See
[Navigation history](architecture.md#navigation-history).

### Floating table of contents

The H1–H6 hierarchy provides click-to-jump and scroll-spy highlighting for
Markdown. Toggle it from View or Cmd/Ctrl+Shift+T. A document without headings
shows "No headings found"; closing a document clears the panel.

TOC preference survives restarts, while responsive layout may temporarily
suppress it to make room for the explorer/editor. It is not a resizable panel.
The [implementation guide](architecture.md#table-of-contents-system) explains
DOM extraction, observer lifecycle and class-based visibility.

### In-document search

Cmd/Ctrl+F opens reading-view Find or CodeMirror Find when editing plain text.
The reading bar highlights case-insensitive matches, displays current/total,
and navigates with Enter/Down or Shift+Enter/Up. Escape, close, or click-outside
removes the reading highlights. No-match feedback is explicit.

Rendered prose, tables and code can be searched; Mermaid figures are excluded.
This searches displayed text rather than raw Markdown syntax or the entire
folder. It is separate from recursive filename search.

> **For engineers:** mark.js owns rendered-text marks/navigation; it was chosen
> over `window.find()`, which cannot count matches or style all of them. The current
> container is rebound after a render and an open query is reapplied. See
> [search internals](architecture.md#in-document-search); do not infer arbitrary
> cross-node/source matching guarantees from the library choice.

### Open Recent

File → Open Recent lists up to **ten files** and **five folders**,
most-recently-used first, under *Files* and *Folders* headings when both are
present. An item appears as soon as it opens, including the document and
folder open now. Labels show the
name and abbreviated parent path. A missing entry offers Remove/Keep rather
than silently disappearing, and an entry saved before this release asks once
before opening. **Clear Recent Items** empties both lists, the saved reading
positions and explorer state; it is at the bottom of the submenu and in
Maintenance.

> **For engineers:** the lists, their limits and persistence are in
> `settings.ts`, menu sync in `events/recent.ts`, and async native rebuilding
> in `commands/menu.rs`. Menu IDs include generations so a stale item never
> opens whatever later took its place. See
> [Open Recent](architecture.md#open-recent).

### Reading positions

Each of the last 100 documents reopens where you left it — after following a
link, going Back/Forward, choosing it in the explorer or Open Recent, or
restarting. While reading Markdown, the place is kept relative to the nearest
heading, so it survives images or diagrams above it rendering at a different
height. In Edit Mode the first visible line and cursor are kept. Positions are
hints: if the file changed, they are clamped to the new content, and a document
never seen before starts at the top. Reloading after an external change keeps
the current place instead.

> **For engineers:** see [Reading positions](architecture.md#reading-positions)
> for capture/restore timing and storage validation.

### Light / dark theme

| Preference | Behavior |
|---|---|
| System | Follow OS appearance changes |
| Light | Keep light appearance regardless of OS |
| Dark | Keep dark appearance regardless of OS |

View → Theme persists the choice and synchronizes its checkmark. Code palettes
switch through CSS; diagrams re-render locally; editor styling follows the app.
A pre-paint bootstrap minimizes startup theme flash without enabling arbitrary
inline scripts. See [Theme system](architecture.md#theme-system).

### Session persistence

Theme, TOC preference, last document, recent files/folders, reading positions,
each recent folder's explorer expansion/selection/focus/scroll, and window bounds
persist across restarts. The last document reopens at launch; a folder does not.
Opening a folder closes the document only if it is outside the new folder;
closing a folder closes it only if it is inside that folder.
Edit-mode state and Back/Forward history do not persist; unsaved edits persist
only in the recovery journal until they are restored or discarded.

Queued macOS native cold-launch opens take precedence over restoring the last
document, and restoring unsaved edits takes precedence over both.
Unreadable/missing documents follow normal open-error handling once, and the
saved last document is then forgotten; restoration is
best-effort, not a guarantee of silent recovery. A restored document or folder
without an access grant asks once. The window guard clamps
off-screen bounds against an available monitor rather than promising exactly
the previous position after monitors change. Local path storage, including the
`access-grants.json` list of approved paths, is not encrypted, and neither is
the recovery journal of unsaved edits.

### Maintenance

**Maintenance** is in the app menu on macOS and at the end of the File menu on
Windows and Linux. Each item does one clearly bounded thing, and all except
Clear Recent Items ask first:

| Item | Effect |
|---|---|
| Clear Recent Items | Empties Open Recent, the saved reading positions and explorer state |
| Reset Preferences… | Theme follows the system again and the TOC is shown; nothing else changes |
| Forget Granted Locations… | Previously opened files and folders ask again before opening from Open Recent or a restored session. The open document and folder keep working, and locations declined this session stay declined |
| Reset All App Data… | Closes the document (after warning about unsaved changes) and folder, then does all of the above, forgets the last document and deletes any kept unsaved edits |

Window size and position are kept, and files on disk are never touched. This
replaces deleting app-data directories by hand, which also risks other apps'
data.

### Menus

Items that don't apply right now are greyed out rather than hidden, so each
menu keeps its shape and its shortcuts stay where you learned them.

| Item | Available when |
|---|---|
| Open File…, Open Folder…, Open Recent, Theme, Maintenance | Always |
| Save | The document has unsaved edits |
| Save As…, Close File, Find in Document…, Edit Mode | A document is open |
| Table of Contents | A Markdown document is open |
| Close Folder, Folder Explorer | A folder is open |
| Back, Forward | There is somewhere to go |
| Undo, Redo, Cut, Paste | A text field has focus: the editor, Find, explorer search, or the filename field of an Open or Save dialog |
| Copy, Select All | As above, or a document is open |
| Clear Recent Items | Open Recent lists something |

Check marks show Edit Mode, the TOC, the explorer panel and the theme. On
macOS, closing the window hides it; until it is shown again, items that act on
the document, folder or text are greyed out, and Open File…, Open Folder…, Open
Recent and the Maintenance items that ask first bring it back. **About
Markdown Viewer** in the app menu shows the version and, in brackets, the commit
the app was built from, for example "Version 0.1.0 (a1b2c3d)".

> **For engineers:** every item and its rules are declared once in
> `app/src/app_menu.rs`; the frontend reports what is open through
> `sync_shell`. See [Rust-owned menu state](architecture.md#rust-owned-menu-state).

## Architecture summary

For mid-level engineers evaluating or contributing to the app, responsibilities
remain deliberately separate:

```mermaid
flowchart TB
    subgraph UI["TypeScript in OS WebView"]
        Life["Document lifecycle and editor"]
        Tree["Independent explorer"]
        Render["Worker parser/highlighter; UI diagrams"]
        Prefs["Validated settings and navigation"]
    end
    subgraph Native["Rust and Tauri"]
        Doc["Document read/write/watch"]
        Root["Folder sessions, listing and search"]
        Access["Access grants"]
        Shell["Menus, pickers, deep links, image protocol, navigation guard"]
    end
    Life <-->|"typed commands and events"| Doc
    Tree <-->|"root-scoped commands and events"| Root
    Doc --> Access
    Root --> Access
    Shell --> Access
    Render --> Shell
    UI --> Shell
    Native --> Disk["Local filesystem and OS services"]
```

The [source map](architecture.md#source-layout) is the authoritative module
inventory; the [decision records](architecture.md#technology-decisions) preserve
why this design was chosen and which alternatives/trade-offs remain relevant.

## System requirements

The intended desktops are macOS with WKWebView and Windows with WebView2.
Contributor prerequisites and pinned tools are in the [README](../README.md#prerequisites).
Installed users do not need the development runtimes.

Minimum supported OS/WebView versions and measured resource budgets must be
established by release testing. Historical claims such as macOS 10.13 support,
sub-second startup or a particular idle-RAM range are not validated guarantees.

## Keyboard shortcuts

Use **Cmd** on macOS and **Ctrl** on Windows.

| Shortcut | Action |
|---|---|
| Cmd/Ctrl+O | Open file |
| Cmd/Ctrl+Shift+O | Open folder |
| Cmd/Ctrl+Shift+E | Toggle folder explorer when a root is open |
| Cmd/Ctrl+Shift+W | Close folder |
| Cmd/Ctrl+W | Close file |
| Cmd/Ctrl+S | Save dirty edits |
| Cmd/Ctrl+Shift+S | Save As, including from view mode |
| Cmd/Ctrl+E | Toggle Edit Mode |
| Cmd/Ctrl+[ / Cmd/Ctrl+] | Back / Forward |
| Cmd/Ctrl+F | Find in document |
| Cmd/Ctrl+Shift+T | Toggle Markdown TOC |

Arrow keys, Home, and End navigate the explorer; Left/Right collapse/expand
folders, and Enter/Space activate a row. Escape clears explorer search.
Proposed shortcuts are tracked separately in
[Planned keyboard shortcuts](backlog.md#planned-keyboard-shortcuts).

## Design and engineering context

| Decision | User benefit | Engineering trade-off |
|---|---|---|
| Tauri and OS WebView | Native desktop integration without bundling another browser | Rendering must be validated on WKWebView and WebView2 |
| Rust-owned filesystem commands | Filesystem access has a reviewable validation boundary | Frontend and backend IPC types must stay aligned |
| Separate folder/document state | Browse a folder without disturbing the document open from it | Requests, watches, and restoration need separate session guards; opening another folder closes a document outside it |
| Local unified/Shiki/Mermaid pipeline | Rich output without a rendering service | Grammar/diagram bundles add size and rendering cost |
| Lazy loading plus virtualized rows | Browse large trees without mounting every row | Enumeration still sorts an entire immediate directory; search is cancellable but not indexed |
| Explicit saving with a recovery journal | No unexpected autosave; a crash during a save never leaves a half-written file, and unsaved edits survive a crash | Up to the last second of typing can be lost; the journal is an unencrypted copy of unsaved edits |
| Last-resort error report | A failure no handler expected shows an Unexpected Error message instead of failing silently | Reported at most every 30 seconds; it cannot undo a partially applied screen update |
| One native Open Recent for files and folders | Reopen either from the same keyboard-accessible menu | Menu clicks carry ids, not grants, so ungranted entries still prompt |
| Heading-anchored reading positions | Return to the same section even if images render at a different size | Positions are hints; edits above the heading move the restore point |
| Bounded Maintenance actions | Reset one thing without deleting app folders by hand | Each action documents what it keeps (open work, window bounds, declines) |
| Menu rules owned by Rust | Items grey out consistently, including while the window is hidden | The frontend must report every fact the rules read; a report missing a field is rejected |

The extension registry supports future remark/rehype bundles and caches a frozen
processor per enabled set. Its four slots are currently empty: adding a syntax
feature still requires implementation, sanitization review, and tests. The
architecture guide explains safe extension points.

## Security

Document content is processed locally. The app has no telemetry, remote document
fetching, or cloud synchronization. External HTTP(S) links open in the system
browser only after activation; that browser can make its normal network requests.
Dependency installation and packaging can also require the network.

Untrusted input passes through layered path/content checks and HTML/SVG
sanitization; plugin filesystem/shell APIs are not exposed to the WebView.
These controls reduce risk, not guarantee immunity. The application runs with the
current OS user's permissions, is not a filesystem sandbox, and does not defend
against a fully compromised local account. Large or adversarial documents can
still consume substantial CPU and memory.

| Boundary | Implemented safeguard / limit |
|---|---|
| Document access | Rust access grants from native flows, regular-file/type checks, bounded UTF-8 reads and write-size validation |
| Explorer access | Folder grants, root/session checks, in-root symlink policy and cycle rejection |
| Links from other apps | Deep links are decoded once and confirmed before opening |
| Local images | Only images inside the current document's folder; document/frame loads refused |
| Markdown HTML | AST sanitization followed by DOMPurify before live insertion |
| Diagrams | Separate SVG filtering, including fragment-only diagram links, before preview insertion; CSP remains important for resources |
| OS navigation | Default-prevented content links; a native navigation guard keeps the window on the app; validated HTTP(S) browser launching |
| Permissions | No broad frontend fs/shell plugin permission |

These layers are complementary, not proof that arbitrary hostile input is
harmless. Saves replace files atomically and ask before overwriting another
app's changes, but a write in the moment between that check and the save is not
detected, and filesystem path checks do not eliminate concurrent mutation
races. Granted
paths stay granted until Maintenance → Forget Granted Locations… or the store's
cap removes them; there is no screen to review or revoke individual paths yet.
See the
[security model](architecture.md#security-model) for exact scope and gaps.

## Further reading

- [README](../README.md): setup, checks, development, and packaging.
- [Architecture](architecture.md): components, workflows, decisions, security, IPC, and testing strategy.
- [Release checklist](release-checklist.md): automated gate, packaging, upgrade notes, and native acceptance checks.
- [Backlog](backlog.md): actual gaps and future product choices.
