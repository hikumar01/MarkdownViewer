// Sanitizer for Mermaid SVG. securityLevel:'loose' makes that output untrusted, and
// this is the only sanitizer it passes through. Dependency-free for isolated tests.

// Browsers ignore C0 controls, tabs and newlines anywhere in a scheme
// ("java\tscript:", "\x01javascript:"), so strip them all, not just leading whitespace.
export function isDangerousUrl(value: string): boolean {
  const normalized = value.replace(/[\u0000-\u0020\u007f]+/g, '').toLowerCase()
  return /^(?:javascript:|vbscript:|data:(?!image\/))/.test(normalized)
}

// Diagram links may only target "#id"; any other href (even markdownviewer://)
// could navigate the app window. Control chars stripped as above.
function isFragmentUrl(value: string): boolean {
  return value.replace(/[\u0000-\u0020\u007f]+/g, '').startsWith('#')
}

export function sanitizeSvgFragment(svgString: string): DocumentFragment {
  // DOMParser, not innerHTML: the document is inert (no scripts run; resource loads
  // still depend on CSP), and 'text/html' parses foreignObject labels as HTML.
  const parsed = new DOMParser().parseFromString(svgString, 'text/html')
  const source = parsed.body

  // Script, navigation and document-level capabilities. CSP blocks some of these
  // too, but the sanitizer must not rely on it.
  const unsafeElements = 'script, iframe, frame, object, embed, form, meta, base, link'
  for (const el of Array.from(source.querySelectorAll(unsafeElements))) el.remove()

  // SMIL can rewrite a vetted href after sanitizing (values="#a;javascript:…").
  // Mermaid emits no <animate> or <set>, so drop any that target href.
  for (const el of Array.from(source.querySelectorAll('animate, set'))) {
    const target = el.getAttribute('attributeName')?.trim().toLowerCase()
    if (target === 'href' || target === 'xlink:href') el.remove()
  }

  // Strip on* handlers, dangerous URLs and non-fragment <a> hrefs: loose mode emits
  // `click … href` as an unchecked <a xlink:href>. localName matches href and xlink:href.
  for (const el of Array.from(source.querySelectorAll('*'))) {
    for (const attr of Array.from(el.attributes)) {
      const unsafeLink = el.localName === 'a' && attr.localName === 'href' && !isFragmentUrl(attr.value)
      if (/^on\w/i.test(attr.name) || isDangerousUrl(attr.value) || unsafeLink) {
        el.removeAttributeNode(attr)
      }
    }
  }

  // parseFromString nodes belong to the inert document; import them into the live one.
  const frag = document.createDocumentFragment()
  for (const node of Array.from(source.childNodes)) {
    frag.appendChild(document.importNode(node, true))
  }
  return frag
}
