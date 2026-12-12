import { beforeEach, describe, expect, it } from 'vitest'
import { VirtualTree, TREE_ROW_HEIGHT } from '../explorer/virtualTree'

let container: HTMLDivElement
let tree: VirtualTree<string>

beforeEach(() => {
  container = document.createElement('div')
  document.body.replaceChildren(container)
  Object.defineProperty(container, 'clientHeight', { configurable: true, value: 320 })
  tree = new VirtualTree(container, name => {
    const row = document.createElement('button')
    row.setAttribute('role', 'treeitem')
    row.textContent = name
    return row
  }, name => name)
})

describe('virtualized row lifecycle', () => {
  it('keeps focus while scrolling and after refreshing the row model', () => {
    const rows = Array.from({ length: 10_000 }, (_, i) => `row-${i}`)
    tree.setRows(rows)
    tree.focus(2)
    container.scrollTop = 5000 * TREE_ROW_HEIGHT
    container.dispatchEvent(new Event('scroll'))
    expect(document.activeElement?.textContent).toBe('row-2')
    expect(container.querySelectorAll('button').length).toBeLessThan(30)
    tree.setRows(rows)
    expect(document.activeElement?.textContent).toBe('row-2')
  })

  it('clamps scroll after rows disappear and permits focus beyond the viewport', () => {
    tree.setRows(Array.from({ length: 1000 }, (_, i) => `row-${i}`))
    tree.focus(999)
    expect(document.activeElement?.textContent).toBe('row-999')
    tree.setRows(['remaining'])
    expect(container.scrollTop).toBe(0)
    expect(container.querySelectorAll('button')).toHaveLength(1)
    tree.focus(0)
    expect(document.activeElement?.textContent).toBe('remaining')
  })

  it('restores a preferred tab stop without stealing focus from another control', () => {
    const search = document.createElement('input')
    document.body.prepend(search)
    search.focus()
    tree.setRows(['first', 'second'], 'second')
    expect(document.activeElement).toBe(search)
    expect(container.querySelector<HTMLElement>('[tabindex="0"]')?.textContent).toBe('second')
  })

  it('clears mounted rows when a folder closes', () => {
    tree.setRows(['a', 'b'])
    tree.setRows([])
    expect(container.childElementCount).toBe(0)
  })
})
