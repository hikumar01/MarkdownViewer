import { describe, it, expect } from 'vitest'
import { isAccessDeclined, isChangedOnDisk, isFileNotFound, showPlainText } from '../document'
import accessRs from '../../app/src/access.rs?raw'
import documentRs from '../../app/src/commands/document.rs?raw'

function rustConst(source: string, name: string): string {
  const value = new RegExp(`const ${name}: &str = "([^"]+)";`).exec(source)?.[1]
  if (!value) throw new Error(`${name} not found in Rust source`)
  return value
}

describe('Rust error texts the UI acts on', () => {
  it('match the Rust constants', () => {
    expect(isChangedOnDisk(rustConst(documentRs, 'CHANGED_ON_DISK'))).toBe(true)
    expect(isFileNotFound(rustConst(documentRs, 'FILE_NOT_FOUND'))).toBe(true)
    expect(isAccessDeclined(rustConst(accessRs, 'NOT_GRANTED'))).toBe(true)
  })

  it('do not match unrelated errors', () => {
    const other = 'Not a regular file'
    expect(isChangedOnDisk(other) || isFileNotFound(other) || isAccessDeclined(other)).toBe(false)
  })
})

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
