/**
 * Automatic recall decision. Pure apart from the memory service it queries: it
 * finds the fresh user input in an admitted step, asks for budget-trimmed
 * matches, and reports what to inject. The host message is created by the
 * caller, which keeps this module testable without a DSH runtime.
 * @module dshmem/host/prestep
 */

import { normalizeContent } from '../memory/record.js'
import type { MemoryIdentity } from '../memory/scope.js'
import type { MemoryService } from '../memory/service.js'
import type { ResolvedConfig } from '../config.js'
import type { ContentBlock, UserMessageLike } from './types.js'

/** One automatic injection ready to become a message. */
export interface InjectionPlan {
  /** User-message id that owns this injection; the dedupe key. */
  readonly inputId: string
  /** Exact block to inject. */
  readonly text: string
  /** How many memory records the block contains. */
  readonly records: number
  /** Estimated tokens of {@link text}. */
  readonly tokens: number
  /** Digest of the compiled view; recorded in the audit trail. */
  readonly viewId: string
  /** Compact view envelope attached to the injected message source. */
  readonly view: InjectionView
}

/**
 * The view summary carried by the injected message source. Kept structural (the
 * host declarations live in an ambient `declare module` file) so the client
 * half can render it without another round trip.
 */
export interface InjectionView {
  readonly id: string
  readonly limit: number
  readonly used: number
  readonly estimator?: string
  readonly layers?: readonly { readonly name: string; readonly records: number }[]
  readonly diagnostics?: readonly string[]
  readonly dropped?: number
  readonly stubbed?: number
}

/**
 * Concatenate the text blocks of a message.
 * @param content - message content blocks.
 * @returns whitespace-normalized text.
 */
export function textOfContent(content: readonly ContentBlock[] | undefined): string {
  if (content === undefined) return ''
  const parts: string[] = []
  for (const block of content) {
    if (block.type === 'text' && 'text' in block && typeof block.text === 'string') parts.push(block.text)
  }
  return normalizeContent(parts.join('\n'))
}

/**
 * Find the newest genuine user input in a step's messages. Injected context,
 * tool results, and this plugin's own snapshots are skipped, so a tool loop
 * cannot re-trigger recall.
 * @param messages - messages admitted into the step.
 * @returns the user message, or `undefined` when the step carries no fresh input.
 */
export function findUserInput(messages: readonly UserMessageLike[]): UserMessageLike | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message === undefined) continue
    if (message.role !== 'user') continue
    if (message.source?.kind !== 'user') continue
    return message
  }
  return undefined
}

/** Inputs to {@link planInjection}. */
export interface InjectionInput {
  readonly messages: readonly UserMessageLike[]
  readonly identity: MemoryIdentity
  readonly service: MemoryService
  readonly config: ResolvedConfig
  /** Input ids already injected in this session. */
  readonly delivered: ReadonlySet<string>
  /** Cancellation for the current pre-step. */
  readonly signal?: AbortSignal
}

/**
 * Decide whether this step gets a memory snapshot.
 * @param input - admitted messages, identity, service, configuration, and dedupe state.
 * @returns the injection plan, or `undefined` when nothing should be added.
 */
export async function planInjection(input: InjectionInput): Promise<InjectionPlan | undefined> {
  const message = findUserInput(input.messages)
  if (message === undefined) return undefined
  if (input.delivered.has(message.id)) return undefined
  const query = textOfContent(message.content)
  if ([...query].length < 2) return undefined
  const result = await input.service.recall(input.identity, {
    query,
    topK: input.config.injectTopK,
    maxTokens: input.config.injectTokens,
    minScore: input.config.autoRecallMinScore,
    mode: 'inject',
    signal: input.signal,
    ...input.config.autoProfile ? { includeProfile: true, profileTopK: input.config.profileTopK } : {},
  })
  if (result.hits.length === 0 || result.text === '') return undefined
  return {
    inputId: message.id,
    text: result.text,
    records: result.hits.length,
    tokens: result.usage.tokens,
    viewId: result.view.id,
    view: {
      id: result.view.id,
      limit: result.view.budget.limit,
      used: result.view.budget.used,
      estimator: result.view.budget.estimator,
      layers: result.view.layers.map(layer => ({ name: layer.name, records: layer.records })),
      diagnostics: result.view.diagnostics.map(diagnostic => diagnostic.code),
      dropped: result.view.dropped,
      stubbed: result.view.stubbed,
    },
  }
}
