import { describe, it, expect, beforeEach, vi } from 'vitest'
import { applyThemePreference, detectTheme } from '../features/theme'
import { getThemePreference } from '../settings'

// Vitest loads CSS as empty strings; stand-ins show which sheet applies where.
vi.mock('github-markdown-css/github-markdown-light.css?inline', () => ({ default: '.markdown-body{color:black}' }))
vi.mock('github-markdown-css/github-markdown-dark.css?inline', () => ({ default: '.markdown-body{color:white}' }))

beforeEach(() => {
  localStorage.clear()
  document.documentElement.className = ''
  // Keep <style data-markdown-theme>: theme.ts caches it, and removing it would
  // leave writes going to a detached node, breaking the singleton assertions.
})

describe('getThemePreference', () => {
  it("defaults to 'system' when nothing is stored", () => {
    expect(getThemePreference()).toBe('system')
  })

  it("returns stored 'light'", () => {
    localStorage.setItem('theme', 'light')
    expect(getThemePreference()).toBe('light')
  })

  it("returns stored 'dark'", () => {
    localStorage.setItem('theme', 'dark')
    expect(getThemePreference()).toBe('dark')
  })

  it("falls back to 'system' on garbage stored value", () => {
    localStorage.setItem('theme', 'rainbow')
    expect(getThemePreference()).toBe('system')
  })
})

describe('applyThemePreference', () => {
  it("applies dark: sets html.dark class and returns 'dark'", () => {
    const t = applyThemePreference('dark')
    expect(t).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })

  it("applies light: removes html.dark class and returns 'default'", () => {
    document.documentElement.classList.add('dark')
    const t = applyThemePreference('light')
    expect(t).toBe('default')
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })

  it('persists the preference to localStorage', () => {
    applyThemePreference('dark')
    expect(localStorage.getItem('theme')).toBe('dark')
    applyThemePreference('light')
    expect(localStorage.getItem('theme')).toBe('light')
    applyThemePreference('system')
    expect(localStorage.getItem('theme')).toBe('system')
  })

  it('mounts a single <style data-markdown-theme> element', () => {
    applyThemePreference('dark')
    applyThemePreference('light')
    applyThemePreference('dark')
    expect(document.head.querySelectorAll('style[data-markdown-theme]').length).toBe(1)
  })

  it('prints with the light markdown sheet under the dark theme', () => {
    const sheet = () => document.head.querySelector('style[data-markdown-theme]')!.textContent!
    applyThemePreference('light')
    expect(sheet()).toBe('.markdown-body{color:black}')

    applyThemePreference('dark')
    expect(sheet()).toBe(
      '@media screen {\n.markdown-body{color:white}\n}\n@media print {\n.markdown-body{color:black}\n}',
    )
  })
})

describe('detectTheme', () => {
  it("persists the default 'system' preference on first run", () => {
    expect(localStorage.getItem('theme')).toBeNull()
    detectTheme()
    expect(localStorage.getItem('theme')).toBe('system')
  })

  it('respects an explicitly persisted preference', () => {
    localStorage.setItem('theme', 'dark')
    const t = detectTheme()
    expect(t).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })
})
