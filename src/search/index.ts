/**
 * In-memory inverted index over one scope partition. Postings answer "which
 * record ids mention this token"; document features answer IDF-weighted
 * coverage. The index is derived state: dropping and rebuilding it from the
 * record map must always yield the same answers.
 * @module dshmem/search/index
 */

import type { MemoryRecord } from '../memory/record.js'
import { partitionOf } from '../memory/scope.js'
import { featuresOf } from './tokenize.js'
import type { TextFeatures } from './tokenize.js'

/** Per-record features retained beside the postings. */
interface DocumentEntry {
  readonly tokens: ReadonlySet<string>
  readonly identifiers: ReadonlySet<string>
  readonly tags: ReadonlySet<string>
  /** Case-folded searchable text, used only for one-character literal queries. */
  readonly folded: string
  readonly tokenCount: number
}

/** One indexed record's searchable projection. */
export interface IndexableRecord {
  readonly id: string
  readonly content: string
  readonly tags: readonly string[]
}

/** Query weights computed once per partition, so scoring is one pass per record. */
export interface PreparedQuery {
  readonly tokens: ReadonlyArray<{ readonly token: string; readonly weight: number }>
  readonly total: number
  readonly identifiers: readonly string[]
  readonly text: string
}

/** Lexical index for one partition. */
export class LexicalIndex {
  private readonly postings = new Map<string, Set<string>>()
  private readonly documents = new Map<string, DocumentEntry>()
  private readonly idfCache = new Map<string, number>()

  /** Number of indexed records. */
  get size(): number {
    return this.documents.size
  }

  /** Index (or re-index) one record, replacing its previous features. */
  add(record: IndexableRecord): void {
    this.remove(record.id)
    const searchable = `${record.content} ${record.tags.join(' ')}`
    const features = featuresOf(searchable)
    const tags = new Set(record.tags.map(tag => tag.toLowerCase()))
    this.documents.set(record.id, {
      tokens: features.tokens,
      identifiers: features.identifiers,
      tags,
      folded: searchable.normalize('NFKC').toLowerCase(),
      tokenCount: features.tokens.size,
    })
    for (const token of features.tokens) this.postingFor(token).add(record.id)
    for (const identifier of features.identifiers) this.postingFor(identifier).add(record.id)
    this.idfCache.clear()
  }

  /** Remove one record from every posting list. */
  remove(id: string): void {
    const previous = this.documents.get(id)
    if (previous === undefined) return
    this.documents.delete(id)
    for (const token of previous.tokens) this.dropPosting(token, id)
    for (const identifier of previous.identifiers) this.dropPosting(identifier, id)
    this.idfCache.clear()
  }

  /**
   * Inverse document frequency of one token within this partition, cached until
   * the partition changes.
   * @param token - query token.
   * @returns `ln(1 + (N + 1) / (df + 1))`, always positive.
   */
  idf(token: string): number {
    const cached = this.idfCache.get(token)
    if (cached !== undefined) return cached
    const df = this.postings.get(token)?.size ?? 0
    const value = Math.log(1 + (this.documents.size + 1) / (df + 1))
    this.idfCache.set(token, value)
    return value
  }

  /**
   * Precompute query token weights against this partition.
   * @param features - features of the query text.
   * @param query - normalized query text, used for the tag substring bonus.
   * @returns the weights shared by every record score.
   */
  prepare(features: TextFeatures, query: string): PreparedQuery {
    const tokens: Array<{ token: string; weight: number }> = []
    let total = 0
    for (const token of features.tokens) {
      const weight = this.idf(token)
      tokens.push({ token, weight })
      total += weight
    }
    return { tokens, total, identifiers: [...features.identifiers], text: query }
  }

  /**
   * IDF-weighted query coverage with exact-match bonuses.
   *
   * Coverage is the share of query weight the record contains, so a long record
   * does not lose to a short one merely for being long. The square-root-like
   * compression keeps a long natural-language question from being punished for
   * its filler words, while a single incidental common gram still stays well
   * below the automatic-injection threshold. Exact identifiers and tags add a
   * bounded bonus because they are the strongest evidence a lexical matcher has.
   * @param query - weights prepared once for this partition.
   * @param id - candidate record id.
   * @returns relevance in `[0, 1]`.
   */
  scoreQuery(query: PreparedQuery, id: string, mode: 'coverage' | 'bm25' = 'coverage'): number {
    if (mode === 'bm25') return this.scoreBm25(query, id)
    const document = this.documents.get(id)
    if (document === undefined) return 0
    if (query.total === 0 && query.identifiers.length === 0) return 0
    let matched = 0
    for (const entry of query.tokens) {
      if (document.tokens.has(entry.token)) matched += entry.weight
    }
    let score = query.total === 0 ? 0 : Math.pow(matched / query.total, 0.6) * 0.8
    for (const identifier of query.identifiers) {
      if (document.identifiers.has(identifier)) score += 0.18
    }
    // A tag that appears verbatim in the query is an intent signal.
    for (const tag of document.tags) {
      if (tag.length >= 2 && query.text.includes(tag)) {
        score += 0.25
        break
      }
    }
    return Math.min(1, score)
  }

