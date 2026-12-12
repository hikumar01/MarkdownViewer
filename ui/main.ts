import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { message as dialogMessage, confirm as dialogConfirm } from '@tauri-apps/plugin-dialog'
import { renderMarkdown } from './renderer/renderClient'
import { initMermaid, rerenderMermaidTheme } from './renderer/mermaid'
import { detectTheme, applyThemePreference } from './events/theme'
import type { Theme, ThemePreference } from './events/theme'
import { attachLinkHandlers, setBasePath } from './events/links'
import { initDragDrop } from './events/drag'
import { initToc, clearToc, toggleToc, isTocVisible, refreshTocVisibility } from './events/toc'
import { initSearch, clearSearch, openSearch, updateSearchContent } from './events/search'
import { clearRecentItems, syncRecentMenu } from './events/recent'
import { initShellSync, syncShell } from './shellReport'
import type { ReportedFacts } from './shellReport'
import {
  getRecentFiles, addRecentFile, removeRecentFile,
  getLastFile, setLastFile, clearLastFile, getLastOpenDir, setLastOpenDir,
  getDocumentPosition, setDocumentPosition, resetPreferences, clearAppData, getThemePreference,
} from './settings'
import type { DocumentPosition } from './settings'
import { debounce } from './debounce'
import { AppState } from './appState'
import { getElements, showDocument, showWelcomeView, setEditLayout } from './dom'
import { renderPreview, cancelPreview } from './preview'
import { MarkdownEditor } from './editor/editor'
import { isAccessDeclined, isChangedOnDisk, isFileNotFound, showPlainText } from './document'
import type { DocumentResult, DocumentKind, SavedDocument } from './document'
import { FolderExplorer } from './explorer'
import { installGlobalErrorHandlers } from './errors'
import { RecoveryJournal } from './recovery'
import type { Recovery } from './recovery'

// Auto-reload is debounced so a burst of file-change events (e.g. an editor
// auto-saving on every keystroke) coalesces into a single re-render.
const RELOAD_DEBOUNCE_MS = 300
// Live preview trails typing by a short delay so each keystroke doesn't trigger
// a full unified + Mermaid render.
const LIVE_PREVIEW_MS = 150
// Window after our own save during which watcher events are ignored, so saving
// doesn't bounce back through the reload path and reset the editor.
const SAVE_SUPPRESS_MS = 1000
// Reading positions are saved once scrolling settles.
const POSITION_SAVE_MS = 250
// Headings a reading position can be anchored to.
const HEADINGS = 'h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]'
// Button labels of the "save before …?" prompt.
const SAVE = 'Save'
const DONT_SAVE = "Don't Save"

// Single owner of the mutable session state (open file, history, edit state).
const app = new AppState()
const editor = new MarkdownEditor()
const recovery = new RecoveryJournal()
let currentTheme: Theme = 'default'
let scrollSyncAttached = false
// Number of live-preview re-renders currently in flight. Replacing #content
// resets its scrollTop, which fires a scroll event; this counter stops that echo
// from dragging the editor to the top while typing. A counter (not a boolean) is
// required because rapid typing overlaps renders — the first one to finish must
// not lift the guard while a later render's #content reset is still pending.
let liveRenderDepth = 0
let loadGeneration = 0
let explorer: FolderExplorer | null = null
let confirmingExit = false
let closingFolder = false
// Document whose reading position the panes show. Null while a load replaces
// them, so scroll events from the swap are never saved against either file.
let trackedPath: string | null = null

function showDocumentKind(kind: DocumentKind): void {
  const { app: appEl, content } = getElements()
  appEl.classList.toggle('text-document', kind === 'text')
  content.classList.toggle('markdown-body', kind === 'markdown')
}

function findInDocument(): void {
  if (app.documentKind === 'text' && app.editMode) editor.search()
  else openSearch()
}

// --- Navigation history ---

// Loads a file without recording it in the navigation history. Used by
// Back/Forward (the entry already exists) and auto-reload (not a navigation).
// The flag is reset in `finally` so a failed load never leaves it stuck on.
async function loadWithoutHistory(path: string): Promise<void> {
  app.navigatingHistory = true
  try { await loadFile(path) }
  finally { app.navigatingHistory = false }
}

async function goBack(): Promise<void> {
  if (!(await confirmSaveIfDirty('going back'))) return
  const path = app.history.back()
  if (path === null) return
  await loadWithoutHistory(path)
  syncShell()
}

