/**
 * Optional enhancement contracts. The base plugin imports nothing heavier than
 * these interfaces; a provider module supplies the model, the transport, and
 * its own caching. A provider is always loaded lazily and must degrade to the
 * lexical path when it fails, times out, or is absent.
 * @module dshmem/providers/types
 */

import type { MemoryKind, MemoryScope } from '../memory/record.js'
import type { MemoryIdentity } from '../memory/scope.js'
import type { RankedCandidate } from '../search/rank.js'

/** One document submitted to a recall channel. */
export interface ChannelDocument {
  readonly id: string
  readonly text: string
}

/**
 * An additional ranked-recall source. Implementations receive already-filtered
 * visible documents and must not widen that set.
 */
export interface RecallChannel {
  /** Channel name reported in fusion diagnostics, such as `vector`. */
  readonly name: string

  /**
   * Rank documents for one query.
   * @param query - normalized query text.
   * @param documents - visible candidate documents.
   * @param signal - cancellation and timeout signal.
   * @returns candidates in descending score order; may be empty.
   */
  rank(query: string, documents: readonly ChannelDocument[], signal: AbortSignal, options?: { readonly minScore?: number; readonly deadlineMs?: number }): Promise<readonly RankedCandidate[]>
}

/** Embedding provider: turns text into vectors. */
export interface VectorProvider {
  /** Stable provider id, used in the embedding cache key. */
  readonly id: string
  /** Embedding dimension, when known; a mismatch invalidates the cache. */
  readonly dimension?: number

  /**
   * Embed a batch of texts.
   * @param texts - texts to embed, in order.
   * @param signal - cancellation signal.
   * @returns one vector per input text.
   */
  embed(texts: readonly string[], signal: AbortSignal): Promise<readonly (readonly number[])[]>
}

/** Everything a distillation provider may read. */
export interface DistillInput {
  readonly sessionId: string
  /** Host-derived identity used only when promotion is explicitly enabled. */
  readonly identity?: MemoryIdentity
  /** Turn number when the host supplied one. */
  readonly turn?: number
  /** Real user input of the finished turn. */
  readonly userText: string
  /** Final assistant text of the finished turn, when one was produced. */
  readonly assistantText?: string
}

/** One candidate fact proposed by a distillation provider. */
export interface DistillCandidate {
  /** The atomic statement to store. */
  readonly content: string
  /** Semantic class; defaults to `fact`. */
  readonly kind?: MemoryKind
  /** Optional promotion target, honored only when distillation promotion is enabled. */
  readonly scope?: MemoryScope
  /** 1–5; defaults to the configured importance. */
  readonly importance?: number
  readonly tags?: readonly string[]
  /** Verbatim excerpt of the input that supports the candidate. Rejected when absent from the input. */
  readonly evidence?: string
}

/** LLM or rule-based distillation provider. */
export interface DistillProvider {
  /** Stable provider id for audit entries. */
  readonly id: string

  /**
   * Propose durable statements from one finished turn.
   * @param input - the turn's attributed text.
   * @param signal - cancellation and timeout signal.
   * @returns candidate statements; may be empty.
   */
  extract(input: DistillInput, signal: AbortSignal): Promise<readonly DistillCandidate[]>
}


