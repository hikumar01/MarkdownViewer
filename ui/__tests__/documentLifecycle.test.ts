import { afterEach, describe, expect, it, vi } from 'vitest'
import HTML from '../../index.html?raw'
import { EditorView } from 'codemirror'

// Headings the mocked preview renders, as [id, offset from the top of the
// document]; their on-screen position follows #content's scrollTop.
const layout = vi.hoisted(() => ({ headings: [] as Array<[string, number]> }))

vi.mock('../preview', () => ({
  cancelPreview: vi.fn(),
  renderPreview: vi.fn(async (text: string) => {
    const content = document.getElementById('content')!
    content.textContent = `Markdown: ${text}`
    for (const [id, top] of layout.headings) {
      const heading = document.createElement('h2')
      heading.id = id
      heading.getBoundingClientRect = () => ({ top: top - content.scrollTop }) as DOMRect
      content.append(heading)
    }
  }),
}))
vi.mock('../renderer/renderClient', () => ({ renderMarkdown: vi.fn(async () => '') }))
vi.mock('../renderer/mermaid', () => ({ initMermaid: vi.fn(), rerenderMermaidTheme: vi.fn(async () => {}) }))

afterEach(() => {
  vi.restoreAllMocks()
  layout.headings = []
})

type InvokeImpl = (cmd: string, args?: Record<string, unknown>) => unknown

// Loads a fresh copy of the app and runs its startup, as a launch would.
// `prepare` runs once the page exists, before startup reads any state.
async function launch(
  impl: InvokeImpl,
  options: {
    keepStorage?: boolean
    prepare?: (settings: typeof import('../settings'), dialog: typeof import('./stubs/tauri-dialog')) => void
  } = {},
) {
  vi.resetModules()
  if (!options.keepStorage) localStorage.clear()
  document.body.innerHTML = new DOMParser().parseFromString(HTML, 'text/html').body.innerHTML
  const core = await import('./stubs/tauri-core')
  const events = await import('./stubs/tauri-event')
  const dialog = await import('./stubs/tauri-dialog')
  const settings = await import('../settings')
  core.__resetInvoke()
  events.__resetEvents()
  dialog.__resetDialog()
  core.__setInvokeImpl(impl)
  options.prepare?.(settings, dialog)
  const add = vi.spyOn(window, 'addEventListener')
  await import('../main')
  const bootstrap = add.mock.calls.find(([name]) => name === 'DOMContentLoaded')?.[1]
  // A later launch in the same test must record its own startup handler.
  add.mockRestore()
  if (typeof bootstrap !== 'function') throw new Error('Missing bootstrap')
  await bootstrap.call(window, new Event('DOMContentLoaded'))
  return { core, events, dialog, settings }
}

function readDocuments(cmd: string, args?: Record<string, unknown>): unknown {
  const path = String(args?.path)
  if (cmd === 'read_document') return path.endsWith('.md')
    ? { path, kind: 'markdown', text: '# Guide' }
    : { path, kind: 'text', text: 'line one\nline two' }
  if (cmd === 'open_folder') return { id: 1, path, watchError: null }
  if (cmd === 'list_directory') return { entries: [], nextOffset: null, watchError: null }
  if (cmd === 'get_pending_open') return null
}

// Gives #content a scrollable height, as layout would.
function measureContent(): HTMLElement {
  const content = document.getElementById('content')!
  Object.defineProperty(content, 'scrollHeight', { configurable: true, value: 3000 })
  Object.defineProperty(content, 'clientHeight', { configurable: true, value: 500 })
  return content
}

