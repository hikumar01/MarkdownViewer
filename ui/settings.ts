// Single typed façade over the best-effort localStorage helper. Every
// persisted key the app uses is declared here exactly once, and every read is
// validated/normalized so callers get well-typed values with sane defaults.
//
// WHY a façade: today persistence is guarded `localStorage`; a future
// Preferences panel may move to `tauri-plugin-store`. Swapping the backing
// store then touches only this module — call sites stay unchanged. The inline
// FOUC-prevention script in index.html reads the raw `theme` key directly, so
// the KEYS.theme value must never change.

import { getStorageItem, setStorageItem, removeStorageItem } from './events/storage'
import type { ThemePreference } from './events/theme'
import { BUNDLE_IDS, defaultEnabledBundles, isBundleId } from './renderer/bundles'
import type { BundleId } from './renderer/bundles'

export const KEYS = {
  theme: 'theme',
  toc: 'toc',
  recent: 'recent',
  lastFile: 'lastFilePath',
  lastOpenDir: 'lastOpenFilePath',
  bundles: 'bundles',
  recentFolders: 'recentFolders',
  explorer: 'explorerSession',
  positions: 'documentPositions',
} as const

// Keys reset by Maintenance → Reset Preferences.
const PREFERENCE_KEYS = [KEYS.theme, KEYS.toc, KEYS.bundles] as const

// How many recent files and folders are kept; File → Open Recent shows all of
// them. The only place these counts are set — Rust just bounds its IPC input.
const MAX_RECENT_FILES = 10
const MAX_RECENT_FOLDERS = 5
// Reading positions kept (oldest dropped first) and the longest stored anchor.
const MAX_POSITIONS = 100
const MAX_ANCHOR_LENGTH = 512

// --- Theme ------------------------------------------------------------------

export function getThemePreference(): ThemePreference {
  const v = getStorageItem(KEYS.theme)
  return v === 'light' || v === 'dark' || v === 'system' ? v : 'system'
}

export function setThemePreference(pref: ThemePreference): void {
  setStorageItem(KEYS.theme, pref)
}

export function hasThemePreference(): boolean {
  return getStorageItem(KEYS.theme) !== null
}

// --- Table of Contents visibility -------------------------------------------

export function getTocVisible(): boolean {
  // Absent or any non-'closed' value means visible (the default).
  return getStorageItem(KEYS.toc) !== 'closed'
}

export function setTocVisible(visible: boolean): void {
  setStorageItem(KEYS.toc, visible ? 'open' : 'closed')
}

// --- Recent files and folders -----------------------------------------------

// A stored most-recent-first path list: non-empty strings, no duplicates.
function readPaths(key: string, max: number): string[] {
  try {
    const value: unknown = JSON.parse(getStorageItem(key) ?? '[]')
    return Array.isArray(value)
      ? [...new Set(value.filter((path): path is string => typeof path === 'string' && path.length > 0))].slice(0, max)
      : []
  } catch { return [] }
}

function addPath(key: string, path: string, max: number): void {
  setStorageItem(key, JSON.stringify([path, ...readPaths(key, max).filter(p => p !== path)].slice(0, max)))
}

function removePath(key: string, path: string, max: number): void {
  setStorageItem(key, JSON.stringify(readPaths(key, max).filter(p => p !== path)))
}

export function getRecentFiles(): string[] {
  return readPaths(KEYS.recent, MAX_RECENT_FILES)
}

export function addRecentFile(path: string): void {
  addPath(KEYS.recent, path, MAX_RECENT_FILES)
}

export function removeRecentFile(path: string): void {
  removePath(KEYS.recent, path, MAX_RECENT_FILES)
}

export function clearRecentFiles(): void {
  removeStorageItem(KEYS.recent)
}

export function getRecentFolders(): string[] {
  return readPaths(KEYS.recentFolders, MAX_RECENT_FOLDERS)
}

export function addRecentFolder(path: string): void {
  addPath(KEYS.recentFolders, path, MAX_RECENT_FOLDERS)
}

// Also forgets the folder's explorer state.
export function removeRecentFolder(path: string): void {
  removePath(KEYS.recentFolders, path, MAX_RECENT_FOLDERS)
  writeSessions(readSessions().filter(session => session.root !== path))
}

export function clearRecentFolders(): void {
  removeStorageItem(KEYS.recentFolders)
}

// --- Last file / last-open directory ----------------------------------------

export function getLastFile(): string | null {
  return getStorageItem(KEYS.lastFile)
}

export function setLastFile(path: string): void {
  setStorageItem(KEYS.lastFile, path)
}

export function clearLastFile(): void {
  removeStorageItem(KEYS.lastFile)
}

export function getLastOpenDir(): string | null {
  return getStorageItem(KEYS.lastOpenDir)
}

export function setLastOpenDir(path: string): void {
  setStorageItem(KEYS.lastOpenDir, path)
}

// --- Explorer state ---------------------------------------------------------

// What the explorer showed for a folder, restored when that folder is opened
// again. One entry per recent folder, most recent first.
export interface ExplorerSession {
  root: string
  expanded: string[]
  selected: string | null
  focused: string | null
  scrollTop: number
}

function readSession(value: unknown): ExplorerSession | null {
  if (!value || typeof value !== 'object' || !('root' in value) || typeof value.root !== 'string'
    || !('expanded' in value) || !Array.isArray(value.expanded)
    || !value.expanded.every((p: unknown) => typeof p === 'string')
    || !('selected' in value) || (value.selected !== null && typeof value.selected !== 'string')
    || !('focused' in value) || (value.focused !== null && typeof value.focused !== 'string')
    || !('scrollTop' in value) || typeof value.scrollTop !== 'number'
    || !Number.isFinite(value.scrollTop) || value.scrollTop < 0) return null
  return {
    root: value.root, expanded: [...new Set<string>(value.expanded)],
    selected: value.selected, focused: value.focused, scrollTop: value.scrollTop,
  }
}

