/**
 * Configuration values are declared once here, resolved once at activation, and
 * read everywhere as {@link ResolvedConfig}. This module is host-free on
 * purpose: the pure core (memory, storage, search, governance) imports it in
 * unit tests without a DSH runtime.
 * @module dshmem/config
 */

/** Where a new memory goes when the caller does not name a scope. */
export type DefaultScope = 'global' | 'project' | 'session'

/** Eviction policy when a partition reaches its capacity. */
export type EvictionPolicy = 'safe' | 'off'

/** Raw configuration, exactly as the profile patch may supply it. */
export interface DshMemConfig {
  /** Master switch. `false` unloads every tool and hook of this plugin. */
  enabled?: boolean
  /** Persistence backend: the DSH storage domain by default, or Markdown/JSON files. */
  storage?: 'markdown' | 'domain' | 'json'
  /** Refuse every write while keeping `memory_recall` and `memory_list` usable. */
  readOnly?: boolean
  /** Scope for a write that omits `scope`. */
  defaultScope?: DefaultScope
  /** Allow the profile-wide `global` scope. Disable when several users share one profile. */
  allowGlobal?: boolean
  /** Inject a memory snapshot before a step that carries a fresh user request. */
  autoRecall?: boolean
  /** Minimum lexical relevance for automatic injection (0–1). */
  autoRecallMinScore?: number
  /** Inject high-confidence global preferences and project decisions separately. */
  autoProfile?: boolean
  /** Most hits kept from one source session (0 disables the cap). */
  maxHitsPerSession?: number
  /** RRF score band within which newer records win (0 disables). */
  recencyBand?: number
  /** Drop near-duplicate hits from one result set. */
  dedupeHits?: boolean
  /** Prefix each injected record with its date (helps temporal questions). */
  showDates?: boolean
  /** Body cap for the top hit; longer bodies keep the answer of long replies. */
  firstHitChars?: number
  /** Largest share of the budget the top hit may take (0.05–1); 1 disables the cap. */
  firstHitRatio?: number
  /** Invalidate older conflicting records when a new fact supersedes them. */
  supersedeOnWrite?: boolean
  /** Similarity above which two texts are considered the same fact. */
  supersedeThreshold?: number
  /** Maximum stable profile records in one automatic snapshot. */
  profileTopK?: number
  /** Token budget reserved for the stable profile block. */
  profileTokens?: number
  /** Minimum lexical relevance for a stable profile record to enter a recall. */
  profileMinScore?: number
  /** Maximum records in one automatic snapshot. */
  injectTopK?: number
  /** Token budget for one automatic snapshot. */
  injectTokens?: number
  /** Maximum records returned by `memory_recall`. */
  toolTopK?: number
  /** Token budget for `memory_recall` results. */
  toolTokens?: number
  /** Preview length of a one-line stub shown when a full body does not fit; 0 disables stubs. */
  stubChars?: number
  /** Append a disclosure line when matches were dropped or stubbed. */
  discloseTruncation?: boolean
  /** Stop packing once the next hit scores below `best × decay^rank`; 0 disables the gate. */
  scoreDecay?: number
  /** Calibration factor for the token estimator: 1 is the conservative default, lower values fill the budget more tightly. */
  tokenCalibration?: number
  /** Default page size for `memory_list`. */
  listPageSize?: number
  /** Maximum Unicode code points accepted as one record body. */
  maxContentChars?: number
  /** Importance assigned when a write omits it. */
  defaultImportance?: number
  /** Records allowed in one scope partition. */
  maxRecordsPerScope?: number
  /** Capacity behavior: reclaim only expired/revoked/scratch entries, or refuse at the limit. */
  eviction?: EvictionPolicy
  /** TTL applied when a write omits `ttlSeconds`; 0 keeps records forever. */
  defaultTtlSeconds?: number
  /** Similarity at or above which a write reports a near-duplicate warning. */
  nearDuplicateThreshold?: number
  /** Lexical ranking mode. Coverage is the calibrated default; BM25 is opt-in. */
  lexicalMode?: 'coverage' | 'bm25'
  /** Optional case-insensitive phrase replacements applied to natural-language queries. */
  queryAliases?: Record<string, string>
  /** Fixed project key; when set, every session of this profile shares one project scope. */
  projectId?: string
  /** Data root for the fallback JSON store (used when the storage domain is unavailable). */
  dataRoot?: string
  /** Fixed header rendered above an injected memory block. */
  header?: string
  /** Optional vector recall channel. */
  vector?: {
    enabled?: boolean
    /** Module specifier exporting a {@link VectorProvider} default. */
    provider?: string
    /** OpenAI-compatible base URL, for example `https://api.openai.com/v1`; enables the built-in provider. */
    baseUrl?: string
    /** Embedding model name for the built-in provider. */
    model?: string
    /** Environment variable that holds the API key; never the key itself. */
    apiKeyEnv?: string
    /** File holding the API key, checked before the environment variable; supports `~/`. */
    apiKeyFile?: string
    /** Inline API key; takes precedence over the file and the environment. Stored in the profile patch. */
    apiKey?: string
    /** Requested vector size; 0 keeps the model default. */
    dimensions?: number
    topK?: number
    timeoutMs?: number
    /** Deadline for auto-injection; the embedding job keeps running in the background. */
    injectTimeoutMs?: number
    /** HTTP requests in flight while embedding (1-5). */
    concurrency?: number
    minScore?: number
    /** Stricter cosine gate for auto-injection; tool recall keeps {@link minScore}. */
    minScoreInject?: number
    /** Most recently updated records embedded per query. */
    maxCandidates?: number
  }
  /** Optional LLM distillation of finished turns. */
  distill?: {
    enabled?: boolean
    /** Allow a provider to explicitly promote evidence-backed candidates beyond session scope. */
    allowPromotion?: boolean
    /** Module specifier exporting a {@link DistillProvider} default. */
    provider?: string
    maxRecords?: number
    timeoutMs?: number
  }
  /** Lightweight audit trail. Never records memory bodies. */
  audit?: {
    enabled?: boolean
    /** JSONL file written in addition to the bounded in-memory ring. */
    path?: string
    maxEntries?: number
  }
  /** Optional observation of repeated tool failures. */
  observe?: {
    toolErrors?: boolean
    threshold?: number
  }
}

