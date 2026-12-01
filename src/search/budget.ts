/**
 * Token accounting and budget packing.
 *
 * The invariant this module keeps is simple and worth stating: **a block is
 * measured as the exact text that will be shown, never as the sum of its
 * parts**. Every candidate is priced together with the text already committed —
 * the header, earlier layers, and earlier lines — so protocol overhead can never
 * push a block over budget.
 *
 * Around that invariant the packer applies four policies that a pure
 * fill-to-the-cap greedy loop cannot express:
 *
 * - ordered layers, each with its own allowance, so a "profile" layer can be
 *   pinned while the ranked layer only gets what is left;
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
 * factor for deployments that know their tokenizer; the default factor of 1
 * keeps the historical, safety-first behaviour.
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
  /** Largest share of a layer's allowance one candidate may take (0.05–1); 1 disables the cap. */
  readonly perItemRatio?: number
  /** Default first-candidate share for layers that do not set their own. */
  readonly firstItemRatio?: number
  /** Render a disclosure footer when candidates were dropped. */
  readonly disclose?: boolean
  /** Footer factory; receives how many candidates were omitted entirely. */
  readonly footer?: (dropped: number) => string
}

/**
 * One ordered block of candidates packed under its own allowance.
 *
 * `extraTokens` is relative: the layer may use that many tokens **beyond** the
 * text already committed by the header and earlier layers. That is what makes a
 * pinned layer possible — the profile layer gets a fixed allowance, and the
 * ranked layer's absolute limit stays the total budget, so it automatically
 * receives exactly the remainder.
 */
export interface PackLayer {
  readonly candidates: readonly PackCandidate[]
  /** Additional tokens this layer may spend; omitted means "whatever is left". */
  readonly extraTokens?: number
  /** First-candidate share for this layer; defaults to the policy value. */
  readonly firstItemRatio?: number
}

/** Per-layer result: positions are local to that layer. */
export interface PackedLayer {
  readonly acceptedIndexes: readonly number[]
  readonly stubbedIndexes: readonly number[]
  /** Candidates represented in this layer's text. */
  readonly accepted: number
  /** Candidates from this layer omitted entirely. */
  readonly dropped: number
  /** Candidates shown only as a stub. */
  readonly stubbed: number
  /** Whether this layer's first accepted line had to be shortened. */
  readonly firstLineTruncated?: boolean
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
  /** Positions in a single-layer input; concatenated for multi-layer blocks. */
  readonly acceptedIndexes: readonly number[]
  /** Positions (per layer) of candidates represented by their stub. */
  readonly stubbedIndexes: readonly number[]
  /** Candidates dropped because no rendering fitted the remaining budget. */
  readonly droppedByBudget: number
  /** Candidates dropped by the relevance-decay gate. */
  readonly droppedByScore: number
  /** Whether the first accepted line had to be shortened to fit at all. */
  readonly firstLineTruncated?: boolean
  /** Disclosure line appended to {@link text}, when one was added. */
  readonly footer?: string
  /** Per-layer accounting, in input order. */
  readonly layers: readonly PackedLayer[]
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
    if (estimator.estimate(render(middle)) <= budget) {
      best = `${characters.slice(0, middle).join('')}${suffix}`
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

/** Join committed text with new lines without introducing a leading newline. */
function joinText(prefix: string, lines: readonly string[]): string {
  if (lines.length === 0) return prefix
  return prefix === '' ? lines.join('\n') : `${prefix}\n${lines.join('\n')}`
}

/** Mutable state of one layer pass. */
interface LayerPass {
  readonly lines: string[]
  readonly acceptedIndexes: number[]
  readonly stubbedIndexes: number[]
  stubbed: number
  droppedByBudget: number
  droppedByScore: number
  trimmed: number
  firstLineTruncated: boolean
}

/** Pack one layer into `prefix`, never exceeding `absoluteLimit` tokens. */
function packLayer(
  prefix: string,
  candidates: readonly PackCandidate[],
  absoluteLimit: number,
  estimator: TokenEstimator,
  perItemRatio: number,
  firstItemRatio: number,
  scoreDecay: number,
): LayerPass {
  const pass: LayerPass = {
    lines: [],
    acceptedIndexes: [],
    stubbedIndexes: [],
    stubbed: 0,
    droppedByBudget: 0,
    droppedByScore: 0,
    trimmed: 0,
    firstLineTruncated: false,
  }
  if (candidates.length === 0) return pass
  if (absoluteLimit <= 0) {
    pass.droppedByBudget = candidates.length
    return pass
  }
  const prefixTokens = estimator.estimate(prefix)
  const allowance = Math.max(1, absoluteLimit - prefixTokens)
  const itemBudget = Math.max(1, Math.floor(allowance * perItemRatio))
  const firstItemBudget = Math.max(1, Math.floor(allowance * firstItemRatio))
  const bestScore = candidates[0]?.score

  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]
    if (candidate === undefined) continue
    if (scoreDecay > 0 && bestScore !== undefined && candidate.score !== undefined && index > 0
      && candidate.score < bestScore * Math.pow(scoreDecay, index)) {
      pass.droppedByScore = candidates.length - index
      break
    }

    let line = candidate.text
    const itemCap = index === 0 ? Math.min(itemBudget, firstItemBudget) : itemBudget
    if (estimator.estimate(line) > itemCap) {
      line = truncateToBudget('', line, itemCap, estimator)
      if (line === '') {
        pass.droppedByBudget += 1
        continue
      }
      pass.trimmed += 1
      if (index === 0) pass.firstLineTruncated = true
    }

    if (estimator.estimate(joinText(prefix, [...pass.lines, line])) <= absoluteLimit) {
      pass.lines.push(line)
      pass.acceptedIndexes.push(index)
      continue
    }

    if (pass.acceptedIndexes.length === 0) {
      // The best candidate alone overflows: shorten it rather than stubbing or
      // dropping the block. A truncated body still answers "what is this
      // about"; a stub of the only hit would not. The first-item share still
      // applies, so a low firstItemRatio cannot be bypassed here.
      const fallbackLimit = index === 0 ? Math.min(absoluteLimit, prefixTokens + itemCap) : absoluteLimit
      const shortened = truncateToBudget(prefix, candidate.text, fallbackLimit, estimator)
      if (shortened !== '') {
        pass.lines.push(shortened)
        pass.acceptedIndexes.push(index)
        pass.firstLineTruncated = true
        pass.trimmed += 1
        continue
      }
    }

    if (candidate.stub !== undefined && candidate.stub !== ''
      && estimator.estimate(joinText(prefix, [...pass.lines, candidate.stub])) <= absoluteLimit) {
      pass.lines.push(candidate.stub)
      pass.acceptedIndexes.push(index)
      pass.stubbedIndexes.push(index)
      pass.stubbed += 1
      pass.trimmed += 1
      continue
    }

    pass.droppedByBudget += 1
  }
  return pass
}

