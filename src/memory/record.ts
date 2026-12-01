/**
 * One memory record is one independently correctable statement. The schema is
 * the durable boundary: the storage domain validates every record it loads,
 * and the service validates every record it writes.
 * @module dshmem/memory/record
 */

import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'

/** Record kinds the model may choose. */
export const MEMORY_KINDS = ['fact', 'lesson', 'preference', 'decision', 'scratch'] as const
/** Scope levels a record may live in. */
export const MEMORY_SCOPES = ['global', 'project', 'session'] as const
/** Who supplied the record. */
export const MEMORY_SOURCES = ['user', 'agent-tool', 'auto'] as const

/** A record's semantic class. */
export type MemoryKind = (typeof MEMORY_KINDS)[number]
/** A record's scope level. */
export type MemoryScope = (typeof MEMORY_SCOPES)[number]
/** A record's provenance. */
export type MemorySource = (typeof MEMORY_SOURCES)[number]

/** Durable record shape. Timestamps are UTC ISO 8601 strings. */
export const memoryRecordSchema = z.object({
  id: z.string().min(1),
  rev: z.number().int().min(1),
  kind: z.enum(MEMORY_KINDS),
  scope: z.enum(MEMORY_SCOPES),
  /** Partition identity; derived from the host, never accepted from the model. */
  scopeId: z.string().min(1),
  content: z.string().min(1),
  tags: z.array(z.string()),
  importance: z.number().int().min(1).max(5),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
  expiresAt: z.string().min(1).optional(),
  invalidatedAt: z.string().min(1).optional(),
  invalidReason: z.string().min(1).optional(),
  source: z.enum(MEMORY_SOURCES),
  sourceRef: z
    .object({ sessionId: z.string().min(1), eventSeq: z.number().int().min(0).optional() })
    .optional(),
  /** Hash of the normalized body, used for exact deduplication. */
  fingerprint: z.string().min(1),
})

/** A stored memory record. */
export type MemoryRecord = z.infer<typeof memoryRecordSchema>

/** Longest tag accepted, in Unicode code points. */
export const MAX_TAG_CHARS = 32
/** Most tags accepted on one record. */
export const MAX_TAGS = 12

/**
 * Collapse whitespace, drop control characters, and trim; the form actually
 * stored and rendered. Text is not NFKC-normalized here: Chinese punctuation
 * (`，`, `：`) is content the user wrote, and rewriting it changes how a memory
 * reads. Matching normalizes separately in {@link foldText}.
 */
export function cleanContent(content: string): string {
  return content
    // eslint-disable-next-line no-control-regex -- control characters must not reach storage
    .replace(/[\u0000-\u001f\u007f]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
}

/** NFKC + whitespace-collapsed form used for matching and fingerprints. */
export function normalizeContent(content: string): string {
  return cleanContent(content.normalize('NFKC'))
}

/** Case-folded form used for matching and fingerprints. */
export function foldText(content: string): string {
  return normalizeContent(content).toLowerCase()
}

/** Stable content fingerprint: case-folded, whitespace-normalized SHA-256 prefix. */
export function fingerprintOf(content: string): string {
  return createHash('sha256').update(foldText(content)).digest('hex').slice(0, 32)
}

/**
 * Allocate one short record id. Ten base-36 characters from 48 random bits keep
 * an id to roughly three tokens, so an injected reference stays cheap; the
 * service retries on the (negligible) chance of a collision.
 * @returns an id such as `m0k3x9q2ab`.
 */
export function createMemoryId(): string {
  let value = 0n
  for (const byte of randomBytes(6)) value = (value << 8n) | BigInt(byte)
  return `m${value.toString(36).padStart(10, '0').slice(-10)}`
}

/** Truncate by Unicode code points without splitting surrogate pairs. */
export function clampCodePoints(value: string, max: number): string {
  const points = [...value]
  return points.length <= max ? value : points.slice(0, max).join('')
}

/** Normalize one tag: trimmed, whitespace-collapsed, lowercased, bounded. */
export function normalizeTag(tag: string): string {
  return clampCodePoints(normalizeContent(tag).toLowerCase(), MAX_TAG_CHARS)
}

/**
 * Normalize and deduplicate a tag list, preserving first-seen order.
 * @param tags - raw tags from a tool call.
 * @returns at most {@link MAX_TAGS} unique normalized tags.
 */
export function normalizeTags(tags: readonly string[] | undefined): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of tags ?? []) {
    const tag = normalizeTag(raw)
    if (tag === '' || seen.has(tag)) continue
    seen.add(tag)
    result.push(tag)
    if (result.length >= MAX_TAGS) break
  }
  return result
}

/** Whether the record's TTL has passed at `nowMs`. */
export function isExpired(record: MemoryRecord, nowMs: number): boolean {
  return record.expiresAt !== undefined && Date.parse(record.expiresAt) <= nowMs
}

/** Whether the record was revoked but retained for audit. */
export function isInvalidated(record: MemoryRecord): boolean {
  return record.invalidatedAt !== undefined
}

/** Whether the record may participate in any read path. */
export function isLive(record: MemoryRecord, nowMs: number): boolean {
  return !isInvalidated(record) && !isExpired(record, nowMs)
}

/** Convert a TTL in seconds to an absolute ISO timestamp. */
export function expiresAtFrom(nowMs: number, ttlSeconds: number | undefined): string | undefined {
  if (ttlSeconds === undefined || ttlSeconds <= 0) return undefined
  return new Date(nowMs + ttlSeconds * 1000).toISOString()
}

/** Omit `undefined` members so a record round-trips as plain JSON. */
export function compactRecord(record: MemoryRecord): MemoryRecord {
  const next: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined) next[key] = value
  }
  return next as MemoryRecord
}