async function goForward(): Promise<void> {
  if (!(await confirmSaveIfDirty('going forward'))) return
  const path = app.history.forward()
  if (path === null) return
  await loadWithoutHistory(path)
  syncShell()
}

// --- Title / menu sync ---

function updateTitle(): void {
  const name = app.filePath ? app.filePath.replace(/\\/g, '/').split('/').pop()! : ''
  // A leading bullet marks unsaved changes, mirroring common editors.
  const filename = name ? (app.dirty ? `\u2022 ${name}` : name) : ''
  invoke('set_window_title', { filename }).catch(console.error)
}

// What the window reports to Rust for the menu (see shellReport.ts).
function shellFacts(): ReportedFacts {
  return {
    document:      app.filePath === null ? null : app.documentKind,
    dirty:         app.dirty,
    editMode:      app.editMode,
    canBack:       app.history.canBack,
    canForward:    app.history.canForward,
    hasFolder:     explorer?.hasFolder ?? false,
    explorerShown: explorer?.isShown ?? false,
    tocVisible:    isTocVisible(),
    theme:         getThemePreference(),
  }
}

// Reports the dirty state to Rust, which asks before quitting while it is
// true, and keeps unsaved edits in the recovery journal (deleting it once
// there are none). Call wherever app.dirty changes.
function syncRecovery(text?: string): void {
  syncShell()
  if (app.dirty && app.filePath) {
    recovery.keep({ path: app.filePath, version: app.fileVersion, text: text ?? editor.getText() })
  } else void recovery.clear()
}

// --- File loading ---

// Handles a failed open. Kept separate from loadFile so the happy path stays a
// linear read → render → commit sequence and the recovery UX lives in one place.
async function handleOpenError(path: string, err: unknown): Promise<void> {
  if (isAccessDeclined(err)) return
  // The path no longer resolves (deleted/moved/renamed): offer to prune the
  // recents entry.
  if (isFileNotFound(err) && getRecentFiles().includes(path)) {
    const remove = await dialogConfirm(
      `${path}\n\nThis file no longer exists. Remove it from Open Recent?`,
      { title: 'File Not Found', kind: 'warning', okLabel: 'Remove', cancelLabel: 'Keep' },
    )
    if (remove) {
      removeRecentFile(path)
      syncRecentMenu()
    }
  } else {
    await dialogMessage(`Could not open file:\n${path}\n\n${err}`, {
      title: 'Open Failed',
      kind: 'error',
    })
  }
}

async function loadFile(path: string, folderId?: number): Promise<boolean> {
  const generation = ++loadGeneration
  cancelPreview()
  scheduleLivePreview.cancel()
  try {
    // Read first — anything that fails here means the file is bad and we must
    // not have touched application state. Watch is best-effort and started
    // only after read succeeds, so a failed read never leaves a stale watcher.
    const document = await invoke<DocumentResult>('read_document', { path, folderId: folderId ?? null })
    if (generation !== loadGeneration) return false
    path = document.path
    const content = document.text
    const kind = document.kind
    const canonicalPath = path.replace(/\\/g, '/')
    const documentBasePath = canonicalPath.substring(0, canonicalPath.lastIndexOf('/') + 1)
    const changingDocument = path !== app.filePath || kind !== app.documentKind
    rememberPosition()
    trackedPath = null

    // Reveal the document pane before rendering so Mermaid can measure it.
    showDocument()
    showDocumentKind(kind)
    if (changingDocument) clearSearch()
    clearToc()
    if (kind === 'markdown') await renderPreview(content, documentBasePath)
    else {
      showPlainText(getElements().content, content)
      updateSearchContent(getElements().content)
    }
    if (generation !== loadGeneration) return false

    // Read succeeded and HTML is ready — commit state.
    setBasePath(documentBasePath)
    app.filePath = path
    app.basePath = documentBasePath
    app.documentKind = kind
    app.sourceText = content
    app.fileVersion = document.version
    app.diskChanged = false
    app.dirty = false
    // Reflect the freshly loaded content in the editor if it's open.
    if (app.editMode) {
      editor.setKind(kind)
      editor.setText(content)
    }
    // A reload keeps the current place (see reloadCurrentFile); another
    // document returns to where it was last read, or starts at the top.
    if (changingDocument) restorePosition(getDocumentPosition(path))
    trackedPath = path
    explorer?.setActive(path)
    invoke('watch_file', { path }).catch(console.error)

    addRecentFile(path)
    if (!app.navigatingHistory) app.history.push(path)

    updateTitle()
    syncRecentMenu()
    setLastOpenDir(path)
    setLastFile(path)
    syncRecovery()
    return true
  } catch (err) {
    if (generation !== loadGeneration) return false
    await handleOpenError(path, err)
    return false
  }
}

