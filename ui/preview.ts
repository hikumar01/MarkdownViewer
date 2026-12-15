// Renders Markdown into #content and runs every post-render pass, for both file
// load and live preview. The token drops superseded renders, which can resolve
// out of order while typing.

import { renderMarkdown } from './renderer/renderClient'
import { sanitizeHtml } from './renderer/purify'
import { renderMermaidBlocks } from './renderer/mermaid'
import { attachCopyButtons } from './renderer/codeBlocks'
import { attachImageHandlers } from './features/images'
import { updateToc } from './features/toc'
import { updateSearchContent } from './features/search'
import { getElements } from './dom'

let token = 0
let latest: Promise<void> = Promise.resolve()

export function cancelPreview(): void {
  token++
}

// Resolves once the newest render has finished, including renders started while waiting.
export async function previewSettled(): Promise<void> {
  let waited: Promise<void>
  do {
    waited = latest
    await waited.catch(() => {})
  } while (waited !== latest)
}

export function renderPreview(content: string, basePath: string): Promise<void> {
  latest = render(content, basePath)
  return latest
}

async function render(content: string, basePath: string): Promise<void> {
  const mine = ++token
  const html = await renderMarkdown(content, basePath)
  if (mine !== token) return

  const { content: el } = getElements()
  // Defense in depth: rehype-sanitize already ran; this catches rehype-raw or
  // plugin gaps. It keeps the markdownviewer:// image scheme.
  el.innerHTML = sanitizeHtml(html)
  attachImageHandlers(el)

  // Mermaid needs the HTML attached and visible to measure diagrams.
  await renderMermaidBlocks(el)
  if (mine !== token) return

  attachCopyButtons(el)
  updateToc(el)
  updateSearchContent(el)
}
