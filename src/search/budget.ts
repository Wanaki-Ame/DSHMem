/**
 * Token accounting and budget packing.
 *
 * The invariant this module keeps is simple and worth stating: **a block is
 * measured as the exact text that will be shown, never as the sum of its
 * parts**. Every candidate is priced together with the header and the lines
 * already accepted, so protocol overhead can never push a block over budget.
 *
 * Around that invariant the packer applies three policies that a pure
 * fill-to-the-cap greedy loop cannot express:
 *
 * - a per-item share, so one long hit cannot consume the whole budget;
 * - an optional relevance decay, so weak tail matches do not crowd out the
 *   strong ones (off by default: it changes calibrated recall);
 * - a two-tier rendering path, where a hit that does not fit in full degrades
 *   to its one-line stub instead of disappearing, and a disclosure footer tells
 *   the caller that something was left out.
 *
 * The default estimator is deliberately conservative for mixed Chinese/English
 * text and never needs a model or a network call; a host meter, when one is
 * available, may only raise the count. `createEstimator` accepts a calibration
 * factor for deployments that know their tokenizer (DeepSeek CJK text averages
 * well below one token per character); the default factor of 1 keeps the
 * historical, safety-first behaviour.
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

/** Lowest calibration factor accepted by {@link createEstimator}. */
export const MIN_TOKEN_CALIBRATION = 0.3

/** Highest calibration factor accepted by {@link createEstimator}. */
export const MAX_TOKEN_CALIBRATION = 1.5

/** Clamp one calibration factor into the supported range. */
function calibrationOf(value: number): number {
  if (!Number.isFinite(value)) return 1
  const clamped = Math.min(MAX_TOKEN_CALIBRATION, Math.max(MIN_TOKEN_CALIBRATION, value))
  return Math.round(clamped * 100) / 100
}

/**
 * Estimate tokens for mixed text: one token per CJK code point (byte-level
 * tokenizers do not fall below that for Han text) and 0.3 tokens per remaining
 * non-space character, scaled by a calibration factor and rounded up.
 * @param text - text to price.
 * @param calibration - multiplicative factor for the estimate (1 keeps the
 * conservative default).
 * @returns estimated tokens; 0 for empty text.
 */
export function estimateTextTokens(text: string, calibration = 1): number {
  if (text === '') return 0
  let cjk = 0
  let other = 0
  for (const character of text) {
    const codePoint = character.codePointAt(0) ?? 0
    if (isCjk(codePoint)) cjk += 1
    else if (!/\s/u.test(character)) other += 1
  }
  const factor = calibrationOf(calibration)
  return Math.ceil((cjk + other * 0.3) * factor) + 1
}

/** The shape of a host token meter this plugin will consult when present. */
export interface HostTokenMeter {
  estimateMessage?(message: unknown): unknown
}

/**
 * Build the estimator used everywhere. With a host meter, the larger of the two
 * counts wins so an unknown tokenizer can never make the budget optimistic.
 * @param meter - optional host `ctx.get('tokenMeter')` value.
 * @param calibration - optional calibration factor for the heuristic side.
 * @returns the estimator.
 */
export function createEstimator(meter?: HostTokenMeter | undefined, calibration = 1): TokenEstimator {
  const factor = calibrationOf(calibration)
  const id = factor === 1 ? 'heuristic-cjk-v1' : `heuristic-cjk-v1@${factor}`
  const base = (text: string): number => estimateTextTokens(text, factor)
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
  if (hostEstimate === undefined) return { id, estimate: base }
  return {
    id: `${id}+host-meter`,
    estimate: (text: string): number => Math.max(base(text), hostEstimate(text)),
  }
}

/** One candidate line together with the shorter form it may degrade to. */
export interface PackCandidate {
  /** Full rendering of the record, best first. */
  readonly text: string
  /** One-line rendering used when the full text does not fit; omit to disable. */
  readonly stub?: string
  /** Relevance score of the record, used by the optional decay policy. */
  readonly score?: number
}

/** Packing policies layered on top of the hard budget. */
export interface PackPolicy {
  /**
   * Stop accepting candidates once the next score falls below
   * `bestScore × decay^rank`; 0 (the default) disables the gate.
   */
  readonly scoreDecay?: number
  /** Largest share of the budget one candidate may take (0.05–1); 1 disables the cap. */
  readonly perItemRatio?: number
  /** Largest share of the budget the first candidate may take (0.05–1); 1 disables the cap. */
  readonly firstItemRatio?: number
  /** Render a disclosure footer when candidates were dropped. */
  readonly disclose?: boolean
  /** Footer factory; receives how many candidates were omitted entirely. */
  readonly footer?: (dropped: number) => string
}