// Wraps loadFile with the unsaved-changes guard for user-initiated opens
// (menu, recent, drag, deep link, in-doc links). Reload and history moves have
// their own guards.
async function openFileInteractive(path: string, folderId?: number): Promise<void> {
  if (!(await confirmSaveIfDirty('opening another document'))) return
  await loadFile(path, folderId)
}

async function reloadCurrentFile(): Promise<void> {
  if (!app.filePath) return
  // Never clobber unsaved edits with an external change. Saving asks before
  // overwriting it (see saveFile); discarding the edits reloads it.
  if (app.editMode && app.dirty) {
    app.diskChanged = true
    return
  }
  // Preserve the reader's place: capture the scroll offset before the reload
  // blows away #content, then restore it (clamped to the new height) once the
  // fresh render — including Mermaid — has settled.
  const { content: contentEl } = getElements()
  const before = contentEl.scrollTop
  // Auto-reload is not a navigation — skip pushing to history.
  await loadWithoutHistory(app.filePath)
  contentEl.scrollTop = Math.min(before, contentEl.scrollHeight)
}

// Trailing-edge debounced auto-reload (see RELOAD_DEBOUNCE_MS).
const scheduleReload = debounce(() => { reloadCurrentFile().catch(console.error) }, RELOAD_DEBOUNCE_MS)

// --- Editing ---

const scheduleLivePreview = debounce(() => {
  if (!app.editMode || app.documentKind !== 'markdown') return
  // The editor is the scroll authority while typing: suppress preview→editor
  // scroll syncing for the whole render (the #content replacement resets its
  // scrollTop), then realign the preview to the editor once it settles. The
  // guard is released one frame after the render resolves so the reset's coalesced
  // scroll event (which fires at the next frame's scroll steps) is still ignored.
  liveRenderDepth++
  renderPreview(editor.getText(), app.basePath)
    .then(() => {
      alignPreviewToEditor()
      requestAnimationFrame(() => { liveRenderDepth-- })
    })
    .catch(() => { liveRenderDepth-- })
}, LIVE_PREVIEW_MS)

function handleEditorChange(text: string): void {
  app.dirty = text !== app.sourceText
  updateTitle()
  syncRecovery(text)
  scheduleLivePreview()
}

function enterEditMode(): void {
  if (!app.filePath || app.editMode) return
  if (app.documentKind === 'text') clearSearch()
  app.editMode = true
  setEditLayout(true)

  const { editor: host } = getElements()
  if (!editor.isMounted()) {
    editor.mount(host, app.sourceText, currentTheme, handleEditorChange, app.documentKind)
    attachScrollSync()
  } else {
    editor.setKind(app.documentKind)
    editor.setText(app.sourceText)
  }
  editor.setTheme(currentTheme)
  editor.focus()
  syncShell()
}

async function exitEditMode(): Promise<void> {
  if (!app.editMode) return
  if (app.dirty) {
    const discard = await dialogConfirm('You have unsaved changes. Discard them?', {
      title: 'Discard Changes',
      kind: 'warning',
      okLabel: 'Discard',
      cancelLabel: 'Keep Editing',
    })
    if (!discard) return
    // Revert the editor to the on-disk content.
    app.dirty = false
    editor.setText(app.sourceText)
  }
  app.editMode = false
  setEditLayout(false)
  // Re-render at full width so Mermaid diagrams and images re-measure to the
  // wider pane (CSS max-width only scales them down, not back up). Edits that
  // held back a reload are gone, so show the file as it is on disk now.
  if (app.diskChanged) await reloadCurrentFile()
  else if (app.documentKind === 'markdown') await renderPreview(app.sourceText, app.basePath)
  else {
    showPlainText(getElements().content, app.sourceText)
    updateSearchContent(getElements().content)
  }
  updateTitle()
  syncRecovery()
}

async function toggleEditMode(): Promise<void> {
  if (app.editMode) await exitEditMode()
  else enterEditMode()
}

