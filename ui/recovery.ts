import { invoke } from '@tauri-apps/api/core'

// Unsaved edits are copied to a journal in the app data folder so a crash or
// force quit does not lose them; the next launch offers to restore them.

export interface Recovery {
  path: string
  // Version of the file the edits started from, so saving the restored edits
  // still asks before overwriting changes another program made since.
  version: string | null
  text: string
}

// Longest a crash can lose while typing continues.
export const RECOVERY_SAVE_MS = 1000

export class RecoveryJournal {
  // Writes and deletes run one at a time in call order, so a write that
  // started before a delete can never land after it.
  private queue: Promise<void> = Promise.resolve()
  private timer: ReturnType<typeof setTimeout> | null = null
  private latest: Recovery | null = null
  // This session wrote, or is about to write, the journal.
  private kept = false
  private readonly waitMs: number

  constructor(waitMs = RECOVERY_SAVE_MS) {
    this.waitMs = waitMs
  }

  // Writes `edits` within waitMs. Calls in the meantime replace them, so
  // typing writes at most once per waitMs.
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

  // Deletes the journal this session kept, if any. Resolves once done.
  clear(): Promise<void> {
    if (!this.kept) return this.queue
    return this.discard()
  }

  // Deletes the journal, including one left by an earlier session.
  discard(): Promise<void> {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
    this.latest = null
    this.kept = false
    return this.run(() => invoke('clear_recovery'))
  }

  // Returns edits an earlier session left unsaved. They stay on disk until
  // the caller restores them (and keeps them again) or discards them.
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