describe('mixed document lifecycle', () => {
  it('preserves text editing, saving, folder independence, and Markdown navigation', async () => {
    vi.resetModules()
    localStorage.clear()
    document.body.innerHTML = new DOMParser().parseFromString(HTML, 'text/html').body.innerHTML
    const core = await import('./stubs/tauri-core')
    const events = await import('./stubs/tauri-event')
    const dialog = await import('./stubs/tauri-dialog')
    const settings = await import('../settings')
    settings.setExplorerSession({
      root: '/root', expanded: ['/root'], selected: '/outside/initial.txt', focused: null, scrollTop: 0,
    })
    settings.setLastFile('/outside/initial.txt')
    core.__resetInvoke()
    events.__resetEvents()
    dialog.__resetDialog()
    let saveDestination: string | null = '/root/saved.txt'
    let saveFailure = false
    core.__setInvokeImpl((cmd, args) => {
      if (cmd === 'read_document') return {
        path: args?.path, kind: String(args?.path).endsWith('.md') ? 'markdown' : 'text',
        text: String(args?.path).endsWith('.md') ? '# Markdown' : '<b>literal text</b>', version: 'read',
      }
      if (cmd === 'save_file_dialog') return saveDestination
      if (cmd === 'write_document_as') return saveFailure
        ? Promise.reject(new Error('Disk full')) : { path: '/root/saved.txt', version: 'saved' }
      if (cmd === 'open_folder_dialog') return '/root'
      if (cmd === 'open_folder') return { id: 1, path: '/root', watchError: null }
      if (cmd === 'list_directory') return { entries: [], nextOffset: null, watchError: null }
      if (cmd === 'classify_drop') {
        const path = (args?.paths as string[])[0]!
        return { path, kind: path.endsWith('.md') ? 'file' : 'directory' }
      }
      if (cmd === 'get_pending_open') return null
    })
    const add = vi.spyOn(window, 'addEventListener')
    await import('../main')
    const bootstrap = add.mock.calls.find(([name]) => name === 'DOMContentLoaded')?.[1]
    if (typeof bootstrap !== 'function') throw new Error('Missing bootstrap')
    await bootstrap.call(window, new Event('DOMContentLoaded'))
    // The last document reopens at launch; the last folder does not.
    await vi.waitFor(() => expect(document.getElementById('content')!.textContent).toBe('<b>literal text</b>'))
    expect(core.__invokeCalls).toContainEqual({
      cmd: 'read_document', args: { path: '/outside/initial.txt', folderId: null },
    })
    expect(document.getElementById('app')!.classList.contains('has-folder')).toBe(false)
    expect(core.__invokeCalls.some(call => call.cmd === 'open_folder')).toBe(false)

    const content = document.getElementById('content')!
    Object.defineProperty(content, 'scrollHeight', { configurable: true, value: 2000 })
    Object.defineProperty(content, 'clientHeight', { configurable: true, value: 500 })
    content.scrollTop = 450
    content.scrollLeft = 80
    events.__emit('open-file', '/root/notes.txt')
    await vi.waitFor(() => expect(settings.getLastFile()).toBe('/root/notes.txt'))
    await vi.waitFor(() => expect(document.getElementById('app')!.classList.contains('text-document')).toBe(true))
    // Open Recent lists the document as soon as it is open.
    expect(core.__invokeCalls.filter(call => call.cmd === 'sync_recent_menu').pop()?.args?.files)
      .toEqual(['/root/notes.txt', '/outside/initial.txt'])
    expect(document.getElementById('content')!.textContent).toBe('<b>literal text</b>')
    expect(document.getElementById('content')!.querySelector('b')).toBeNull()
    expect(content.scrollTop).toBe(0)
    expect(content.scrollLeft).toBe(0)
    expect(core.__invokeCalls).toContainEqual({ cmd: 'sync_doc_menu', args: { hasFile: true, isMarkdown: false } })

    content.scrollTop = 320
    const watches = core.__invokeCalls.filter(call => call.cmd === 'watch_file').length
    events.__emit('file-changed', '/root/notes.txt')
    await vi.waitFor(() => expect(core.__invokeCalls.filter(call => call.cmd === 'watch_file')).toHaveLength(watches + 1))
    expect(content.scrollTop).toBe(320)

    events.__emit('toggle-edit', null)
    await vi.waitFor(() => expect(document.querySelector('.cm-editor')).not.toBeNull())
    const view = EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)!
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'edited plain text' } })
    dialog.__setConfirmResult(false)
    events.__emit('open-file', '/root/next.md')
    await vi.waitFor(() => expect(dialog.__getConfirmCalls().length).toBe(1))
    expect(document.getElementById('app')!.classList.contains('text-document')).toBe(true)

    events.__emit('request-exit', null)
    events.__emit('request-exit', null)
    await vi.waitFor(() => expect(dialog.__getConfirmCalls()).toHaveLength(2))
    expect(core.__invokeCalls.some(call => call.cmd === 'exit_application')).toBe(false)

    events.__emit('open-folder', null)
    await vi.waitFor(() => expect(document.getElementById('app')!.classList.contains('has-folder')).toBe(true))
    events.__emit('close-folder', null)
    await vi.waitFor(() => expect(document.getElementById('app')!.classList.contains('has-folder')).toBe(false))
    expect(view.state.doc.toString()).toBe('edited plain text')
    events.__emit('tauri://drag-drop', { paths: ['/root'], position: { x: 0, y: 0 } })
    await vi.waitFor(() => expect(document.getElementById('app')!.classList.contains('has-folder')).toBe(true))
    expect(view.state.doc.toString()).toBe('edited plain text')
    expect(dialog.__getConfirmCalls()).toHaveLength(2)
    events.__emit('close-folder', null)
    await vi.waitFor(() => expect(document.getElementById('app')!.classList.contains('has-folder')).toBe(false))

    events.__emit('menu-save', null)
    await vi.waitFor(() => expect(core.__invokeCalls).toContainEqual({
      cmd: 'write_document', args: { path: '/root/notes.txt', content: 'edited plain text', expectedVersion: 'read' },
    }))
    events.__emit('menu-save-as', null)
    await vi.waitFor(() => expect(core.__invokeCalls).toContainEqual({
      cmd: 'write_document_as', args: { path: '/root/saved.txt', content: 'edited plain text', kind: 'text' },
    }))
    await vi.waitFor(() => expect(core.__invokeCalls).toContainEqual({ cmd: 'watch_file', args: { path: '/root/saved.txt' } }))

    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'only remaining copy' } })
    dialog.__setConfirmResult(true)
    saveDestination = null
    events.__emit('file-deleted', '/root/saved.txt')
    await vi.waitFor(() => expect(core.__invokeCalls.filter(call => call.cmd === 'save_file_dialog')).toHaveLength(2))
    expect(view.state.doc.toString()).toBe('only remaining copy')
    expect(settings.getLastFile()).toBe('/root/saved.txt')
    expect(document.getElementById('app')!.classList.contains('has-file')).toBe(true)

    saveDestination = '/root/saved.txt'
    saveFailure = true
    events.__emit('file-deleted', '/root/saved.txt')
    await vi.waitFor(() => expect(dialog.__getMessageCalls().some(call => call.msg.includes('Disk full'))).toBe(true))
    expect(view.state.doc.toString()).toBe('only remaining copy')
    expect(settings.getLastFile()).toBe('/root/saved.txt')
    expect(document.getElementById('app')!.classList.contains('has-file')).toBe(true)
    dialog.__setConfirmResult(false)
    const confirmations = dialog.__getConfirmCalls().length
    events.__emit('request-exit', null)
    await vi.waitFor(() => expect(dialog.__getConfirmCalls()).toHaveLength(confirmations + 1))
    expect(core.__invokeCalls.some(call => call.cmd === 'exit_application')).toBe(false)

    saveFailure = false
    events.__emit('menu-save', null)
    await vi.waitFor(() => expect(core.__invokeCalls).toContainEqual({
      cmd: 'write_document', args: { path: '/root/saved.txt', content: 'only remaining copy', expectedVersion: 'saved' },
    }))
    await vi.waitFor(() => expect(core.__invokeCalls[core.__invokeCalls.length - 1]).toEqual({
      cmd: 'sync_edit_menu', args: { editMode: true, dirty: false },
    }))
    view.contentDOM.blur()
    view.dispatch({ selection: { anchor: 5 } })
    view.scrollDOM.scrollTop = 600
    content.scrollTop = 600
    dialog.__setConfirmResult(true)
    events.__emit('tauri://drag-drop', { paths: ['/root/next.md'], position: { x: 0, y: 0 } })
    await vi.waitFor(() => expect(document.getElementById('content')!.textContent).toBe('Markdown: # Markdown'))
    expect(content.scrollTop).toBe(0)
    expect(view.scrollDOM.scrollTop).toBe(0)
    expect(view.state.selection.main.head).toBe(0)
    expect(document.getElementById('app')!.classList.contains('text-document')).toBe(false)
    events.__emit('nav-back', null)
    await vi.waitFor(() => expect(document.getElementById('app')!.classList.contains('text-document')).toBe(true))
    events.__emit('close-file', null)
    await vi.waitFor(() => expect(document.getElementById('app')!.classList.contains('has-file')).toBe(false))
    events.__emit('request-exit', null)
    await vi.waitFor(() => expect(core.__invokeCalls).toContainEqual({ cmd: 'exit_application', args: undefined }))
  })

  it('asks before a save overwrites changes made by another program', async () => {
    const disk = { text: 'line one', version: 'v1' }
    const { core, events, dialog } = await launch((cmd, args) => {
      if (cmd === 'read_document') return { path: args?.path, kind: 'text', ...disk }
      if (cmd === 'write_document') {
        if (args?.expectedVersion !== null && args?.expectedVersion !== disk.version) {
          return Promise.reject('The file was changed by another program')
        }
        disk.text = String(args?.content)
        disk.version = `v-${disk.text}`
        return disk.version
      }
      if (cmd === 'get_pending_open') return null
    })
    const content = document.getElementById('content')!
    const writes = () => core.__invokeCalls.filter(call => call.cmd === 'write_document').map(call => call.args)
    events.__emit('open-file', '/root/notes.txt')
    await vi.waitFor(() => expect(content.textContent).toBe('line one'))
    events.__emit('toggle-edit', null)
    await vi.waitFor(() => expect(document.querySelector('.cm-editor')).not.toBeNull())
    const view = EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)!
    const type = (text: string) => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })

    // Unsaved edits hold back the reload; discarding them shows the new file.
    type('mine')
    Object.assign(disk, { text: 'theirs', version: 'v2' })
    events.__emit('file-changed', '/root/notes.txt')
    await new Promise(resolve => setTimeout(resolve, 400))
    events.__emit('toggle-edit', null)
    await vi.waitFor(() => expect(content.textContent).toBe('theirs'))

    events.__emit('toggle-edit', null)
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe('theirs'))
    type('mine')
    Object.assign(disk, { text: 'external', version: 'v3' })
    dialog.__setConfirmResult(false)
    events.__emit('menu-save', null)
    await vi.waitFor(() => expect(dialog.__getConfirmCalls()).toHaveLength(2))
    expect(dialog.__getConfirmCalls()[1]!.msg).toContain('changed by another program')
    expect(writes()).toEqual([{ path: '/root/notes.txt', content: 'mine', expectedVersion: 'v2' }])
    expect(disk.text).toBe('external')

    dialog.__setConfirmResult(true)
    events.__emit('menu-save', null)
    await vi.waitFor(() => expect(disk.text).toBe('mine'))
    expect(writes().slice(-1)).toEqual([{ path: '/root/notes.txt', content: 'mine', expectedVersion: null }])

    // The next save expects the version it just wrote and does not ask again.
    type('mine again')
    events.__emit('menu-save', null)
    await vi.waitFor(() => expect(disk.text).toBe('mine again'))
    expect(writes().slice(-1)).toEqual([{ path: '/root/notes.txt', content: 'mine again', expectedVersion: 'v-mine' }])
    expect(dialog.__getConfirmCalls()).toHaveLength(3)
  })

  it('forgets a last document that no longer opens so later launches do not retry it', async () => {
    const { settings, dialog } = await launch(cmd => {
      if (cmd === 'read_document') return Promise.reject('File not found')
      if (cmd === 'get_pending_open') return null
    }, { prepare: settings => settings.setLastFile('/Users/me/Desktop/gone.md') })
    await vi.waitFor(() => expect(settings.getLastFile()).toBeNull())
    expect(dialog.__getMessageCalls().filter(call => call.msg.includes('gone.md'))).toHaveLength(1)
  })
})