/** One rendered block after packing. */
export interface PackedBlock {
  /** Assembled text, empty when nothing fit. */
  readonly text: string
  /** Estimated tokens of {@link text}. */
  readonly tokens: number
  /** Whether at least one line fit. */
  readonly included: boolean
  /** Whether at least one candidate was omitted, stubbed, or shortened. */
  readonly truncated: boolean
  /** Number of candidates not represented at all. */
  readonly skipped: number
  /** Number of candidates accepted (full text or stub). */
  readonly accepted: number
  /** Number of candidates represented by their stub. */
  readonly stubbed: number
  /** Positions in the input list of accepted candidates, in output order. */
  readonly acceptedIndexes: readonly number[]
  /** Positions in the input list of candidates represented by their stub. */
  readonly stubbedIndexes: readonly number[]
  /** Candidates dropped because no rendering fitted the remaining budget. */
  readonly droppedByBudget: number
  /** Candidates dropped by the relevance-decay gate. */
  readonly droppedByScore: number
  /** Whether the first accepted line had to be shortened to fit at all. */
  readonly firstLineTruncated?: boolean
  /** Disclosure line appended to {@link text}, when one was added. */
  readonly footer?: string
}

const ELLIPSIS = '…'

/**
 * Longest prefix of `line` that still fits `budget` when rendered under
 * `header`. Slicing is code-point safe: a surrogate pair is never split, so the
 * model never receives a lone surrogate.
 * @param header - text rendered above the line (may be empty for item caps).
 * @param line - line to shorten.
 * @param budget - token budget for `header + newline + line`.
 * @param estimator - estimator to price with.
 * @param suffix - ellipsis appended to a shortened line.
 * @returns the shortened line, or an empty string when not even one character fits.
 */
