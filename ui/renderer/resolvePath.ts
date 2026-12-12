// Shared by image src rewriting and link navigation. Security invariants callers rely on:
//   1. Empty basePath is rejected; paths would otherwise resolve from the FS root.
//   2. Percent-encoding is decoded first so %2e%2e is caught.
//   3. Absolute paths, URI schemes and embedded NUL are rejected.
//   4. After dot-segment resolution, the result must stay within basePath.
export function resolveWithinBase(basePath: string, input: string): string | null {
  if (!basePath || !input) return null
  let decoded: string
  try { decoded = decodeURIComponent(input) }
  catch { return null }
  if (decoded.startsWith('/') || decoded.includes('\0') || /^[a-z][a-z0-9+.-]*:/i.test(decoded)) {
    return null
  }

  const base = basePath.endsWith('/') ? basePath : basePath + '/'
  const parts = (base + decoded).split('/')
  const stack: string[] = []
  for (const part of parts) {
    if (part === '..') stack.pop()
    else if (part !== '.') stack.push(part)
  }
  const result = stack.join('/')
  if (!result.startsWith(base)) return null
  return result || null
}

// '' on rejection so the caller can drop the src with one falsy check.
export function resolveImageSrc(basePath: string, src: string): string {
  return resolveWithinBase(basePath, src) ?? ''
}

// WebKit loads custom schemes as markdownviewer://localhost/…, WebView2 as
// http://markdownviewer.localhost/… (convertFileSrc's mapping; unavailable in the worker).
// The host is required: wry rejects the empty authority of markdownviewer:///path (404).
export function localImageUrl(
  path: string,
  userAgent: string = globalThis.navigator?.userAgent ?? '',
): string {
  const origin = /\bWindows\b/.test(userAgent)
    ? 'http://markdownviewer.localhost'
    : 'markdownviewer://localhost'
  const encoded = path.split('/').map(encodeURIComponent).join('/')
  return origin + (encoded.startsWith('/') ? encoded : `/${encoded}`)
}

export function resolveMdHref(basePath: string, href: string): string | null {
  const path = (href.split('?')[0] ?? '').split('#')[0] ?? ''
  return resolveWithinBase(basePath, path)
}