// Returns the saved content's version. A non-null `expectedVersion` makes Rust
// refuse the save if another program changed the file since that version.
function writeDocument(path: string, content: string, expectedVersion: string | null): Promise<string> {
  // Suppress the watcher-driven reload our own write will trigger.
  app.suppressReloadUntil = Date.now() + SAVE_SUPPRESS_MS
  return invoke<string>('write_document', { path, content, expectedVersion })
}

async function saveFile(): Promise<void> {
  if (!app.filePath || !app.dirty) return
  const path = app.filePath
  const generation = loadGeneration
  const text = editor.getText()
  const stillOpen = () => app.filePath === path && generation === loadGeneration
  try {
    let version: string
    try {
      version = await writeDocument(path, text, app.fileVersion)
    } catch (err) {
      if (!isChangedOnDisk(err) || !stillOpen()) throw err
      app.suppressReloadUntil = 0
      app.diskChanged = true
      const overwrite = await dialogConfirm(
        `File changed by another program since you opened it:\n${path}\n\n`
          + 'Replace its changes with yours? To keep both, cancel and use Save As.',
        { title: 'File Changed on Disk', kind: 'warning', okLabel: 'Overwrite', cancelLabel: 'Cancel' },
      )
      if (!overwrite || !stillOpen()) return
      version = await writeDocument(path, text, null)
    }
    if (!stillOpen()) return
    app.sourceText = text
    app.fileVersion = version
    app.diskChanged = false
    app.dirty = editor.getText() !== text
    setLastFile(path)
    updateTitle()
    syncRecovery()
  } catch (err) {
    app.suppressReloadUntil = 0
    await dialogMessage(`Could not save file:\n${path}\n\n${err}`, {
      title: 'Save Failed',
      kind: 'error',
    })
  }
}

// Switches the live session onto a freshly written file (used by Save As):
// re-point the base path, source, watcher, recents, title, and menus so the
// saved-as file becomes the open document — mirroring the tail of loadFile.
function adoptSavedFile({ path, version }: SavedDocument, text: string): void {
  const normalPath = path.replace(/\\/g, '/')
  const basePath = normalPath.substring(0, normalPath.lastIndexOf('/') + 1)

  rememberPosition()
  trackedPath = path
  setBasePath(basePath)
  app.filePath = path
  app.basePath = basePath
  app.sourceText = text
  app.fileVersion = version
  app.diskChanged = false
  app.dirty = app.editMode && editor.getText() !== text
  explorer?.setActive(path)

  // Save As can run after an external delete dropped us to the welcome view, so
  // make sure the document (and split layout, if editing) is showing.
  showDocument()
  setEditLayout(app.editMode)

  // Watch the new path; the Rust watcher replaces any previous watch.
  invoke('watch_file', { path }).catch(console.error)

  addRecentFile(path)
  // Save As lands on a new document location — record it like an open.
  app.history.push(path)

  updateTitle()
  syncRecentMenu()
  setLastOpenDir(path)
  setLastFile(path)
  syncRecovery()
}

// Save As — writes the current document to a user-chosen path (defaulting to the
// current file's folder and name) and adopts it as the open file. Returns true
// if saved, false if the user cancelled or the write failed.
async function saveAsFile(): Promise<boolean> {
  if (!app.filePath && !app.sourceText && !editor.isMounted()) return false
  const text = app.editMode ? editor.getText() : app.sourceText
  const generation = loadGeneration
  const kind = app.documentKind

  const startDir = app.filePath ?? getLastOpenDir() ?? null
  const defaultName = app.filePath
    ? app.filePath.replace(/\\/g, '/').split('/').pop()!
    : app.documentKind === 'markdown' ? 'untitled.md' : 'untitled.txt'

  const dest = await invoke<string | null>('save_file_dialog', { startDir, defaultName, kind })
  if (!dest || generation !== loadGeneration) return false

  // Suppress the watcher-driven reload our own write triggers on the new path.
  app.suppressReloadUntil = Date.now() + SAVE_SUPPRESS_MS
  try {
    const saved = await invoke<SavedDocument>('write_document_as', { path: dest, content: text, kind })
    if (generation !== loadGeneration) return true
    adoptSavedFile(saved, text)
    return true
  } catch (err) {
    app.suppressReloadUntil = 0
    await dialogMessage(`Could not save file:\n${dest}\n\n${err}`, {
      title: 'Save Failed',
      kind: 'error',
    })
    return false
  }
}

