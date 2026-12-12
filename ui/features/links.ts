import { invoke } from '@tauri-apps/api/core'
import { resolveMdHref } from '../renderer/resolvePath'

const XLINK_NS = 'http://www.w3.org/1999/xlink'

let tooltip: HTMLDivElement | null = null
let hoverTimer: number | null = null
let activeAnchor: HTMLAnchorElement | null = null
let basePath = ''

export function setBasePath(path: string): void {
  basePath = path
}

function getTooltip(): HTMLDivElement {
  if (!tooltip) {
    tooltip = document.createElement('div')
    tooltip.className = 'link-preview-tooltip'
    document.body.appendChild(tooltip)
  }
  return tooltip
}

function positionTooltip(tip: HTMLDivElement, anchor: HTMLAnchorElement): void {
  const rect = anchor.getBoundingClientRect()
  tip.style.top = `${rect.bottom + 6}px`
  tip.style.left = `${rect.left}px`
  requestAnimationFrame(() => {
    const tipRect = tip.getBoundingClientRect()
    if (tipRect.right > window.innerWidth - 8) {
      tip.style.left = `${window.innerWidth - 8 - tipRect.width}px`
    }
  })
}

function isExternal(href: string): boolean {
  return href.startsWith('http://') || href.startsWith('https://')
}

// Relative link to a Markdown file.
function isMdLink(href: string): boolean {
  if (!href || href.includes('://') || href.startsWith('#') || href.startsWith('/')) return false
  return /\.(md|markdown)(\?[^#]*)?(#.*)?$/i.test(href)
}

// Mermaid's SVG links carry their target in namespaced `xlink:href`.
function anchorHref(anchor: Element): string {
  return anchor.getAttribute('href') ?? anchor.getAttributeNS(XLINK_NS, 'href') ?? ''
}

// rehype-sanitize prefixes heading ids with `user-content-`, but authored links
// keep the bare `#foo`. Try the literal id (raw HTML) first, then the prefixed one.
function findAnchorTarget(container: HTMLElement, id: string): Element | null {
  if (!id) return null
  const escaped = CSS.escape(id)
  return (
    container.querySelector(`#${escaped}`) ??
    container.querySelector(`#${CSS.escape(`user-content-${id}`)}`) ??
    container.querySelector(`[name="${escaped}"]`)
  )
}

export function attachLinkHandlers(
  container: HTMLElement,
  onMdNavigate: (resolvedPath: string) => void,
): void {
  container.addEventListener('click', (e) => {
    // `a`, not `a[href]`, so SVG anchors using `xlink:href` are caught too.
    const anchor = (e.target as Element).closest('a')
    if (!anchor) return

    // Security: always prevent default. Any unrouted link (relative non-md,
    // absolute, mailto:, custom schemes) would otherwise navigate the WebView
    // away from index.html and tear down the app.
    e.preventDefault()
    const href = anchorHref(anchor)

    if (href.startsWith('#')) {
      findAnchorTarget(container, href.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      return
    }

    if (isMdLink(href)) {
      const resolved = resolveMdHref(basePath, href)
      if (resolved) onMdNavigate(resolved)
      return
    }

    if (isExternal(href)) {
      invoke('open_url', { url: href }).catch(console.error)
      return
    }

    // Other targets are intentionally inert.
  })

  container.addEventListener('mouseover', (e) => {
    const anchor = (e.target as Element).closest<HTMLAnchorElement>('a[href]')
    if (!anchor) return
    const href = anchor.getAttribute('href') ?? ''
    if (!isExternal(href)) return

    if (hoverTimer !== null) clearTimeout(hoverTimer)
    activeAnchor = anchor
    hoverTimer = window.setTimeout(() => {
      if (activeAnchor !== anchor) return
      const tip = getTooltip()
      tip.textContent = anchor.href
      tip.classList.add('visible')
      positionTooltip(tip, anchor)
    }, 450)
  })

  container.addEventListener('mouseout', (e) => {
    const related = e.relatedTarget as Element | null
    const anchor = (e.target as Element).closest<HTMLAnchorElement>('a[href]')
    if (!anchor) return
    if (anchor.contains(related)) return
    if (hoverTimer !== null) {
      clearTimeout(hoverTimer)
      hoverTimer = null
    }
    activeAnchor = null
    tooltip?.classList.remove('visible')
  })
}
