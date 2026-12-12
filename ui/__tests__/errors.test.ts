import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installGlobalErrorHandlers } from '../errors'

const rejection = (reason: unknown) => Object.assign(new Event('unhandledrejection'), { reason })

let uninstall = () => {}
beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  uninstall()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('global error handlers', () => {
  it('logs every uncaught failure and tells the user at most once per interval', () => {
    const report = vi.fn(async () => {})
    uninstall = installGlobalErrorHandlers(report)
    window.dispatchEvent(rejection(new Error('save exploded')))
    window.dispatchEvent(rejection('second'))
    expect(report).toHaveBeenCalledTimes(1)
    expect(report).toHaveBeenCalledWith('save exploded')
    expect(console.error).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(30_000)
    window.dispatchEvent(new ErrorEvent('error', { error: new Error('render broke'), message: 'render broke' }))
    expect(report).toHaveBeenLastCalledWith('render broke')
  })

  it('ignores browser ResizeObserver notices and survives a failing report', async () => {
    const report = vi.fn(async () => { throw new Error('dialog unavailable') })
    uninstall = installGlobalErrorHandlers(report)
    window.dispatchEvent(new ErrorEvent('error', { message: 'ResizeObserver loop completed with undelivered notifications.' }))
    expect(report).not.toHaveBeenCalled()
    window.dispatchEvent(rejection(new Error('boom')))
    await vi.runAllTimersAsync()
    expect(report).toHaveBeenCalledTimes(1)
    expect(console.error).toHaveBeenLastCalledWith(new Error('dialog unavailable'))
  })
})
