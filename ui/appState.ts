// Single owner of the window's mutable session state.

import { NavigationHistory } from './history'
import type { DocumentKind } from './document'

export class AppState {
  filePath: string | null = null
  documentKind: DocumentKind = 'markdown'

  // Open file's directory with trailing slash; base for relative links and images.
  basePath = ''

  // Set during Back/Forward and auto-reload so loadFile skips the history push.
  navigatingHistory = false

  readonly history = new NavigationHistory()

  // --- Editing ---

  editMode = false

  dirty = false

  // Last content read from or written to disk: the dirty baseline and discard target.
  sourceText = ''

  // On-disk version from the last read or save; lets Rust refuse to overwrite
  // another program's changes.
  fileVersion: string | null = null

  // A reload was held back by unsaved edits; discarding them reloads.
  diskChanged = false

  // Epoch ms until which `file-changed` is ignored, so our own save doesn't
  // reload and reset the editor.
  suppressReloadUntil = 0
}
