// Trailing-edge debounce: runs once, `waitMs` after the last call in a burst.

export interface Debounced<A extends unknown[]> {
  (...args: A): void
  cancel(): void
  /** Runs a pending call now; does nothing if none is pending. */
  flush(): void
}

export function debounce<A extends unknown[]>(fn: (...args: A) => void, waitMs: number): Debounced<A> {
  let timer: ReturnType<typeof setTimeout> | null = null
  let pendingArgs: A | null = null

  const run = (): void => {
    const args = pendingArgs!
    timer = null
    pendingArgs = null
    fn(...args)
  }

  const debounced = (...args: A): void => {
    if (timer !== null) clearTimeout(timer)
    pendingArgs = args
    timer = setTimeout(run, waitMs)
  }

  debounced.cancel = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
      pendingArgs = null
    }
  }

  debounced.flush = (): void => {
    if (timer === null) return
    clearTimeout(timer)
    run()
  }

  return debounced
}
