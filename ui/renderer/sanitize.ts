import { defaultSchema } from 'rehype-sanitize'
import type { Options } from 'rehype-sanitize'

const existingAll = (defaultSchema.attributes?.['*'] ?? []) as string[]

// Extends each tag's default allow-list rather than replacing it.
const elem = (tag: string) =>
  [...((defaultSchema.attributes?.[tag] ?? []) as string[])]

export const sanitizeOptions: Options = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,

    '*': [
      ...existingAll,
      // GFM task lists and heading anchors need classes. HAST name, not 'class'.
      'className',
      // Not 'style' or 'id': those are allowed only on the tags below.
    ],

    // Authored `style` survives only on <span>/<pre>. Shiki runs after this pass,
    // so this allowance is not what keeps its colors.
    span: [...elem('span'), 'style'],
    pre:  [...elem('pre'),  'style', 'className'],

    // In-page anchor targets.
    h1: [...elem('h1'), 'id'],
    h2: [...elem('h2'), 'id'],
    h3: [...elem('h3'), 'id'],
    h4: [...elem('h4'), 'id'],
    h5: [...elem('h5'), 'id'],
    h6: [...elem('h6'), 'id'],
  },

  protocols: {
    ...defaultSchema.protocols,
    // Local images use markdownviewer://; without it every local img src is stripped.
    src: [...(defaultSchema.protocols?.src ?? []), 'markdownviewer'],
  },
}