function readSessions(): ExplorerSession[] {
  try {
    const value: unknown = JSON.parse(getStorageItem(KEYS.explorer) ?? '[]')
    // Earlier releases stored the one open folder as a single object.
    const sessions = (Array.isArray(value) ? value : [value])
      .map(readSession)
      .filter((session): session is ExplorerSession => session !== null)
    return sessions
      .filter((session, index) => sessions.findIndex(other => other.root === session.root) === index)
      .slice(0, MAX_RECENT_FOLDERS)
  } catch { return [] }
}

function writeSessions(sessions: ExplorerSession[]): void {
  setStorageItem(KEYS.explorer, JSON.stringify(sessions.slice(0, MAX_RECENT_FOLDERS)))
}

export function getExplorerSession(root: string): ExplorerSession | null {
  return readSessions().find(session => session.root === root) ?? null
}

export function setExplorerSession(value: ExplorerSession): void {
  writeSessions([value, ...readSessions().filter(session => session.root !== value.root)])
}

export function clearExplorerSessions(): void {
  removeStorageItem(KEYS.explorer)
}

// --- Reading positions ------------------------------------------------------

// Where the reader was in a document. `ratio` (0–1 of the scroll range) is the
// fallback; the preview also records the heading at the top of the pane and
// how far below it the reader was, and the editor records character offsets.
export interface DocumentPosition {
  ratio: number
  anchor?: string
  offset?: number
  top?: number
  cursor?: number
}

function isOffset(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0
}

// Rebuilds a stored entry field by field so only known, well-formed values
// reach the caller; anything else drops the whole entry.
function readPosition(value: unknown): [string, DocumentPosition] | null {
  if (!value || typeof value !== 'object') return null
  const { path, ratio, anchor, offset, top, cursor } = value as Record<string, unknown>
  if (typeof path !== 'string' || !path || typeof ratio !== 'number' || !(ratio >= 0 && ratio <= 1)) return null
  const position: DocumentPosition = { ratio }
  if (anchor !== undefined) {
    if (typeof anchor !== 'string' || !anchor || anchor.length > MAX_ANCHOR_LENGTH || !isOffset(offset)) return null
    position.anchor = anchor
    position.offset = offset
  }
  if (top !== undefined || cursor !== undefined) {
    if (!isOffset(top) || !isOffset(cursor)) return null
    position.top = top
    position.cursor = cursor
  }
  return [path, position]
}

function getDocumentPositions(): Array<[string, DocumentPosition]> {
  try {
    const value: unknown = JSON.parse(getStorageItem(KEYS.positions) ?? '[]')
    if (!Array.isArray(value)) return []
    const entries = value.map(readPosition).filter((entry): entry is [string, DocumentPosition] => entry !== null)
    return entries.filter(([path], index) => entries.findIndex(([other]) => other === path) === index)
      .slice(0, MAX_POSITIONS)
  } catch { return [] }
}

export function getDocumentPosition(path: string): DocumentPosition | null {
  return getDocumentPositions().find(([stored]) => stored === path)?.[1] ?? null
}

// Stores most-recent first, keeping the positions of the last 100 documents.
// Parts that would not read back (a ratio a fraction past 1 from sub-pixel
// layout, an over-long heading id) are clamped or left out here, so they never
// cost the whole entry.
export function setDocumentPosition(path: string, position: DocumentPosition): void {
  const { anchor, offset, top, cursor } = position
  const kept: DocumentPosition = { ratio: Math.min(Math.max(position.ratio, 0), 1) || 0 }
  if (anchor && anchor.length <= MAX_ANCHOR_LENGTH && isOffset(offset)) Object.assign(kept, { anchor, offset })
  if (isOffset(top) && isOffset(cursor)) Object.assign(kept, { top, cursor })
  const others = getDocumentPositions().filter(([stored]) => stored !== path)
  const entries = [[path, kept] as const, ...others].slice(0, MAX_POSITIONS)
  setStorageItem(KEYS.positions, JSON.stringify(entries.map(([stored, value]) => ({ path: stored, ...value }))))
}

export function clearDocumentPositions(): void {
  removeStorageItem(KEYS.positions)
}

// --- Maintenance ------------------------------------------------------------

// Theme, Table of Contents and Markdown bundles return to their defaults.
export function resetPreferences(): void {
  for (const key of PREFERENCE_KEYS) removeStorageItem(key)
}

// Removes every key this module owns: preferences, Open Recent, the last
// document and dialog folder, explorer state and reading positions.
export function clearAppData(): void {
  for (const key of Object.values(KEYS)) removeStorageItem(key)
}

// --- Markdown plugin bundles ------------------------------------------------

// Returns the enabled bundle set, falling back to the built-in default when
// the key is absent or malformed. Unknown ids (e.g. removed bundles) are
// dropped so a stale value can never inject a non-existent bundle.
export function getEnabledBundles(): BundleId[] {
  const raw = getStorageItem(KEYS.bundles)
  if (raw === null) return defaultEnabledBundles()
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return defaultEnabledBundles()
    const ids = parsed.filter((x): x is string => typeof x === 'string').filter(isBundleId)
    return BUNDLE_IDS.filter((id) => ids.includes(id))
  } catch {
    return defaultEnabledBundles()
  }
}

export function setEnabledBundles(ids: BundleId[]): void {
  // Persist in canonical order and de-duplicated.
  setStorageItem(KEYS.bundles, JSON.stringify(BUNDLE_IDS.filter((id) => ids.includes(id))))
}