  /** Binary-term BM25-style score normalized to the same `[0, 1]` range. */
  private scoreBm25(query: PreparedQuery, id: string): number {
    const document = this.documents.get(id)
    if (document === undefined) return 0
    const averageLength = [...this.documents.values()]
      .reduce((sum, entry) => sum + entry.tokenCount, 0) / Math.max(1, this.documents.size)
    const k1 = 1.2
    const b = 0.75
    let matched = 0
    let maximum = 0
    for (const entry of query.tokens) {
      const df = this.postings.get(entry.token)?.size ?? 0
      const idf = Math.log(1 + (this.documents.size - df + 0.5) / (df + 0.5))
      const documentWeight = (k1 + 1)
        / (1 + k1 * (1 - b + b * document.tokenCount / Math.max(1, averageLength)))
      maximum += idf * (k1 + 1)
      if (document.tokens.has(entry.token)) matched += idf * documentWeight
    }
    let score = maximum === 0 ? 0 : (matched / maximum) * 0.9
    for (const identifier of query.identifiers) {
      if (document.identifiers.has(identifier)) score += 0.18
    }
    for (const tag of document.tags) {
      if (tag.length >= 2 && query.text.includes(tag)) {
        score += 0.25
        break
      }
    }
    return Math.min(1, score)
  }

  /**
   * Records whose text literally contains the folded query. This is the only
   * path for a query too short to produce tokens (a single CJK character), and
   * it needs no per-record allocation because each document already keeps its
   * folded text.
   * @param foldedQuery - normalized, lowercased query text.
   * @returns matching record ids.
   */
  literalMatches(foldedQuery: string): string[] {
    if (foldedQuery === '') return []
    const ids: string[] = []
    for (const [id, document] of this.documents) {
      if (document.folded.includes(foldedQuery)) ids.push(id)
    }
    return ids
  }

  private postingFor(token: string): Set<string> {
    let posting = this.postings.get(token)
    if (posting === undefined) {
      posting = new Set()
      this.postings.set(token, posting)
    }
    return posting
  }

  private dropPosting(token: string, id: string): void {
    const posting = this.postings.get(token)
    if (posting === undefined) return
    posting.delete(id)
    if (posting.size === 0) this.postings.delete(token)
  }
}

/** Lazily built indexes, one per partition. */
export class PartitionIndex {
  private readonly indexes = new Map<string, LexicalIndex>()

  /**
   * Return the index for one partition, building it from the supplied records
   * the first time it is needed.
   * @param partition - partition key from {@link partitionOf}.
   * @param build - iterable of every persisted record; only matching records are indexed.
   * @param scope - scope level; combined with `scopeId` to filter the build set.
   * @param scopeId - partition identity.
   * @returns the index, which the caller may then query.
   */
  get(
    partition: string,
    build: Iterable<MemoryRecord>,
    scope: MemoryRecord['scope'],
    scopeId: string,
  ): LexicalIndex {
    const existing = this.indexes.get(partition)
    if (existing !== undefined) return existing
    const created = new LexicalIndex()
    for (const record of build) {
      if (record.scope === scope && record.scopeId === scopeId) created.add(record)
    }
    this.indexes.set(partition, created)
    return created
  }

  /**
   * Update every built index that contains the record's id.
   * @param record - inserted or replaced record.
   */
  add(record: MemoryRecord): void {
    const index = this.indexes.get(partitionOf(record.scope, record.scopeId))
    index?.add(record)
  }

  /**
   * Remove the record from its partition index, when one is built.
   * @param record - removed record.
   */
  remove(record: MemoryRecord): void {
    this.indexes.get(partitionOf(record.scope, record.scopeId))?.remove(record.id)
  }

  /** Drop one partition index, forcing a rebuild on next use. */
  drop(partition: string): void {
    this.indexes.delete(partition)
  }

  /** Drop every index. */
  clear(): void {
    this.indexes.clear()
  }

  /** Number of built indexes, for diagnostics and tests. */
  get builtPartitions(): number {
    return this.indexes.size
  }
}
