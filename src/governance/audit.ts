/**
 * Lightweight audit trail. Entries record what happened to which record id —
 * never the record body or raw tool output — so a diagnostic dump cannot leak
 * user content.
 * @module dshmem/governance/audit
 */

import { appendFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'

/** Operations worth an audit entry. */
export type AuditAction =
  | 'remember'
  | 'recall'
  | 'update'
  | 'forget'
  | 'list'
  | 'inject'
  | 'evict'
  | 'distill'
  | 'session-cleared'

/** One audit entry; content-free by construction. */
export interface AuditEntry {
  /** UTC ISO 8601 timestamp. */
  readonly at: string
  readonly action: AuditAction
  /** Provenance supplied by the caller: user, agent-tool, or auto. */
  readonly source?: string
  readonly sessionId?: string
  readonly recordId?: string
  readonly rev?: number
  readonly scope?: string
  /** Short outcome tag: created, existing, conflict, deleted, … */
  readonly result: string
  /** Number of affected or returned records, where meaningful. */
  readonly count?: number
  /** Digest of the compiled context view, when the action produced one. */
  readonly viewId?: string
}

/** Options for {@link AuditLog}. */
export interface AuditOptions {
  /** Append a JSONL line per entry. */
  readonly fileEnabled: boolean
  /** Absolute JSONL path; empty when file auditing is off. */
  readonly file: string
  /** Ring-buffer bound for in-memory entries. */
  readonly maxEntries: number
  /** Sink for write failures; auditing never fails a memory operation. */
  readonly warn?: (message: string) => void
}

/** Bounded in-memory ring with an optional append-only JSONL mirror. */
export class AuditLog {
  private readonly entries: AuditEntry[] = []
  private readonly counters = new Map<string, number>()
  private fileReady: Promise<void> | undefined
  private fileFailed = false

  /**
   * @param options - ring bound and optional file mirror.
   * @param now - clock, injectable for tests.
   */
  constructor(
    private readonly options: AuditOptions,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Record one operation. Never throws: auditing must not fail the operation it
   * observes.
   * @param entry - action, identity, and outcome tag.
   */
  record(entry: Omit<AuditEntry, 'at'>): void {
    const complete: AuditEntry = { at: new Date(this.now()).toISOString(), ...entry }
    this.entries.push(complete)
    if (this.entries.length > this.options.maxEntries) {
      this.entries.splice(0, this.entries.length - this.options.maxEntries)
    }
    const counterKey = `${entry.action}:${entry.result}`
    this.counters.set(counterKey, (this.counters.get(counterKey) ?? 0) + 1)
    if (this.options.fileEnabled && this.options.file !== '' && !this.fileFailed) this.append(complete)
  }

  /**
   * Count entries for one `action:result` pair.
   * @param action - audited action.
   * @param result - outcome tag.
   * @returns how many times it happened since activation.
   */
  count(action: AuditAction, result: string): number {
    return this.counters.get(`${action}:${result}`) ?? 0
  }

  /**
   * Newest entries, oldest first.
   * @param limit - maximum entries to return.
   * @returns up to `limit` entries.
   */
  recent(limit = 20): readonly AuditEntry[] {
    return this.entries.slice(-Math.max(0, limit))
  }

  /** Wait for in-flight file appends; used by tests and shutdown. */
  async flush(): Promise<void> {
    await this.fileReady?.catch(() => {})
  }

  private append(entry: AuditEntry): void {
    const file = this.options.file
    const write = async (): Promise<void> => {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      await appendFile(file, `${JSON.stringify(entry)}\n`, 'utf8')
    }
    this.fileReady = (this.fileReady ?? Promise.resolve()).then(write).catch((error: unknown) => {
      if (this.fileFailed) return
      this.fileFailed = true
      this.options.warn?.(`dshmem: audit file ${file} is not writable: ${String(error)}`)
    })
  }
}