/** Fully resolved configuration with every default applied and every range clamped. */
export interface ResolvedConfig {
  enabled: boolean
  /** Chosen persistence backend. */
  storage: 'markdown' | 'domain' | 'json'
  readOnly: boolean
  defaultScope: DefaultScope
  allowGlobal: boolean
  autoRecall: boolean
  autoRecallMinScore: number
  autoProfile: boolean
  maxHitsPerSession: number
  recencyBand: number
  dedupeHits: boolean
  showDates: boolean
  firstHitChars: number
  firstHitRatio: number
  supersedeOnWrite: boolean
  supersedeThreshold: number
  profileTopK: number
  profileTokens: number
  profileMinScore: number
  injectTopK: number
  injectTokens: number
  toolTopK: number
  toolTokens: number
  stubChars: number
  discloseTruncation: boolean
  scoreDecay: number
  tokenCalibration: number
  listPageSize: number
  maxContentChars: number
  defaultImportance: number
  maxRecordsPerScope: number
  eviction: EvictionPolicy
  defaultTtlSeconds: number
  nearDuplicateThreshold: number
  lexicalMode: 'coverage' | 'bm25'
  queryAliases: Readonly<Record<string, string>>
  projectId?: string
  dataRoot?: string
  header: string
  vector: {
    enabled: boolean
    provider: string
    baseUrl: string
    model: string
    apiKeyEnv: string
    apiKeyFile: string
    apiKey: string
    dimensions: number
    topK: number
    timeoutMs: number
    injectTimeoutMs: number
    concurrency: number
    minScore: number
    minScoreInject: number
    maxCandidates: number
  }
  distill: {
    enabled: boolean
    allowPromotion: boolean
    provider: string
    maxRecords: number
    timeoutMs: number
  }
  audit: {
    enabled: boolean
    path: string
    maxEntries: number
  }
  observe: {
    toolErrors: boolean
    threshold: number
  }
}

