// Last-resort handling for errors that escaped every local try/catch. Each one
// is logged, and the user is told (at most once per REPORT_INTERVAL_MS) so a
// failed action is never silent. It cannot undo partial UI updates.
const REPORT_INTERVAL_MS = 30_000

// Browser notices that are not application failures.
const IGNORED = [/ResizeObserver loop/]

export function installGlobalErrorHandlers(report: (message: string) => Promise<unknown>): () => void {
  let lastReport = -Infinity
  const handle = (reason: unknown): void => {
    const message = reason instanceof Error ? reason.message : String(reason)
    if (IGNORED.some(pattern => pattern.test(message))) return
    console.error('Unhandled error:', reason)
    if (Date.now() - lastReport < REPORT_INTERVAL_MS) return
    lastReport = Date.now()
    // A failing report must not feed back into this handler.
    report(message).catch(console.error)
  }
  const onError = (event: ErrorEvent): void => handle(event.error ?? event.message)
  const onRejection = (event: PromiseRejectionEvent): void => handle(event.reason)
  window.addEventListener('error', onError)
  window.addEventListener('unhandledrejection', onRejection)
  return () => {
    window.removeEventListener('error', onError)
    window.removeEventListener('unhandledrejection', onRejection)
  }
}
