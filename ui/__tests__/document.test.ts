import { describe, it, expect } from 'vitest'
import { showPlainText } from '../document'

describe('plain-text view', () => {
  it('displays HTML and Markdown literally without generating executable elements', () => {
    const container = document.createElement('main')
    const text = '<script>alert(1)</script>\n# Not a heading\n<a href="https://example.com">literal</a>'
    showPlainText(container, text)
    expect(container.textContent).toBe(text)
    expect(container.querySelector('script, h1, a')).toBeNull()
    expect(container.querySelector('pre')?.className).toBe('plain-text')
  })

  it('replaces previous document content including for an empty file', () => {
    const container = document.createElement('main')
    container.innerHTML = '<h1>Old Markdown</h1>'
    showPlainText(container, '')
    expect(container.children.length).toBe(1)
    expect(container.textContent).toBe('')
  })
})
