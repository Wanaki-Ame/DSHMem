/**
 * Bounded background queue for optional work. Enqueue is synchronous and never
 * rejects, so an agent turn-ending hook cannot be blocked or failed by a slow
 * provider; a full queue simply drops the item and counts it.
 * @module dshmem/providers/queue
 */

/** Options for {@link BoundedTaskQueue}. */
export interface QueueOptions {
  /** Items allowed to wait; further submissions are dropped. */
  readonly maxPending: number
  /** Items allowed to run at once. */
  readonly concurrency: number
  /** Sink for drop and failure diagnostics. */
  readonly warn?: (message: string) => void
}

/** Drop-in background queue with a hard pending bound. */
export class BoundedTaskQueue {
  private readonly pending: Array<() => Promise<void>> = []
  private readonly running = new Set<Promise<void>>()
  private closed = false
  private dropped = 0

  /**
   * @param options - bounds and diagnostics sink.
   */
  constructor(private readonly options: QueueOptions) {}

  /** Items currently waiting for a slot. */
  get pendingCount(): number {
    return this.pending.length
  }

  /** Items dropped because the queue was full or closed. */
  get droppedCount(): number {
    return this.dropped
  }

  /**
   * Submit one task.
   * @param task - work to run when a slot frees up.
   * @returns whether the task was accepted.
   */
  enqueue(task: () => Promise<void>): boolean {
    if (this.closed || this.pending.length >= this.options.maxPending) {
      this.dropped += 1
      return false
    }
    this.pending.push(task)
    this.pump()
    return true
  }

  /**
   * Stop accepting work and wait for started tasks.
   * @returns resolution after every running task settles.
   */
  async close(): Promise<void> {
    this.closed = true
    this.pending.length = 0
    await Promise.allSettled([...this.running])
  }

  private pump(): void {
    while (!this.closed && this.running.size < this.options.concurrency && this.pending.length > 0) {
      const task = this.pending.shift()
      if (task === undefined) return
      const run = task()
        .catch((error: unknown) => {
          this.options.warn?.(`dshmem: background task failed: ${error instanceof Error ? error.message : String(error)}`)
        })
        .finally(() => {
          this.running.delete(run)
          this.pump()
        })
      this.running.add(run)
    }
  }
}