describe('unsaved-edit recovery', () => {
  const kept = { path: '/root/notes.txt', version: 'v1', text: 'mine' }
  const journalCommands = (calls: Array<{ cmd: string }>) =>
    calls.map(call => call.cmd).filter(cmd => /recovery|write_document|exit_application/.test(cmd))

  it('restores edits a crash left unsaved and keeps them until they are saved', async () => {
    const { core, events, dialog } = await launch((cmd, args) => {
      if (cmd === 'read_recovery') return kept
      if (cmd === 'read_document') return { path: args?.path, kind: 'text', text: 'theirs', version: 'v2' }
      if (cmd === 'write_document') return 'v3'
      if (cmd === 'get_pending_open') return null
    }, { prepare: settings => settings.setLastFile('/root/last.md') })
    expect(dialog.__getConfirmCalls()[0]!.msg).toContain('/root/notes.txt')
    const view = EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)!
    expect(view.state.doc.toString()).toBe('mine')
    expect(core.__invokeCalls.filter(call => call.cmd === 'read_document').map(call => call.args?.path))
      .toEqual(['/root/notes.txt'])

    await vi.waitFor(() => expect(core.__invokeCalls).toContainEqual({ cmd: 'save_recovery', args: kept }), { timeout: 2000 })
    // Saving checks the version the edits started from, then drops the journal.
    events.__emit('menu-save', null)
    await vi.waitFor(() => expect(journalCommands(core.__invokeCalls).slice(-2)).toEqual(['write_document', 'clear_recovery']))
    expect(core.__invokeCalls).toContainEqual({
      cmd: 'write_document', args: { path: '/root/notes.txt', content: 'mine', expectedVersion: 'v1' },
    })
  })

  it('deletes edits declined at launch or discarded at exit', async () => {
    const { core, events, dialog } = await launch(
      (cmd, args) => cmd === 'read_recovery' ? kept : readDocuments(cmd, args),
      { prepare: (settings, dialog) => { settings.setLastFile('/root/last.md'); dialog.__setConfirmResult(false) } },
    )
    await vi.waitFor(() => expect(document.getElementById('content')!.textContent).toBe('Markdown: # Guide'))
    expect(journalCommands(core.__invokeCalls)).toEqual(['read_recovery', 'clear_recovery'])

    events.__emit('toggle-edit', null)
    await vi.waitFor(() => expect(document.querySelector('.cm-editor')).not.toBeNull())
    const view = EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)!
    view.dispatch({ changes: { from: 0, insert: 'unsaved ' } })
    const exiting = core.__invokeCalls.length
    dialog.__setConfirmResult(true)
    events.__emit('request-exit', null)
    await vi.waitFor(() => expect(core.__invokeCalls.map(call => call.cmd)).toContain('exit_application'))
    expect(journalCommands(core.__invokeCalls.slice(exiting))).toEqual(['clear_recovery', 'exit_application'])
  })

  it('deletes kept edits that the file already holds, so they are not offered again', async () => {
    const { core } = await launch((cmd, args) => {
      if (cmd === 'read_recovery') return kept
      if (cmd === 'read_document') return { path: args?.path, kind: 'text', text: 'mine', version: 'v1' }
      if (cmd === 'get_pending_open') return null
    })
    expect(journalCommands(core.__invokeCalls)).toEqual(['read_recovery', 'clear_recovery'])
  })
})

