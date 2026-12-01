// The refresh gate: one read at a time. No engine calls here, so the tests run it as is.

export type Mode = 'full' | 'light'

const stronger = (a: Mode | null, b: Mode): Mode => (a === 'full' || b === 'full' ? 'full' : 'light')

/**
 * Runs one read at a time. A read asked for while one runs is queued (a full one wins over a
 * light one) and runs when the current one ends, including one asked for during the final
 * `onBusy(false)`; that caller gets null at once, so no hook ever waits on a read another
 * dispatch started (the wait would count against its own budget). Neither `run` nor `onBusy`
 * can wedge the gate: a rejection is caught and the gate opens again.
 */
export class ReadGate<T> {
  private running = false
  private queued: Mode | null = null

  constructor(
    private readonly run: (mode: Mode) => Promise<T>,
    private readonly onBusy: (isBusy: boolean) => Promise<unknown>,
  ) {}

  /** Reads now, resolving with the last result; or queues and resolves null at once. */
  request(mode: Mode): Promise<T | null> {
    if (this.running) {
      this.queued = stronger(this.queued, mode)
      return Promise.resolve(null)
    }
    this.running = true
    return this.loop(mode)
  }

  private async loop(first: Mode): Promise<T | null> {
    let last: T | null = null
    try {
      await this.onBusy(true).catch(() => undefined)
      // a request that came while the busy flag was written is served by this read
      let mode: Mode | null = stronger(this.queued, first)
      this.queued = null
      while (mode) {
        last = await this.run(mode).catch(() => last)
        mode = this.queued
        this.queued = null
      }
      await this.onBusy(false).catch(() => undefined)
    } finally {
      this.running = false
    }
    const late = this.queued
    if (late) {
      this.queued = null
      void this.request(late)
    }
    return last
  }
}
