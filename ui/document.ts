export type DocumentKind = 'markdown' | 'text'

export interface DocumentResult {
  path: string
  kind: DocumentKind
  text: string
  // Identifies the content read; passed back so a save can detect another
  // program's changes (see app/src/commands/document.rs).
  version: string
}

export interface SavedDocument {
  path: string
  version: string
}

// Error texts returned by Rust that the UI acts on. A test checks that each
// still matches its Rust constant.
// Rust returns this when a save finds the file changed by another program.
const CHANGED_ON_DISK = 'The file was changed by another program'

// Rust returns this when the user declines a native "Open File?/Open Folder?"
// prompt (see app/src/access.rs). It is a cancel, not a failure to report.
const ACCESS_NOT_GRANTED = 'Access was not granted'

// Rust returns this when a path no longer resolves (deleted, moved, renamed).
const FILE_NOT_FOUND = 'File not found'

export function isChangedOnDisk(err: unknown): boolean {
  return String(err).includes(CHANGED_ON_DISK)
}

export function isAccessDeclined(err: unknown): boolean {
  return String(err).includes(ACCESS_NOT_GRANTED)
}

export function isFileNotFound(err: unknown): boolean {
  return String(err).includes(FILE_NOT_FOUND)
}

export function showPlainText(container: HTMLElement, text: string): void {
  container.replaceChildren()
  const pre = document.createElement('pre')
  pre.className = 'plain-text'
  pre.textContent = text
  container.appendChild(pre)
}
