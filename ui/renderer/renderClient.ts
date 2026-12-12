// Main-thread client for renderWorker.ts. Falls back to rendering inline when Worker is
// missing or fails, so the worker is only a performance optimization.

import { getEnabledBundles } from '../settings'
import type { RenderRequest, RenderResponse } from './renderWorker'

type Pending = { resolve: (html: string) => void; reject: (err: Error) => void }

let worker: Worker | null = null
let workerUnavailable = false
let seq = 0
const pending = new Map<number, Pending>()

function rejectAll(err: Error): void {
  for (const { reject } of pending.values()) reject(err)
  pending.clear()
}

function getWorker(): Worker | null {
  if (worker) return worker
  if (workerUnavailable || typeof Worker === 'undefined') return null

  try {
    const w = new Worker(new URL('./renderWorker.ts', import.meta.url), { type: 'module' })
    w.onmessage = (ev: MessageEvent<RenderResponse>): void => {
      const { id, html, error } = ev.data
      const entry = pending.get(id)
      if (!entry) return
      pending.delete(id)
      if (error !== undefined) entry.reject(new Error(error))
      else entry.resolve(html ?? '')
    }
    w.onerror = (ev: ErrorEvent): void => {
      // Give up on the worker for good. Rendering recovers, so keep this out of
      // the global Unexpected Error report.
      ev.preventDefault()
      console.error('[render] Worker failed; rendering on the main thread:', ev.message)
      workerUnavailable = true
      worker = null
      rejectAll(new Error('render worker error'))
    }
    worker = w
    return w
  } catch {
    workerUnavailable = true
    return null
  }
}

async function renderInline(content: string, basePath: string, bundles: RenderRequest['bundles']): Promise<string> {
  const { renderMarkdown } = await import('./pipeline')
  return renderMarkdown(content, basePath, bundles)
}

export async function renderMarkdown(content: string, basePath: string): Promise<string> {
  const bundles = getEnabledBundles()
  const w = getWorker()
  if (!w) return renderInline(content, basePath, bundles)

  const id = ++seq
  try {
    return await new Promise<string>((resolve, reject) => {
      pending.set(id, { resolve, reject })
      w.postMessage({ id, content, basePath, bundles } satisfies RenderRequest)
    })
  } catch {
    // Retry inline so a render is never lost.
    pending.delete(id)
    return renderInline(content, basePath, bundles)
  }
}