/** Built-in defaults; the loader applies these again through the Config schema. */
export const DEFAULTS: ResolvedConfig = {
  enabled: true,
  storage: 'domain',
  readOnly: false,
  defaultScope: 'project',
  allowGlobal: true,
  autoRecall: true,
  autoRecallMinScore: 0.28,
  autoProfile: false,
  maxHitsPerSession: 0,
  recencyBand: 0,
  dedupeHits: true,
  showDates: false,
  firstHitChars: 900,
  firstHitRatio: 1,
  supersedeOnWrite: false,
  supersedeThreshold: 0.7,
  profileTopK: 1,
  profileTokens: 128,
  profileMinScore: 0.15,
  injectTopK: 4,
  injectTokens: 512,
  toolTopK: 8,
  toolTokens: 800,
  stubChars: 40,
  discloseTruncation: true,
  scoreDecay: 0,
  tokenCalibration: 1,
  listPageSize: 20,
  maxContentChars: 1000,
  defaultImportance: 3,
  maxRecordsPerScope: 2000,
  eviction: 'safe',
  defaultTtlSeconds: 0,
  nearDuplicateThreshold: 0.7,
  lexicalMode: 'coverage',
  queryAliases: {},
  header: '【记忆参考】',
  vector: {
    enabled: false,
    provider: '',
    baseUrl: '',
    model: 'text-embedding-3-small',
    apiKeyEnv: 'DSHMEM_EMBEDDING_KEY',
    apiKeyFile: '',
    apiKey: '',
    dimensions: 0,
    topK: 8,
    timeoutMs: 300000,
    injectTimeoutMs: 6000,
    concurrency: 5,
    minScore: 0.45,
    minScoreInject: 0.6,
    maxCandidates: 200,
  },
  distill: {
    enabled: false,
    allowPromotion: false,
    provider: '',
    maxRecords: 3,
    timeoutMs: 20_000,
  },
  audit: {
    enabled: false,
    path: '',
    maxEntries: 500,
  },
  observe: {
    toolErrors: false,
    threshold: 3,
  },
}

/** Clamp `value` into `[min, max]`; non-finite input falls back to `fallback`. */
function clamp(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

/** Read one optional boolean without letting a truthy string enable a feature. */
function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/** Read one optional string, trimming it and rejecting non-strings. */
function text(value: unknown, fallback: string): string {
  return typeof value === 'string' ? value.trim() : fallback
}

/** A live (`volatile`) config value as Cordis hands it to a plugin. */
interface VolatileLike {
  get(): unknown
  set(value: unknown): void
}

/**
 * Deeply unwrap `volatile` config values. DSH marks config fields volatile so
 * the settings form can edit them, and Cordis then passes `Volatile` wrappers
 * instead of plain values; this project snapshots its configuration at
 * activation, so it reads through the wrappers once.
 * @param value - raw configuration, possibly wrapped.
 * @returns the same shape with plain values.
 */
function plain<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(item => plain(item)) as unknown as T
  const record = value as unknown as Record<string, unknown> & Partial<VolatileLike>
  if (typeof record.get === 'function' && typeof record.set === 'function') {
    return plain((record.get as () => unknown).call(value) as T)
  }
  const out: Record<string, unknown> = {}
  for (const [key, child] of Object.entries(record)) out[key] = plain(child)
  return out as T
}

/**
 * Apply defaults, clamp numeric ranges, and reject values that would break a
 * scope. Called once at activation; tools and hooks read the result per call.
 * @param raw - configuration supplied by the profile patch, possibly with
 * `volatile` wrappers from the settings service.
 * @returns the resolved configuration.
 * @throws when `defaultScope` or `eviction` names an unsupported value.
 */
