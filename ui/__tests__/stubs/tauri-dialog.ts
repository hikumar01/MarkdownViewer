let confirmResult = true
// The label of the button a message dialog reports as pressed.
let messageResult = 'Ok'
let messageCalls: Array<{ msg: string; opts?: unknown }> = []
let confirmCalls: Array<{ msg: string; opts?: unknown }> = []

export function __setConfirmResult(v: boolean): void { confirmResult = v }
export function __setMessageResult(v: string): void { messageResult = v }
export function __resetDialog(): void {
  confirmResult = true
  messageResult = 'Ok'
  messageCalls = []
  confirmCalls = []
}
export function __getConfirmCalls() { return confirmCalls }
export function __getMessageCalls() { return messageCalls }

export function confirm(message: string, opts?: unknown): Promise<boolean> {
  confirmCalls.push({ msg: message, opts })
  return Promise.resolve(confirmResult)
}

export function message(msg: string, opts?: unknown): Promise<string> {
  messageCalls.push({ msg, opts })
  return Promise.resolve(messageResult)
}
