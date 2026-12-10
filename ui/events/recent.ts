import { invoke } from '@tauri-apps/api/core'
import {
  getRecentFiles, clearRecentFiles, getRecentFolders, clearRecentFolders,
  clearDocumentPositions, clearExplorerSessions,
} from '../settings'

// Clear Recent Items: recent files and folders, plus the reading positions and
// explorer state saved for them, since those also record what was opened.
export function clearRecentItems(): void {
  clearRecentFiles()
  clearRecentFolders()
  clearDocumentPositions()
  clearExplorerSessions()
}

// Rebuilds File → Open Recent from the stored lists, newest first. What is
// open now is listed too: it was recorded the moment it opened.
export async function syncRecentMenu(): Promise<void> {
  try {
    await invoke('sync_recent_menu', { files: getRecentFiles(), folders: getRecentFolders() })
  } catch (err) {
    console.error(err)
  }
}
