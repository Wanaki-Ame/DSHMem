/**
 * Rendering of the memory block that enters a request. Everything here is
 * presentation: fixed fields, single-line bodies, and a header that cannot be
 * confused with record content.
 *
 * Two caps matter. An automatic snapshot keeps lines short because it competes
 * with the user's real request; an explicit `memory_recall` may show more of the
 * body because the caller asked for it. Truncation always ends in an ellipsis so
 * the model never mistakes a cut-off statement for a complete one.
 * @module dshmem/context/block
 */

import { clampCodePoints } from '../memory/record.js'
import type { MemoryRecord } from '../memory/record.js'
import { packLines } from '../search/budget.js'
import type { PackedBlock, TokenEstimator } from '../search/budget.js'

/** Longest body rendered in an automatic injection, in code points. */
export const MAX_INJECTED_CONTENT = 280

/** Longest body rendered by an explicit `memory_recall`, in code points. */
export const MAX_RECALLED_CONTENT = 1600

const ELLIPSIS = '…'

/** The record fields a block line needs. */
export type RenderableRecord = Pick<MemoryRecord, 'id' | 'rev' | 'scope' | 'kind' | 'content' | 'updatedAt'>

/**
 * Make a stored body safe for a single-line fixed-field block: collapse
 * whitespace, drop control characters, and bound the length. Removing line
 * breaks is what prevents a record from forging its own source prefix. Unicode
 * normalization is deliberately absent: the stored text is what the user wrote.
 * @param content - stored body.
 * @param maxChars - code points allowed before truncation.
 * @returns one printable line, ellipsized when truncated.
 */
export function sanitizeLine(content: string, maxChars = MAX_INJECTED_CONTENT): string {
  const collapsed = content
    // eslint-disable-next-line no-control-regex -- control characters must be removed from model-facing text
    .replace(/[\u0000-\u001f\u007f]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  if ([...collapsed].length <= maxChars) return collapsed
  return `${clampCodePoints(collapsed, Math.max(0, maxChars - 1))}${ELLIPSIS}`
}

/**
 * Render one record as `[scope · kind · id@rev] body`.
 * @param record - record to render.
 * @param maxChars - code points allowed for the body.
 * @returns the line, without a trailing newline.
 */
export function renderRecordLine(record: RenderableRecord, maxChars = MAX_INJECTED_CONTENT, showDates = false): string {
  const date = showDates ? ` · ${record.updatedAt.slice(0, 10)}` : ''
  return `[${record.scope} · ${record.kind} · ${record.id}@${record.rev}${date}] ${sanitizeLine(record.content, maxChars)}`
}

/** A packed memory block ready to become one injected message. */
export interface MemoryBlock extends PackedBlock {
  /** Ids of the records whose lines were accepted. */
  readonly ids: string[]
}

/**
 * Render and pack a memory block.
 * @param header - fixed header line, for example `【记忆参考】`.
 * @param records - candidate records, best first.
 * @param budget - token budget for the whole block.
 * @param estimator - token estimator.
 * @param maxChars - body cap per record; injection and explicit recall differ.
 * @param showDates - prefix each line with the record date for temporal questions.
 * @returns the packed block and the accepted ids.
 */
export function renderMemoryBlock(
  header: string,
  records: readonly MemoryRecord[],
  budget: number,
  estimator: TokenEstimator,
  maxChars = MAX_INJECTED_CONTENT,
  showDates = false,
  firstMaxChars = 0,
): MemoryBlock {
  const packable = records.map((record, index) => ({
    id: record.id,
    line: renderRecordLine(record, index === 0 && firstMaxChars > 0 ? Math.max(maxChars, firstMaxChars) : maxChars, showDates),
  }))
  const packed = packLines(header, packable.map(entry => entry.line), budget, estimator)
  if (!packed.included) return { ...packed, ids: [] }
  const acceptedLines = new Set(packed.text.split('\n').slice(1))
  const ids = packable.filter(entry => acceptedLines.has(entry.line)).map(entry => entry.id)
  if (packed.firstLineTruncated === true && packable[0] !== undefined && !ids.includes(packable[0].id)) {
    ids.unshift(packable[0].id)
  }
  return { ...packed, ids }
}