describe('reading positions', () => {
  it('returns each document to where it was read, across navigation and restarts', async () => {
    let { core, events, settings } = await launch(readDocuments)
    let content = measureContent()
    layout.headings = [['intro', 0], ['usage', 900]]
    events.__emit('open-file', '/docs/guide.md')
    await vi.waitFor(() => expect(settings.getLastFile()).toBe('/docs/guide.md'))
    content.scrollTop = 950

    events.__emit('open-file', '/docs/notes.txt')
    await vi.waitFor(() => expect(settings.getLastFile()).toBe('/docs/notes.txt'))
    expect(content.scrollTop).toBe(0)
    expect(settings.getDocumentPosition('/docs/guide.md')).toEqual({ ratio: 0.38, anchor: 'usage', offset: 50 })
    content.scrollTop = 500

    // Images above "Usage" now render taller; the heading keeps the place.
    layout.headings = [['intro', 0], ['usage', 1200]]
    events.__emit('nav-back', null)
    await vi.waitFor(() => expect(settings.getLastFile()).toBe('/docs/guide.md'))
    expect(content.scrollTop).toBe(1250)
    events.__emit('nav-forward', null)
    await vi.waitFor(() => expect(settings.getLastFile()).toBe('/docs/notes.txt'))
    expect(content.scrollTop).toBe(500)

    // The editor returns to each document's cursor.
    events.__emit('toggle-edit', null)
    await vi.waitFor(() => expect(document.querySelector('.cm-editor')).not.toBeNull())
    const view = EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)!
    view.contentDOM.blur()
    view.dispatch({ selection: { anchor: 6 } })
    events.__emit('open-file', '/docs/guide.md')
    await vi.waitFor(() => expect(settings.getLastFile()).toBe('/docs/guide.md'))
    expect(view.state.selection.main.head).toBe(0)
    expect(content.scrollTop).toBe(1250)
    events.__emit('nav-back', null)
    await vi.waitFor(() => expect(settings.getLastFile()).toBe('/docs/notes.txt'))
    expect(view.state.selection.main.head).toBe(6)
    events.__emit('toggle-edit', null)
    await vi.waitFor(() => expect(document.getElementById('app')!.classList.contains('edit-mode')).toBe(false))

    content.scrollTop = 750
    events.__emit('request-exit', null)
    await vi.waitFor(() => expect(core.__invokeCalls).toContainEqual({ cmd: 'exit_application', args: undefined }))
    ;({ core, events, settings } = await launch(readDocuments, {
      keepStorage: true, prepare: () => { content = measureContent() },
    }))
    await vi.waitFor(() => expect(core.__invokeCalls.some(call => call.cmd === 'read_document')).toBe(true))
    await vi.waitFor(() => expect(content.scrollTop).toBe(750))

    // Clear Recent Items also forgets where documents were read.
    events.__emit('clear-recent', null)
    expect(settings.getDocumentPosition('/docs/guide.md')).toBeNull()
    expect(settings.getRecentFiles()).toEqual([])
    expect(core.__invokeCalls[core.__invokeCalls.length - 1]).toEqual({ cmd: 'sync_recent_menu', args: { files: [], folders: [] } })
  })
})

