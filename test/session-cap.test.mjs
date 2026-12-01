/**
 * Session diversity: one long conversation must not fill the whole top-k.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AuditLog } from '../dist/governance/audit.js'
import { resolveConfig } from '../dist/config.js'
import { MemoryService } from '../dist/memory/service.js'
import { createEstimator } from '../dist/search/budget.js'
import { MemoryStore } from './helpers/core.mjs'

const identity = { sessionId: 'cap', cwd: process.cwd(), projectKey: 'cap' }

async function service(config) {
  const instance = new MemoryService({
    store: new MemoryStore(),
    config: resolveConfig(config),
    audit: new AuditLog({ fileEnabled: false, file: '', maxEntries: 10 }),
    estimator: createEstimator(),
  })
  await instance.init()
  return instance
}

test('the per-session cap keeps one conversation from filling the block', async () => {
  const memory = await service({ maxHitsPerSession: 2 })
  const sessions = new Map()
  for (const text of ['缓存过期时间是 10 分钟', '缓存淘汰策略是 LRU', '缓存命中率要求 90%', '缓存预热在启动时做']) {
    const record = await memory.remember(identity, { content: text, kind: 'fact', scope: 'project', source: 'agent-tool', sessionId: 'session-a' })
    sessions.set(record.id, 'session-a')
  }
  sessions.set((await memory.remember(identity, { content: '缓存容量上限 2GB', kind: 'fact', scope: 'project', source: 'agent-tool', sessionId: 'session-b' })).id, 'session-b')
  sessions.set((await memory.remember(identity, { content: '缓存服务用 Redis 7', kind: 'fact', scope: 'project', source: 'agent-tool', sessionId: 'session-c' })).id, 'session-c')

  const result = await memory.recall(identity, { query: '缓存', topK: 4, maxTokens: 512, minScore: 0.01, mode: 'tool' })
  assert.ok(result.hits.length >= 3, 'several hits are returned')
  const counts = new Map()
  for (const hit of result.hits) {
    const session = sessions.get(hit.id) ?? 'none'
    counts.set(session, (counts.get(session) ?? 0) + 1)
  }
  assert.ok([...counts.values()].every(count => count <= 2), `one session exceeded the cap: ${JSON.stringify([...counts])}`)
  await memory.close()
})

test('a cap of zero restores plain ranking', async () => {
  const memory = await service({ maxHitsPerSession: 0, dedupeHits: false })
  for (let index = 0; index < 4; index += 1) {
    await memory.remember(identity, { content: `缓存规则 ${index}：过期时间 ${index + 1} 分钟`, kind: 'fact', scope: 'project', source: 'agent-tool', sessionId: 'one' })
  }
  const result = await memory.recall(identity, { query: '缓存规则', topK: 4, maxTokens: 512, minScore: 0.01, mode: 'tool' })
  assert.equal(result.hits.length, 4, 'without the cap every record can fill the block')
  await memory.close()
})


