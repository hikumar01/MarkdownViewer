import { describe, it, expect, beforeEach } from 'vitest'
import { clearRecentItems, syncRecentMenu } from '../features/recent'
import {
  addRecentFile, getRecentFiles, addRecentFolder, getRecentFolders,
  getDocumentPosition, setDocumentPosition, getExplorerSession, setExplorerSession,
} from '../settings'
import { __invokeCalls, __resetInvoke } from './stubs/tauri-core'

beforeEach(() => {
  localStorage.clear()
  __resetInvoke()
})

describe('Open Recent menu', () => {
  it('sends empty lists when nothing was opened', async () => {
    await syncRecentMenu()
    expect(__invokeCalls).toEqual([
      { cmd: 'sync_recent_menu', args: { files: [], folders: [] } },
    ])
  })

  it('lists what was just opened, newest first, including the open file and folder', async () => {
    addRecentFile('/a.md')
    addRecentFolder('/x')
    addRecentFile('/b.md')
    addRecentFolder('/y')
    await syncRecentMenu()
    expect(__invokeCalls).toEqual([
      { cmd: 'sync_recent_menu', args: { files: ['/b.md', '/a.md'], folders: ['/y', '/x'] } },
    ])
  })

  it('sends every stored entry, 10 files and 5 folders at most', async () => {
    for (let i = 0; i < 12; i++) addRecentFile(`/f${i}.md`)
    for (let i = 0; i < 7; i++) addRecentFolder(`/d${i}`)
    await syncRecentMenu()
    expect(__invokeCalls[0]!.args).toEqual({
      files: Array.from({ length: 10 }, (_, i) => `/f${11 - i}.md`),
      folders: ['/d6', '/d5', '/d4', '/d3', '/d2'],
    })
  })
})

describe('Clear Recent Items', () => {
  it('empties recent files and folders, reading positions and explorer state', () => {
    addRecentFile('/a.md')
    addRecentFolder('/docs')
    setDocumentPosition('/a.md', { ratio: 0.5 })
    setExplorerSession({ root: '/docs', expanded: ['/docs'], selected: null, focused: null, scrollTop: 0 })
    clearRecentItems()
    expect(getRecentFiles()).toEqual([])
    expect(getRecentFolders()).toEqual([])
    expect(getDocumentPosition('/a.md')).toBeNull()
    expect(getExplorerSession('/docs')).toBeNull()
  })
})
