// CodeMirror 6 wrapper. Theme and language swap via Compartments, not a rebuild.

import { EditorView, basicSetup } from 'codemirror'
import { EditorState, Compartment } from '@codemirror/state'
import { markdown } from '@codemirror/lang-markdown'
import { oneDark } from '@codemirror/theme-one-dark'
import { openSearchPanel } from '@codemirror/search'
import type { DocumentKind } from './document'
import type { Theme } from './features/theme'

// Chrome uses the app's CSS variables, so it re-themes when `html.dark` toggles;
// only the syntax theme is swapped per mode.
const appTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: '13px',
    backgroundColor: 'var(--bg)',
    color: 'var(--text)',
  },
  '.cm-scroller': {
    overflow: 'auto',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--bg)',
    color: 'var(--text-muted)',
    borderRight: '1px solid var(--border)',
  },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--text-muted) 10%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'color-mix(in srgb, var(--text-muted) 14%, transparent)' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--text)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'color-mix(in srgb, var(--text-muted) 30%, transparent)',
  },
  '.cm-selectionMatch': { backgroundColor: 'color-mix(in srgb, var(--text-muted) 20%, transparent)' },
})

function themeExtension(theme: Theme) {
  return theme === 'dark' ? oneDark : []
}

export class MarkdownEditor {
  private view: EditorView | null = null
  private readonly themeCompartment = new Compartment()
  private readonly languageCompartment = new Compartment()

  isMounted(): boolean {
    return this.view !== null
  }

  // `onChange` receives the full text after every edit.
  mount(parent: HTMLElement, doc: string, theme: Theme, onChange: (text: string) => void, kind: DocumentKind = 'markdown'): void {
    if (this.view) return
    const listener = EditorView.updateListener.of((u) => {
      if (u.docChanged) onChange(u.state.doc.toString())
    })
    const state = EditorState.create({
      doc,
      extensions: [
        basicSetup,
        this.languageCompartment.of(kind === 'markdown' ? markdown() : []),
        // Markdown is mostly long unbroken paragraphs.
        EditorView.lineWrapping,
        // oneDark before appTheme, so the CSS-variable chrome overrides
        // oneDark's fixed colors while its syntax colors remain.
        this.themeCompartment.of(themeExtension(theme)),
        appTheme,
        listener,
      ],
    })
    this.view = new EditorView({ state, parent })
  }

  getText(): string {
    return this.view?.state.doc.toString() ?? ''
  }

  // Fires `onChange`, so the caller recomputes dirty state (intended for reload/discard).
  setText(text: string): void {
    const view = this.view
    if (!view) return
    if (text === view.state.doc.toString()) return
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } })
  }

  setTheme(theme: Theme): void {
    this.view?.dispatch({
      effects: this.themeCompartment.reconfigure(themeExtension(theme)),
    })
  }

  // Character offsets of the first visible line and the cursor.
  getPosition(): { top: number; cursor: number } | null {
    const view = this.view
    if (!view) return null
    const height = view.scrollDOM.getBoundingClientRect().top - view.documentTop
    return { top: view.lineBlockAtHeight(Math.max(0, height)).from, cursor: view.state.selection.main.head }
  }

  // Offsets are clamped since the text may have changed on disk; null means the top.
  setPosition(position: { top?: number; cursor?: number } | null): void {
    const view = this.view
    if (!view) return
    const clamp = (offset = 0) => Math.min(Math.max(offset, 0), view.state.doc.length)
    const top = clamp(position?.top)
    view.dispatch({
      selection: { anchor: clamp(position?.cursor) },
      effects: EditorView.scrollIntoView(top, { y: 'start' }),
    })
    if (top === 0) view.scrollDOM.scrollTop = 0
    view.scrollDOM.scrollLeft = 0
  }

  setKind(kind: DocumentKind): void {
    this.view?.dispatch({ effects: this.languageCompartment.reconfigure(kind === 'markdown' ? markdown() : []) })
  }

  search(): void {
    if (this.view) openSearchPanel(this.view)
  }

  focus(): void {
    this.view?.focus()
  }

  getScroller(): HTMLElement | null {
    return this.view?.scrollDOM ?? null
  }

  destroy(): void {
    this.view?.destroy()
    this.view = null
  }
}