// Offers edits that a crash or force quit left unsaved. Returns true once they
// are back in the editor. If their document no longer opens, the journal stays
// for the next launch.
async function offerUnsavedEdits(saved: Recovery): Promise<boolean> {
  const restore = await dialogConfirm(
    `MarkdownViewer closed before changes to this file were saved:\n${saved.path}\n\nRestore them?`,
    { title: 'Restore Unsaved Changes', kind: 'warning', okLabel: 'Restore', cancelLabel: 'Discard' },
  )
  if (!restore) {
    await recovery.discard()
    return false
  }
  if (!(await loadFile(saved.path))) return false
  enterEditMode()
  // Saving checks the version the edits started from, so changes another
  // program made since still ask before being overwritten.
  app.fileVersion = saved.version
  editor.setText(saved.text)
  if (!app.dirty) await recovery.discard()
  return true
}

// Offers to save unsaved changes before `action`. Returns true if it's safe to
// proceed: nothing was unsaved, the save succeeded, or the user chose not to
// save. A failed save, or closing the dialog, cancels.
async function confirmSaveIfDirty(action: string): Promise<boolean> {
  if (!app.dirty) return true
  const choice = await dialogMessage(`Save your changes before ${action}?\n${app.filePath}`, {
    title: 'Unsaved Changes',
    kind: 'warning',
    buttons: { yes: SAVE, no: DONT_SAVE, cancel: 'Cancel' },
  })
  if (choice === SAVE) {
    await saveFile()
    return !app.dirty
  }
  return choice === DONT_SAVE
}

// File → Open Folder, Open Recent and a dropped folder. The folder opens
// first; a document outside it then closes, and Cancel keeps it open.
async function openFolderInteractive(path?: string): Promise<void> {
  if (!explorer || !(await explorer.open(path))) return
  const current = app.filePath
  if (current === null || explorer.contains(current)) return
  if (!(await confirmSaveIfDirty('closing the document'))) return
  if (app.filePath === current) showWelcome()
}

// File → Close Folder and the explorer's close button. A document from the
// folder closes with it; one opened from elsewhere stays open.
async function closeFolderInteractive(): Promise<void> {
  if (!explorer || closingFolder) return
  closingFolder = true
  try {
    const path = app.filePath
    if (path !== null && explorer.contains(path)) {
      if (!(await confirmSaveIfDirty('closing the folder'))) return
      if (app.filePath === path) showWelcome()
    }
    await explorer.close()
  } finally { closingFolder = false }
}

// --- Scroll sync (edit mode) ---
//
// Panes are kept in step by mapping the source pane's scroll ratio onto the
// target. A naive "re-entrancy boolean cleared on the next animation frame"
// guard ping-pongs forever: a programmatic scrollTop change fires its `scroll`
// event on the *next* frame's scroll step, which runs before that frame's rAF —
// so the echo arrives after the guard is already cleared, and each pane keeps
// nudging the other (drifting to the top as CodeMirror re-measures its virtual
// height). Instead, each programmatic scroll arms a one-shot "ignore the next
// echo" flag on the target pane, which that pane's own handler consumes once.

let ignoreEditorScroll = false
let ignoreContentScroll = false

function scrollRatio(el: HTMLElement): number {
  const max = el.scrollHeight - el.clientHeight
  return max > 0 ? el.scrollTop / max : 0
}

// Scrolls `el` to `ratio` of its range. Returns true only if scrollTop actually
// moved: the caller arms the echo-ignore flag off this result, so a no-op set
// can't leave the flag stuck and swallow a later genuine user scroll.
function applyScrollRatio(el: HTMLElement, ratio: number): boolean {
  const target = Math.round(ratio * (el.scrollHeight - el.clientHeight))
  if (Math.abs(target - el.scrollTop) < 1) return false
  el.scrollTop = target
  return true
}

// Realigns the preview to the editor's position — used after a live re-render
// (which resets #content.scrollTop) so the panes stay in step while typing.
function alignPreviewToEditor(): void {
  if (!app.editMode || app.documentKind !== 'markdown') return
  const scroller = editor.getScroller()
  if (scroller && applyScrollRatio(getElements().content, scrollRatio(scroller))) {
    ignoreContentScroll = true
  }
}

