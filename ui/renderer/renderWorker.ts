// Runs the CPU-heavy pipeline (incl. Shiki's WASM) off the UI thread.

import { renderMarkdown } from './pipeline'
import type { BundleId } from './bundles'

export interface RenderRequest {
  id: number
  content: string
  basePath: string
  bundles: BundleId[]
}

export interface RenderResponse {
  id: number
  html?: string
  error?: string
}

// Hand-typed: the "webworker" lib conflicts with "DOM" (both declare `self`, `postMessage`).
interface WorkerScope {
  onmessage: ((ev: MessageEvent<RenderRequest>) => void) | null
  postMessage(message: RenderResponse): void
}

const ctx = self as unknown as WorkerScope

ctx.onmessage = async (ev): Promise<void> => {
  const { id, content, basePath, bundles } = ev.data
  try {
    const html = await renderMarkdown(content, basePath, bundles)
    ctx.postMessage({ id, html })
  } catch (err) {
    ctx.postMessage({ id, error: String(err) })
  }
}
