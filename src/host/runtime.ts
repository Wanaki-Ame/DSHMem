/**
 * Host wiring: tool registration, the pre-step injection, lifecycle cleanup,
 * repeated-failure observation, and the turn-ending distillation hand-off. All
 * per-session state lives here and dies with the session.
 * @module dshmem/host/runtime
 */

import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { fingerprintOf } from '../memory/record.js'
import type { MemoryService } from '../memory/service.js'
import type { AuditLog } from '../governance/audit.js'
import type { ResolvedConfig } from '../config.js'
import type { Distiller } from '../providers/distill.js'
import { createMemoryTools } from '../tools/definitions.js'
import type { IdentityResolver } from './identity.js'
import { findUserInput, planInjection, textOfContent } from './prestep.js'
import type {
  HostContext,
  SessionEventLike,
  SessionLike,
  ToolExecutionLike,
  ToolResultLike,
} from './types.js'

/** Per-session scratch state. Never persisted; disposed with the session. */
interface SessionState {
  /** User-message ids whose memory snapshot was committed. */
  readonly deliveredInputs: Set<string>
  /** Latest real user text, for distillation. */
  userText: string
  /** Latest assistant text of the same turn, for distillation. */
  assistantText: string
  /** Turn that produced {@link userText}. */
  turn?: number
  /** Repeated tool-failure counts keyed by `tool|fingerprint`. */
  readonly errorCounts: Map<string, number>
  /** Fingerprints already turned into a notice. */
  readonly noticed: Set<string>
}

/** Largest number of remembered input ids per session. */
const MAX_DELIVERED_INPUTS = 64

/** Collaborators the runtime needs. */
export interface MemoryRuntimeOptions {
  readonly ctx: HostContext
  readonly config: ResolvedConfig
  readonly service: MemoryService
  readonly audit: AuditLog
  readonly resolver: IdentityResolver
  /** Present only when a distillation provider was configured and loaded. */
  readonly distiller?: Distiller
}

/** Owns every hook and tool registration of one plugin activation. */
export class MemoryRuntime {
  private readonly sessions = new Map<string, SessionState>()
  private readonly activeSessions = new Set<string>()
  private disposed = false

  /** @param options - context, configuration, service, audit, and optional distiller. */
  constructor(private readonly options: MemoryRuntimeOptions) {}

  /** Register the five memory tools. */
  registerTools(): void {
    const tools = createMemoryTools({
      service: this.options.service,
      resolver: this.options.resolver,
      config: this.options.config,
    })
    for (const tool of tools) this.options.ctx.tools.register(tool)
  }

  /** Install every lifecycle listener. */
  installHooks(): void {
    const { ctx } = this.options

    ctx.on('agent/pre-step', async (payload, next) => {
      const decision = await next()
      if (decision.kind === 'reject' || payload.signal.aborted) return decision
      const state = this.stateFor(payload.agent.session.id)
      this.activeSessions.add(payload.agent.session.id)
      const userInput = findUserInput(decision.messages)
      if (userInput !== undefined) {
        state.userText = textOfContent(userInput.content)
        state.assistantText = ''
        state.turn = payload.turn
      }
      if (!this.options.config.autoRecall) return decision
      try {
        const plan = await planInjection({
          messages: decision.messages,
          identity: this.options.resolver.resolve(payload.agent),
          service: this.options.service,
          config: this.options.config,
          delivered: state.deliveredInputs,
          signal: payload.signal,
        })
        if (plan === undefined) return decision
        const message = createUserMessage({
          content: [{ type: 'text', text: plan.text }],
          source: {
            kind: 'dshmem',
            form: 'snapshot',
            sections: [{ name: 'dshmem', text: plan.text }],
            inputId: plan.inputId,
            view: plan.view,
          },
        })
        this.options.audit.record({
          action: 'inject',
          result: 'injected',
          count: plan.records,
          sessionId: payload.agent.session.id,
          viewId: plan.viewId,
        })
        return { ...decision, messages: [...decision.messages, message] }
      } catch (error: unknown) {
        // Recall is an enhancement: a failure must never block the step.
        this.options.ctx.logger.warn(`dshmem: automatic recall skipped: ${describe(error)}`)
        return decision
      }
    }, { prepend: true })

    ctx.on('session/event', (session, event) => {
      this.activeSessions.add(session.id)
      this.observeSessionEvent(session, event)
    })

    ctx.on('agent/turn-stopping', ({ agent, turn }) => {
      const distiller = this.options.distiller
      if (distiller === undefined) return
      const state = this.sessions.get(agent.session.id)
      if (state === undefined || state.userText === '') return
      distiller.submit({
        sessionId: agent.session.id,
        turn,
        userText: state.userText,
        identity: this.options.resolver.resolve(agent),
        ...state.assistantText === '' ? {} : { assistantText: state.assistantText },
      })
    })

    ctx.on('tools/result', (exec, result) => {
      this.observeToolResult(exec, result)
    })

    ctx.on('session/flush', async () => {
      await this.options.service.flush()
      await this.options.audit.flush()
    })

    ctx.on('session/disposed', (session) => {
      this.dropSession(session)
    })
  }

