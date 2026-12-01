/**
 * Token accounting and budget packing. The default estimator is deliberately
 * conservative for mixed Chinese/English text and never needs a model or a
 * network call; a host meter, when one is available, may only raise the count.
 * @module dshmem/search/budget
 */

import { isCjk } from './tokenize.js'

/** One way of measuring the tokens a text contributes to a request. */
export interface TokenEstimator {
  /** Identifier reported back to the caller, so an estimate is never mistaken for a measurement. */
  readonly id: string
  /**
   * Estimate the tokens one rendered text costs.
   * @param text - model-facing text.
   * @returns a positive integer.
   */
  estimate(text: string): number
}

/**
 * Estimate tokens for mixed text: one token per CJK code point (byte-level
 * tokenizers do not fall below that for Han text) and 0.3 tokens per remaining
 * non-space character, rounded up.
 * @param text - text to price.
 * @returns estimated tokens; 0 for empty text.
 */
export function estimateTextTokens(text: string): number {
  if (text === '') return 0
  let cjk = 0
  let other = 0
  for (const character of text) {
    const codePoint = character.codePointAt(0) ?? 0
    if (isCjk(codePoint)) cjk += 1
    else if (!/\s/u.test(character)) other += 1
  }
  return Math.ceil(cjk + other * 0.3) + 1
}

/** The shape of a host token meter this plugin will consult when present. */
export interface HostTokenMeter {
  estimateMessage?(message: unknown): unknown
}

/**
 * Build the estimator used everywhere. With a host meter, the larger of the two
 * counts wins so an unknown tokenizer can never make the budget optimistic.
 * @param meter - optional host `ctx.get('tokenMeter')` value.
 * @returns the estimator.
 */
export function createEstimator(meter?: HostTokenMeter | undefined): TokenEstimator {
  const hostEstimate = typeof meter?.estimateMessage === 'function'
    ? (text: string): number => {
      try {
        const value: unknown = meter.estimateMessage?.({ role: 'user', content: [{ type: 'text', text }] })
        return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.ceil(value) : 0
      } catch {
        return 0
      }
    }
    : undefined
  if (hostEstimate === undefined) return { id: 'heuristic-cjk-v1', estimate: estimateTextTokens }
  return {
    id: 'heuristic-cjk-v1+host-meter',
    estimate: (text: string): number => Math.max(estimateTextTokens(text), hostEstimate(text)),
  }
}

/** One rendered block after packing. */
export interface PackedBlock {
  /** Assembled text, empty when nothing fit. */
  readonly text: string
  /** Estimated tokens of {@link text}. */
  readonly tokens: number
  /** Whether at least one line fit. */
  readonly included: boolean
  /** Whether at least one line was skipped for budget reasons. */
  readonly truncated: boolean
  /** Number of skipped lines. */
  readonly skipped: number
  /** Whether the first line had to be shortened to fit at all. */
  readonly firstLineTruncated?: boolean
}

/**
 * Pack rendered lines under a hard token budget.
 *
 * Each candidate is measured as the complete final text — header, separators,
 * and the line itself — so protocol overhead can never push the block over the
 * budget. A line that does not fit is skipped and the next, possibly shorter,
 * line is tried.
 * @param header - fixed first line of the block.
 * @param lines - already-rendered record lines, best first.
 * @param budget - maximum tokens for the whole block; 0 inserts nothing.
 * @param estimator - token estimator to use.
 * @returns the packed block.
 */
/** Longest prefix of `line` that still fits under `budget` with the header. */
function truncateToBudget(header: string, line: string, budget: number, estimator: TokenEstimator): string {
  let low = 0
  let high = line.length
  let best = ''
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    const candidate = `${header}\n${line.slice(0, middle)}…`
    if (estimator.estimate(candidate) <= budget) {
      best = candidate.slice(header.length + 1)
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return best
}

export function packLines(
  header: string,
  lines: readonly string[],
  budget: number,
  estimator: TokenEstimator,
): PackedBlock {
  if (budget <= 0 || lines.length === 0) {
    return { text: '', tokens: 0, included: false, truncated: lines.length > 0, skipped: lines.length }
  }
  const headerTokens = estimator.estimate(header)
  if (headerTokens > budget) {
    return { text: '', tokens: 0, included: false, truncated: true, skipped: lines.length }
  }
  const accepted: string[] = []
  let skipped = 0
  let firstLineTruncated = false
  for (const line of lines) {
    const candidate = [header, ...accepted, line].join('\n')
    const tokens = estimator.estimate(candidate)
    if (tokens > budget) {
      if (accepted.length === 0) {
        // The best hit alone overflows: keep a truncated prefix instead of
        // dropping the whole block.
        const truncatedLine = truncateToBudget(header, line, budget, estimator)
        if (truncatedLine !== '') {
          accepted.push(truncatedLine)
          firstLineTruncated = true
          continue
        }
      }
      skipped += 1
      continue
    }
    accepted.push(line)
  }
  if (accepted.length === 0) {
    return { text: '', tokens: 0, included: false, truncated: true, skipped }
  }
  const text = [header, ...accepted].join('\n')
  return {
    text,
    tokens: estimator.estimate(text),
    included: true,
    truncated: skipped > 0 || firstLineTruncated,
    skipped,
    ...firstLineTruncated ? { firstLineTruncated: true } : {},
  }
}
