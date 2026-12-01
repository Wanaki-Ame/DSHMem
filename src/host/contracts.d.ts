/**
 * Ambient declarations for the host modules this plugin imports at runtime.
 *
 * Only the members actually used are declared, with the shapes verified against
 * DSH `0.2.2-rc.3` sources. The runtime modules come from the DSH installation
 * through the host's package routing, so nothing here is bundled.
 */

declare module '@deepseek-ai/dsh-tools' {
  import type { ToolRunContextLike } from '../host/types.js'

  /** One content block returned by a renderer. */
  export interface ToolContentBlock {
    readonly type: string
    readonly text?: string
  }

  /** Author-facing parameter/value schema node (the DSL `defineTool` compiles). */
  export interface ToolParameterSpec {
    readonly type?: 'string' | 'number' | 'integer' | 'boolean' | 'null' | 'array' | 'object' | 'json'
    readonly description?: string
    readonly title?: string
    /** Marks one property of a parameter object as required. */
    readonly required?: true
    readonly enum?: readonly (string | number | boolean | null)[]
    readonly const?: string | number | boolean | null
    readonly items?: ToolParameterSpec
    readonly properties?: Readonly<Record<string, ToolParameterSpec>>
    readonly additionalProperties?: boolean
    readonly oneOf?: readonly ToolParameterSpec[]
    readonly default?: unknown
    readonly examples?: unknown
  }

  /** Output schemas use the same DSL. */
  export type ToolValueSpec = ToolParameterSpec

  type Simplify<T> = { [K in keyof T]: T[K] } & {}
  type RequiredKeys<S> = { [K in keyof S]: S[K] extends { required: true } ? K : never }[keyof S]
  type InferObject<P> = Simplify<
    & { [K in keyof P as P[K] extends { required: true } ? K : never]: InferValue<P[K]> }
    & { [K in keyof P as P[K] extends { required: true } ? never : K]?: InferValue<P[K]> }
  >

  /** Infer the runtime value of one schema node for `execute`/`render` typing. */
  export type InferValue<S> = S extends { oneOf: readonly (infer B)[] }
    ? InferValue<B>
    : S extends { type: 'string' }
      ? S extends { enum: readonly (infer E)[] } ? E : S extends { const: infer C } ? C : string
      : S extends { type: 'integer' | 'number' }
        ? number
        : S extends { type: 'boolean' }
          ? boolean
          : S extends { type: 'null' }
            ? null
            : S extends { type: 'array'; items: infer I }
              ? InferValue<I>[]
              : S extends { type: 'object'; properties: infer P }
                ? InferObject<P>
                : S extends { type: 'object' }
                  ? Record<string, unknown>
                  : unknown

  /** Infer the argument object of an implicit parameter map. */
  export type InferArgs<S> = { [K in keyof S]: S[K] extends { required: true } ? InferValue<S[K]> : never } extends infer R
    ? Simplify<
      & { [K in keyof S as K extends RequiredKeys<S> ? K : never]: InferValue<S[K]> }
      & { [K in keyof S as K extends RequiredKeys<S> ? never : K]?: InferValue<S[K]> }
    >
    : R

  /** A registry-ready tool definition. */
  export interface ToolDefinition {
    readonly name: string
    readonly description: string
    readonly parameters: Readonly<Record<string, unknown>>
    readonly output: unknown
    execute(args: unknown, exec: ToolRunContextLike): Promise<unknown>
  }

  /** Options accepted by `defineTool`. */
  export interface DefineToolOptions<S extends Record<string, ToolParameterSpec>, O extends ToolValueSpec> {
    readonly name: string
    readonly description: string
    readonly parameters: S
    readonly output: {
      readonly schema: O
      /** Pure projection of the validated value into model-facing content. */
      render(args: InferArgs<S>, value: InferValue<O>): readonly ToolContentBlock[]
      presentationMeta?(args: InferArgs<S>, value: InferValue<O>): unknown
    }
    readonly timeoutMs?: number
    readonly deferLoading?: true
    isConcurrencySafe?(args: InferArgs<S>): boolean
    execute(args: InferArgs<S>, exec: ToolRunContextLike): Promise<InferValue<O>>
    presentCall?(args: InferArgs<S>): unknown
    presentResult?(args: InferArgs<S>, result: unknown): unknown
    finalizeContent?(exec: unknown, result: unknown): readonly ToolContentBlock[] | undefined
    projectContent?(exec: unknown, result: unknown): readonly ToolContentBlock[] | undefined
  }

  /** Validate, normalize, and wrap one tool definition. */
  export function defineTool<const S extends Record<string, ToolParameterSpec>, const O extends ToolValueSpec>(
    options: DefineToolOptions<S, O>,
  ): ToolDefinition
}

