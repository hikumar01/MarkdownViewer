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

// Rust returns this when a save finds the file changed by another program.
const CHANGED_ON_DISK = 'The file was changed by another program'

export function isChangedOnDisk(err: unknown): boolean {
  return String(err).includes(CHANGED_ON_DISK)
}

// Rust returns this when the user declines a native "Open File?/Open Folder?"
// prompt (see app/src/access.rs). It is a cancel, not a failure to report.
const ACCESS_NOT_GRANTED = 'Access was not granted'

export function isAccessDeclined(err: unknown): boolean {
  return String(err).includes(ACCESS_NOT_GRANTED)
}

export function showPlainText(container: HTMLElement, text: string): void {
  container.replaceChildren()
  const pre = document.createElement('pre')
  pre.className = 'plain-text'
  pre.textContent = text
  container.appendChild(pre)
}
