import { invoke } from '@tauri-apps/api/core'
import type { DocumentKind } from './document'
import type { ThemePreference } from './events/theme'

// What the window has open, reported to Rust. The menu rules in
// app/src/app_menu.rs decide from it which items are enabled or checked, and
// the quit guard asks first while `dirty` is true.
//
// To make a menu item depend on something new:
//  1. Add the field here, to ShellReport in app_menu.rs, and to
//     __tests__/fixtures/shell-report.json. Tests on both sides fail until
//     all three have the same fields.
//  2. Fill it in shellFacts() in main.ts.
//  3. Call syncShell() wherever it changes. Each call sends the whole report
//     if anything in it changed, so a call made for one change catches all.
export interface ShellReport {
  // The open document; null when none is.
  document: DocumentKind | null
  dirty: boolean
  editMode: boolean
  canBack: boolean
  canForward: boolean
  hasFolder: boolean
  explorerShown: boolean
  // The saved Table of Contents preference.
  tocVisible: boolean
  theme: ThemePreference
  // A text field has keyboard focus: the editor, Find, or explorer search.
  typing: boolean
}

// The fields main.ts supplies; this module tracks typing itself.
export type ReportedFacts = Omit<ShellReport, 'typing'>

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'email', 'password', 'tel', 'number'])

function isTextField(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(target.type)
  return target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable)
}

let readFacts: (() => ReportedFacts) | null = null
let typing = false
// The report Rust last accepted, as JSON.
let sent: string | null = null

// Starts reporting: tracks text-field focus and sends the first report.
export function initShellSync(read: () => ReportedFacts): void {
  readFacts = read
  typing = isTextField(document.activeElement)
  document.addEventListener('focusin', e => { typing = isTextField(e.target); syncShell() })
  document.addEventListener('focusout', e => { typing = isTextField(e.relatedTarget); syncShell() })
  syncShell()
}

// Sends the report if it changed. Does nothing before initShellSync.
export function syncShell(): void {
  if (!readFacts) return
  const report: ShellReport = { ...readFacts(), typing }
  const json = JSON.stringify(report)
  if (json === sent) return
  sent = json
  invoke('sync_shell', { report }).catch((err: unknown) => {
    // Unknown native state: send again next time.
    sent = null
    console.error(err)
  })
}