describe('File → Open Recent and Maintenance', () => {
  it('opens recent folders through the access check and keeps the open document', async () => {
    const { core, events, settings } = await launch(readDocuments)
    events.__emit('open-file', '/docs/guide.md')
    await vi.waitFor(() => expect(settings.getLastFile()).toBe('/docs/guide.md'))
    events.__emit('open-recent-folder', '/docs')
    await vi.waitFor(() => expect(document.getElementById('app')!.classList.contains('has-folder')).toBe(true))
    expect(core.__invokeCalls).toContainEqual({ cmd: 'open_folder', args: { path: '/docs' } })
    expect(settings.getLastFile()).toBe('/docs/guide.md')
  })

  it('resets preferences in place only after confirmation', async () => {
    const { core, events, dialog } = await launch(readDocuments, {
      prepare: settings => { settings.setThemePreference('dark'); settings.setTocVisible(false) },
    })
    dialog.__setConfirmResult(false)
    events.__emit('reset-preferences', null)
    await vi.waitFor(() => expect(dialog.__getConfirmCalls()).toHaveLength(1))
    expect(localStorage.getItem('theme')).toBe('dark')

    dialog.__setConfirmResult(true)
    events.__emit('reset-preferences', null)
    await vi.waitFor(() => expect(core.__invokeCalls).toContainEqual({ cmd: 'sync_toc_menu', args: { visible: true } }))
    expect(core.__invokeCalls).toContainEqual({ cmd: 'sync_theme_menu', args: { preference: 'system' } })
    expect(localStorage.getItem('theme')).toBe('system')
    expect(localStorage.getItem('toc')).toBeNull()
  })

  it('forgets granted locations but keeps the open document usable', async () => {
    const { core, events, dialog, settings } = await launch(readDocuments)
    events.__emit('open-file', '/docs/guide.md')
    await vi.waitFor(() => expect(settings.getLastFile()).toBe('/docs/guide.md'))
    dialog.__setConfirmResult(false)
    events.__emit('forget-grants', null)
    await vi.waitFor(() => expect(dialog.__getConfirmCalls()).toHaveLength(1))
    expect(core.__invokeCalls.some(call => call.cmd === 'forget_access_grants')).toBe(false)

    dialog.__setConfirmResult(true)
    events.__emit('forget-grants', null)
    await vi.waitFor(() => expect(core.__invokeCalls).toContainEqual({ cmd: 'forget_access_grants', args: { keepDocument: true } }))
    expect(document.getElementById('app')!.classList.contains('has-file')).toBe(true)

    core.__setInvokeImpl((cmd, args) => cmd === 'forget_access_grants'
      ? Promise.reject('Could not save access grants') : readDocuments(cmd, args))
    events.__emit('forget-grants', null)
    await vi.waitFor(() => expect(dialog.__getMessageCalls().some(call =>
      call.msg.includes('Could not save access grants'))).toBe(true))
  })

  it('resets all app data after confirming, warning about unsaved changes', async () => {
    const { core, events, dialog, settings } = await launch(readDocuments)
    core.__setInvokeImpl((cmd, args) => cmd === 'open_folder_dialog' ? '/docs' : readDocuments(cmd, args))
    events.__emit('open-folder', null)
    await vi.waitFor(() => expect(document.getElementById('app')!.classList.contains('has-folder')).toBe(true))
    events.__emit('open-file', '/docs/notes.txt')
    await vi.waitFor(() => expect(settings.getLastFile()).toBe('/docs/notes.txt'))
    events.__emit('toggle-edit', null)
    await vi.waitFor(() => expect(document.querySelector('.cm-editor')).not.toBeNull())
    const view = EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!)!
    view.contentDOM.blur()
    view.dispatch({ changes: { from: 0, insert: 'unsaved ' } })

    dialog.__setConfirmResult(false)
    events.__emit('reset-app-data', null)
    await vi.waitFor(() => expect(dialog.__getConfirmCalls()).toHaveLength(1))
    expect(dialog.__getConfirmCalls()[0]!.msg).toContain('unsaved changes will be discarded')
    expect(document.getElementById('app')!.classList.contains('has-file')).toBe(true)
    expect(settings.getRecentFiles()).toEqual(['/docs/notes.txt'])

    dialog.__setConfirmResult(true)
    events.__emit('reset-app-data', null)
    await vi.waitFor(() => expect(core.__invokeCalls).toContainEqual({ cmd: 'forget_access_grants', args: { keepDocument: false } }))
    await vi.waitFor(() => expect(core.__invokeCalls[core.__invokeCalls.length - 1]).toEqual({ cmd: 'sync_recent_menu', args: { files: [], folders: [] } }))
    const app = document.getElementById('app')!
    expect(app.classList.contains('has-file')).toBe(false)
    expect(app.classList.contains('has-folder')).toBe(false)
    expect(core.__invokeCalls).toContainEqual({ cmd: 'close_folder', args: undefined })
    expect(settings.getRecentFiles()).toEqual([])
    expect(settings.getRecentFolders()).toEqual([])
    expect(settings.getLastFile()).toBeNull()
    expect(settings.getExplorerSession('/docs')).toBeNull()
    expect(settings.getDocumentPosition('/docs/notes.txt')).toBeNull()
    // The default theme is stored again, as on a first launch.
    expect(localStorage.getItem('theme')).toBe('system')
  })
})
