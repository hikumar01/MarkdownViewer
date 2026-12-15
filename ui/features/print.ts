// A slow or missing image shouldn't block printing for long; it prints as it is.
const IMAGE_WAIT_MS = 10_000

function imagesLoaded(container: HTMLElement): Promise<void> {
  const pending = Array.from(container.querySelectorAll('img')).filter((img) => !img.complete)
  if (pending.length === 0) return Promise.resolve()
  const loads = pending.map((img) => new Promise<void>((resolve) => {
    img.addEventListener('load', () => resolve(), { once: true })
    img.addEventListener('error', () => resolve(), { once: true })
  }))
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, IMAGE_WAIT_MS) })
  return Promise.race([Promise.all(loads).then(() => {}), timeout]).finally(() => clearTimeout(timer))
}

// Opens the OS print dialog, which also offers Save as PDF. The print stylesheet
// lays out the preview alone, in light colours.
export async function printPreview(container: HTMLElement): Promise<void> {
  await imagesLoaded(container)
  // Tauri's macOS print bridge returns a promise; WebView2's window.print() doesn't.
  await (window.print() as unknown as Promise<void> | undefined)
}
