import { invoke } from '@tauri-apps/api/core'

// Unsaved edits are journaled in app data so a crash or force quit doesn't lose
// them; the next launch offers to restore them.

export interface Recovery {
  path: string
  // Version the edits started from, so saving them still detects external changes.
  version: string | null
  text: string
}

// Longest a crash can lose while typing continues.
export const RECOVERY_SAVE_MS = 1000

export class RecoveryJournal {
  // Serializes writes and deletes so a write can never land after a later delete.
  private queue: Promise<void> = Promise.resolve()
  private timer: ReturnType<typeof setTimeout> | null = null
  private latest: Recovery | null = null
  // This session wrote, or is about to write, the journal.
  private kept = false
  private readonly waitMs: number

  constructor(waitMs = RECOVERY_SAVE_MS) {
    this.waitMs = waitMs
  }

  // Writes the latest edits at most once per waitMs.
  keep(edits: Recovery): void {
    this.latest = edits
    this.kept = true
    if (this.timer !== null) return
    this.timer = setTimeout(() => {
      this.timer = null
      const latest = this.latest
      this.latest = null
      if (latest) void this.run(() => invoke('save_recovery', { ...latest }))
    }, this.waitMs)
  }

  // Deletes this session's journal, if any.
  clear(): Promise<void> {
    if (!this.kept) return this.queue
    return this.discard()
  }

  // Deletes the journal, even one left by an earlier session.
  discard(): Promise<void> {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
    this.latest = null
    this.kept = false
    return this.run(() => invoke('clear_recovery'))
  }

  // Edits an earlier session left; they stay on disk until restored or discarded.
  read(): Promise<Recovery | null> {
    return invoke<Recovery | null>('read_recovery').then(saved => saved ?? null)
  }

  private run(task: () => Promise<unknown>): Promise<void> {
    this.queue = this.queue.then(task).then(() => {}, (err: unknown) => {
      console.error('[recovery]', err)
    })
    return this.queue
  }
}