  /** Stop accepting work, wait for the distiller and the service, release the store. */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.sessions.clear()
    this.activeSessions.clear()
    await this.options.distiller?.close()
    await this.options.audit.flush()
    await this.options.service.close()
  }

  private observeSessionEvent(session: SessionLike, event: SessionEventLike): void {
    if (event.type === 'user/message') {
      const data = asRecord(event.data)
      const source = asRecord(data?.['source'])
      const kind = source?.['kind']
      if (kind === 'dshmem') {
        const inputId = source?.['inputId']
        if (typeof inputId === 'string' && inputId !== '') {
          const state = this.stateFor(session.id)
          state.deliveredInputs.add(inputId)
          while (state.deliveredInputs.size > MAX_DELIVERED_INPUTS) {
            const oldest = state.deliveredInputs.values().next()
            if (oldest.done === true) break
            state.deliveredInputs.delete(oldest.value)
          }
        }
        return
      }
      if (kind === 'user') {
        const state = this.stateFor(session.id)
        state.userText = textOfContent(asBlocks(data?.['content']))
        state.assistantText = ''
      }
      return
    }
    if (event.type === 'assistant/message') {
      const data = asRecord(event.data)
      const message = asRecord(data?.['message'])
      const state = this.stateFor(session.id)
      state.assistantText = textOfContent(asBlocks(message?.['content']))
    }
  }

  /** Turn repeated identical tool failures into one advisory notice. */
  private observeToolResult(exec: ToolExecutionLike, result: ToolResultLike): void {
    const config = this.options.config
    if (!config.observe.toolErrors || !result.isError) return
    const agent = exec.agent
    if (agent === undefined) return
    const message = result.error?.message ?? textOfContent(asBlocks(result.content))
    if (message === '') return
    const key = `${exec.name}|${fingerprintOf(message)}`
    const state = this.stateFor(agent.session.id)
    if (state.noticed.has(key)) return
    const count = (state.errorCounts.get(key) ?? 0) + 1
    state.errorCounts.set(key, count)
    if (count < config.observe.threshold) return
    state.noticed.add(key)
    const text = `Tool "${exec.name}" failed ${count} times with the same error. `
      + 'If this taught you a rule that would help next time, save it with memory_remember (kind "lesson").'
    try {
      agent.inject?.(createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: 'dshmem-observer', form: 'notice', summary: `repeated ${exec.name} failure` },
      }))
      this.options.audit.record({ action: 'inject', result: 'observed-error', sessionId: agent.session.id })
    } catch (error: unknown) {
      this.options.ctx.logger.warn(`dshmem: repeated-failure notice skipped: ${describe(error)}`)
    }
  }

  private stateFor(sessionId: string): SessionState {
    let state = this.sessions.get(sessionId)
    if (state === undefined) {
      state = { deliveredInputs: new Set(), userText: '', assistantText: '', errorCounts: new Map(), noticed: new Set() }
      this.sessions.set(sessionId, state)
    }
    return state
  }

  private dropSession(session: SessionLike): void {
    this.sessions.delete(session.id)
    this.activeSessions.delete(session.id)
    const removed = this.options.service.forgetSession(session.id)
    if (removed > 0) this.options.ctx.logger.debug?.(`dshmem: cleared ${removed} session memories`)
  }

  /**
   * Whether a session may still receive distilled records.
   * @param sessionId - session under consideration.
   * @returns true while the session is known and has not been disposed.
   */
  isSessionActive(sessionId: string): boolean {
    return !this.disposed && this.activeSessions.has(sessionId)
  }
}

/** Narrow an unknown value to a record. */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}

/** Narrow an unknown value to content blocks. */
function asBlocks(value: unknown): readonly { readonly type: string }[] | undefined {
  return Array.isArray(value) ? value as readonly { readonly type: string }[] : undefined
}

/** Short error description for a log line. */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
