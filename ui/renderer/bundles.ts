// Registry of optional markdown-extension bundles, toggled as a unit. The slots are
// wired but empty, so adding a plugin later needs no plumbing changes.

import type { PluggableList } from 'unified'

export type BundleId =
  | 'r1-extended-inline'
  | 'r2-block-extensions'
  | 'r3-callouts'
  | 'r4-image-enhancements'

export interface Bundle {
  id: BundleId
  label: string
  features: string[]
  enabledByDefault: boolean
  // Factories give each processor fresh plugins; unified attaches per-processor state on `use`.
  remarkPlugins: () => PluggableList
  rehypePlugins: () => PluggableList
}

export const BUNDLES: readonly Bundle[] = [
  {
    id: 'r1-extended-inline',
    label: 'Extended Inline',
    features: ['Superscript (^)', 'Subscript (~)', 'Highlight (==)'],
    enabledByDefault: true,
    remarkPlugins: () => [],
    rehypePlugins: () => [],
  },
  {
    id: 'r2-block-extensions',
    label: 'Block Extensions',
    features: ['Footnotes', 'Definition Lists', 'Abbreviations'],
    enabledByDefault: true,
    remarkPlugins: () => [],
    rehypePlugins: () => [],
  },
  {
    id: 'r3-callouts',
    label: 'Callouts',
    features: ['GitHub-style alert blockquotes (> [!NOTE])'],
    enabledByDefault: true,
    remarkPlugins: () => [],
    rehypePlugins: () => [],
  },
  {
    id: 'r4-image-enhancements',
    label: 'Image Enhancements',
    features: ['Image captions', 'Pandoc-style sizing ({width=N})'],
    enabledByDefault: true,
    remarkPlugins: () => [],
    rehypePlugins: () => [],
  },
] as const

export const BUNDLE_IDS: readonly BundleId[] = BUNDLES.map((b) => b.id)

export function isBundleId(value: string): value is BundleId {
  return (BUNDLE_IDS as readonly string[]).includes(value)
}

export function defaultEnabledBundles(): BundleId[] {
  return BUNDLES.filter((b) => b.enabledByDefault).map((b) => b.id)
}

// BUNDLES order, not `enabled` order, keeps processor construction deterministic.
export function collectBundlePlugins(enabled: readonly BundleId[]): {
  remark: PluggableList
  rehype: PluggableList
} {
  const active = BUNDLES.filter((b) => enabled.includes(b.id))
  return {
    remark: active.flatMap((b) => b.remarkPlugins()),
    rehype: active.flatMap((b) => b.rehypePlugins()),
  }
}
