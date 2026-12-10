import { describe, it, expect, beforeEach, vi } from 'vitest'
import { initDragDrop } from '../events/drag'
import { __emit, __resetEvents } from './stubs/tauri-event'
import { __setConfirmResult, __getConfirmCalls, __resetDialog } from './stubs/tauri-dialog'
import { __resetInvoke, __setInvokeImpl } from './stubs/tauri-core'

beforeEach(() => {
  document.body.innerHTML = ''
  __resetEvents()
  __resetDialog()
  __resetInvoke()
  __setInvokeImpl((cmd, args) => {
    if (cmd !== 'classify_drop') return
    const paths = Array.isArray(args?.paths) ? args.paths : []
    const path = paths.find((p: unknown) => typeof p === 'string' && /\.(md|markdown|txt)$/i.test(p))
    return path ? { path, kind: 'file' } : null
  })
})

const PAYLOAD = (paths: string[]) => ({ paths, position: { x: 0, y: 0 } })

describe('initDragDrop', () => {
  it('shows the overlay on drag-enter when at least one .md file is present', async () => {
    await initDragDrop(() => false, () => {})
    __emit('tauri://drag-enter', PAYLOAD(['/x/file.md', '/x/other.txt']))
    await vi.waitFor(() => expect(document.getElementById('drop-overlay')!.hasAttribute('hidden')).toBe(false))
    const overlay = document.getElementById('drop-overlay')!
    expect(overlay.hasAttribute('hidden')).toBe(false)
    expect(overlay.querySelector('.drop-message')!.textContent).toBe('Drop to open')
  })

  it('does NOT show overlay when payload contains no md files', async () => {
    await initDragDrop(() => false, () => {})
    __emit('tauri://drag-enter', PAYLOAD(['/x/image.png', '/x/data.json']))
    const overlay = document.getElementById('drop-overlay')!
    expect(overlay.hasAttribute('hidden')).toBe(true)
  })

  it('updates the message when a file is already open', async () => {
    await initDragDrop(() => true, () => {})
    __emit('tauri://drag-enter', PAYLOAD(['/x/file.md']))
    await vi.waitFor(() => expect(document.querySelector('.drop-message')!.textContent).toBe('Drop to replace current document'))
    expect(document.querySelector('.drop-message')!.textContent).toBe('Drop to replace current document')
  })

  it('hides overlay on drag-leave', async () => {
    await initDragDrop(() => false, () => {})
    __emit('tauri://drag-enter', PAYLOAD(['/x/file.md']))
    __emit('tauri://drag-leave', null)
    expect(document.getElementById('drop-overlay')!.hasAttribute('hidden')).toBe(true)
  })

  it('opens the first .md path on drop when no file is open', async () => {
    const opened: string[] = []
    await initDragDrop(() => false, (p) => opened.push(p))
    __emit('tauri://drag-drop', PAYLOAD(['/x/skip.png', '/x/file.md', '/x/two.md']))
    // wait microtask
    await vi.waitFor(() => expect(opened).toEqual(['/x/file.md']))
  })

  it('does nothing when no .md file is dropped', async () => {
    const opened: string[] = []
    await initDragDrop(() => false, (p) => opened.push(p))
    __emit('tauri://drag-drop', PAYLOAD(['/x/file.png']))
    await Promise.resolve()
    expect(opened).toEqual([])
  })

  it('prompts for confirmation when replacing an open file, opens on accept', async () => {
    __setConfirmResult(true)
    const opened: string[] = []
    await initDragDrop(() => true, (p) => opened.push(p))
    __emit('tauri://drag-drop', PAYLOAD(['/x/file.md']))
    await vi.waitFor(() => expect(opened).toEqual(['/x/file.md']))
    expect(__getConfirmCalls().length).toBe(1)
  })

  it('respects a declined confirmation: does not open', async () => {
    __setConfirmResult(false)
    const opened: string[] = []
    await initDragDrop(() => true, (p) => opened.push(p))
    __emit('tauri://drag-drop', PAYLOAD(['/x/file.md']))
    await vi.waitFor(() => expect(__getConfirmCalls().length).toBe(1))
    expect(__getConfirmCalls().length).toBe(1)
    expect(opened).toEqual([])
  })

  it('matches .markdown extension as well as .md', async () => {
    const opened: string[] = []
    await initDragDrop(() => false, (p) => opened.push(p))
    __emit('tauri://drag-drop', PAYLOAD(['/x/file.MARKDOWN']))
    await vi.waitFor(() => expect(opened).toEqual(['/x/file.MARKDOWN']))
  })

  it('opens .txt candidates through the same guarded document path', async () => {
    const opened: string[] = []
    await initDragDrop(() => false, path => opened.push(path))
    __emit('tauri://drag-drop', PAYLOAD(['/x/notes.TXT']))
    await vi.waitFor(() => expect(opened).toEqual(['/x/notes.TXT']))
  })

  it('opens a dotted directory without confirming replacement of a dirty document', async () => {
    __setInvokeImpl(() => ({ path: '/x/folder.md', kind: 'directory' }))
    const file = vi.fn()
    const folder = vi.fn()
    await initDragDrop(() => true, file, folder)
    __emit('tauri://drag-enter', PAYLOAD(['/x/folder.md']))
    await vi.waitFor(() => expect(document.querySelector('.drop-message')!.textContent).toBe('Drop to open folder'))
    __emit('tauri://drag-drop', PAYLOAD(['/x/folder.md']))
    await vi.waitFor(() => expect(folder).toHaveBeenCalledWith('/x/folder.md'))
    expect(file).not.toHaveBeenCalled()
    expect(__getConfirmCalls()).toHaveLength(0)
  })

  it('does not revive a stale overlay after drag-leave', async () => {
    let resolve!: (value: unknown) => void
    __setInvokeImpl(() => new Promise(r => { resolve = r }))
    await initDragDrop(() => false, () => {})
    __emit('tauri://drag-enter', PAYLOAD(['/x/folder']))
    __emit('tauri://drag-leave', null)
    resolve({ path: '/x/folder', kind: 'directory' })
    await Promise.resolve()
    expect(document.getElementById('drop-overlay')!.hasAttribute('hidden')).toBe(true)
  })
})
