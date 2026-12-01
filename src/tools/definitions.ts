/**
 * The five model-facing tools. Each body only resolves identity, calls the
 * service, and returns the canonical value; each renderer turns that value into
 * the exact text the model reads.
 * @module dshmem/tools/definitions
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import { MEMORY_KINDS } from '../memory/record.js'
import type { MemoryKind, MemoryScope } from '../memory/record.js'
import type { MemoryService } from '../memory/service.js'
import type { IdentityResolver } from '../host/identity.js'
import type { ResolvedConfig } from '../config.js'
import type { ToolDefinitionLike, ToolRunContextLike } from '../host/types.js'

/** Collaborators the tool layer needs. */
export interface MemoryToolDeps {
  readonly service: MemoryService
  readonly resolver: IdentityResolver
  readonly config: ResolvedConfig
}

/** Scope values accepted by the tool schemas. */
const SCOPES = ['global', 'project', 'session'] as const

/** Resolve the calling agent's identity or fail with a stable code. */
function identityFor(deps: MemoryToolDeps, exec: ToolRunContextLike) {
  return deps.resolver.resolve(exec.agent)
}

/**
 * Build the five tool definitions.
 * @param deps - service, identity resolver, and resolved configuration.
 * @returns definitions ready to register on `ctx.tools`.
 */
