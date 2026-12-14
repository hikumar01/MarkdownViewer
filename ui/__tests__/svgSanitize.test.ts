// @vitest-environment jsdom

import { describe, it, expect } from 'vitest'
import { isDangerousUrl, sanitizeSvgFragment } from '../renderer/svgSanitize'

describe('isDangerousUrl', () => {
  it('flags plain javascript:/vbscript: and non-image data:', () => {
    expect(isDangerousUrl('javascript:alert(1)')).toBe(true)
    expect(isDangerousUrl('vbscript:msgbox(1)')).toBe(true)
    expect(isDangerousUrl('data:text/html,<script>1</script>')).toBe(true)
  })

  it('flags schemes obfuscated with leading control chars, tabs, and newlines', () => {
    // Browsers ignore these when resolving the scheme, so the sanitizer must too.
    expect(isDangerousUrl('\u0001javascript:alert(1)')).toBe(true)
    expect(isDangerousUrl('  \t javascript:alert(1)')).toBe(true)
    expect(isDangerousUrl('java\tscript:alert(1)')).toBe(true)
    expect(isDangerousUrl('java\nscript:alert(1)')).toBe(true)
    expect(isDangerousUrl('JaVaScRiPt:alert(1)')).toBe(true)
  })

  it('allows image data URIs and ordinary links', () => {
    expect(isDangerousUrl('data:image/png;base64,AAAA')).toBe(false)
    expect(isDangerousUrl('https://example.com')).toBe(false)
    expect(isDangerousUrl('#anchor')).toBe(false)
    expect(isDangerousUrl('markdownviewer:///a.png')).toBe(false)
  })
})

describe('sanitizeSvgFragment', () => {
  const html = (frag: DocumentFragment): string => {
    const div = document.createElement('div')
    div.appendChild(frag.cloneNode(true))
    return div.innerHTML
  }

  it('removes <script>, <iframe>, <object>, <embed> while keeping benign content', () => {
    // Relies on DOMParser's inert document, which jsdom models without iframe navigation.
    const frag = sanitizeSvgFragment(
      '<div><p>keep</p><script>alert(1)</script><iframe src="x"></iframe><object></object><embed></embed></div>',
    )
    const out = html(frag).toLowerCase()
    expect(out).not.toContain('<script')
    expect(out).not.toContain('<iframe')
    expect(out).not.toContain('<object')
    expect(out).not.toContain('<embed')
    expect(out).toContain('keep')
  })

  it('strips on* handlers and javascript: hrefs, keeping benign content', () => {
    const frag = sanitizeSvgFragment(
      '<svg><a href="javascript:alert(1)" onclick="alert(2)"><text>hi</text></a></svg>',
    )
    const out = html(frag)
    expect(out.toLowerCase()).not.toContain('onclick')
    expect(out.toLowerCase()).not.toContain('javascript:')
    expect(out).toContain('hi')
  })

  it('strips a control-char-obfuscated javascript: href', () => {
    const frag = sanitizeSvgFragment('<svg><a href="\u0001javascript:alert(1)"><text>x</text></a></svg>')
    expect(html(frag).toLowerCase()).not.toContain('javascript:')
  })

  it('preserves foreignObject label markup (Mermaid node boxes)', () => {
    const frag = sanitizeSvgFragment(
      '<svg><foreignObject><div><span><p>Label</p></span></div></foreignObject></svg>',
    )
    const out = html(frag)
    expect(out).toContain('Label')
    expect(out.toLowerCase()).toContain('<p>')
  })

  it('drops non-fragment diagram link targets, including xlink:href, but keeps #fragments', () => {
    // Mermaid emits `click A href "…"` as <a xlink:href>; loose mode skips its URL checks.
    for (const target of ['markdownviewer:///Volumes/x/evil.svg', 'https://example.com', 'file:///etc/passwd', 'other.md']) {
      const frag = sanitizeSvgFragment(
        `<svg xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="${target}"><text>n</text></a><a href="${target}"><text>m</text></a></svg>`,
      )
      for (const a of Array.from(frag.querySelectorAll('a'))) {
        expect(a.attributes.length, target).toBe(0)
      }
    }
    const kept = sanitizeSvgFragment('<svg><a href="#node"><text>k</text></a></svg>')
    expect(kept.querySelector('a')?.getAttribute('href')).toBe('#node')
  })

  it('keeps image data URIs on non-anchor elements', () => {
    const frag = sanitizeSvgFragment('<svg><image href="data:image/png;base64,AAAA"></image></svg>')
    expect(frag.querySelector('image')?.getAttribute('href')).toBe('data:image/png;base64,AAAA')
  })

  it('drops <animate>/<set> that could rewrite a vetted href', () => {
    // values starts with "#", so a per-attribute URL check alone keeps it.
    const frag = sanitizeSvgFragment(
      '<svg xmlns:xlink="http://www.w3.org/1999/xlink"><a href="#a">' +
        '<animate attributeName="href" values="#a;javascript:alert(1)"/>' +
        '<set attributeName="xlink:href" to="#b"/>' +
        '<animate attributeName="opacity" values="0;1"/><text>x</text></a></svg>',
    )
    expect(html(frag).toLowerCase()).not.toContain('javascript:')
    expect(frag.querySelector('set')).toBeNull()
    expect(frag.querySelectorAll('animate')).toHaveLength(1)
  })

  it('removes navigation-capable meta, base, link, and form elements', () => {
    const frag = sanitizeSvgFragment(
      '<svg><foreignObject><div><meta http-equiv="refresh" content="0;url=https://x"><base href="https://x/"><link rel="stylesheet" href="x.css"><form action="https://x"><button>go</button></form><p>ok</p></div></foreignObject></svg>',
    )
    const out = html(frag).toLowerCase()
    for (const tag of ['<meta', '<base', '<link', '<form']) expect(out).not.toContain(tag)
    expect(out).toContain('ok')
  })
})
