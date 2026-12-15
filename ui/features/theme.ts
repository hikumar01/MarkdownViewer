// github-markdown-css light/dark sheets apply unconditionally, so both are inlined
// and swapped in one <style>: no competing `.markdown-body` rules, no flash on switch.
import lightCss from 'github-markdown-css/github-markdown-light.css?inline'
import darkCss from 'github-markdown-css/github-markdown-dark.css?inline'
import { getThemePreference, setThemePreference, hasThemePreference } from '../settings'

export type ThemePreference = 'system' | 'light' | 'dark'
export type Theme = 'default' | 'dark'

let markdownStyleEl: HTMLStyleElement | null = null

function applyMarkdownTheme(theme: Theme): void {
  if (!markdownStyleEl) {
    markdownStyleEl = document.createElement('style')
    markdownStyleEl.dataset.markdownTheme = ''
    document.head.appendChild(markdownStyleEl)
  }
  // Paper is light: under the dark theme, print uses the light sheet.
  markdownStyleEl.textContent = theme === 'dark'
    ? `@media screen {\n${darkCss}\n}\n@media print {\n${lightCss}\n}`
    : lightCss
}

function resolveTheme(pref: ThemePreference): Theme {
  if (pref === 'dark') return 'dark'
  if (pref === 'light') return 'default'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'default'
}

function applyTheme(theme: Theme): void {
  document.documentElement.classList.toggle('dark', theme === 'dark')
  applyMarkdownTheme(theme)
}

export function applyThemePreference(pref: ThemePreference): Theme {
  const theme = resolveTheme(pref)
  applyTheme(theme)
  setThemePreference(pref)
  return theme
}

// Call once at startup; follows OS changes while the preference is 'system'.
export function detectTheme(): Theme {
  const pref = getThemePreference()
  // Store the default so later reads (and the boot script) see a concrete value.
  if (!hasThemePreference()) {
    setThemePreference(pref)
  }
  const theme = resolveTheme(pref)
  applyTheme(theme)

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (getThemePreference() !== 'system') return
    const newTheme = resolveTheme('system')
    applyTheme(newTheme)
    window.dispatchEvent(new CustomEvent<Theme>('theme-changed', { detail: newTheme }))
  })

  return theme
}
