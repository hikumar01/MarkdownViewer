import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkRehype from 'remark-rehype'
import rehypeRaw from 'rehype-raw'
import rehypeSlug from 'rehype-slug'
import rehypeSanitize from 'rehype-sanitize'
import rehypeShikiFromHighlighter from '@shikijs/rehype/core'
import rehypeStringify from 'rehype-stringify'
import { createBundledHighlighter } from 'shiki/core'
import { createOnigurumaEngine } from 'shiki/engine/oniguruma'
import { bundledLanguages } from 'shiki/langs'
import { visit } from 'unist-util-visit'
import type { Plugin, Processor } from 'unified'
import type { Root as HastRoot, Element } from 'hast'
import { sanitizeOptions } from './sanitize'
import { localImageUrl, resolveImageSrc } from './resolvePath'
import { collectBundlePlugins, defaultEnabledBundles } from './bundles'
import type { BundleId } from './bundles'

const PASSTHROUGH_PREFIXES = ['data:', 'blob:'] as const
const SHIKI_THEMES = { light: 'github-light', dark: 'github-dark' } as const

// Only the themes in use: the full shiki bundle ships every theme.
const createHighlighter = createBundledHighlighter({
  langs: bundledLanguages,
  themes: {
    'github-light': () => import('shiki/themes/github-light.mjs'),
    'github-dark': () => import('shiki/themes/github-dark.mjs'),
  },
  engine: () => createOnigurumaEngine(import('shiki/wasm')),
})

let highlighter: ReturnType<typeof createHighlighter> | undefined

function getHighlighter(): ReturnType<typeof createHighlighter> {
  highlighter ??= createHighlighter({
    themes: Object.values(SHIKI_THEMES),
    langs: Object.keys(bundledLanguages),
  })
  return highlighter
}

// Rehype, not remark: hName/hProperties on mdast wrap the default <pre> instead
// of replacing it, yielding <pre><pre><code>.
const rehypeExtractMermaid: Plugin<[], HastRoot> = () => {
  return (tree: HastRoot): void => {
    visit(tree, 'element', (node: Element) => {
      if (node.tagName !== 'pre') return
      const code = node.children.find(
        (child): child is Element =>
          child.type === 'element' && child.tagName === 'code',
      )
      if (!code) return
      const classes = (code.properties?.className as string[] | undefined) ?? []
      if (!classes.includes('language-mermaid')) return

      code.properties = {
        ...code.properties,
        className: classes.filter((c) => c !== 'language-mermaid'),
      }
      node.properties = { ...node.properties, className: ['mermaid-source'] }
    })
  }
}

function isInlineImageSource(src: string): boolean {
  return PASSTHROUGH_PREFIXES.some((prefix) => src.startsWith(prefix))
}

// basePath comes via file.data, not a plugin option, so one frozen processor
// serves every document. Rewrites to markdownviewer://, which serves only
// canonicalized image files under the document's directory (protocol.rs);
// file:// would expose any local path to untrusted markdown.
const rehypeResolveImages: Plugin<[], HastRoot> = () => {
  return (tree: HastRoot, file): void => {
    const basePath = (file.data['basePath'] as string | undefined) ?? ''
    visit(tree, 'element', (node: Element) => {
      if (node.tagName !== 'img') return
      const src = node.properties?.src
      if (typeof src !== 'string' || src === '') return
      if (isInlineImageSource(src)) return
      const resolved = resolveImageSrc(basePath, src)
      if (!resolved) {
        delete node.properties.src
        return
      }
      node.properties.src = localImageUrl(resolved)
    })
  }
}

function buildProcessor(
  enabled: readonly BundleId[],
  shiki: Awaited<ReturnType<typeof createHighlighter>>,
): Processor {
  const { remark: bundleRemark, rehype: bundleRehype } = collectBundlePlugins(enabled)
  return unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(bundleRemark)
    // Keep author HTML as raw nodes; rehypeRaw parses them so rehypeSanitize can vet them.
    .use(remarkRehype, { allowDangerousHtml: true })
    // Before the mermaid/image passes so raw-HTML code blocks and <img> are handled too.
    .use(rehypeRaw)
    // The mermaid-source class makes Shiki skip the block and lets renderMermaidBlocks find it.
    .use(rehypeExtractMermaid)
    .use(rehypeResolveImages)
    // Before rehypeSanitize, which allows id only on headings.
    .use(rehypeSlug)
    // Before rehypeSanitize so any HTML a bundle emits is sanitized.
    .use(bundleRehype)
    // Before Shiki, so Shiki only highlights vetted code and its inline styles survive.
    .use(rehypeSanitize, sanitizeOptions)
    // Dual theme via CSS variables, so a theme switch needs no re-render.
    .use(rehypeShikiFromHighlighter, shiki, { themes: SHIKI_THEMES })
    // No allowDangerousHtml: rehypeRaw left no raw nodes.
    .use(rehypeStringify)
    .freeze() as unknown as Processor
}

// Frozen chains are immutable, so each enabled-bundle set gets its own processor.
const processorCache = new Map<string, Processor>()

async function getProcessor(enabled: readonly BundleId[]): Promise<Processor> {
  const key = [...enabled].sort().join(',')
  let processor = processorCache.get(key)
  if (!processor) {
    processor = buildProcessor(enabled, await getHighlighter())
    processorCache.set(key, processor)
  }
  return processor
}

export async function renderMarkdown(
  content: string,
  basePath: string,
  enabledBundles: readonly BundleId[] = defaultEnabledBundles(),
): Promise<string> {
  // Shiki's WASM loader calls Response.bytes(), which older WebViews lack.
  if (typeof Response.prototype.bytes !== 'function') {
    Object.defineProperty(Response.prototype, 'bytes', {
      configurable: true,
      writable: true,
      value: async function (this: Response): Promise<Uint8Array> {
        return new Uint8Array(await this.arrayBuffer())
      },
    })
  }
  const processor = await getProcessor(enabledBundles)
  const file = await processor.process({ value: content, data: { basePath } })
  return String(file)
}
