/**
 * Optional LLM distillation of finished turns. The turn-ending hook only
 * enqueues; extraction, validation, and writing happen later on a bounded
 * background queue with its own deadline, so the model loop never waits for a
 * provider and a failure cannot fail the turn.
 * @module dshmem/providers/distill
 */

import { MemoryError } from '../memory/errors.js'
import { cleanContent, normalizeContent } from '../memory/record.js'
import type { MemoryKind } from '../memory/record.js'
import { MEMORY_KINDS } from '../memory/record.js'
import type { MemoryService } from '../memory/service.js'
import type { AuditLog } from '../governance/audit.js'
import type { ResolvedConfig } from '../config.js'
import { BoundedTaskQueue } from './queue.js'
import { withDeadline } from './vector-channel.js'
import type { DistillCandidate, DistillInput, DistillProvider } from './types.js'

/** Minimum supporting excerpt length, in code points. */
const MIN_EVIDENCE_CHARS = 6

/** Options for {@link Distiller}. */
export interface DistillerOptions {
  readonly provider: DistillProvider
  readonly service: MemoryService
  readonly config: ResolvedConfig
  readonly audit: AuditLog
  /** Whether the originating session is still live; a disposed session receives nothing. */
  readonly isSessionActive: (sessionId: string) => boolean
  readonly warn?: (message: string) => void
  /** Queue bound for waiting turns. */
  readonly maxPending?: number
}

/** Background distillation of one turn into session-scoped memories. */
export class Distiller {
  private readonly queue: BoundedTaskQueue

  /** @param options - provider, target service, bounds, and diagnostics. */
  constructor(private readonly options: DistillerOptions) {
    this.queue = new BoundedTaskQueue({
      maxPending: options.maxPending ?? 8,
      concurrency: 1,
      ...options.warn === undefined ? {} : { warn: options.warn },
    })
  }

  /** Provider identity, for the activation log. */
  get providerId(): string {
    return this.options.provider.id
  }

  /** Turns dropped because the queue was full. */
  get dropped(): number {
    return this.queue.droppedCount
  }

  /**
   * Submit one finished turn. Returns immediately.
   * @param input - the turn's attributed text.
   */
  submit(input: DistillInput): void {
    if (normalizeContent(input.userText) === '') return
    const accepted = this.queue.enqueue(async () => {
      await this.run(input)
    })
    if (!accepted) {
      this.options.audit.record({ action: 'distill', result: 'dropped', sessionId: input.sessionId })
    }
  }

  /** Stop accepting work and wait for the running extraction. */
  close(): Promise<void> {
    return this.queue.close()
  }

  /** Run one extraction with a deadline and validate every candidate locally. */
  private async run(input: DistillInput): Promise<void> {
    const { provider, service, config, audit } = this.options
    if (!this.options.isSessionActive(input.sessionId)) {
      audit.record({ action: 'distill', result: 'session-gone', sessionId: input.sessionId })
      return
    }
    const controller = new AbortController()
    let candidates: readonly DistillCandidate[]
    try {
      candidates = await withDeadline(
        provider.extract(input, controller.signal),
        config.distill.timeoutMs,
        'distillation timed out',
      )
    } catch (error: unknown) {
      controller.abort()
      audit.record({ action: 'distill', result: 'failed', sessionId: input.sessionId })
      this.options.warn?.(`dshmem: distillation failed: ${error instanceof Error ? error.message : String(error)}`)
      return
    }
    if (!this.options.isSessionActive(input.sessionId)) return
    const evidenceSource = normalizeContent(`${input.userText}\n${input.assistantText ?? ''}`).toLowerCase()
    let stored = 0
    for (const candidate of candidates.slice(0, config.distill.maxRecords)) {
      const content = cleanContent(candidate.content ?? '')
      if (content === '' || [...content].length > config.maxContentChars) continue
      const evidence = normalizeContent(candidate.evidence ?? '').toLowerCase()
      // Every durable candidate must point at text the turn actually contained.
      if ([...evidence].length < MIN_EVIDENCE_CHARS || !evidenceSource.includes(evidence)) continue
      const kind: MemoryKind = candidate.kind !== undefined && MEMORY_KINDS.includes(candidate.kind) ? candidate.kind : 'fact'
      try {
        const targetScope = config.distill.allowPromotion && candidate.scope !== undefined
          ? candidate.scope
          : 'session'
        const result = await service.remember(input.identity ?? { sessionId: input.sessionId }, {
          content,
          kind,
          scope: targetScope,
          tags: candidate.tags,
          importance: candidate.importance,
          source: 'auto',
          sessionId: input.sessionId,
        })
        if (result.status === 'created') stored += 1
      } catch (error: unknown) {
        if (!(error instanceof MemoryError)) throw error
        this.options.warn?.(`dshmem: distillation candidate rejected: ${error.message}`)
      }
    }
    audit.record({
      action: 'distill',
      result: stored > 0 ? 'stored' : 'no-candidate',
      count: stored,
      sessionId: input.sessionId,
    })
  }
}