function attachScrollSync(): void {
  if (scrollSyncAttached) return
  const scroller = editor.getScroller()
  const { content } = getElements()
  if (!scroller) return

  scroller.addEventListener('scroll', () => rememberPositionLater())
  scroller.addEventListener('scroll', () => {
    // Consume the echo from a programmatic editor scroll (see applyScrollRatio).
    if (ignoreEditorScroll) { ignoreEditorScroll = false; return }
    if (!app.editMode || app.documentKind !== 'markdown') return
    if (applyScrollRatio(content, scrollRatio(scroller))) ignoreContentScroll = true
  })

  content.addEventListener('scroll', () => {
    // Consume the echo from a programmatic preview scroll (align or editor sync).
    if (ignoreContentScroll) { ignoreContentScroll = false; return }
    // A live re-render resets #content.scrollTop; the editor is the scroll
    // authority while typing, so never let that echo move the editor.
    if (!app.editMode || app.documentKind !== 'markdown' || liveRenderDepth !== 0) return
    if (applyScrollRatio(scroller, scrollRatio(content))) ignoreEditorScroll = true
  })

  scrollSyncAttached = true
}

// --- Reading positions ---
//
// Each document's place is saved when scrolling settles, when the reader
// leaves it and when the window closes, and is restored when the document is
// opened again — including after a restart. Content may have changed since,
// so every stored value is a hint that is clamped on restore.

// The last heading at or above the top of the preview, and how far below it
// the reader is. Headings keep their place when images or diagrams above them
// render at a different height, which a plain scroll offset does not.
function headingAtTop(content: HTMLElement): Pick<DocumentPosition, 'anchor' | 'offset'> {
  const top = content.getBoundingClientRect().top
  let found: Pick<DocumentPosition, 'anchor' | 'offset'> = {}
  for (const heading of content.querySelectorAll<HTMLElement>(HEADINGS)) {
    const below = Math.round(top - heading.getBoundingClientRect().top)
    if (below < 0) break
    found = { anchor: heading.id, offset: below }
  }
  return found
}

function capturePosition(): DocumentPosition {
  const scroller = editor.getScroller()
  if (app.editMode && scroller) return { ratio: scrollRatio(scroller), ...editor.getPosition() }
  const { content } = getElements()
  return { ratio: scrollRatio(content), ...(app.documentKind === 'markdown' ? headingAtTop(content) : {}) }
}

function rememberPosition(): void {
  rememberPositionLater.cancel()
  if (trackedPath) setDocumentPosition(trackedPath, capturePosition())
}

const rememberPositionLater = debounce(rememberPosition, POSITION_SAVE_MS)

function restorePosition(position: DocumentPosition | null): void {
  const { content } = getElements()
  content.scrollLeft = 0
  if (app.editMode) {
    // The editor leads and scroll sync brings the preview along. A place saved
    // while reading has no line offsets, so its scroll ratio is used instead.
    if (applyScrollRatio(content, position?.ratio ?? 0)) ignoreContentScroll = true
    const lines = position?.top !== undefined ? position : null
    editor.setPosition(lines)
    const scroller = editor.getScroller()
    if (!lines && position && scroller && applyScrollRatio(scroller, position.ratio)) ignoreEditorScroll = true
    return
  }
  const heading = position?.anchor
    ? Array.from(content.querySelectorAll<HTMLElement>(HEADINGS)).find(h => h.id === position.anchor)
    : undefined
  content.scrollTop = heading
    ? content.scrollTop + heading.getBoundingClientRect().top - content.getBoundingClientRect().top + (position?.offset ?? 0)
    : Math.round((position?.ratio ?? 0) * Math.max(0, content.scrollHeight - content.clientHeight))
}

// --- Welcome / close ---

function showWelcome(): void {
  rememberPosition()
  trackedPath = null
  loadGeneration++
  cancelPreview()
  scheduleLivePreview.cancel()
  invoke('unwatch_file').catch(console.error)
  // Drop any queued auto-reload so it can't fire against a closed document.
  scheduleReload.cancel()

  app.filePath = null
  app.basePath = ''
  app.sourceText = ''
  app.fileVersion = null
  app.diskChanged = false
  app.dirty = false
  app.editMode = false
  explorer?.setActive(null)
  showDocumentKind('markdown')
  setEditLayout(false)

  // Closing a file ends the session — reset history so Back/Forward are disabled.
  app.history.reset()

  showWelcomeView()
  clearToc()
  clearSearch()

  updateTitle()
  syncRecovery()
  clearLastFile()
}

function setTheme(theme: Theme): void {
  currentTheme = theme
  initMermaid(theme)
  if (editor.isMounted()) editor.setTheme(theme)
  rerenderMermaidTheme(getElements().content).catch(console.error)
}