declare module '@deepseek-ai/dsh-llm' {
  /** One model-facing content block. */
  export interface TextContentBlock {
    readonly type: 'text'
    readonly text: string
  }

  /** Any content block; this plugin only produces text. */
  export type ContentBlock = TextContentBlock | { readonly type: string; readonly [key: string]: unknown }

  /** Snapshot section carried by a `snapshot`-form source. */
  export interface ContextSnapshotSection {
    readonly name: string
    readonly text: string
  }

  /**
   * Compact description of the context view that produced one injection.
   * Attached to the message source so the conversation UI can show what the
   * turn actually read without asking the host for another round trip.
   */
  export interface ContextSnapshotView {
    /** `view:<12 hex>` digest; identical inputs produce an identical id. */
    readonly id: string
    /** Hard token budget for the injected block. */
    readonly limit: number
    /** Estimated tokens actually used. */
    readonly used: number
    /** Estimator identity, so an estimate is never read as a measurement. */
    readonly estimator?: string
    /** Contributing layers in render order. */
    readonly layers?: readonly { readonly name: string; readonly records: number }[]
    /** Documented non-fatal conditions, such as `budget-dropped`. */
    readonly diagnostics?: readonly string[]
    /** Records omitted entirely. */
    readonly dropped?: number
    /** Records shown only as a one-line stub. */
    readonly stubbed?: number
  }

  /**
   * Producer sources, keyed by `kind`. Declaring this plugin's own entries is
   * the documented way to add a source kind.
   */
  export interface MessageSourceMap {
    user: { readonly kind: 'user' }
    /** Memory snapshot injected before an admitted step. */
    dshmem: {
      readonly kind: 'dshmem'
      readonly form: 'snapshot'
      readonly sections: readonly ContextSnapshotSection[]
      /** User-message id that triggered this injection, used for commit dedupe. */
      readonly inputId: string
      /** The compiled view this message carries, for the client turn view. */
      readonly view?: ContextSnapshotView
    }
    /** One-off observation, such as repeated tool failures. */
    'dshmem-observer': {
      readonly kind: 'dshmem-observer'
      readonly form: 'notice'
      readonly summary: string
    }
  }

  /** Any declared message source. */
  export type MessageSource = MessageSourceMap[keyof MessageSourceMap]

  /** A model-visible user message. */
  export interface UserMessage {
    readonly id: string
    readonly role: 'user'
    readonly content: readonly ContentBlock[]
    readonly source: MessageSource
  }

  /** Create one frozen user message with a fresh stable identity. */
  export function createUserMessage(input: {
    readonly content: readonly ContentBlock[]
    readonly source: MessageSource
  }): UserMessage
}

declare module '@deepseek-ai/dsh-storage-domain' {
  /** Record schema accepted by the domain: anything with a validating `parse`. */
  export interface DomainValueSchema<T> {
    parse(value: unknown): T
  }

  /** One declared table. */
  export interface DomainTableSpec {
    readonly valueSchema: DomainValueSchema<unknown>
  }

  /** A validated domain declaration. */
  export interface DomainSpec {
    readonly name: string
    readonly version: number
    readonly layout?: 'single' | 'per-record'
    readonly invalidRecords?: 'backup-and-skip'
    readonly tables: Record<string, DomainTableSpec>
  }

  /** Declare one table with a typed record schema. */
  export function domainTable<K extends string, V>(schema: DomainValueSchema<V>): { readonly valueSchema: DomainValueSchema<V> }

  /** Validate a domain declaration and pin its literal type. */
  export function defineDomain<S extends DomainSpec>(spec: S): S
}

declare module '@deepseek-ai/schemastery' {
  /** One schemastery schema. */
  export interface Schema<T = unknown> {
    /** Attach a default; object schemas accept a partial object. */
    default(value: unknown): Schema<T>
    description(text: string): Schema<T>
    required(): Schema<T>
    /** Mark the field as live-editable. DSH builds its plugin settings form from volatile fields only. */
    volatile(): Schema<T>
    /** Attach a semantic role. `secret` fields are masked in the form and redacted from settings reads. */
    role(role: string, extra?: unknown): Schema<T>
  }

  /** Declare an object schema. */
  export function object<T extends Record<string, unknown>>(shape: { [K in keyof T]: Schema<T[K]> }): Schema<T>
  export function string(): Schema<string>
  export function number(): Schema<number>
  export function boolean(): Schema<boolean>
  export function array<T>(item: Schema<T>): Schema<T[]>
  export function union<T>(items: readonly Schema<T>[]): Schema<T>

  /** The default export is the schema namespace. */
  const z: {
    object: typeof object
    string: typeof string
    number: typeof number
    boolean: typeof boolean
    array: typeof array
    dict<T>(item: Schema<T>): Schema<Record<string, T>>
    union: typeof union
    const<T extends string | number | boolean>(value: T): Schema<T>
  }
  export default z
}
