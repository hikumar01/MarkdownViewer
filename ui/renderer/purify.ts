import DOMPurify from 'dompurify'

// Defense-in-depth pass after rehype-sanitize, before the HTML reaches innerHTML.
// DOMPurify's default URI regexp plus `markdownviewer`; otherwise it strips every local
// image src. Other unknown schemes (incl. javascript:) stay blocked. Safe because the
// Rust handler serves only canonicalized, in-bounds image files (protocol.rs).
const ALLOWED_URI_REGEXP =
  /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|markdownviewer):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i

export function sanitizeHtml(html: string): string {
  return DOMPurify.sanitize(html, { ALLOWED_URI_REGEXP })
}