/**
 * Pack ordered layers under one hard token budget.
 *
 * Each layer may spend `extraTokens` beyond the text already committed, so a
 * pinned layer consumes a fixed slice and the next layer gets exactly the
 * remainder. The whole block is re-measured on every accepted line, so the hard
 * budget holds across layers, including the disclosure footer.
 * @param header - fixed first line of the block.
 * @param layers - ordered candidate layers.
 * @param budget - maximum tokens for the whole block; 0 inserts nothing.
 * @param estimator - token estimator to use.
 * @param policy - optional per-item, decay, and disclosure policies.
 * @returns the packed block with per-layer accounting.
 */
export function packLayers(
  header: string,
  layers: readonly PackLayer[],
  budget: number,
  estimator: TokenEstimator,
  policy: PackPolicy = {},
): PackedBlock {
  const totalCandidates = layers.reduce((sum, layer) => sum + layer.candidates.length, 0)
  const empty: PackedBlock = {
    text: '',
    tokens: 0,
    included: false,
    truncated: totalCandidates > 0,
    skipped: totalCandidates,
    accepted: 0,
    stubbed: 0,
    acceptedIndexes: [],
    stubbedIndexes: [],
    droppedByBudget: 0,
    droppedByScore: 0,
    layers: layers.map(layer => ({
      acceptedIndexes: [],
      stubbedIndexes: [],
      accepted: 0,
      dropped: layer.candidates.length,
      stubbed: 0,
    })),
  }
  if (budget <= 0 || layers.length === 0 || totalCandidates === 0) return empty
  const headerTokens = estimator.estimate(header)
  if (headerTokens > budget) return empty

  const perItemRatio = ratioOf(policy.perItemRatio, 1, 0.05, 1)
  const decay = ratioOf(policy.scoreDecay, 0, 0, 0.99)
  const disclose = policy.disclose === true && typeof policy.footer === 'function'
  const footerOf = (dropped: number): string => policy.footer?.(dropped) ?? ''
  // Reserve room for the disclosure line up front so the hard budget still
  // holds after it is appended; the worst case is one digit per omitted item.
  const reserved = disclose ? estimator.estimate(footerOf(totalCandidates)) : 0
  const cap = Math.max(headerTokens, budget - reserved)

  let prefix = header
  const passes: LayerPass[] = []
  for (const layer of layers) {
    const allowance = layer.extraTokens === undefined
      ? cap
      : Math.min(cap, estimator.estimate(prefix) + Math.max(0, layer.extraTokens))
    const pass = packLayer(
      prefix,
      layer.candidates,
      allowance,
      estimator,
      perItemRatio,
      ratioOf(layer.firstItemRatio ?? policy.firstItemRatio, 1, 0.05, 1),
      decay,
    )
    passes.push(pass)
    prefix = joinText(prefix, pass.lines)
  }

  const acceptedOf = (): number => passes.reduce((sum, pass) => sum + pass.lines.length, 0)
  const droppedByScore = passes.reduce((sum, pass) => sum + pass.droppedByScore, 0)
  const droppedByBudget = passes.reduce((sum, pass) => sum + pass.droppedByBudget, 0)
  const stubbed = passes.reduce((sum, pass) => sum + pass.stubbed, 0)
  const trimmed = passes.reduce((sum, pass) => sum + pass.trimmed, 0)
  const firstLineTruncated = passes.some(pass => pass.firstLineTruncated)

  if (acceptedOf() === 0) {
    return {
      ...empty,
      skipped: totalCandidates,
      droppedByBudget: totalCandidates - droppedByScore,
      droppedByScore,
    }
  }

  let dropped = totalCandidates - acceptedOf() - droppedByScore
  let footer: string | undefined
  let text = prefix
  if (disclose && dropped > 0) {
    let candidateFooter = footerOf(dropped)
    // Trim from the tail until the footer fits; the reservation makes this loop
    // a safety net rather than the common path.
    while (candidateFooter !== '' && acceptedOf() > 0
      && estimator.estimate(`${joinText(header, passes.flatMap(pass => pass.lines))}\n${candidateFooter}`) > budget) {
      let popped = false
      for (let index = passes.length - 1; index >= 0; index -= 1) {
        const pass = passes[index]
        if (pass === undefined || pass.lines.length === 0) continue
        pass.lines.pop()
        const accepted = pass.acceptedIndexes.pop()
        if (accepted !== undefined && pass.stubbedIndexes[pass.stubbedIndexes.length - 1] === accepted) {
          pass.stubbedIndexes.pop()
          pass.stubbed = Math.max(0, pass.stubbed - 1)
        }
        popped = true
        break
      }
      if (!popped) break
      dropped = totalCandidates - acceptedOf() - droppedByScore
      candidateFooter = footerOf(dropped)
    }
    const finalText = joinText(header, passes.flatMap(pass => pass.lines))
    if (acceptedOf() > 0 && candidateFooter !== '') {
      footer = candidateFooter
      text = `${finalText}\n${footer}`
    }
  }

  if (acceptedOf() === 0) {
    return {
      ...empty,
      skipped: totalCandidates,
      droppedByBudget: totalCandidates - droppedByScore,
      droppedByScore,
    }
  }

  return {
    text,
    tokens: estimator.estimate(text),
    included: true,
    truncated: dropped > 0 || stubbed > 0 || trimmed > 0 || firstLineTruncated,
    skipped: dropped,
    accepted: acceptedOf(),
    stubbed,
    acceptedIndexes: passes.flatMap(pass => pass.acceptedIndexes),
    stubbedIndexes: passes.flatMap(pass => pass.stubbedIndexes),
    droppedByBudget: Math.max(droppedByBudget, dropped - droppedByScore),
    droppedByScore,
    ...firstLineTruncated ? { firstLineTruncated: true } : {},
    ...footer === undefined ? {} : { footer },
    layers: passes.map((pass, index) => ({
      acceptedIndexes: pass.acceptedIndexes,
      stubbedIndexes: pass.stubbedIndexes,
      accepted: pass.lines.length,
      dropped: (layers[index]?.candidates.length ?? 0) - pass.lines.length,
      stubbed: pass.stubbed,
      ...pass.firstLineTruncated ? { firstLineTruncated: true } : {},
    })),
  }
}

/**
 * Pack one flat candidate list. Thin wrapper over {@link packLayers} kept for
 * callers that have no layering.
 * @param header - fixed first line of the block.
 * @param candidates - rendered candidates, best first.
 * @param budget - maximum tokens for the whole block.
 * @param estimator - token estimator.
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
  return packLayers(header, [{ candidates }], budget, estimator, policy)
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