export function truncateToBudget(
  header: string,
  line: string,
  budget: number,
  estimator: TokenEstimator,
  suffix = ELLIPSIS,
): string {
  if (line === '' || budget <= 0) return ''
  const characters = [...line]
  const render = (count: number): string => `${header === '' ? '' : `${header}\n`}${characters.slice(0, count).join('')}${suffix}`
  if (estimator.estimate(render(characters.length)) <= budget) return `${line}${suffix}`
  let low = 0
  let high = characters.length
  let best = ''
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    if (middle === 0) {
      low = 1
      continue
    }
    const candidate = characters.slice(0, middle).join('')
    if (estimator.estimate(render(middle)) <= budget) {
      best = `${candidate}${suffix}`
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  return best
}

/** Clamp a ratio into `[minimum, maximum]`, tolerating a missing value. */
function ratioOf(value: number | undefined, fallback: number, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(maximum, Math.max(minimum, value))
}

/**
 * Pack candidate lines under a hard token budget.
 *
 * The accepted set is measured as the complete final text on every step, so the
 * hard budget always holds. A candidate that does not fit is first retried as
 * its stub, then skipped; only the first candidate is shortened in place, so a
 * block is never empty while one hit could still be shown.
 * @param header - fixed first line of the block.
 * @param candidates - rendered candidates, best first.
 * @param budget - maximum tokens for the whole block; 0 inserts nothing.
 * @param estimator - token estimator to use.
 * @param policy - optional per-item, decay, and disclosure policies.
 * @returns the packed block.
 */
export function packCandidates(
  header: string,
  candidates: readonly PackCandidate[],
  budget: number,
  estimator: TokenEstimator,
  policy: PackPolicy = {},
): PackedBlock {
  const empty: PackedBlock = {
    text: '',
    tokens: 0,
    included: false,
    truncated: candidates.length > 0,
    skipped: candidates.length,
    accepted: 0,
    stubbed: 0,
    acceptedIndexes: [],
    stubbedIndexes: [],
    droppedByBudget: 0,
    droppedByScore: 0,
  }
  if (budget <= 0 || candidates.length === 0) return empty
  const headerTokens = estimator.estimate(header)
  if (headerTokens > budget) return empty

  const perItemRatio = ratioOf(policy.perItemRatio, 1, 0.05, 1)
  const itemBudget = Math.max(1, Math.floor(budget * perItemRatio))
  const firstItemRatio = ratioOf(policy.firstItemRatio, 1, 0.05, 1)
  const firstItemBudget = Math.max(1, Math.floor(budget * firstItemRatio))
  const decay = ratioOf(policy.scoreDecay, 0, 0, 0.99)
  const disclose = policy.disclose === true && typeof policy.footer === 'function'
  const bestScore = candidates[0]?.score
  const footerOf = (dropped: number): string => policy.footer?.(dropped) ?? ''
  // Reserve room for the disclosure line up front so the hard budget still
  // holds after it is appended; the worst case is one digit per omitted item.
  const reserved = disclose ? estimator.estimate(footerOf(candidates.length)) : 0
  const contentBudget = Math.max(headerTokens, budget - reserved)

  const accepted: string[] = []
  const acceptedIndexes: number[] = []
  const stubbedIndexes: number[] = []
  let stubbed = 0
  let droppedByBudget = 0
  let droppedByScore = 0
  let trimmed = 0
  let firstLineTruncated = false

  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]
    if (candidate === undefined) continue
    if (decay > 0 && bestScore !== undefined && candidate.score !== undefined && index > 0) {
      if (candidate.score < bestScore * Math.pow(decay, index)) {
        droppedByScore = candidates.length - index
        break
      }
    }

    let line = candidate.text
    const itemCap = index === 0 ? Math.min(itemBudget, firstItemBudget) : itemBudget
    if (estimator.estimate(line) > itemCap) {
      line = truncateToBudget('', line, itemCap, estimator)
      if (line === '') {
        droppedByBudget += 1
        continue
      }
      trimmed += 1
      if (index === 0) firstLineTruncated = true
    }

    const rendered = [...accepted, line].join('\n')
    if (estimator.estimate(`${header}\n${rendered}`) <= contentBudget) {
      accepted.push(line)
      acceptedIndexes.push(index)
      continue
    }

    if (accepted.length === 0) {
      // The best candidate alone overflows: shorten it rather than stubbing or
      // dropping the block. A truncated body still answers "what is this
      // about"; a stub of the only hit would not. The first-item share still
      // applies, so a low firstItemRatio cannot be bypassed here.
      const fallbackBudget = index === 0 ? Math.min(contentBudget, headerTokens + itemCap) : contentBudget
      const shortened = truncateToBudget(header, candidate.text, fallbackBudget, estimator)
      if (shortened !== '') {
        accepted.push(shortened)
        acceptedIndexes.push(index)
        firstLineTruncated = true
        trimmed += 1
        continue
      }
    }

    if (candidate.stub !== undefined && candidate.stub !== '') {
      const stubRendered = [...accepted, candidate.stub].join('\n')
      if (estimator.estimate(`${header}\n${stubRendered}`) <= contentBudget) {
        accepted.push(candidate.stub)
        acceptedIndexes.push(index)
        stubbedIndexes.push(index)
        stubbed += 1
        trimmed += 1
        continue
      }
    }

    droppedByBudget += 1
  }

  if (accepted.length === 0) {
    return {
      ...empty,
      skipped: candidates.length,
      stubbed: 0,
      droppedByBudget: candidates.length - droppedByScore,
      droppedByScore,
    }
  }

  let dropped = candidates.length - accepted.length - droppedByScore
  let footer: string | undefined
  let text = [header, ...accepted].join('\n')
  if (disclose && dropped > 0) {
    let candidateFooter = footerOf(dropped)
    // Trim from the tail until the footer fits; the reservation makes this loop
    // a safety net rather than the common path.
    while (candidateFooter !== '' && accepted.length > 0
      && estimator.estimate(`${header}\n${[...accepted, candidateFooter].join('\n')}`) > budget) {
      accepted.pop()
      const popped = acceptedIndexes.pop()
      if (popped !== undefined && stubbedIndexes[stubbedIndexes.length - 1] === popped) {
        stubbedIndexes.pop()
        stubbed = Math.max(0, stubbed - 1)
      }
      dropped = candidates.length - accepted.length - droppedByScore
      candidateFooter = footerOf(dropped)
    }
    if (accepted.length > 0 && candidateFooter !== '') {
      footer = candidateFooter
      text = [header, ...accepted, footer].join('\n')
    }
  }

  if (accepted.length === 0) {
    return {
      ...empty,
      skipped: candidates.length,
      droppedByBudget: candidates.length - droppedByScore,
      droppedByScore,
    }
  }

  return {
    text,
    tokens: estimator.estimate(text),
    included: true,
    truncated: dropped > 0 || stubbed > 0 || trimmed > 0 || firstLineTruncated,
    skipped: dropped,
    accepted: accepted.length,
    stubbed,
    acceptedIndexes,
    stubbedIndexes,
    droppedByBudget: Math.max(droppedByBudget, dropped - droppedByScore),
    droppedByScore,
    ...firstLineTruncated ? { firstLineTruncated: true } : {},
    ...footer === undefined ? {} : { footer },
  }
}

/**
 * Pack already-rendered lines with no policies. Kept as the plain entry point
 * used by tests and by callers that only have text.
 * @param header - fixed first line of the block.
 * @param lines - rendered lines, best first.
 * @param budget - maximum tokens for the whole block.
 * @param estimator - token estimator.
 * @returns the packed block.
 */
export function packLines(
  header: string,
  lines: readonly string[],
  budget: number,
  estimator: TokenEstimator,
): PackedBlock {
  return packCandidates(header, lines.map(line => ({ text: line })), budget, estimator)
}
