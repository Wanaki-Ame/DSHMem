/**
 * Turn a live agent into the identity the memory service trusts. Session id and
 * working directory come from the host; the model never supplies either.
 * @module dshmem/host/identity
 */

import { MemoryError } from '../memory/errors.js'
import { findProjectRoot, normalizeProjectPath } from '../memory/scope.js'
import type { MemoryIdentity } from '../memory/scope.js'
import type { AgentLike } from './types.js'

/** Options for {@link IdentityResolver}. */
export interface IdentityOptions {
  /** Configured project key that overrides repository detection. */
  readonly projectId?: string
  /** Sink for path diagnostics; identity resolution never throws for a bad cwd. */
  readonly warn?: (message: string) => void
}

/** Resolves and caches the project key of a working directory. */
export class IdentityResolver {
  private readonly roots = new Map<string, string | undefined>()

  /** @param options - fixed project key and diagnostics sink. */
  constructor(private readonly options: IdentityOptions = {}) {}

  /**
   * Build the caller identity.
   * @param agent - the agent that owns the tool call or hook.
   * @returns session id plus the project key when one is derivable.
   * @throws {MemoryError} `SCOPE_UNAVAILABLE` when the call has no owning session.
   */
  resolve(agent: AgentLike | undefined): MemoryIdentity {
    const session = agent?.session
    if (session === undefined || typeof session.id !== 'string' || session.id === '') {
      throw new MemoryError('SCOPE_UNAVAILABLE', 'this call has no owning agent session, so no memory scope can be resolved')
    }
    const cwd = typeof session.header?.cwd === 'string' && session.header.cwd !== '' ? session.header.cwd : undefined
    const projectKey = this.projectKey(cwd)
    return {
      sessionId: session.id,
      ...cwd === undefined ? {} : { cwd },
      ...projectKey === undefined ? {} : { projectKey },
    }
  }

  /**
   * Resolve the project partition for one working directory.
   * @param cwd - absolute session working directory.
   * @returns the fixed project id, the nearest repository root, or the directory itself.
   */
  projectKey(cwd: string | undefined): string | undefined {
    const fixed = this.options.projectId?.trim()
    if (fixed !== undefined && fixed !== '') return `id:${fixed}`
    if (cwd === undefined) return undefined
    const cached = this.roots.get(cwd)
    if (cached !== undefined || this.roots.has(cwd)) return cached
    let key: string | undefined
    try {
      key = findProjectRoot(cwd) ?? normalizeProjectPath(cwd)
    } catch (error: unknown) {
      this.options.warn?.(`dshmem: cannot derive a project key from ${cwd}: ${error instanceof Error ? error.message : String(error)}`)
      key = undefined
    }
    this.roots.set(cwd, key)
    return key
  }
}
