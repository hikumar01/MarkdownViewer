import { describe, it, expect, beforeEach } from 'vitest'
import { MarkdownEditor } from '../editor/editor'

let host: HTMLElement

beforeEach(() => {
  document.body.innerHTML = ''
  host = document.createElement('div')
  document.body.appendChild(host)
})

describe('MarkdownEditor', () => {
  it('is unmounted before mount()', () => {
    const ed = new MarkdownEditor()
    expect(ed.isMounted()).toBe(false)
    expect(ed.getText()).toBe('')
  })

  it('mounts with initial content and reports it', () => {
    const ed = new MarkdownEditor()
    ed.mount(host, '# Hello', 'default', () => {})
    expect(ed.isMounted()).toBe(true)
    expect(ed.getText()).toBe('# Hello')
    ed.destroy()
  })

  it('setText replaces the document and fires onChange', () => {
    const ed = new MarkdownEditor()
    const seen: string[] = []
    ed.mount(host, 'a', 'default', (t) => seen.push(t))
    ed.setText('b')
    expect(ed.getText()).toBe('b')
    expect(seen).toContain('b')
    ed.destroy()
  })

  it('setText with identical content is a no-op (no change event)', () => {
    const ed = new MarkdownEditor()
    const seen: string[] = []
    ed.mount(host, 'same', 'default', (t) => seen.push(t))
    ed.setText('same')
    expect(seen).toEqual([])
    ed.destroy()
  })

  it('destroy tears down the view', () => {
    const ed = new MarkdownEditor()
    ed.mount(host, 'x', 'default', () => {})
    ed.destroy()
    expect(ed.isMounted()).toBe(false)
  })

  it('edits literal text and can switch between text and Markdown', () => {
    const ed = new MarkdownEditor()
    const seen: string[] = []
    ed.mount(host, '<b>literal</b>', 'default', text => seen.push(text), 'text')
    ed.setText('# Still plain text')
    expect(seen).toContain('# Still plain text')
    ed.setKind('markdown')
    ed.setText('# Markdown')
    expect(ed.getText()).toBe('# Markdown')
    ed.setKind('text')
    ed.search()
    expect(host.querySelector('.cm-search')).not.toBeNull()
    ed.destroy()
  })

  it('restores a clamped cursor and reports it back', () => {
    const ed = new MarkdownEditor()
    ed.mount(host, 'one\ntwo\nthree', 'default', () => {})
    ed.setPosition({ top: 4, cursor: 6 })
    expect(ed.getPosition()?.cursor).toBe(6)
    // Text may have shrunk since the position was saved.
    ed.setPosition({ top: 500, cursor: 500 })
    expect(ed.getPosition()?.cursor).toBe('one\ntwo\nthree'.length)
    ed.setPosition(null)
    expect(ed.getPosition()).toEqual({ top: 0, cursor: 0 })
    expect(ed.getScroller()!.scrollTop).toBe(0)
    ed.destroy()
    expect(ed.getPosition()).toBeNull()
  })
})
