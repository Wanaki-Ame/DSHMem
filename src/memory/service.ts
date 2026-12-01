/**
 * The memory service: one serialized write path, one authoritative in-memory
 * record map, derived per-partition indexes, and the five operations the tools
 * expose. Persistence and presentation are injected so every rule here is
 * testable without a host.
 * @module dshmem/memory/service
 */

import { MemoryError, storeFailure } from './errors.js'
import {
  MEMORY_SCOPES,
  clampCodePoints,
  cleanContent,
  compactRecord,
  createMemoryId,
  expiresAtFrom,
  fingerprintOf,
  isExpired,
  isLive,
  normalizeContent,
  normalizeTags,
  isInvalidated,
} from './record.js'
import type { MemoryKind, MemoryRecord, MemoryScope, MemorySource } from './record.js'
import {
  availabilityOf,
  partitionKeyOf,
  partitionOf,
  readTargets,
  sameTarget,
  scopeSpecificity,
  writeTarget,
} from './scope.js'
import type { MemoryIdentity, ScopeTarget } from './scope.js'
import type { AuditLog } from '../governance/audit.js'
import { selectEvictions } from '../governance/capacity.js'
import type { Eviction } from '../governance/capacity.js'
import { renderMemoryLayers, MAX_INJECTED_CONTENT, MAX_RECALLED_CONTENT } from '../context/block.js'
import type { MemoryBlockLayer } from '../context/block.js'
import { createMemoryView, viewDiagnostic } from '../context/view.js'
import type { MemoryView, MemoryViewDiagnostic, MemoryViewLayer } from '../context/view.js'
import type { TokenEstimator } from '../search/budget.js'
import { PartitionIndex } from '../search/index.js'
import { compareOrderable, jaccard, reciprocalRankFusion } from '../search/rank.js'
import type { RankChannel } from '../search/rank.js'
import { applyQueryAliases, looksLikeProfileIntent, queryFeaturesOf, bigramsOf } from '../search/tokenize.js'
import type { ResolvedConfig } from '../config.js'
import type { RecordStore } from '../storage/store.js'
import type { ChannelDocument, RecallChannel } from '../providers/types.js'
import { decodeCursor, encodeCursor } from './cursor.js'

/** Largest page a single `memory_list` call may return. */
export const MAX_PAGE_SIZE = 100

/** Outcome of a write that may have matched an existing record. */
export type RememberStatus = 'created' | 'existing' | 'existing-metadata-differs'

/** Input to {@link MemoryService.remember}. */
export interface RememberInput {
  readonly content: string
  readonly kind: MemoryKind
  readonly scope?: MemoryScope
  readonly tags?: readonly string[]
  readonly importance?: number
  /** Seconds until expiry; 0 stores without a TTL. */
  readonly ttlSeconds?: number
  readonly source: MemorySource
  readonly sessionId: string
  /** Cancellation from the owning tool or hook. */
  readonly signal?: AbortSignal
}

/** Result of {@link MemoryService.remember}. */
export interface RememberResult {
  readonly status: RememberStatus
  readonly id: string
  readonly rev: number
  readonly scope: MemoryScope
  /** Model-readable notes, such as a near-duplicate warning. */
  readonly warnings: string[]
}

/** Input to {@link MemoryService.recall}. */
export interface RecallInput {
  readonly query: string
  readonly topK?: number
  readonly maxTokens?: number
  readonly scopeFilter?: MemoryScope
  readonly tags?: readonly string[]
  readonly kind?: MemoryKind
  readonly minScore?: number
  /**
   * Rendering intent. An automatic snapshot keeps bodies short because it
   * competes with the user's request; an explicit tool call may show more.
   */
  readonly mode?: 'inject' | 'tool'
  /** Cancellation from the owning tool or hook. */
  readonly signal?: AbortSignal
  /** Include the optional stable profile layer in the same ranked result. */
  readonly includeProfile?: boolean
  /** Maximum stable profile records to add for this recall. */
  readonly profileTopK?: number
}

/** One recall hit. */
export interface MemoryHit {
  readonly id: string
  readonly rev: number
  readonly scope: MemoryScope
  readonly kind: MemoryKind
  readonly importance: number
  readonly content: string
  readonly tags: readonly string[]
  readonly source: MemorySource
  /** Best raw channel score, in that channel's units. */
  readonly score: number
  readonly updatedAt: string
  /** Set when the rendered block could only show this record's stub. */
  readonly stub?: boolean
}

/** Token accounting for one recall result. */
export interface RecallUsage {
  readonly tokens: number
  readonly budget: number
  readonly estimator: string
}

/** Result of {@link MemoryService.recall}. */
export interface RecallResult {
  readonly hits: readonly MemoryHit[]
  /** Exactly the text rendered into the model context, already under budget. */
  readonly text: string
  readonly usage: RecallUsage
  /** Whether matches were dropped by the record cap or the token budget. */
  readonly truncated: boolean
  readonly hasMore: boolean
  /** Number of live candidates considered before ranking. */
  readonly considered: number
  /** Immutable description of the block that was compiled for this call. */
  readonly view: MemoryView
}

/** Input to {@link MemoryService.update}. */
export interface UpdateInput {
  readonly memoryId: string
  readonly expectedRev: number
  readonly content?: string
  readonly tags?: readonly string[]
  readonly importance?: number
  /** Seconds until expiry; 0 clears an existing TTL. */
  readonly ttlSeconds?: number
  /** Revoke the record instead of correcting it. */
  readonly invalidate?: boolean
  readonly invalidReason?: string
  readonly source: MemorySource
  readonly sessionId: string
  /** Cancellation from the owning tool or hook. */
  readonly signal?: AbortSignal
}

/** Result of {@link MemoryService.update}. */
export interface UpdateResult {
  readonly id: string
  readonly rev: number
  readonly scope: MemoryScope
  readonly updatedAt: string
}

/** Input to {@link MemoryService.forget}. */
export interface ForgetInput {
  readonly memoryId: string
  readonly expectedRev: number
  readonly reason?: string
  /** `delete` removes the record; `invalidate` keeps it for audit but hides it. */
  readonly mode?: 'delete' | 'invalidate'
  readonly source: MemorySource
  readonly sessionId: string
  /** Cancellation from the owning tool or hook. */
  readonly signal?: AbortSignal
}

