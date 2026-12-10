import { beforeEach, describe, expect, it } from 'vitest'
import { __invokeCalls, __resetInvoke, __setInvokeImpl } from './stubs/tauri-core'
import { RecoveryJournal } from '../recovery'

const WAIT_MS = 20
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const commands = () => __invokeCalls.map(call => call.cmd)

beforeEach(() => __resetInvoke())

describe('RecoveryJournal', () => {
  it('writes only the newest edits once per interval', async () => {
    const journal = new RecoveryJournal(WAIT_MS)
    journal.keep({ path: '/a.md', version: 'v1', text: 'a' })
    journal.keep({ path: '/a.md', version: 'v1', text: 'ab' })
    await sleep(WAIT_MS * 2)
    expect(__invokeCalls).toEqual([{ cmd: 'save_recovery', args: { path: '/a.md', version: 'v1', text: 'ab' } }])
  })

  it('deletes only after a write already under way, and drops writes not yet started', async () => {
    let finishWrite = () => {}
    __setInvokeImpl(cmd => cmd === 'save_recovery' ? new Promise<void>(resolve => { finishWrite = resolve }) : undefined)
    const journal = new RecoveryJournal(WAIT_MS)
    journal.keep({ path: '/a.md', version: null, text: 'a' })
    await sleep(WAIT_MS * 2)
    const cleared = journal.clear()
    await sleep(0)
    expect(commands()).toEqual(['save_recovery'])
    finishWrite()
    await cleared
    expect(commands()).toEqual(['save_recovery', 'clear_recovery'])

    journal.keep({ path: '/a.md', version: null, text: 'b' })
    await journal.clear()
    await sleep(WAIT_MS * 2)
    expect(commands()).toEqual(['save_recovery', 'clear_recovery', 'clear_recovery'])
  })

  it('leaves a journal it did not write until it is discarded', async () => {
    const journal = new RecoveryJournal(WAIT_MS)
    await journal.clear()
    expect(commands()).toEqual([])
    await journal.discard()
    expect(commands()).toEqual(['clear_recovery'])
  })
})
