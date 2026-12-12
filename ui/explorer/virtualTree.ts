export const TREE_ROW_HEIGHT = 32

export class VirtualTree<T> {
  private rows: readonly T[] = []
  private start = -1
  private end = -1
  private preferredKey: string | undefined
  private readonly rowIndices = new Map<string, number>()
  private readonly container: HTMLElement
  private readonly createRow: (item: T, index: number) => HTMLButtonElement
  private readonly key: (item: T) => string

  constructor(
    container: HTMLElement,
    createRow: (item: T, index: number) => HTMLButtonElement,
    key: (item: T) => string,
  ) {
    this.container = container
    this.createRow = createRow
    this.key = key
    container.addEventListener('scroll', () => this.render())
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => { this.start = -1; this.render() }).observe(container)
    }
  }

  setRows(rows: readonly T[], preferredKey?: string): void {
    this.rows = rows
    this.rowIndices.clear()
    rows.forEach((row, index) => this.rowIndices.set(this.key(row), index))
    this.preferredKey = preferredKey
    this.start = -1
    const height = this.container.clientHeight || 600
    this.container.scrollTop = Math.min(this.container.scrollTop, Math.max(0, rows.length * TREE_ROW_HEIGHT - height))
    this.render()
  }

  focus(index: number): void {
    if (index < 0 || index >= this.rows.length) return
    const top = index * TREE_ROW_HEIGHT
    const height = this.container.clientHeight || 600
    if (top < this.container.scrollTop) this.container.scrollTop = top
    else if (top + TREE_ROW_HEIGHT > this.container.scrollTop + height) {
      this.container.scrollTop = top + TREE_ROW_HEIGHT - height
    }
    this.render()
    const row = this.container.querySelector<HTMLButtonElement>(`[data-index="${index}"]`)
    this.container.querySelectorAll<HTMLElement>('[role="treeitem"]').forEach(r => { r.tabIndex = r === row ? 0 : -1 })
    row?.focus({ preventScroll: true })
  }

  private render(): void {
    const height = this.container.clientHeight || 600
    const start = Math.max(0, Math.floor(this.container.scrollTop / TREE_ROW_HEIGHT) - 6)
    const end = Math.min(this.rows.length, Math.ceil((this.container.scrollTop + height) / TREE_ROW_HEIGHT) + 6)
    if (this.start === start && this.end === end) return
    this.start = start
    this.end = end
    const active = document.activeElement instanceof HTMLElement && this.container.contains(document.activeElement)
      ? document.activeElement.dataset.key : undefined
    const fragment = document.createDocumentFragment()
    const spacer = (count: number): void => {
      const element = document.createElement('div')
      element.style.height = `${count * TREE_ROW_HEIGHT}px`
      element.setAttribute('aria-hidden', 'true')
      fragment.appendChild(element)
    }
    if (this.rows.length) {
      const indices = Array.from({ length: end - start }, (_, index) => start + index)
      const activeIndex = active === undefined ? -1 : this.rowIndices.get(active) ?? -1
      // Keep the focused row mounted when mouse scrolling moves it offscreen.
      if (activeIndex >= 0 && (activeIndex < start || activeIndex >= end)) indices.push(activeIndex)
      indices.sort((a, b) => a - b)
      let previous = 0
      for (const index of indices) {
        if (index > previous) spacer(index - previous)
        const item = this.rows[index]!
        const row = this.createRow(item, index)
        row.dataset.index = String(index)
        row.dataset.key = this.key(item)
        fragment.appendChild(row)
        previous = index + 1
      }
      spacer(this.rows.length - previous)
    }
    this.container.replaceChildren(fragment)
    const buttons = Array.from(this.container.querySelectorAll<HTMLButtonElement>('button'))
    const focused = buttons.find(row => row.dataset.key === active)
    const preferred = buttons.find(row => row.dataset.key === this.preferredKey && row.getAttribute('role') === 'treeitem')
    const items = buttons.filter(row => row.getAttribute('role') === 'treeitem')
    const tabStop = focused?.getAttribute('role') === 'treeitem' ? focused
      : preferred ?? items.find(row => row.getAttribute('aria-selected') === 'true') ?? items[0]
    for (const item of items) item.tabIndex = item === tabStop ? 0 : -1
    focused?.focus({ preventScroll: true })
  }
}