export function resolveConfig(raw: DshMemConfig | undefined): ResolvedConfig {
  const input: DshMemConfig = plain(raw ?? {})
  const defaultScope = input.defaultScope ?? DEFAULTS.defaultScope
  if (defaultScope !== 'global' && defaultScope !== 'project' && defaultScope !== 'session') {
    throw new TypeError(`dshmem: defaultScope must be global, project, or session (got ${String(defaultScope)})`)
  }
  const eviction = input.eviction ?? DEFAULTS.eviction
  if (eviction !== 'safe' && eviction !== 'off') {
    throw new TypeError(`dshmem: eviction must be safe or off (got ${String(eviction)})`)
  }
  const vector = input.vector ?? {}
  const distill = input.distill ?? {}
  const audit = input.audit ?? {}
  const observe = input.observe ?? {}
  const projectId = text(input.projectId, '')
  const dataRoot = text(input.dataRoot, '')
  const queryAliases: Record<string, string> = {}
  if (typeof input.queryAliases === 'object' && input.queryAliases !== null) {
    for (const [rawKey, rawValue] of Object.entries(input.queryAliases)) {
      const key = text(rawKey, '').normalize('NFKC').toLowerCase()
      const value = text(rawValue, '').normalize('NFKC').toLowerCase()
      if (key !== '' && value !== '' && key !== value && key.length <= 80 && value.length <= 200) queryAliases[key] = value
      if (Object.keys(queryAliases).length >= 128) break
    }
  }
  const lexicalMode = input.lexicalMode ?? DEFAULTS.lexicalMode
  if (lexicalMode !== 'coverage' && lexicalMode !== 'bm25') {
    throw new TypeError(`dshmem: lexicalMode must be coverage or bm25 (got ${String(lexicalMode)})`)
  }
  return {
    enabled: bool(input.enabled, DEFAULTS.enabled),
    storage: input.storage === 'domain' || input.storage === 'json' || input.storage === 'markdown'
      ? input.storage
      : DEFAULTS.storage,
    readOnly: bool(input.readOnly, DEFAULTS.readOnly),
    defaultScope,
    allowGlobal: bool(input.allowGlobal, DEFAULTS.allowGlobal),
    autoRecall: bool(input.autoRecall, DEFAULTS.autoRecall),
    autoRecallMinScore: clamp(input.autoRecallMinScore, 0, 1, DEFAULTS.autoRecallMinScore),
    autoProfile: bool(input.autoProfile, DEFAULTS.autoProfile),
    maxHitsPerSession: Math.floor(clamp(input.maxHitsPerSession, 0, 10, DEFAULTS.maxHitsPerSession)),
    recencyBand: clamp(input.recencyBand, 0, 0.5, DEFAULTS.recencyBand),
    dedupeHits: bool(input.dedupeHits, DEFAULTS.dedupeHits),
    showDates: bool(input.showDates, DEFAULTS.showDates),
    firstHitChars: Math.floor(clamp(input.firstHitChars, 120, 4000, DEFAULTS.firstHitChars)),
    firstHitRatio: Math.round(clamp(input.firstHitRatio, 0.05, 1, DEFAULTS.firstHitRatio) * 100) / 100,
    supersedeOnWrite: bool(input.supersedeOnWrite, DEFAULTS.supersedeOnWrite),
    supersedeThreshold: clamp(input.supersedeThreshold, 0.5, 0.99, DEFAULTS.supersedeThreshold),
    profileTopK: Math.floor(clamp(input.profileTopK, 1, 10, DEFAULTS.profileTopK)),
    profileTokens: Math.floor(clamp(input.profileTokens, 0, 512, DEFAULTS.profileTokens)),
    profileMinScore: clamp(input.profileMinScore, 0, 1, DEFAULTS.profileMinScore),
    injectTopK: Math.floor(clamp(input.injectTopK, 1, 20, DEFAULTS.injectTopK)),
    injectTokens: Math.floor(clamp(input.injectTokens, 0, 8192, DEFAULTS.injectTokens)),
    toolTopK: Math.floor(clamp(input.toolTopK, 1, 50, DEFAULTS.toolTopK)),
    toolTokens: Math.floor(clamp(input.toolTokens, 0, 16_384, DEFAULTS.toolTokens)),
    stubChars: Math.floor(clamp(input.stubChars, 0, 200, DEFAULTS.stubChars)),
    discloseTruncation: bool(input.discloseTruncation, DEFAULTS.discloseTruncation),
    scoreDecay: Math.round(clamp(input.scoreDecay, 0, 0.95, DEFAULTS.scoreDecay) * 100) / 100,
    tokenCalibration: Math.round(clamp(input.tokenCalibration, 0.3, 1.5, DEFAULTS.tokenCalibration) * 100) / 100,
    listPageSize: Math.floor(clamp(input.listPageSize, 1, 100, DEFAULTS.listPageSize)),
    maxContentChars: Math.floor(clamp(input.maxContentChars, 16, 8000, DEFAULTS.maxContentChars)),
    defaultImportance: Math.floor(clamp(input.defaultImportance, 1, 5, DEFAULTS.defaultImportance)),
    maxRecordsPerScope: Math.floor(clamp(input.maxRecordsPerScope, 1, 100_000, DEFAULTS.maxRecordsPerScope)),
    eviction,
    defaultTtlSeconds: Math.floor(clamp(input.defaultTtlSeconds, 0, 315_360_000, DEFAULTS.defaultTtlSeconds)),
    nearDuplicateThreshold: clamp(input.nearDuplicateThreshold, 0.5, 0.999, DEFAULTS.nearDuplicateThreshold),
    lexicalMode,
    queryAliases,
    ...projectId === '' ? {} : { projectId },
    ...dataRoot === '' ? {} : { dataRoot },
    header: text(input.header, DEFAULTS.header) || DEFAULTS.header,
    vector: {
      enabled: bool(vector.enabled, DEFAULTS.vector.enabled),
      provider: text(vector.provider, DEFAULTS.vector.provider),
      baseUrl: text(vector.baseUrl, DEFAULTS.vector.baseUrl),
      model: text(vector.model, DEFAULTS.vector.model),
      apiKeyEnv: text(vector.apiKeyEnv, DEFAULTS.vector.apiKeyEnv),
      apiKeyFile: text(vector.apiKeyFile, DEFAULTS.vector.apiKeyFile),
      apiKey: text(vector.apiKey, DEFAULTS.vector.apiKey),
      dimensions: Math.floor(clamp(vector.dimensions, 0, 4096, DEFAULTS.vector.dimensions)),
      topK: Math.floor(clamp(vector.topK, 1, 50, DEFAULTS.vector.topK)),
      timeoutMs: Math.floor(clamp(vector.timeoutMs, 100, 600_000, DEFAULTS.vector.timeoutMs)),
      injectTimeoutMs: Math.floor(clamp(vector.injectTimeoutMs, 500, 120_000, DEFAULTS.vector.injectTimeoutMs)),
      concurrency: Math.min(5, Math.max(1, Math.floor(clamp(vector.concurrency, 1, 5, DEFAULTS.vector.concurrency)))),
      minScore: clamp(vector.minScore, 0, 1, DEFAULTS.vector.minScore),
      minScoreInject: clamp(vector.minScoreInject, 0, 1, DEFAULTS.vector.minScoreInject),
      maxCandidates: Math.floor(clamp(vector.maxCandidates, 1, 5000, DEFAULTS.vector.maxCandidates)),
    },
    distill: {
      enabled: bool(distill.enabled, DEFAULTS.distill.enabled),
      allowPromotion: bool(distill.allowPromotion, DEFAULTS.distill.allowPromotion),
      provider: text(distill.provider, DEFAULTS.distill.provider),
      maxRecords: Math.floor(clamp(distill.maxRecords, 1, 10, DEFAULTS.distill.maxRecords)),
      timeoutMs: Math.floor(clamp(distill.timeoutMs, 1000, 120_000, DEFAULTS.distill.timeoutMs)),
    },
    audit: {
      enabled: bool(audit.enabled, DEFAULTS.audit.enabled),
      path: text(audit.path, DEFAULTS.audit.path),
      maxEntries: Math.floor(clamp(audit.maxEntries, 10, 10_000, DEFAULTS.audit.maxEntries)),
    },
    observe: {
      toolErrors: bool(observe.toolErrors, DEFAULTS.observe.toolErrors),
      threshold: Math.floor(clamp(observe.threshold, 1, 20, DEFAULTS.observe.threshold)),
    },
  }
}