/** Result of {@link MemoryService.forget}. */
export interface ForgetResult {
  readonly status: 'deleted' | 'invalidated' | 'absent'
  readonly id?: string
}

/** Input to {@link MemoryService.list}. */
export interface ListInput {
  readonly scope?: MemoryScope
  readonly tag?: string
  readonly kind?: MemoryKind
  readonly pageSize?: number
  readonly cursor?: string
  readonly includeInvalidated?: boolean
  /** Cancellation from the owning tool. */
  readonly signal?: AbortSignal
}

/** One short list entry. */
export interface ListItem {
  readonly id: string
  readonly rev: number
  readonly scope: MemoryScope
  readonly kind: MemoryKind
  readonly importance: number
  readonly preview: string
  readonly updatedAt: string
  readonly expiresAt?: string
  readonly invalidated: boolean
}

/** Result of {@link MemoryService.list}. */
export interface ListResult {
  readonly items: readonly ListItem[]
  readonly total: number
  readonly nextCursor?: string
}

/** Construction options for {@link MemoryService}. */
export interface MemoryServiceOptions {
  readonly store: RecordStore
  readonly config: ResolvedConfig
  readonly audit: AuditLog
  readonly estimator: TokenEstimator
  /** Extra recall channels, such as a vector provider. */
  readonly channels?: readonly RecallChannel[]
  readonly warn?: (message: string) => void
  readonly now?: () => number
}

/** One user message id already injected in a session. */
const PREVIEW_CHARS = 96

/** Default similarity floor for an explicit recall: any real lexical evidence. */
export const EXPLICIT_MIN_SCORE = 0.05

/** Most recent records compared when flagging a near-duplicate write. */
export const MAX_NEAR_DUPLICATE_SCAN = 200

/**
 * Whether two highly similar texts contradict each other. Without entity
 * linking this is a text heuristic: any high-similarity rewrite counts, and a
 * differing number or negation is decisive.
 */
function conflictsWith(left: string, right: string): boolean {
  if (normalizeContent(left) === normalizeContent(right)) return false
  const numbers = (text: string): string => (text.match(/\d+(?:\.\d+)?/gu) ?? []).sort().join(',')
  if (numbers(left) !== numbers(right)) return true
  return /(?:不|没|无需|\bnot\b|\bnever\b)/iu.test(left) !== /(?:不|没|无需|\bnot\b|\bnever\b)/iu.test(right)
}

/** Durable store of one process. */
export class MemoryService {
  private readonly records = new Map<string, MemoryRecord>()
  private readonly partitions = new Map<string, Set<string>>()
  private readonly index = new PartitionIndex()
  private readonly heat = new Map<string, number>()
  private tail: Promise<unknown> = Promise.resolve()
  private readonly channels: readonly RecallChannel[]
  private readonly now: () => number
  private readonly warn: (message: string) => void
  private closed = false
  private initialized = false

  /** @param options - store, configuration, audit sink, and optional channels. */
  constructor(private readonly options: MemoryServiceOptions) {
    this.channels = options.channels ?? []
    this.now = options.now ?? Date.now
    this.warn = options.warn ?? (() => {})
  }

  /** Load every persisted record once. Safe to call twice. */
  async init(): Promise<void> {
    this.assertOpen()
    if (this.initialized) return
    const loaded = await this.options.store.loadAll()
    const durable = loaded.filter(record => record.scope !== 'session')
    const skippedSession = loaded.length - durable.length
    for (const record of durable) this.rememberInMemory(record)
    this.options.audit.record({
      action: 'list',
      result: 'loaded',
      count: durable.length,
    })
    if (skippedSession > 0) {
      this.warn(`dshmem: ignored ${skippedSession} persisted session record${skippedSession === 1 ? '' : 's'}; session memories are volatile`)
    }
    this.initialized = true
  }

  /** Backend identity, for diagnostics. */
  get backend(): { kind: string; location: string } {
    return { kind: this.options.store.kind, location: this.options.store.location }
  }

  /**
   * Save one atomic memory.
   * @param identity - host-derived caller identity.
   * @param input - statement, kind, and optional scope metadata.
   * @returns the stored record's id and outcome.
   * @throws {MemoryError} `READ_ONLY`, `INVALID_INPUT`, `SCOPE_UNAVAILABLE`, or `CAPACITY_REACHED`.
   */
  async remember(identity: MemoryIdentity, input: RememberInput): Promise<RememberResult> {
    this.assertOpen()
    throwIfAborted(input.signal)
    this.assertWritable()
    const content = this.validateContent(input.content)
    const fingerprint = fingerprintOf(content)
    const availability = availabilityOf(identity, this.options.config.allowGlobal)
    const target = this.resolveWriteTarget(input, identity, availability)
    const tags = normalizeTags(input.tags)
    const importance = this.validateImportance(input.importance)
    const ttlSeconds = this.validateTtl(input.ttlSeconds)
    return this.runExclusive(async () => {
      throwIfAborted(input.signal)
      const nowMs = this.now()
      const partition = partitionOf(target.scope, target.scopeId)
      const existing = this.findByFingerprint(partition, input.kind, fingerprint)
      if (existing !== undefined) {
        const sameMetadata = sameTags(existing.tags, tags)
          && existing.importance === importance
          && sameExpiry(existing.expiresAt, ttlSeconds, nowMs)
        this.options.audit.record({
          action: 'remember',
          result: sameMetadata ? 'existing' : 'existing-metadata-differs',
          recordId: existing.id,
          rev: existing.rev,
          scope: existing.scope,
          source: input.source,
          sessionId: input.sessionId,
        })
        return {
          status: sameMetadata ? 'existing' : 'existing-metadata-differs',
          id: existing.id,
          rev: existing.rev,
          scope: existing.scope,
          warnings: sameMetadata
            ? []
            : ['the same body is already stored with different tags, importance, or TTL; use memory_update to change it'],
        }
      }
      await this.ensureCapacity(target, nowMs)
      const expiresAt = expiresAtFrom(nowMs, ttlSeconds)
      const record: MemoryRecord = {
        id: this.createId(partition),
        rev: 1,
        kind: input.kind,
        scope: target.scope,
        scopeId: target.scopeId,
        content,
        tags,
        importance,
        createdAt: new Date(nowMs).toISOString(),
        updatedAt: new Date(nowMs).toISOString(),
        ...expiresAt === undefined ? {} : { expiresAt },
        source: input.source,
        sourceRef: { sessionId: input.sessionId },
        fingerprint,
      }
      throwIfAborted(input.signal)
      await this.persistPut(record)
      this.options.audit.record({
        action: 'remember',
        result: 'created',
        recordId: record.id,
        rev: record.rev,
        scope: record.scope,
        source: input.source,
        sessionId: input.sessionId,
      })
      const superseded = await this.supersedeConflicts(partition, record)
      return {
        status: 'created',
        id: record.id,
        rev: record.rev,
        scope: record.scope,
        warnings: [
          ...this.nearDuplicateWarnings(partition, record),
          ...superseded.length === 0 ? [] : [`superseded ${superseded.join(', ')}`],
        ],
      }
    })
  }

