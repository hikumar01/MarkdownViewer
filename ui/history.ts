// Back/forward stack of opened paths; like a browser, a push drops forward entries.

export class NavigationHistory {
  private stack: string[] = []
  private index = -1

  push(path: string): void {
    this.stack = this.stack.slice(0, this.index + 1)
    this.stack.push(path)
    this.index = this.stack.length - 1
  }

  back(): string | null {
    if (!this.canBack) return null
    this.index--
    return this.stack[this.index]!
  }

  forward(): string | null {
    if (!this.canForward) return null
    this.index++
    return this.stack[this.index]!
  }

  reset(): void {
    this.stack = []
    this.index = -1
  }

  get canBack(): boolean {
    return this.index > 0
  }

  get canForward(): boolean {
    return this.index < this.stack.length - 1
  }
}
