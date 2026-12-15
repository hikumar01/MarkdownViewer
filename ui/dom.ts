// Cached top-level elements. Call `getElements()` after DOMContentLoaded.

export interface AppElements {
  app: HTMLElement
  content: HTMLElement
  welcome: HTMLElement
  editor: HTMLElement
}

let cached: AppElements | null = null

export function getElements(): AppElements {
  if (cached) return cached
  cached = {
    app: document.getElementById('app')!,
    content: document.getElementById('content')!,
    welcome: document.getElementById('welcome')!,
    editor: document.getElementById('editor')!,
  }
  return cached
}

// Toggled via a class on #app, not `hidden`: WKWebView author styles can
// override the UA `[hidden]` rule.
export function showDocument(): void {
  getElements().app.classList.add('has-file')
}

export function showWelcomeView(): void {
  getElements().app.classList.remove('has-file')
}

export function setEditLayout(on: boolean): void {
  getElements().app.classList.toggle('edit-mode', on)
}

// Cmd on macOS, where Ctrl+letter keys move the editor's cursor; Ctrl elsewhere.
export function commandKey(e: KeyboardEvent): boolean {
  return navigator.userAgent.includes('Mac') ? e.metaKey : e.ctrlKey
}
