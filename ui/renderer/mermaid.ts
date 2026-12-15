import mermaid from 'mermaid'
import { sanitizeSvgFragment } from './svgSanitize'

// Unique id per render so Mermaid never serves a cached SVG; avoids the private
// mermaidAPI.reset(). The 'mermaid-' prefix can't collide with heading ids.
let diagramCounter = 0

// Diagrams always render light, so paper prints them as they are; the dark theme
// inverts them on screen with CSS, so a theme switch never re-renders.
export function initMermaid(): void {
  mermaid.initialize({
    // We render after the HTML is in the DOM, not on DOMContentLoaded.
    startOnLoad: false,
    theme: 'default',
    // Keeps HTML labels; the SVG is sanitized before insertion. Not the iframe 'sandbox' mode.
    securityLevel: 'loose',
  })
}

// Uses sanitizeSvgFragment, not DOMPurify, whose namespace checks strip the HTML labels
// inside <foreignObject>. Returns null if nothing survives; throws on Mermaid errors.
async function renderToFragment(source: string): Promise<DocumentFragment | null> {
  const id = `mermaid-${diagramCounter++}`
  const { svg } = await mermaid.render(id, source)
  const fragment = sanitizeSvgFragment(svg)
  return fragment.firstChild ? fragment : null
}

export async function renderMermaidBlocks(container: HTMLElement): Promise<void> {
  const blocks = Array.from(
    container.querySelectorAll<HTMLElement>('pre.mermaid-source'),
  )

  if (blocks.length === 0) return

  for (const pre of blocks) {
    const source = pre.querySelector('code')?.textContent ?? ''

    if (!source.trim()) {
      const empty = document.createElement('figure')
      empty.className = 'mermaid-empty'
      pre.replaceWith(empty)
      continue
    }

    try {
      const cleanFragment = await renderToFragment(source)

      if (!cleanFragment) {
        throw new Error('SVG was empty after sanitization — diagram may use unsupported elements')
      }

      const figure = document.createElement('figure')
      figure.className = 'mermaid-diagram'
      figure.setAttribute('role', 'img')
      figure.setAttribute('aria-label', 'Mermaid diagram')
      figure.appendChild(cleanFragment)

      pre.replaceWith(figure)
    } catch (err: unknown) {
      const message =
        err instanceof Error
          ? err.message
          : typeof err === 'object' && err !== null && 'str' in err
            ? String((err as { str: unknown }).str)
            : String(err)

      console.error('[mermaid] render failed:', message, '\nsource:', source)

      const broken = document.createElement('figure')
      broken.className = 'mermaid-broken'

      const icon = document.createElement('span')
      icon.className = 'mermaid-broken-icon'

      const msg = document.createElement('p')
      msg.className = 'mermaid-broken-message'
      msg.textContent = message

      const sourceBlock = document.createElement('pre')
      sourceBlock.className = 'mermaid-broken-source'
      const code = document.createElement('code')
      code.textContent = source
      sourceBlock.appendChild(code)

      broken.appendChild(icon)
      broken.appendChild(msg)
      broken.appendChild(sourceBlock)
      pre.replaceWith(broken)
    }
  }
}