export function createMemoryTools(deps: MemoryToolDeps): ToolDefinitionLike[] {
  const remember = defineTool({
    name: 'memory_remember',
    description:
      'Save one durable memory worth recalling in a later session: a fact, decision, preference, lesson, or a conversation-local scratch note. '
      + 'Store one independently correctable statement per call and split compound notes. '
      + 'Returns the id and revision to use in later corrections; an identical body in the same scope returns the existing record instead of a duplicate.',
    parameters: {
      content: {
        type: 'string',
        required: true,
        description: 'One self-contained statement, written so it still makes sense without the current conversation.',
      },
      kind: {
        type: 'string',
        required: true,
        enum: [...MEMORY_KINDS],
        description:
          'fact (stable truth), decision (a chosen convention), preference (how the user wants things), '
          + 'lesson (a mistake worth not repeating), or scratch (this conversation only).',
      },
      scope: {
        type: 'string',
        enum: [...SCOPES],
        description:
          'project (default; this repository), global (every project of this profile), or session (this conversation only). '
          + 'Scratch memories must use session.',
      },
      tags: {
        type: 'array',
        items: { type: 'string' },
        description: 'Short labels for filtering later, such as "test" or "deploy".',
      },
      importance: {
        type: 'integer',
        description: '1–5; higher outranks lower on equal relevance. Omit for the configured default.',
      },
      ttlSeconds: {
        type: 'integer',
        description: 'Seconds until this memory expires. Omit to keep it indefinitely.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', required: true, enum: ['created', 'existing', 'existing-metadata-differs'] },
          id: { type: 'string', required: true },
          rev: { type: 'integer', required: true },
          scope: { type: 'string', required: true, enum: [...SCOPES] },
          warnings: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (_args, value) => {
        const head = value.status === 'created'
          ? `Saved ${value.id}@${value.rev} in ${value.scope} scope.`
          : `Already stored as ${value.id}@${value.rev} in ${value.scope} scope.`
        const lines = [head, ...value.warnings.map(warning => `Note: ${warning}`)]
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      const identity = identityFor(deps, exec)
      const result = await deps.service.remember(identity, {
        content: args.content,
        kind: args.kind as MemoryKind,
        ...args.scope === undefined ? {} : { scope: args.scope as MemoryScope },
        ...args.tags === undefined ? {} : { tags: args.tags },
        ...args.importance === undefined ? {} : { importance: args.importance },
        ...args.ttlSeconds === undefined ? {} : { ttlSeconds: args.ttlSeconds },
        source: 'agent-tool',
        sessionId: identity.sessionId,
        signal: exec.signal,
      })
      return {
        status: result.status,
        id: result.id,
        rev: result.rev,
        scope: result.scope,
        warnings: result.warnings,
      }
    },
  })

  const recall = defineTool({
    name: 'memory_recall',
    description:
      'Search saved memories and return the best matches that fit a token budget. '
      + 'Use it before asking the user to repeat a decision, command, path, or preference, and when the user refers to something from an earlier session. '
      + 'The returned block is trimmed to the budget; the structured fields report what was considered and whether more matches exist.',
    parameters: {
      query: {
        type: 'string',
        required: true,
        description: 'What to look for, in natural language; the terms the user just used work well.',
      },
      topK: { type: 'integer', description: 'Maximum memories to return; defaults to the configured tool cap.' },
      maxTokens: { type: 'integer', description: 'Token budget for the returned block; can only tighten the configured budget.' },
      scope: { type: 'string', enum: [...SCOPES], description: 'Restrict the search to one scope.' },
      tags: { type: 'array', items: { type: 'string' }, description: 'Only memories carrying every one of these tags.' },
      kind: { type: 'string', enum: [...MEMORY_KINDS], description: 'Restrict the search to one kind.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          hits: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                rev: { type: 'integer', required: true },
                scope: { type: 'string', required: true, enum: [...SCOPES] },
                kind: { type: 'string', required: true, enum: [...MEMORY_KINDS] },
                importance: { type: 'integer', required: true },
                content: { type: 'string', required: true },
                tags: { type: 'array', required: true, items: { type: 'string' } },
                source: { type: 'string', required: true },
                score: { type: 'number', required: true },
                updatedAt: { type: 'string', required: true },
                stub: { type: 'boolean' },
              },
            },
          },
          text: { type: 'string', required: true },
          usage: {
            type: 'object',
            additionalProperties: false,
            required: true,
            properties: {
              tokens: { type: 'integer', required: true },
              budget: { type: 'integer', required: true },
              estimator: { type: 'string', required: true },
            },
          },
          truncated: { type: 'boolean', required: true },
          hasMore: { type: 'boolean', required: true },
          considered: { type: 'integer', required: true },
          view: {
            type: 'object',
            additionalProperties: false,
            required: true,
            properties: {
              id: { type: 'string', required: true },
              kind: { type: 'string', required: true, enum: ['inject', 'tool'] },
              budget: {
                type: 'object',
                additionalProperties: false,
                required: true,
                properties: {
                  limit: { type: 'integer', required: true },
                  used: { type: 'integer', required: true },
                  estimator: { type: 'string', required: true },
                },
              },
              layers: {
                type: 'array',
                required: true,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    name: { type: 'string', required: true },
                    records: { type: 'integer', required: true },
                  },
                },
              },
              diagnostics: {
                type: 'array',
                required: true,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    code: { type: 'string', required: true },
                    message: { type: 'string', required: true },
                  },
                },
              },
              dropped: { type: 'integer', required: true },
              stubbed: { type: 'integer', required: true },
            },
          },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.hits.length === 0 ? 'No matching memories.' : value.text,
      }],
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      const result = await deps.service.recall(identityFor(deps, exec), {
        query: args.query,
        ...args.topK === undefined ? {} : { topK: args.topK },
        ...args.maxTokens === undefined ? {} : { maxTokens: args.maxTokens },
        ...args.scope === undefined ? {} : { scopeFilter: args.scope as MemoryScope },
        ...args.tags === undefined ? {} : { tags: args.tags },
        ...args.kind === undefined ? {} : { kind: args.kind as MemoryKind },
        signal: exec.signal,
      })
      return {
        hits: result.hits.map(hit => ({
          id: hit.id,
          rev: hit.rev,
          scope: hit.scope,
          kind: hit.kind,
          importance: hit.importance,
          content: hit.content,
          tags: [...hit.tags],
          source: hit.source,
          score: hit.score,
          updatedAt: hit.updatedAt,
          ...hit.stub === undefined ? {} : { stub: hit.stub },
        })),
        text: result.text,
        usage: result.usage,
        truncated: result.truncated,
        hasMore: result.hasMore,
        considered: result.considered,
        view: {
          id: result.view.id,
          kind: result.view.kind,
          budget: {
            limit: result.view.budget.limit,
            used: result.view.budget.used,
            estimator: result.view.budget.estimator,
          },
          layers: result.view.layers.map(layer => ({ name: layer.name, records: layer.records })),
          diagnostics: result.view.diagnostics.map(diagnostic => ({ code: diagnostic.code, message: diagnostic.message })),
          dropped: result.view.dropped,
          stubbed: result.view.stubbed,
        },
      }
    },
  })

  const update = defineTool({
    name: 'memory_update',
    description:
      'Correct or revoke one saved memory in place. Pass the id and the revision you read; the call fails with REV_CONFLICT when another writer got there first, so read again with memory_recall. '
      + 'The id stays stable and retrieval immediately reflects the new body.',
    parameters: {
      memoryId: { type: 'string', required: true, description: 'Id returned by memory_remember, memory_recall, or memory_list.' },
      expectedRev: { type: 'integer', required: true, description: 'Revision you read; the write is rejected if the record moved on.' },
      content: { type: 'string', description: 'Replacement body; omit to keep the current one.' },
      tags: { type: 'array', items: { type: 'string' }, description: 'Replacement tag list; omit to keep the current tags.' },
      importance: { type: 'integer', description: 'Replacement importance from 1 to 5.' },
      ttlSeconds: { type: 'integer', description: 'Seconds until expiry; 0 removes an existing expiry; omit to keep it.' },
      invalidate: {
        type: 'boolean',
        description: 'true revokes the record instead of correcting it: it stays for audit and disappears from recall and list.',
      },
      invalidReason: { type: 'string', description: 'Short reason recorded with a revocation.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true },
          rev: { type: 'integer', required: true },
          scope: { type: 'string', required: true, enum: [...SCOPES] },
          updatedAt: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Updated ${value.id} to revision ${value.rev} in ${value.scope} scope.`,
      }],
    },
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      const identity = identityFor(deps, exec)
      const result = await deps.service.update(identity, {
        memoryId: args.memoryId,
        expectedRev: args.expectedRev,
        ...args.content === undefined ? {} : { content: args.content },
        ...args.tags === undefined ? {} : { tags: args.tags },
        ...args.importance === undefined ? {} : { importance: args.importance },
        ...args.ttlSeconds === undefined ? {} : { ttlSeconds: args.ttlSeconds },
        ...args.invalidate === undefined ? {} : { invalidate: args.invalidate },
        ...args.invalidReason === undefined ? {} : { invalidReason: args.invalidReason },
        source: 'agent-tool',
        sessionId: identity.sessionId,
        signal: exec.signal,
      })
      return result
    },
  })

  const forget = defineTool({
    name: 'memory_forget',
    description:
      'Remove one saved memory. delete is permanent; invalidate keeps the record for audit but hides it from every read. '
      + 'Pass the revision you read; a stale revision is rejected and an already-missing memory reports absent.',
    parameters: {
      memoryId: { type: 'string', required: true, description: 'Id of the memory to remove.' },
      expectedRev: { type: 'integer', required: true, description: 'Revision you read; a stale revision is rejected.' },
      mode: {
        type: 'string',
        enum: ['delete', 'invalidate'],
        description: 'delete (default) removes the record; invalidate keeps it for audit but hides it.',
      },
      reason: { type: 'string', description: 'Short reason recorded for a revocation or an audit entry.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', required: true, enum: ['deleted', 'invalidated', 'absent'] },
          id: { type: 'string' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.status === 'deleted'
          ? `Deleted ${value.id ?? 'the memory'}.`
          : value.status === 'invalidated'
            ? `Revoked ${value.id ?? 'the memory'}; it is kept for audit and hidden from reads.`
            : 'No visible memory with that id; nothing changed.',
      }],
    },
    isConcurrencySafe: () => false,
    execute: async (args, exec) => {
      const identity = identityFor(deps, exec)
      const result = await deps.service.forget(identity, {
        memoryId: args.memoryId,
        expectedRev: args.expectedRev,
        ...args.mode === undefined ? {} : { mode: args.mode },
        ...args.reason === undefined ? {} : { reason: args.reason },
        source: 'agent-tool',
        sessionId: identity.sessionId,
        signal: exec.signal,
      })
      return { status: result.status, ...result.id === undefined ? {} : { id: result.id } }
    },
  })

  const list = defineTool({
    name: 'memory_list',
    description:
      'Browse saved memories newest first with short previews, filtered by scope, tag, or kind. '
      + 'Use it to audit what is stored, or to find an id before memory_update or memory_forget. '
      + 'Previews are truncated; call memory_recall for full bodies.',
    parameters: {
      scope: { type: 'string', enum: [...SCOPES], description: 'Restrict the listing to one scope.' },
      tag: { type: 'string', description: 'Only memories carrying this tag.' },
      kind: { type: 'string', enum: [...MEMORY_KINDS], description: 'Restrict the listing to one kind.' },
      pageSize: { type: 'integer', description: '1–100; defaults to the configured page size.' },
      cursor: { type: 'string', description: 'nextCursor from the previous page; repeat the same filters.' },
      includeInvalidated: { type: 'boolean', description: 'Also return revoked records, which every other read hides.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          items: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                id: { type: 'string', required: true },
                rev: { type: 'integer', required: true },
                scope: { type: 'string', required: true, enum: [...SCOPES] },
                kind: { type: 'string', required: true, enum: [...MEMORY_KINDS] },
                importance: { type: 'integer', required: true },
                preview: { type: 'string', required: true },
                updatedAt: { type: 'string', required: true },
                expiresAt: { type: 'string' },
                invalidated: { type: 'boolean', required: true },
              },
            },
          },
          total: { type: 'integer', required: true },
          nextCursor: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (value.items.length === 0) {
          return [{ type: 'text', text: 'No memories match those filters.' }]
        }
        const lines = value.items.map(item =>
          `${item.id}@${item.rev} [${item.scope} · ${item.kind} · ${item.importance}]${item.invalidated ? ' [revoked]' : ''} ${item.preview}`)
        const footer = value.nextCursor === undefined
          ? `(${value.items.length} of ${value.total})`
          : `(${value.items.length} of ${value.total}) next page cursor: ${value.nextCursor}`
        return [{ type: 'text', text: [...lines, footer].join('\n') }]
      },
    },
    isConcurrencySafe: () => true,
    execute: async (args, exec) => {
      const result = await deps.service.list(identityFor(deps, exec), {
        ...args.scope === undefined ? {} : { scope: args.scope as MemoryScope },
        ...args.tag === undefined ? {} : { tag: args.tag },
        ...args.kind === undefined ? {} : { kind: args.kind as MemoryKind },
        ...args.pageSize === undefined ? {} : { pageSize: args.pageSize },
        ...args.cursor === undefined ? {} : { cursor: args.cursor },
        ...args.includeInvalidated === undefined ? {} : { includeInvalidated: args.includeInvalidated },
        signal: exec.signal,
      })
      return {
        items: result.items.map(item => ({
          id: item.id,
          rev: item.rev,
          scope: item.scope,
          kind: item.kind,
          importance: item.importance,
          preview: item.preview,
          updatedAt: item.updatedAt,
          ...item.expiresAt === undefined ? {} : { expiresAt: item.expiresAt },
          invalidated: item.invalidated,
        })),
        total: result.total,
        ...result.nextCursor === undefined ? {} : { nextCursor: result.nextCursor },
      }
    },
  })

  return [remember, recall, update, forget, list]
}
