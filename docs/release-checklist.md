# Release Checklist

Run this before publishing a build. Automated suites prove pure logic, rendering
boundaries, and Rust filesystem/protocol behavior. They do not prove native
dialogs, WebView security behavior, packaging, or accessibility. Those need the
manual checks below on **both macOS and Windows**.

Record each result (pass, fail or not run) with the OS version, WebView version,
artifact name and commit. Never mark a step you did not run as passed. Open
product work belongs in the [backlog](backlog.md), not in this checklist.

## Contents

- [1. Automated gate](#1-automated-gate)
- [2. Package and sign](#2-package-and-sign)
- [3. Upgrade notes for this release](#3-upgrade-notes-for-this-release)
- [4. Security hardening checks](#4-security-hardening-checks)
- [5. Native acceptance matrix](#5-native-acceptance-matrix)
- [6. Sign-off](#6-sign-off)

```mermaid
flowchart LR
    Gate["Automated gate"] --> Package["Package and sign"]
    Package --> Upgrade["Upgrade check on an existing profile"]
    Upgrade --> Security["Security hardening checks"]
    Security --> Matrix["Native acceptance matrix"]
    Matrix --> Signoff["Record results and sign off"]
```

## 1. Automated gate

Run the [README verification commands](../README.md#verify) from the repository
root, one after another and in the listed order:

1. `python3 -m unittest discover -s tests -v`
2. `pnpm exec tsc --noEmit`
3. `pnpm test`
4. `pnpm build`. Never run it concurrently with Cargo, because Tauri embeds `dist/`.
5. `cargo fmt --manifest-path app/Cargo.toml --check`
6. `cargo test --locked --manifest-path app/Cargo.toml`
7. `cargo clippy --locked --manifest-path app/Cargo.toml --all-targets -- -D warnings`
8. `cargo build --locked --manifest-path app/Cargo.toml`
9. `git diff --check`

The [testing strategy](architecture.md#testing-strategy) maps scenarios to
suites. Run the gate on each release OS (there is no CI server); a run on macOS
does not certify Windows.

## 2. Package and sign

- Bump the version in `app/Cargo.toml`, `app/tauri.conf.json` and
  `package.json` together; `Cargo.lock` follows on the next `cargo build`
  without `--locked`. `version.test.ts` fails while any of the four differ.
- Build from a clean checkout of the release commit. On macOS, About Markdown
  Viewer shows `Version <version> (<commit>)`, and the commit matches
  `git rev-parse --short=7 HEAD`.
- `pnpm bundle` produces host bundles in `app/target/release/bundle/`:
  `.app`/`.dmg` on macOS, NSIS `.exe` and `.msi` on Windows.
- Confirm `app/build.rs` regenerated icons from `app/icons/icon.svg`.
- Run `pnpm audit --prod` (needs network) and classify any advisory as described
  in [dependency advisories](architecture.md#dependency-advisories).
- Apply the signing and notarization policy for each platform. A debug build is
  not an installer or signing validation.
- On a clean machine, test install, launch, `.md`/`.markdown` association, the
  `markdownviewer` URL scheme registration, and uninstall.

## 3. Upgrade notes for this release

This release adds Rust-held [access grants](architecture.md#access-grants). The
webview can no longer name an arbitrary path and have Rust open, save, watch or
list it.

- **One-time prompts after upgrading.** Files and folders that were recent or
  restored before the upgrade have no grant yet. The first time each one opens
  from File → Open Recent or session restore, a native "Open File?" or "Open
  Folder?" confirmation appears. Confirming creates the grant.
  Files opened through the picker, Finder/Explorer, drag-and-drop or the CLI do
  not prompt.
- **Grant store location.** `access-grants.json` lives in the app data directory.
  On macOS that is `~/Library/Application Support/com.markdownviewer/`; on
  Windows it is `%APPDATA%\com.markdownviewer\`. A missing or corrupt file starts
  empty, which only means users see the confirmations again.
- **Deep links now confirm.** Every `markdownviewer:///path` link shows an "Open
  Linked File?" prompt with the decoded path before anything opens.
- **Local images load on macOS.** Earlier builds requested
  `markdownviewer:///path`. wry rejected that URL (empty authority) and answered
  404, so local images never displayed. Images now use
  `markdownviewer://localhost/...`, or `http://markdownviewer.localhost/...` on Windows.
- **Recent folders moved to File → Open Recent.** The explorer's Recent folders
  dropdown is gone; folders are listed under the files in Open Recent, and the
  open folder is closed with Cmd/Ctrl+Shift+W. Clear Recent Files is now Clear
  Recent Items and also clears reading positions.
- **Saves replace the file.** A save writes a hidden temp file beside the
  document and renames it into place, keeping permissions and (macOS) Finder
  tags. Hard-linked files and files owned by another user are still written in
  place.
- **Save asks before overwriting.** If another program changed the file while
  it was being edited, Save shows File Changed on Disk instead of silently
  replacing that program's changes.
- **Unsaved edits survive a crash.** While a document has unsaved edits, they
  are kept in `unsaved-edits` in the app data directory. After a crash or forced
  quit, the next launch offers Restore Unsaved Changes.
- **Unsaved Changes offers Save.** Close File, Close Folder, opening another
  document, Back/Forward and quitting with unsaved edits ask Save, Don't Save
  or Cancel instead of Discard or Cancel.
- **Close Folder closes its document.** A document inside the folder closes
  with it; one opened from elsewhere stays open.
- **Opening a folder closes a document from elsewhere.** File → Open Folder, a
  dropped folder and Open Recent keep a document inside the new folder and
  close one outside it, asking Save, Don't Save or Cancel first when it has
  unsaved edits.
- **Menu items grey out.** Items that don't apply are disabled instead of
  doing nothing: the Edit menu with no document or text field, Clear Recent
  Items with nothing recent, and on macOS document commands while the window
  is closed.
- **About shows the build (macOS).** About Markdown Viewer shows the commit
  after the version instead of repeating the version.
- **Dock icon reopens the window (macOS).** After the red close button hides
  the window, clicking the Dock icon shows it again.
- **Maintenance menu.** App menu on macOS, end of the File menu on
  Windows/Linux. Point users here instead of telling them to delete app-data
  folders.

## 4. Security hardening checks

Run these on a packaged build. Use the Web Inspector or DevTools console where
noted.

| # | Check | Expected result |
|---|---|---|
| S1 | Open a document with a relative image whose name has spaces or Unicode | Image displays; no CSP or 404 errors in the console |
| S2 | Reference `../outside.png` and an absolute path from Markdown | Renderer rejects both; no protocol request is made |
| S3 | Request an image outside the open document's directory by editing the URL in the inspector | Protocol answers 403 |
| S4 | Mermaid flowchart, ELK layout (`config: layout: elk`), and a large code block | All render under production CSP with no `blob:` violations |
| S5 | Mermaid `click A href "https://example.com"` and `click A href "markdownviewer://..."` | Link target is stripped; clicking does nothing; the app window never navigates |
| S6 | Content tries `location = "https://example.com"` or a form submission | Navigation guard cancels it; console logs `Blocked navigation`; the app stays loaded |
| S7 | Open `markdownviewer:///path/with%20space.md` from a browser | Native "Open Linked File?" prompt shows the decoded path; Cancel opens nothing |
| S8 | Cancel each prompt: Open File?, Open Folder? and Open Linked File? | Nothing opens, no error dialog appears, and the current document stays open |
| S9 | Drag a file and a folder from Finder/Explorer | Each opens without a prompt |
| S10 | Save As to a new location, then Save | Both succeed; Save As writes only to the path chosen in the native dialog |
| S11 | Windows only: images on another drive letter and on a UNC share | `http://markdownviewer.localhost/C:/...` loads; out-of-scope requests answer 403 |
| S12 | From the inspector, point an iframe or `window.open` at a served SVG URL | Navigation guard cancels it. On Windows, if the request is still made, WebView2's `Sec-Fetch-Dest` makes the protocol answer 403; on every platform the response CSP `sandbox` blocks script |
| S13 | With a document and folder open, choose Maintenance → Forget Granted Locations…, then open a different file from Open Recent | The open document still saves and the explorer still lists; the other file shows "Open File?" |
| S14 | Decline "Open File?" for a recent file, choose Forget Granted Locations…, then click the same entry again | Still declined for this session: nothing opens and no new prompt appears |

## 5. Native acceptance matrix

Run on a packaged build and in development mode. Automated coverage for each
area is mapped in the
[architecture testing strategy](architecture.md#scenario-ownership).

1. **Onboarding:** fresh checkout, existing tooling, a missing or older tool, and
   paths with spaces or Unicode. `--check` failure exits nonzero; no global
   installer runs without being asked.
1. **Launch:** normal launch, saved document, missing saved document, CLI and
   deep link, cold and warm file association, a second instance, and window
   bounds after a monitor is disconnected. In light and dark themes, the window
   shows the styled welcome screen or document without a lasting blank or
   unstyled page. On macOS, close the window with the red button, then click
   the Dock icon: the window returns with the same document. Cold-start
   positional arguments are
   [deferred](backlog.md#deferred-scope).
1. **Pickers:** file, folder and Save As success, cancel and permission failure.
   Selecting a file outside the active root must not corrupt the explorer state.
   Opening a folder keeps a document inside it and closes one outside it, after
   Unsaved Changes when it has edits; Cancel keeps it open beside the folder.
1. **Reading:** representative GFM, long prose/code/tables, valid and invalid
   diagrams, local/broken/blocked images, unsupported encoding or binary, and
   near-limit and over-limit files. A large document renders without an
   Unexpected Error.
1. **Editing:** Markdown and text edits, dirty marker, save failure, Save As
   cancellation, unsupported extension, and typing during a save. Unsaved
   Changes on Close File, Close Folder, opening another document, Back and quit:
   Save (also when the save fails), Don't Save and Cancel. Saving keeps the file's permissions and, on macOS,
   Finder tags; a read-only file fails without being changed; on Windows, save
   while another app holds the file open. Edit, change the file in another app,
   then Save: File Changed on Disk appears; Cancel keeps the edits, Overwrite
   saves them, and discarding instead shows the other app's version. Edit, wait
   two seconds, force quit (Activity Monitor or Task Manager) and relaunch:
   Restore Unsaved Changes reopens the file in Edit Mode with the edits, and
   Save works. Repeat with Discard: the last document opens and the next launch
   does not ask. Also check native Windows close and macOS hide-versus-quit.
1. **External changes:** direct write and atomic rename, dirty editor,
   delete/move, restore/recreate the file (a quick delete-then-recreate reloads
   rather than reporting removal), Save As recovery, and a cancelled or failed
   recovery.
1. **Explorer:** deep tree, hidden files, huge directory/page/refresh,
   independent scrolling, no jump after refresh, keyboard End/Home, and focus
   during virtualization.
1. **Search:** hidden/unexpanded names, no matches, the 500-match limit,
   clear/cancel, rapid query or root changes, permission errors, and external
   mutation during search.
1. **Links:** internal file and directory aliases; broken, cyclic and
   outside-root links; Windows reparse points. Change targets while browsing and
   verify nothing escapes the root.
1. **Drops:** directory, dotted directory, extensionless text, unsupported item,
   multiple candidates, stale drag-enter after leave, and a dirty document that
   must be retained. A dropped folder closes a document outside it, as File →
   Open Folder does.
1. **Persistence and grants:** many expanded paged branches, selected alias,
   scroll restoration when the folder is reopened (and none for a different
   folder), no folder reopened at launch, missing root and removal from Open
   Recent, Close File and Close Folder together at the end of the File menu's
   main group, Close Folder with Cmd/Ctrl+Shift+W closing a document inside the
   root (with and without unsaved edits) and leaving one outside the root open,
   and the one-time prompts
   described in [upgrade notes](#3-upgrade-notes-for-this-release).
1. **Open Recent:** files and folders both listed under headings; a document
   or folder is listed as soon as it opens and stays while open; *No Recent
   Items* when empty; Clear Recent Items empties it, and a folder left open
   afterwards is not remembered until reopened; a stale menu opened before
   a rebuild does nothing when clicked; labels with long, Unicode and home
   paths on each OS.
1. **Reading positions:** scroll into a long Markdown file with images and
   diagrams, open another, go Back, and quit and relaunch — each returns to the
   same heading. Repeat in Edit Mode for the cursor, and with a plain-text file.
   An externally changed file keeps the current place on reload.
1. **Menus:** with nothing open, only Open File…, Open Folder…, Open Recent,
   Theme and Maintenance are enabled, Clear Recent Items only when Open Recent
   lists something, and the Edit menu is greyed. With a document open, Save is
   enabled only after an edit and Table of Contents only for Markdown; Back,
   Forward, Close Folder and Folder Explorer follow history and the folder.
   Cmd/Ctrl+Z, X, C, V and A work in the editor, Find, explorer search and the
   filename field of the Open and Save As dialogs; Copy works on selected
   preview text. Check marks follow Edit Mode, the TOC, the explorer and the
   theme, including after Cancel in Unsaved Changes and after Reset
   Preferences. On macOS, close the window with the red button: document,
   folder and Edit items grey out, and Open File… or Open Recent shows the
   window again.
1. **Maintenance:** each item from the app menu (macOS) and the File menu
   (Windows/Linux); Cancel changes nothing; Reset Preferences restores the
   system theme and TOC immediately; Reset All App Data with unsaved changes
   warns first, then starts like a fresh install except for window bounds, with
   no Restore Unsaved Changes prompt.
1. **Responsive and accessibility:** narrow and large windows, TOC priority,
   overlay toggle, keyboard-only flow, VoiceOver/NVDA, zoom, contrast and
   reduced motion.
1. **Security:** the [hardening checks](#4-security-hardening-checks), sanitized
   hostile fixtures, a clean production CSP console, blocked remote beacon
   requests, and inert unsupported links.
1. **Packaging:** icon regeneration, correct associations and scheme, clean
   install, launch and uninstall, signing/notarization, and Windows installer
   prerequisites. A release build has no View → Developer Tools item and no
   Inspect Element.

## 6. Sign-off

Record in the release notes:

- commit, artifact names and checksums;
- the OS and WebView versions tested on each platform;
- the result for each gate step, hardening check and matrix row;
- known gaps that ship, with links to the matching [backlog](backlog.md) entries.