// --- Maintenance (app menu on macOS, File menu elsewhere) ---

async function confirmMaintenance(title: string, message: string, okLabel: string): Promise<boolean> {
  return dialogConfirm(message, { title, kind: 'warning', okLabel, cancelLabel: 'Cancel' })
}

// Clears stored preferences and applies the defaults to the open window.
function applyDefaultPreferences(): void {
  resetPreferences()
  setTheme(applyThemePreference('system'))
  syncShell()
  refreshTocVisibility(app.filePath !== null && app.documentKind === 'markdown')
}

async function resetPreferencesInteractive(): Promise<void> {
  if (!(await confirmMaintenance('Reset Preferences',
    'Reset the theme and Table of Contents to their defaults?\n\nOpen documents, Open Recent and granted locations are not changed.',
    'Reset'))) return
  applyDefaultPreferences()
}

async function forgetGrantsInteractive(): Promise<void> {
  if (!(await confirmMaintenance('Forget Granted Locations',
    'Forget every file and folder you have opened?\n\nOpening them again from Open Recent or a restored session will ask first. The open document and folder stay available.',
    'Forget'))) return
  await invoke('forget_access_grants', { keepDocument: app.filePath !== null })
}

async function resetAppDataInteractive(): Promise<void> {
  const unsaved = app.dirty ? '\n\nYour unsaved changes will be discarded.' : ''
  if (!(await confirmMaintenance('Reset All App Data',
    `Close the open document and folder, clear Open Recent and reading positions, reset preferences, and forget granted locations?\n\nFiles on disk are not changed.${unsaved}`,
    'Reset'))) return
  // Close first so nothing that is open writes its state back afterwards.
  await explorer?.close()
  await recovery.discard()
  showWelcome()
  await invoke('forget_access_grants', { keepDocument: false })
  clearAppData()
  applyDefaultPreferences()
  syncRecentMenu()
}

// Runs a maintenance action, reporting failures instead of dropping them.
function runMaintenance(action: () => Promise<void>): void {
  action().catch(async (err: unknown) => {
    console.error('[maintenance]', err)
    await dialogMessage(`Could not complete the action:\n${err}`, { title: 'Maintenance Failed', kind: 'error' })
  })
}

