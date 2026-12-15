import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { printPreview } from '../features/print'

let container: HTMLElement
let loading: HTMLImageElement
const print = vi.fn()

beforeEach(() => {
  vi.useFakeTimers()
  print.mockReset()
  window.print = print
  container = document.createElement('main')
  loading = document.createElement('img')
  Object.defineProperty(loading, 'complete', { configurable: true, value: false })
  container.append(document.createElement('img'), loading)
})

afterEach(() => { vi.useRealTimers() })

describe('printPreview', () => {
  it('waits for images still loading, then prints', async () => {
    const done = printPreview(container)
    await vi.advanceTimersByTimeAsync(1000)
    expect(print).not.toHaveBeenCalled()

    loading.dispatchEvent(new Event('error'))
    await done
    expect(print).toHaveBeenCalledTimes(1)
  })

  it('prints anyway once an image has been loading for 10 seconds', async () => {
    const done = printPreview(container)
    await vi.advanceTimersByTimeAsync(9_999)
    expect(print).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    await done
    expect(print).toHaveBeenCalledTimes(1)
  })
})
