import { invoke } from '@tauri-apps/api/core'
import {
  getRecentFiles, clearRecentFiles, getRecentFolders, clearRecentFolders,
  clearDocumentPositions, clearExplorerSessions,
} from '../settings'

// Also clears reading positions and explorer state: they record what was opened too.
export function clearRecentItems(): void {
  clearRecentFiles()
  clearRecentFolders()
  clearDocumentPositions()
  clearExplorerSessions()
}

// Includes what is open now; it is recorded as soon as it opens.
export async function syncRecentMenu(): Promise<void> {
  try {
    await invoke('sync_recent_menu', { files: getRecentFiles(), folders: getRecentFolders() })
  } catch (err) {
    console.error(err)
  }
}
