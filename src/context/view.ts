/**
 * The context view: one immutable description of what a recall or an
 * automatic injection actually put in front of the model.
 *
 * The plugin keeps its own single store, so a view here is not a multi-source
 * composition — it is an auditable envelope around one compiled block. It
 * answers four questions without re-deriving anything at call time:
 *
 * - which budget was applied, and by which estimator;
 * - which layers contributed (`profile`, `recall`) and how many records each;
 * - what was dropped, stubbed, or degraded on the way;
 * - which exact records (id and revision) the block refers to.
 *
 * `id` is a digest of those inputs plus the rendered text, so two runs of the
 * same query against the same store and policy produce the same id, and any
 * change — a revision, a budget, a dropped record — produces a different one.
 * That is what makes the view usable as a dedupe key, an audit id, and a
 * regression-test fixture at once.
 * @module dshmem/context/view
 */

import { createHash } from 'node:crypto'

/** How a view was produced. */
export type MemoryViewKind = 'inject' | 'tool'

/** Documented diagnostic codes; tests and the UI may rely on these strings. */
export type MemoryViewDiagnosticCode =
  | 'vector-degraded'
  | 'budget-dropped'
  | 'budget-stubbed'
  | 'first-hit-capped'
  | 'profile-budget-capped'
  | 'dedupe-dropped'
  | 'session-cap-dropped'
  | 'profile-truncated'
  | 'records-truncated'

/** One warning attached to a view. Messages never contain record bodies. */
export interface MemoryViewDiagnostic {
  readonly code: MemoryViewDiagnosticCode
  readonly message: string
}

/** Token accounting actually applied to one view. */
export interface MemoryViewBudget {
  /** Hard limit in estimated tokens. */
  readonly limit: number
  /** Estimated tokens of the rendered block. */
  readonly used: number
  /** Estimator identity, so an estimate is never read as a measurement. */
  readonly estimator: string
}

/** One contributing layer of a view. */
export interface MemoryViewLayer {
  /** `profile` for the stable layer, `recall` for the ranked hits. */
  readonly name: string
  /** Records from this layer represented in the block. */
  readonly records: number
}

/** Immutable description of one compiled context block. */
export interface MemoryView {
  /** `view:<12 hex>` digest; stable for identical inputs. */
  readonly id: string
  readonly kind: MemoryViewKind
  readonly budget: MemoryViewBudget
  readonly layers: readonly MemoryViewLayer[]
  readonly diagnostics: readonly MemoryViewDiagnostic[]
  /** Records omitted entirely. */
  readonly dropped: number
  /** Records shown only as a stub. */
  readonly stubbed: number
}

/** Inputs hashed into {@link MemoryView.id}. */
export interface MemoryViewInput {
  readonly kind: MemoryViewKind
  readonly query: string
  readonly limit: number
  readonly used: number
  readonly estimator: string
  readonly layers: readonly MemoryViewLayer[]
  readonly diagnostics: readonly MemoryViewDiagnostic[]
  readonly dropped: number
  readonly stubbed: number
  /** `id@rev` references of every record the block represents, in order. */
  readonly refs: readonly string[]
  /** Exact rendered text; included so a rendering change changes the id. */
  readonly text: string
}

/** Digest helper: stable JSON of the fields that define a view. */
function digestOf(input: MemoryViewInput): string {
  const payload = JSON.stringify({
    v: 1,
    kind: input.kind,
    query: input.query,
    limit: input.limit,
    used: input.used,
    estimator: input.estimator,
    layers: input.layers.map(layer => [layer.name, layer.records]),
    diagnostics: input.diagnostics.map(diagnostic => diagnostic.code),
    dropped: input.dropped,
    stubbed: input.stubbed,
    refs: input.refs,
    text: input.text,
  })
  return createHash('sha256').update(payload, 'utf8').digest('hex').slice(0, 12)
}

/**
 * Build the immutable view envelope for one compiled block.
 * @param input - what was selected, priced, dropped, and rendered.
 * @returns a frozen view with a stable id.
 */
export function createMemoryView(input: MemoryViewInput): MemoryView {
  return Object.freeze({
    id: `view:${digestOf(input)}`,
    kind: input.kind,
    budget: Object.freeze({ limit: input.limit, used: input.used, estimator: input.estimator }),
    layers: Object.freeze(input.layers.map(layer => Object.freeze({ ...layer }))) as readonly MemoryViewLayer[],
    diagnostics: Object.freeze(input.diagnostics.map(diagnostic => Object.freeze({ ...diagnostic }))) as readonly MemoryViewDiagnostic[],
    dropped: input.dropped,
    stubbed: input.stubbed,
  })
}

/**
 * Serialize one diagnostic without leaking record bodies. Kept in this module so
 * call sites cannot drift in wording.
 * @param code - documented code.
 * @param message - short, body-free explanation.
 * @returns the diagnostic.
 */
export function viewDiagnostic(code: MemoryViewDiagnosticCode, message: string): MemoryViewDiagnostic {
  return { code, message }
}