  /**
   * Rank visible memories for a query and pack them under a token budget.
   * @param identity - host-derived caller identity.
   * @param input - query, filters, and optional caps.
   * @returns packed hits and accounting.
   */
  async recall(identity: MemoryIdentity, input: RecallInput): Promise<RecallResult> {
    this.assertOpen()
    throwIfAborted(input.signal)
    const config = this.options.config
    const query = normalizeContent(input.query)
    if (query === '') throw new MemoryError('INVALID_INPUT', 'query must not be empty')
    const searchQuery = applyQueryAliases(query, this.options.config.queryAliases)
    const availability = availabilityOf(identity, config.allowGlobal)
    const targets = input.scopeFilter === undefined
      ? readTargets(availability)
      : [writeTarget(availability, input.scopeFilter)]
    const nowMs = this.now()
    const partitionFilter = new Set(targets.map(target => partitionOf(target.scope, target.scopeId)))
    const tags = normalizeTags(input.tags)
    const candidates: MemoryRecord[] = []
    for (const record of this.records.values()) {
      if (!partitionFilter.has(partitionOf(record.scope, record.scopeId))) continue
      if (!isLive(record, nowMs)) continue
      if (input.kind !== undefined && record.kind !== input.kind) continue
      if (tags.length > 0 && !tags.every(tag => record.tags.includes(tag))) continue
      candidates.push(record)
    }
    const profileCandidates: MemoryRecord[] = []
    const profileLimit = Math.max(0, Math.min(input.profileTopK ?? config.profileTopK, config.profileTopK))
    if (input.includeProfile === true) {
      const stable = [...this.records.values()]
        .filter(record => partitionFilter.has(partitionOf(record.scope, record.scopeId)))
        .filter(record => isLive(record, nowMs))
        .filter(record => input.kind === undefined || record.kind === input.kind)
        .filter(record => tags.length === 0 || tags.every(tag => record.tags.includes(tag)))
        .filter(record =>
          (record.scope === 'global' && record.kind === 'preference' && record.importance >= 4)
          || (record.scope === 'project' && (record.kind === 'decision' || record.kind === 'lesson') && record.importance >= 4),
        )
        .sort((left, right) => right.importance - left.importance)
      for (const record of stable) {
        profileCandidates.push(record)
      }
    }
    const features = queryFeaturesOf(searchQuery)
    const foldedQuery = searchQuery.toLowerCase()
    const hasFeatures = features.tokens.size > 0 || features.identifiers.size > 0
    const byPartition = new Map<string, MemoryRecord[]>()
    for (const record of candidates) {
      const key = partitionOf(record.scope, record.scopeId)
      const bucket = byPartition.get(key)
      if (bucket === undefined) byPartition.set(key, [record])
      else bucket.push(record)
    }
    const lexical: Array<{ id: string; score: number }> = []
    for (const target of targets) {
      const partition = partitionOf(target.scope, target.scopeId)
      const bucket = byPartition.get(partition)
      if (bucket === undefined) continue
      const index = this.index.get(partition, bucket, target.scope, target.scopeId)
      if (!hasFeatures) {
        // A query too short to produce tokens falls back to a literal scan of
        // the already-folded document text.
        for (const id of index.literalMatches(foldedQuery)) lexical.push({ id, score: 0.6 })
        continue
      }
      const prepared = index.prepare(features, foldedQuery)
      for (const record of bucket) {
        const score = index.scoreQuery(prepared, record.id, config.lexicalMode)
        if (score > 0) lexical.push({ id: record.id, score })
      }
    }
    lexical.sort((left, right) => right.score - left.score || left.id.localeCompare(right.id))
    const rankedChannels: RankChannel[] = [{ name: 'lexical', items: lexical }]
    const lexicalScores = new Map(lexical.map(candidate => [candidate.id, candidate.score]))
    const profileIntent = looksLikeProfileIntent(searchQuery)
    const relevantProfiles = profileCandidates
      .filter(record => profileIntent || (lexicalScores.get(record.id) ?? 0) >= config.profileMinScore)
      .sort((left, right) => (lexicalScores.get(right.id) ?? 0) - (lexicalScores.get(left.id) ?? 0)
        || right.importance - left.importance)
      .slice(0, profileLimit)
    if (relevantProfiles.length > 0) {
      rankedChannels.push({
        name: 'profile',
        items: relevantProfiles.map(record => ({
          id: record.id,
          // Intent-gated profiles are deliberate stable context. Give them a
          // passing channel score after the gate, while ordinary profiles keep
          // their measured lexical score for the normal threshold.
          score: profileIntent ? 0.5 : lexicalScores.get(record.id) ?? 0,
        })),
      })
    }
    const degradedChannels: string[] = []
    if (this.channels.length > 0 && candidates.length > 0) {
      const documents: ChannelDocument[] = [...candidates]
        .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt) || left.id.localeCompare(right.id))
        .map(record => ({ id: record.id, text: `${record.content} ${record.tags.join(' ')}`.trim() }))
      const controller = new AbortController()
      const relayAbort = (): void => controller.abort(input.signal?.reason)
      if (input.signal !== undefined) {
        if (input.signal.aborted) throwAbort(input.signal)
        input.signal.addEventListener('abort', relayAbort, { once: true })
      }
      try {
        for (const channel of this.channels) {
          try {
            throwIfAborted(input.signal)
            const items = await channel.rank(searchQuery, documents, controller.signal, input.mode === 'inject'
          ? { minScore: this.options.config.vector.minScoreInject, deadlineMs: this.options.config.vector.injectTimeoutMs }
          : undefined)
            if (items.length > 0) rankedChannels.push({ name: channel.name, items })
          } catch (error: unknown) {
            if (input.signal?.aborted) throwAbort(input.signal)
            degradedChannels.push(channel.name)
            this.warn(`dshmem: ${channel.name} recall channel degraded: ${error instanceof Error ? error.message : String(error)}`)
          }
        }
      } finally {
        input.signal?.removeEventListener('abort', relayAbort)
      }
    }
    const minScore = input.minScore ?? EXPLICIT_MIN_SCORE
    const fused = reciprocalRankFusion(rankedChannels).filter(candidate => candidate.best >= minScore)
    // A caller may tighten the configured caps, never raise them.
    const topK = Math.max(1, Math.min(input.topK ?? config.toolTopK, config.toolTopK))
    const budget = Math.max(0, Math.min(input.maxTokens ?? config.toolTokens, config.toolTokens))
    const byId = new Map(candidates.map(record => [record.id, record] as const))
    const ranked = fused
      .map(candidate => ({ candidate, record: byId.get(candidate.id) }))
      .filter((entry): entry is { candidate: (typeof fused)[number]; record: MemoryRecord } => entry.record !== undefined)
      .sort((left, right) => {
        const byFusion = right.candidate.rrf - left.candidate.rrf
        if (byFusion !== 0) return byFusion
        return compareOrderable(orderableOf(left.record), orderableOf(right.record))
      })
    // Conflicting memories often score within a hair of each other; inside that
    // band prefer the newer record so an updated fact outranks its stale copy.
    const band = config.recencyBand
    if (band > 0) {
      let start = 0
      while (start < ranked.length) {
        const head = ranked[start]
        if (head === undefined) break
        let end = start + 1
        while (end < ranked.length) {
          const next = ranked[end]
          if (next === undefined || head.candidate.rrf - next.candidate.rrf > band) break
          end += 1
        }
        if (end - start > 1) {
          const window = ranked.slice(start, end).sort((left, right) => {
            // Recency only: equal timestamps keep the original (stable) order.
            const leftTime = Date.parse(left.record.updatedAt)
            const rightTime = Date.parse(right.record.updatedAt)
            return rightTime - leftTime
          })
          for (let offset = 0; offset < window.length; offset += 1) {
            const item = window[offset]
            if (item !== undefined) ranked[start + offset] = item
          }
        }
        start = end
      }
    }
    // Near-identical turns often repeat the same fact; keep the higher-ranked one
    // so the budget reaches different information.
    let ordered = ranked
    let dedupeDropped = 0
    if (config.dedupeHits) {
      const limit = Math.max(topK * 3, 30)
      const kept: typeof ranked = []
      for (const entry of ranked) {
        if (kept.length >= limit) break
        const duplicate = kept.some(other =>
          jaccard(bigramsOf(entry.record.content), bigramsOf(other.record.content)) >= 0.85)
        if (!duplicate) kept.push(entry)
      }
      if (kept.length > 0) ordered = kept
      dedupeDropped = ranked.length - ordered.length
    }
    const cap = config.maxHitsPerSession
    const limited: MemoryRecord[] = []
    const perSession = new Map<string, number>()
    let sessionCapDropped = 0
    for (const entry of ordered) {
      if (limited.length >= topK) break
      const sessionId = entry.record.sourceRef?.sessionId
      if (cap > 0 && sessionId !== undefined) {
        const used = perSession.get(sessionId) ?? 0
        if (used >= cap) {
          sessionCapDropped += 1
          continue
        }
        perSession.set(sessionId, used + 1)
      }
      limited.push(entry.record)
    }
    const bodyLimit = input.mode === 'inject'
      ? MAX_INJECTED_CONTENT
      : Math.min(config.maxContentChars, MAX_RECALLED_CONTENT)
    const scores = new Map(fused.map(candidate => [candidate.id, candidate.best] as const))
    const profileIdSet = new Set(relevantProfiles.map(record => record.id))
    const profileBudget = Math.max(0, Math.min(config.profileTokens, budget))
    const profileRecords = input.includeProfile === true && profileBudget > 0
      ? limited.filter(record => profileIdSet.has(record.id))
      : []
    const recallRecords = limited.filter(record => !profileRecords.includes(record))
    const blockLayers: MemoryBlockLayer[] = []
    if (profileRecords.length > 0) {
      // A pinned layer: it may spend profileTokens beyond the committed header,
      // and the ranked layer below automatically receives the remainder because
      // its absolute limit is still the whole budget.
      blockLayers.push({ records: profileRecords, extraTokens: profileBudget })
    }
    if (recallRecords.length > 0 || blockLayers.length === 0) {
      blockLayers.push({
        records: recallRecords,
        firstMaxChars: config.firstHitChars,
        firstItemRatio: config.firstHitRatio,
      })
    }
    const block = renderMemoryLayers(
      config.header,
      blockLayers,
      budget,
      this.options.estimator,
      bodyLimit,
      config.showDates,
      {
        scores,
        stubChars: config.stubChars,
        disclose: config.discloseTruncation,
        scoreDecay: config.scoreDecay,
      },
    )
    const stubIds = new Set(block.stubbedIds)
    const hits = limited
      .filter(record => block.ids.includes(record.id))
      .map(record => {
        const candidate = fused.find(entry => entry.id === record.id)
        return toHit(record, candidate?.best ?? 0, stubIds.has(record.id))
      })
    for (const hit of hits) this.heat.set(hit.id, (this.heat.get(hit.id) ?? 0) + 1)
    this.options.audit.record({
      action: 'recall',
      result: hits.length > 0 ? 'hit' : 'miss',
      count: hits.length,
      sessionId: identity.sessionId,
      scope: targets.map(target => target.scope).join(','),
    })
    const layers: MemoryViewLayer[] = []
    if (profileRecords.length > 0) {
      layers.push({ name: 'profile', records: block.layerIds[0]?.ids.length ?? 0 })
      layers.push({ name: 'recall', records: block.layerIds[1]?.ids.length ?? 0 })
    } else {
      layers.push({ name: 'recall', records: block.layerIds[0]?.ids.length ?? 0 })
    }
    const diagnostics: MemoryViewDiagnostic[] = []
    if (degradedChannels.length > 0) {
      diagnostics.push(viewDiagnostic('vector-degraded', `recall channels degraded: ${degradedChannels.join(', ')}; lexical results are still complete`))
    }
    if (profileRecords.length > 0 && (block.layers[0]?.dropped ?? 0) > 0) {
      diagnostics.push(viewDiagnostic('profile-budget-capped', `${block.layers[0]?.dropped ?? 0} stable profile record(s) exceeded the ${profileBudget}-token profile allowance`))
    }
    if (block.droppedByBudget > 0) {
      diagnostics.push(viewDiagnostic('budget-dropped', `${block.droppedByBudget} match(es) did not fit the ${budget}-token budget`))
    }
    if (block.stubbed > 0) {
      diagnostics.push(viewDiagnostic('budget-stubbed', `${block.stubbed} match(es) were shown as stubs`))
    }
    const recallLayerIndex = profileRecords.length > 0 ? 1 : 0
    if (block.layers[recallLayerIndex]?.firstLineTruncated === true && hits.length > 0) {
      diagnostics.push(viewDiagnostic('first-hit-capped', 'the first hit body was shortened to fit the budget; raise the budget or lower firstHitRatio to spread it'))
    }
    if (dedupeDropped > 0) {
      diagnostics.push(viewDiagnostic('dedupe-dropped', `${dedupeDropped} near-duplicate hit(s) were folded away`))
    }
    if (sessionCapDropped > 0) {
      diagnostics.push(viewDiagnostic('session-cap-dropped', `${sessionCapDropped} hit(s) exceeded the per-session cap`))
    }
    const profileDropped = input.includeProfile === true ? profileCandidates.length - relevantProfiles.length : 0
    if (profileDropped > 0) {
      diagnostics.push(viewDiagnostic('profile-truncated', `${profileDropped} stable profile record(s) did not enter this view`))
    }
    if (ordered.length > limited.length) {
      diagnostics.push(viewDiagnostic('records-truncated', `${ordered.length - limited.length} ranked record(s) were cut by the hit cap`))
    }
    const view = createMemoryView({
      kind: input.mode === 'inject' ? 'inject' : 'tool',
      query: searchQuery,
      limit: budget,
      used: block.tokens,
      estimator: this.options.estimator.id,
      layers,
      diagnostics,
      dropped: block.skipped,
      stubbed: block.stubbed,
      refs: hits.map(hit => `${hit.id}@${hit.rev}`),
      text: block.text,
    })
    return {
      hits,
      text: block.text,
      usage: { tokens: block.tokens, budget, estimator: this.options.estimator.id },
      truncated: block.truncated || ordered.length > limited.length,
      hasMore: ordered.length > hits.length,
      considered: candidates.length,
      view,
    }
  }

  /**
   * Correct one record in place, or revoke it.
   * @param identity - host-derived caller identity.
   * @param input - target id, expected revision, and the fields to change.
   * @returns the new revision.
   * @throws {MemoryError} `READ_ONLY`, `NOT_FOUND`, `REV_CONFLICT`, or `INVALID_INPUT`.
   */
  async update(identity: MemoryIdentity, input: UpdateInput): Promise<UpdateResult> {
    this.assertOpen()
    throwIfAborted(input.signal)
    this.assertWritable()
    const changes = [input.content, input.tags, input.importance, input.ttlSeconds]
      .filter(value => value !== undefined).length + (input.invalidate === true ? 1 : 0)
    if (changes === 0) {
      throw new MemoryError('INVALID_INPUT', 'memory_update needs at least one of content, tags, importance, ttlSeconds, or invalidate=true')
    }
    const content = input.content === undefined ? undefined : this.validateContent(input.content)
    const tags = input.tags === undefined ? undefined : normalizeTags(input.tags)
    const importance = input.importance === undefined ? undefined : this.validateImportance(input.importance)
    const ttlSeconds = input.ttlSeconds === undefined ? undefined : this.validateTtl(input.ttlSeconds)
    return this.runExclusive(async () => {
      throwIfAborted(input.signal)
      const record = this.requireVisible(identity, input.memoryId)
      this.assertRevision(record, input.expectedRev)
      const nowMs = this.now()
      const next: MemoryRecord = {
        ...record,
        rev: record.rev + 1,
        updatedAt: new Date(nowMs).toISOString(),
        ...content === undefined ? {} : { content, fingerprint: fingerprintOf(content) },
        ...tags === undefined ? {} : { tags },
        ...importance === undefined ? {} : { importance },
        ...ttlSeconds === undefined
          ? {}
          : ttlSeconds === 0
            ? { expiresAt: undefined }
            : { expiresAt: expiresAtFrom(nowMs, ttlSeconds) as string },
        ...input.invalidate === true
          ? { invalidatedAt: new Date(nowMs).toISOString(), invalidReason: clampCodePoints(normalizeContent(input.invalidReason ?? 'invalidated by memory_update'), 200) }
          : {},
      }
      const stored = compactRecord(next)
      if (content !== undefined) {
        const duplicate = this.findByFingerprint(
          partitionOf(record.scope, record.scopeId),
          record.kind,
          stored.fingerprint,
        )
        if (duplicate !== undefined && duplicate.id !== record.id) {
          throw new MemoryError(
            'DUPLICATE_MEMORY',
            `memory ${record.id} would duplicate ${duplicate.id}; update the existing memory or invalidate one of them`,
            { id: record.id, duplicateId: duplicate.id },
          )
        }
      }
      throwIfAborted(input.signal)
      if (isInvalidated(stored)) {
        await this.persistRevoke(stored)
      } else {
        await this.persistPut(stored)
      }
      this.options.audit.record({
        action: 'update',
        result: input.invalidate === true ? 'invalidated' : 'updated',
        recordId: stored.id,
        rev: stored.rev,
        scope: stored.scope,
        source: input.source,
        sessionId: input.sessionId,
      })
      return { id: stored.id, rev: stored.rev, scope: stored.scope, updatedAt: stored.updatedAt }
    })
  }

  /**
   * Delete or revoke one record.
   * @param identity - host-derived caller identity.
   * @param input - target id, expected revision, and mode.
   * @returns what happened; invisible and missing ids both report `absent`.
   * @throws {MemoryError} `READ_ONLY` or `REV_CONFLICT`.
   */
  async forget(identity: MemoryIdentity, input: ForgetInput): Promise<ForgetResult> {
    this.assertOpen()
    throwIfAborted(input.signal)
    this.assertWritable()
    const mode = input.mode ?? 'delete'
    return this.runExclusive(async () => {
      throwIfAborted(input.signal)
      const record = this.findVisible(identity, input.memoryId)
      if (record === undefined) {
        this.options.audit.record({
          action: 'forget',
          result: 'absent',
          recordId: input.memoryId,
          source: input.source,
          sessionId: input.sessionId,
        })
        return { status: 'absent' }
      }
      this.assertRevision(record, input.expectedRev)
      if (mode === 'invalidate') {
        const nowMs = this.now()
        const revoked: MemoryRecord = compactRecord({
          ...record,
          rev: record.rev + 1,
          updatedAt: new Date(nowMs).toISOString(),
          invalidatedAt: new Date(nowMs).toISOString(),
          invalidReason: clampCodePoints(normalizeContent(input.reason ?? 'forgotten'), 200),
        })
        await this.persistRevoke(revoked)
        this.options.audit.record({
          action: 'forget',
          result: 'invalidated',
          recordId: revoked.id,
          rev: revoked.rev,
          scope: revoked.scope,
          source: input.source,
          sessionId: input.sessionId,
        })
        return { status: 'invalidated', id: revoked.id }
      }
      throwIfAborted(input.signal)
      await this.persistDelete(record)
      this.options.audit.record({
        action: 'forget',
        result: 'deleted',
        recordId: record.id,
        rev: record.rev,
        scope: record.scope,
        source: input.source,
        sessionId: input.sessionId,
      })
      return { status: 'deleted', id: record.id }
    })
  }

  /**
   * Browse live records newest first, with an opaque cursor.
   * @param identity - host-derived caller identity.
   * @param input - filters, page size, and cursor.
   * @returns one page plus the total matching count.
   * @throws {MemoryError} `INVALID_INPUT` for a cursor from another filter.
   */
  async list(identity: MemoryIdentity, input: ListInput): Promise<ListResult> {
    this.assertOpen()
    throwIfAborted(input.signal)
    const config = this.options.config
    const availability = availabilityOf(identity, config.allowGlobal)
    const targets = input.scope === undefined
      ? readTargets(availability)
      : [writeTarget(availability, input.scope)]
    const partitionFilter = new Set(targets.map(target => partitionKeyOf(target)))
    const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, input.pageSize ?? config.listPageSize))
    const tag = input.tag === undefined ? undefined : normalizeTags([input.tag])[0]
    const nowMs = this.now()
    const filterKey = `${[...partitionFilter].sort().join(',')}|${tag ?? ''}|${input.kind ?? ''}|${input.includeInvalidated === true}`
    const matching: MemoryRecord[] = []
    for (const record of this.records.values()) {
      if (!partitionFilter.has(partitionKeyOf(record))) continue
      if (isExpired(record, nowMs)) continue
      if (!input.includeInvalidated && isInvalidated(record)) continue
      if (tag !== undefined && !record.tags.includes(tag)) continue
      if (input.kind !== undefined && record.kind !== input.kind) continue
      matching.push(record)
    }
    matching.sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt) || left.id.localeCompare(right.id))
    let start = 0
    if (input.cursor !== undefined && input.cursor !== '') {
      const decoded = decodeCursor(input.cursor)
      if (decoded === undefined || decoded.filter !== filterKey) {
        throw new MemoryError('INVALID_INPUT', 'cursor does not belong to this filter; repeat the call without a cursor')
      }
      const at = matching.findIndex(record => record.id === decoded.id)
      start = at < 0 ? matching.length : at + 1
    }
    const page = matching.slice(start, start + pageSize)
    const nextCursor = start + pageSize < matching.length && page.length > 0
      ? encodeCursor({ id: page[page.length - 1]?.id ?? '', filter: filterKey })
      : undefined
    this.options.audit.record({
      action: 'list',
      result: 'listed',
      count: page.length,
      sessionId: identity.sessionId,
      scope: targets.map(target => target.scope).join(','),
    })
    return {
      items: page.map(record => toListItem(record)),
      total: matching.length,
      ...nextCursor === undefined ? {} : { nextCursor },
    }
  }

  /**
   * Drop every session-scoped record of one session. Called when the session is
   * disposed; session records were never persisted, so this is memory-only.
   * @param sessionId - the disposed session.
   * @returns how many records were removed.
   */
  forgetSession(sessionId: string): number {
    const partition = partitionOf('session', sessionId)
    const ids = this.partitions.get(partition)
    if (ids === undefined) return 0
    const removed = [...ids]
    for (const id of removed) this.dropInMemory(id)
    this.partitions.delete(partition)
    this.index.drop(partition)
    this.options.audit.record({ action: 'session-cleared', result: 'cleared', count: removed.length, sessionId })
    return removed.length
  }

  /** Wait for queued writes to settle. */
  async flush(): Promise<void> {
    await this.tail
  }

  /** Flush and release the backend. */
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await this.flush()
    await this.options.store.close()
  }

  /** Diagnostic snapshot; never includes request or record bodies. */
  stats(): Record<string, unknown> {
    return {
      backend: this.backend,
      records: this.records.size,
      partitions: this.partitions.size,
      builtIndexes: this.index.builtPartitions,
      channels: this.channels.map(channel => channel.name),
      hottest: [...this.heat.entries()].sort((left, right) => right[1] - left[1]).slice(0, 5),
    }
  }

  private assertWritable(): void {
    if (this.options.config.readOnly) {
      throw new MemoryError('READ_ONLY', 'DSHMem is in read-only mode; memory_recall and memory_list still work')
    }
  }

  /** Reject calls racing with plugin teardown before they reach the backend. */
  private assertOpen(): void {
    if (this.closed) throw new MemoryError('CLOSED', 'DSHMem has been closed; reload the plugin before using memory tools')
  }

  private resolveWriteTarget(
    input: RememberInput,
    identity: MemoryIdentity,
    availability: ReturnType<typeof availabilityOf>,
  ): ScopeTarget {
    const scope = input.scope ?? this.options.config.defaultScope
    if (!MEMORY_SCOPES.includes(scope)) {
      throw new MemoryError('INVALID_INPUT', `unknown scope "${String(scope)}"`)
    }
    // Scratch records are conversation-local by construction.
    if (input.kind === 'scratch' && scope !== 'session') {
      throw new MemoryError('INVALID_INPUT', 'kind "scratch" must use scope "session"')
    }
    if (scope === 'project' && availability.project === undefined && input.scope === undefined) {
      throw new MemoryError(
        'SCOPE_UNAVAILABLE',
        'project scope needs a session working directory inside a repository; pass scope:"session" for this conversation only',
        { sessionId: identity.sessionId },
      )
    }
    return writeTarget(availability, scope)
  }

  private validateContent(content: string): string {
    const cleaned = cleanContent(content)
    if (cleaned === '') throw new MemoryError('INVALID_INPUT', 'content must not be empty')
    if ([...cleaned].length > this.options.config.maxContentChars) {
      throw new MemoryError(
        'INVALID_INPUT',
        `content exceeds ${this.options.config.maxContentChars} characters; split it into one statement per call`,
      )
    }
    return cleaned
  }

  private validateImportance(value: number | undefined): number {
    const importance = value ?? this.options.config.defaultImportance
    if (!Number.isInteger(importance) || importance < 1 || importance > 5) {
      throw new MemoryError('INVALID_INPUT', 'importance must be an integer from 1 to 5')
    }
    return importance
  }

  private validateTtl(value: number | undefined): number {
    const ttl = value ?? this.options.config.defaultTtlSeconds
    if (!Number.isInteger(ttl) || ttl < 0) {
      throw new MemoryError('INVALID_INPUT', 'ttlSeconds must be a non-negative integer')
    }
    return ttl
  }

  private findByFingerprint(partition: string, kind: MemoryKind, fingerprint: string): MemoryRecord | undefined {
    const ids = this.partitions.get(partition)
    if (ids === undefined) return undefined
    const nowMs = this.now()
    for (const id of ids) {
      const record = this.records.get(id)
      if (record === undefined || !isLive(record, nowMs)) continue
      if (record.kind === kind && record.fingerprint === fingerprint) return record
    }
    return undefined
  }

  private nearDuplicateWarnings(partition: string, record: MemoryRecord): string[] {
    const ids = this.partitions.get(partition)
    if (ids === undefined) return []
    const own = bigramsOf(record.content)
    const threshold = this.options.config.nearDuplicateThreshold
    const candidates: MemoryRecord[] = []
    for (const id of ids) {
      if (id === record.id) continue
      const other = this.records.get(id)
      if (other === undefined || other.kind !== record.kind || isInvalidated(other)) continue
      candidates.push(other)
    }
    // Bound the scan: a write compares against recent records, not the whole history.
    candidates.sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt) || left.id.localeCompare(right.id))
    const similar: Array<{ id: string; score: number }> = []
    for (const other of candidates.slice(0, MAX_NEAR_DUPLICATE_SCAN)) {
      const score = jaccard(own, bigramsOf(other.content))
      if (score >= threshold) similar.push({ id: other.id, score })
    }
    if (similar.length === 0) return []
    similar.sort((left, right) => right.score - left.score)
    return [
      `stored separately, but it resembles ${similar.slice(0, 3).map(entry => entry.id).join(', ')}; `
      + 'if it supersedes one of those, call memory_update on that id instead',
    ]
  }

  /** Invalidate older live records that this new fact supersedes. */
  private async supersedeConflicts(partition: string, record: MemoryRecord): Promise<string[]> {
    const config = this.options.config
    if (!config.supersedeOnWrite) return []
    const ids = this.partitions.get(partition)
    if (ids === undefined) return []
    const nowMs = this.now()
    const own = bigramsOf(record.content)
    const superseded: string[] = []
    for (const id of ids) {
      if (id === record.id) continue
      const other = this.records.get(id)
      if (other === undefined || isInvalidated(other) || isExpired(other, nowMs)) continue
      if (other.kind !== record.kind) continue
      if (jaccard(own, bigramsOf(other.content)) < config.supersedeThreshold) continue
      if (!conflictsWith(record.content, other.content)) continue
      const revoked: MemoryRecord = compactRecord({
        ...other,
        rev: other.rev + 1,
        updatedAt: new Date(nowMs).toISOString(),
        invalidatedAt: new Date(nowMs).toISOString(),
        invalidReason: `superseded by ${record.id}`,
      })
      await this.persistRevoke(revoked)
      superseded.push(other.id)
    }
    return superseded
  }

  private async ensureCapacity(target: ScopeTarget, nowMs: number): Promise<void> {
    const config = this.options.config
    const partition = partitionKeyOf(target)
    const ids = this.partitions.get(partition)
    if (ids === undefined || ids.size < config.maxRecordsPerScope) return
    if (config.eviction === 'off') {
      throw new MemoryError(
        'CAPACITY_REACHED',
        `scope ${target.scope} is full (${ids.size}/${config.maxRecordsPerScope}); use memory_list and memory_forget to free space`,
        { scope: target.scope, count: ids.size },
      )
    }
    const records = [...ids].map(id => this.records.get(id)).filter((record): record is MemoryRecord => record !== undefined)
    const evictions = selectEvictions(records, nowMs, config.maxRecordsPerScope, 1)
    if (evictions.length === 0) {
      throw new MemoryError(
        'CAPACITY_REACHED',
        `scope ${target.scope} is full (${ids.size}/${config.maxRecordsPerScope}) and holds no expired, revoked, or abandoned scratch records; `
        + 'use memory_list and memory_forget to free space',
        { scope: target.scope, count: ids.size },
      )
    }
    for (const eviction of evictions) await this.evict(eviction)
  }

  private async evict(eviction: Eviction): Promise<void> {
    await this.persistDelete(eviction.record)
    this.options.audit.record({
      action: 'evict',
      result: eviction.reason,
      recordId: eviction.record.id,
      rev: eviction.record.rev,
      scope: eviction.record.scope,
    })
  }

  private requireVisible(identity: MemoryIdentity, id: string): MemoryRecord {
    const record = this.findVisible(identity, id)
    if (record === undefined) {
      throw new MemoryError('NOT_FOUND', `no visible memory with id "${id}"; it may be deleted, expired, revoked, or in another scope`)
    }
    return record
  }

  private findVisible(identity: MemoryIdentity, id: string): MemoryRecord | undefined {
    const record = this.records.get(id)
    if (record === undefined) return undefined
    const availability = availabilityOf(identity, this.options.config.allowGlobal)
    const visible = readTargets(availability).some(target => sameTarget(target, { scope: record.scope, scopeId: record.scopeId }))
    if (!visible) return undefined
    if (!isLive(record, this.now())) return undefined
    return record
  }

  private assertRevision(record: MemoryRecord, expectedRev: number): void {
    if (record.rev !== expectedRev) {
      throw new MemoryError(
        'REV_CONFLICT',
        `memory "${record.id}" is at revision ${record.rev}, not ${expectedRev}; read it again and retry`,
        { id: record.id, currentRev: record.rev },
      )
    }
  }

  private createId(partition: string): string {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const id = createMemoryId()
      if (!this.records.has(id)) return id
    }
    throw new MemoryError('STORE_ERROR', `cannot allocate a unique memory id in ${partition}`)
  }

  /** Persist then publish: a backend failure must leave memory and index untouched. */
  private async persistPut(record: MemoryRecord): Promise<void> {
    if (record.scope !== 'session') {
      try {
        await this.options.store.put(record)
      } catch (error: unknown) {
        if (error instanceof MemoryError) throw error
        throw storeFailure(`cannot persist memory ${record.id}`, error)
      }
    }
    const previous = this.records.get(record.id)
    if (previous !== undefined) this.index.remove(previous)
    this.rememberInMemory(record)
    this.index.add(record)
  }

  private async persistRevoke(record: MemoryRecord): Promise<void> {
    if (record.scope !== 'session') {
      try {
        await this.options.store.put(record)
      } catch (error: unknown) {
        if (error instanceof MemoryError) throw error
        throw storeFailure(`cannot persist memory ${record.id}`, error)
      }
    }
    this.rememberInMemory(record)
    this.index.remove(record)
  }

  private async persistDelete(record: MemoryRecord): Promise<void> {
    if (record.scope !== 'session') {
      try {
        await this.options.store.delete(record.id)
      } catch (error: unknown) {
        if (error instanceof MemoryError) throw error
        throw storeFailure(`cannot delete memory ${record.id}`, error)
      }
    }
    this.dropInMemory(record.id)
  }

  private rememberInMemory(record: MemoryRecord): void {
    this.records.set(record.id, record)
    const partition = partitionKeyOf(record)
    const ids = this.partitions.get(partition)
    if (ids === undefined) this.partitions.set(partition, new Set([record.id]))
    else ids.add(record.id)
  }

  private dropInMemory(id: string): void {
    const record = this.records.get(id)
    if (record === undefined) return
    this.records.delete(id)
    this.partitions.get(partitionKeyOf(record))?.delete(id)
    this.index.remove(record)
    this.heat.delete(id)
  }

  /** Queue one write behind every earlier write, including failed ones. */
  private runExclusive<T>(job: () => Promise<T>): Promise<T> {
    const result = this.tail.then(job, job)
    this.tail = result.then(() => undefined, () => undefined)
    return result
  }
}

