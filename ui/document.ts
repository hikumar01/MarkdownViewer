export type DocumentKind = 'markdown' | 'text'

export interface DocumentResult {
  path: string
  kind: DocumentKind
  text: string
  // Sent back on save so Rust can detect another program's changes.
  version: string
}

export interface SavedDocument {
  path: string
  version: string
}

// Rust error texts the UI acts on; a test keeps them in sync with Rust.
const CHANGED_ON_DISK = 'The file was changed by another program'

// The user declined the native access prompt: a cancel, not a failure.
const ACCESS_NOT_GRANTED = 'Access was not granted'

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
