import { listen } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import { confirm, message } from '@tauri-apps/plugin-dialog'

interface DragPayload {
  paths: string[]
  position: { x: number; y: number }
}

interface DropTarget { path: string; kind: 'file' | 'directory' }

function buildOverlay(): { el: HTMLElement; msg: HTMLParagraphElement } {
  const el = document.createElement('div')
  el.id = 'drop-overlay'
  el.setAttribute('hidden', '')
  el.innerHTML = `
    <div class="drop-target">
      <div class="drop-icon"></div>
      <p class="drop-message"></p>
    </div>
  `
  document.body.appendChild(el)
  return { el, msg: el.querySelector('.drop-message')! }
}

export async function initDragDrop(
  isFileOpen: () => boolean,
  onOpen: (path: string) => void,
  onFolder?: (path: string) => void,
): Promise<void> {
  const { el: overlay, msg } = buildOverlay()
  let generation = 0

  await listen<DragPayload>('tauri://drag-enter', async ({ payload }) => {
    const request = ++generation
    try {
      const target = await invoke<DropTarget | null>('classify_drop', { paths: payload.paths })
      if (request !== generation || !target) return
      msg.textContent = target.kind === 'directory' ? 'Drop to open folder'
        : isFileOpen() ? 'Drop to replace current document' : 'Drop to open'
      overlay.removeAttribute('hidden')
    } catch (err) {
      console.error('Could not inspect dragged paths', err)
    }
  })

  await listen<null>('tauri://drag-leave', () => {
    generation++
    overlay.setAttribute('hidden', '')
  })

  await listen<DragPayload>('tauri://drag-drop', async ({ payload }) => {
    generation++
    overlay.setAttribute('hidden', '')
    try {
      const target = await invoke<DropTarget | null>('classify_drop', { paths: payload.paths })
      if (!target) return
      if (target.kind === 'directory') {
        if (!onFolder) throw new Error('Folder drops are unavailable')
        await onFolder(target.path)
        return
      }
      const path = target.path
      if (!isFileOpen()) { await onOpen(path); return }
      const replace = await confirm(
        `Open "${path.replace(/\\/g, '/').split('/').pop()}" and close the current document?`,
        { title: 'Open Dropped File', kind: 'info' },
      )
      if (replace) await onOpen(path)
    } catch (err) {
      await message(`Could not open dropped path:\n${err}`, { title: 'Drop Failed', kind: 'error' })
    }
  })
}