window.addEventListener('DOMContentLoaded', async () => {
  installGlobalErrorHandlers(message => dialogMessage(
    `Something went wrong:\n${message}\n\nIf the window looks out of date, reopen the document.`,
    { title: 'Unexpected Error', kind: 'error' },
  ))
  const els = getElements()

  await listen('request-exit', async () => {
    if (confirmingExit) return
    confirmingExit = true
    try {
      if (await confirmSaveIfDirty('quitting')) {
        rememberPosition()
        await recovery.clear()
        await invoke('exit_application')
      }
    } catch (err) {
      console.error('[exit] Could not close application:', err)
      await dialogMessage(`Could not close application:\n${err}`, { title: 'Close Failed', kind: 'error' })
    } finally { confirmingExit = false }
  })

  currentTheme = detectTheme()
  initMermaid(currentTheme)

  initToc()
  initSearch(findInDocument)
  explorer = new FolderExplorer((path, id) => openFileInteractive(path, id), closeFolderInteractive)
  await explorer.init()
  await listen('open-folder', () => { openFolderInteractive().catch(console.error) })
  await listen<string>('open-recent-folder', ({ payload }) => { openFolderInteractive(payload).catch(console.error) })
  await listen('close-folder', () => { closeFolderInteractive().catch(console.error) })
  await listen('explorer-toggle', () => explorer?.toggle())

  syncRecentMenu()
  initShellSync(shellFacts)
  els.content.addEventListener('scroll', () => rememberPositionLater())
  window.addEventListener('pagehide', () => rememberPosition())

  // Set up link delegation once — handles anchor scroll, external links, and
  // relative MD file links for all content loaded into #content.
  attachLinkHandlers(els.content, (path) => openFileInteractive(path))

  // Drag-and-drop: open immediately when no file is open; confirm when one is.
  await initDragDrop(
    () => app.filePath !== null,
    (path) => openFileInteractive(path),
    (path) => openFolderInteractive(path),
  )

  // OS theme change — only fires when preference is 'system' (see theme.ts).
  window.addEventListener('theme-changed', (e) => {
    setTheme((e as CustomEvent<Theme>).detail)
  })

  // Manual theme selection from the View → Theme menu.
  await listen<string>('theme-set', ({ payload: pref }) => {
    setTheme(applyThemePreference(pref as ThemePreference))
    syncShell()
  })

  // Go menu navigation.
  await listen('nav-back',    () => goBack())
  await listen('nav-forward', () => goForward())

  // Editing.
  await listen('toggle-edit',  () => { toggleEditMode().catch(console.error) })
  await listen('menu-save',    () => { saveFile().catch(console.error) })
  await listen('menu-save-as', () => { saveAsFile().catch(console.error) })

  // Pre-warm the Shiki WASM engine and theme data in the background so the
  // first file open doesn't pay the cold-start cost.
  renderMarkdown('`_`', '').catch(() => {})

  await listen<string>('file-changed', ({ payload }) => {
    if (payload !== app.filePath) return
    // Ignore the burst our own save produces (see SAVE_SUPPRESS_MS).
    if (Date.now() < app.suppressReloadUntil) return
    scheduleReload()
  })

  await listen<string>('file-deleted', async ({ payload }) => {
    if (payload !== app.filePath) return
    // Don't silently discard unsaved edits when the file vanishes — offer to
    // write the in-memory content to a new location (Save As) first.
    if (app.dirty) {
      const save = await dialogConfirm(
        `File deleted or moved:\n${payload}\n\nSave your unsaved changes to a new file?`,
        { title: 'File Removed', kind: 'warning', okLabel: 'Save As…', cancelLabel: 'Discard' },
      )
      // Cancellation or failure of Save As must retain the only remaining copy.
      if (save) {
        await saveAsFile()
        return
      }
      showWelcome()
      return
    }
    showWelcome()
    await dialogMessage(`File deleted or moved:\n${payload}`, {
      title: 'File Removed',
      kind: 'warning',
    })
  })

  await listen('close-file', async () => {
    const path = app.filePath
    if (!path) return
    if (!(await confirmSaveIfDirty('closing'))) return
    if (app.filePath === path) showWelcome()
  })

  await listen('find-in-doc', findInDocument)

  // File → Open Recent — open a recent file, or clear recent items.
  await listen<string>('open-recent-file', ({ payload: path }) => {
    openFileInteractive(path).catch(console.error)
  })

  await listen('clear-recent', () => {
    clearRecentItems()
    syncRecentMenu()
  })

  await listen('reset-preferences', () => runMaintenance(resetPreferencesInteractive))
  await listen('forget-grants', () => runMaintenance(forgetGrantsInteractive))
  await listen('reset-app-data', () => runMaintenance(resetAppDataInteractive))

  await listen('toc-toggle', () => {
    if (!app.filePath || app.documentKind !== 'markdown') return
    toggleToc()
    syncShell()
  })

  // File → Open File… — dialog is opened here so we can pass the current
  // file's directory (or the last successfully opened directory) as the start.
  await listen('menu-open-file', async () => {
    if (!(await confirmSaveIfDirty('opening another document'))) return
    const startDir = app.filePath ?? getLastOpenDir() ?? null
    const picked = await invoke<string | null>('open_file_dialog', { startDir })
    if (picked) await loadFile(picked)
  })

  // "open-file" is emitted by OS file-association / single-instance forwarding
  // (both in main.rs). The File menu no longer emits this — it emits "menu-open-file".
  await listen<string>('open-file', ({ payload }) => {
    openFileInteractive(payload).catch(console.error)
  })

  // Recover a file queued during cold launch: RunEvent::Opened fires before the
  // WebView is ready, so the open-file emit above would be dropped. The Rust side
  // stores the path in PendingOpen; we pop it here now that the listener is live.
  // A folder is never reopened at launch; File → Open Recent lists it.
  const pendingPath = await invoke<string | null>('get_pending_open')
  // Restored edits take precedence over the pending and last document.
  const unsaved = await recovery.read().catch((err: unknown) => {
    console.error('[recovery]', err)
    return null
  })
  if (unsaved && await offerUnsavedEdits(unsaved)) return
  if (pendingPath) {
    loadFile(pendingPath).catch(console.error)
  } else {
    const lastPath = getLastFile()
    // loadFile reports failure by resolving false (after its own error dialog),
    // so clear a stale entry here or every launch would retry it. A newer open
    // may have replaced the entry meanwhile; leave that one alone.
    if (lastPath) {
      loadFile(lastPath)
        .then(opened => { if (!opened && getLastFile() === lastPath) clearLastFile() })
        .catch(console.error)
    }
  }
})
