/**
 * Structural views of the DSH host surfaces this plugin uses. They are declared
 * here — not imported from `@deepseek-ai/*` type packages — so the plugin
 * compiles from a checkout with no host packages installed, while the runtime
 * still imports the real host modules (the profile resolves them from the DSH
 * installation).
 * @module dshmem/host/types
 */

/** One model-facing text block. */
export interface TextBlock {
  readonly type: 'text'
  readonly text: string
}

/** Any content block; this plugin only produces text. */
export type ContentBlock = TextBlock | { readonly type: string }

/** Producer-declared message source, as stored on a committed `user/message`. */
export interface MessageSourceLike {
  readonly kind: string
  readonly form?: string
  readonly sections?: readonly { readonly name: string; readonly text: string }[]
  /** Present on this plugin's snapshots: the user-message id that triggered the injection. */
  readonly inputId?: string
  /** Present on this plugin's notices. */
  readonly summary?: string
}

/** A model-visible user message. */
export interface UserMessageLike {
  readonly id: string
  readonly role: 'user'
  readonly content: readonly ContentBlock[]
  readonly source: MessageSourceLike
}

/** Session identity and metadata the plugin reads. */
export interface SessionLike {
  readonly id: string
  readonly header: { readonly cwd?: string }
  /** Current log length; only used for diagnostics. */
  readonly seq: number
}

/** Agent surface the plugin reads. */
export interface AgentLike {
  readonly session: SessionLike
  /** Queue model-facing context for a later step without waking the agent. */
  inject?(message: UserMessageLike): void
}

/** The subset of `ctx.logger` this plugin uses. */
export interface LoggerLike {
  debug?(message: string): void
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

/** A registered tool definition. */
export interface ToolDefinitionLike {
  readonly name: string
}

/** The tools registry surface. */
export interface ToolsLike {
  register(definition: ToolDefinitionLike): () => void
}

/** A committed session event, as delivered to `session/event` observers. */
export interface SessionEventLike {
  readonly type: string
  readonly seq: number
  readonly time: number
  readonly data: unknown
}

/** Payload of the `agent/pre-step` waterfall. */
export interface PreStepPayload {
  readonly agent: AgentLike
  readonly messages: readonly UserMessageLike[]
  readonly turn: number
  readonly step: number
  readonly signal: AbortSignal
}

/** Decision returned by an `agent/pre-step` listener. */
export type PreStepDecision =
  | { readonly kind: 'reject' }
  | { readonly kind: 'enter'; readonly messages: UserMessageLike[]; readonly startsRequestSeries?: true }

/** Payload of `agent/turn-stopping`. */
export interface TurnStoppingPayload {
  readonly agent: AgentLike
  readonly turn: number
  readonly signal: AbortSignal
}

/** Completion notice for one tool call. */
export interface ToolResultLike {
  readonly isError: boolean
  readonly error?: { readonly message?: string }
  readonly content?: readonly ContentBlock[]
}

/** Execution identity passed to `tools/result` observers. */
export interface ToolExecutionLike {
  readonly name: string
  readonly callId: string
  readonly agent?: AgentLike
}

/** Listener options accepted by `ctx.on`. */
export interface ListenerOptions {
  readonly prepend?: boolean
}

/** A table handle from the storage domain. */
export interface StorageTableLike<T> {
  get(key: string): T | undefined
  entries(): IterableIterator<[string, T]>
  keys(): IterableIterator<string>
  readonly size: number
  put(key: string, value: T): Promise<void>
  delete(key: string): Promise<boolean>
  deleteMany(keys: readonly string[]): Promise<number>
  update(key: string, update: (current: T) => T): Promise<T>
}

/** One record schema accepted by the storage domain. */
export interface StorageRecordSchema<T> {
  parse(value: unknown): T
}

/** One declared table. */
export interface StorageTableSpec {
  readonly valueSchema: StorageRecordSchema<unknown>
}

/** A domain declaration accepted by `ctx.storageDomain.open`. */
export interface StorageDomainSpec {
  readonly name: string
  readonly version: number
  readonly layout?: 'single' | 'per-record'
  readonly invalidRecords?: 'backup-and-skip'
  readonly tables: Record<string, StorageTableSpec>
}

/** An opened domain. */
export interface StorageDomainLike {
  readonly name: string
  table(name: string): StorageTableLike<unknown>
  close(): Promise<void>
}

/** The storage-domain facility exposed as `ctx.storageDomain`. */
export interface StorageDomainFacilityLike {
  open(spec: StorageDomainSpec): Promise<StorageDomainLike>
}

/**
 * The plugin context surface. Cordis supplies far more; these are the members
 * this plugin actually calls, so a fake context in a test satisfies it too.
 */
export interface HostContext {
  readonly logger: LoggerLike
  readonly tools: ToolsLike
  /** Look up an optional service by name. */
  get(name: string): unknown
  on(event: 'agent/pre-step', listener: (payload: PreStepPayload, next: () => Promise<PreStepDecision>) => Promise<PreStepDecision>, options?: ListenerOptions): () => void
  on(event: 'agent/turn-stopping', listener: (payload: TurnStoppingPayload) => void | Promise<void>, options?: ListenerOptions): () => void
  on(event: 'session/event', listener: (session: SessionLike, event: SessionEventLike) => void, options?: ListenerOptions): () => void
  on(event: 'session/flush', listener: (session: SessionLike) => void | Promise<void>, options?: ListenerOptions): () => void
  on(event: 'session/disposed', listener: (session: SessionLike) => void, options?: ListenerOptions): () => void
  on(event: 'tools/result', listener: (exec: ToolExecutionLike, result: ToolResultLike) => void, options?: ListenerOptions): () => void
  /** Register a cleanup with this context's lifetime. */
  effect(callback: () => void | (() => void | Promise<void>)): unknown
}

/** Execution context handed to a tool body. */
export interface ToolRunContextLike {
  readonly callId: string
  readonly name: string
  readonly arguments: unknown
  readonly agent?: AgentLike
  readonly signal: AbortSignal
}