/** Whether two tag lists are equal after normalization. */
function sameTags(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((tag, index) => tag === right[index])
}

/** Whether a stored expiry matches the TTL a caller just asked for. */
function sameExpiry(expiresAt: string | undefined, ttlSeconds: number, nowMs: number): boolean {
  if (ttlSeconds === 0) return expiresAt === undefined
  if (expiresAt === undefined) return false
  const delta = Date.parse(expiresAt) - nowMs
  return delta > 0 && Math.abs(delta - ttlSeconds * 1000) <= 2000
}

/** Projection used by the ordering tie-breaks. */
function orderableOf(record: MemoryRecord): { id: string; importance: number; updatedAt: string; specificity: number } {
  return {
    id: record.id,
    importance: record.importance,
    updatedAt: record.updatedAt,
    specificity: scopeSpecificity(record.scope),
  }
}

/** Convert a stored record into one recall hit. */
function toHit(record: MemoryRecord, score: number, stub = false): MemoryHit {
  return {
    id: record.id,
    rev: record.rev,
    scope: record.scope,
    kind: record.kind,
    importance: record.importance,
    content: record.content,
    tags: record.tags,
    source: record.source,
    score: Math.round(score * 1000) / 1000,
    updatedAt: record.updatedAt,
    ...stub ? { stub: true } : {},
  }
}

/** Convert a stored record into one list entry with a bounded preview. */
function toListItem(record: MemoryRecord): ListItem {
  const body = clampCodePoints(record.content, PREVIEW_CHARS)
  return {
    id: record.id,
    rev: record.rev,
    scope: record.scope,
    kind: record.kind,
    importance: record.importance,
    preview: [...record.content].length > PREVIEW_CHARS ? `${body}…` : body,
    updatedAt: record.updatedAt,
    ...record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt },
    invalidated: isInvalidated(record),
  }
}

/** Throw the caller's cancellation reason without converting it into a recall degradation. */
function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted !== true) return
  throwAbort(signal)
}

function throwAbort(signal: AbortSignal): never {
  const reason = signal.reason
  if (reason instanceof Error) throw reason
  throw new DOMException('The memory operation was aborted', 'AbortError')
}







