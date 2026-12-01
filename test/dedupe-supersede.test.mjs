/**
 * Near-duplicate suppression and write-time supersede.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AuditLog } from '../dist/governance/audit.js'
import { resolveConfig } from '../dist/config.js'
import { MemoryService } from '../dist/memory/service.js'
import { createEstimator } from '../dist/search/budget.js'
import { MemoryStore } from './helpers/core.mjs'

const identity = { sessionId: 'dedupe', cwd: process.cwd(), projectKey: 'dedupe' }

async function service(config) {
  const instance = new MemoryService({
    store: new MemoryStore(),
    config: resolveConfig(config),
    audit: new AuditLog({ fileEnabled: false, file: '', maxEntries: 30 }),
    estimator: createEstimator(),
  })
  await instance.init()
  return instance
}

test('near-identical hits are collapsed so different facts fit the budget', async () => {
  const memory = await service({ dedupeHits: true })
  await memory.remember(identity, { content: '缓存过期时间默认 10 分钟，热点数据 1 分钟', kind: 'fact', scope: 'project', source: 'agent-tool', sessionId: 's1' })
  await memory.remember(identity, { content: '缓存过期时间默认 10 分钟，热点数据 1 分钟。', kind: 'fact', scope: 'project', source: 'agent-tool', sessionId: 's2' })
  await memory.remember(identity, { content: '缓存过期时间默认 10 分钟，热点数据 1 分钟！', kind: 'fact', scope: 'project', source: 'agent-tool', sessionId: 's3' })
  await memory.remember(identity, { content: '缓存 key 前缀是 aurora:', kind: 'fact', scope: 'project', source: 'agent-tool', sessionId: 's4' })
  await memory.remember(identity, { content: '缓存服务用 Redis 7', kind: 'fact', scope: 'project', source: 'agent-tool', sessionId: 's5' })

  const deduped = await memory.recall(identity, { query: '缓存', topK: 5, maxTokens: 512, minScore: 0.01, mode: 'tool' })
  const distinct = new Set(deduped.hits.map(hit => hit.content.replace(/[。！\s]/gu, '')))
  assert.ok(deduped.hits.length >= 3, `expected several hits, got ${deduped.hits.length}`)
  assert.ok(distinct.size >= 3, 'near-identical bodies should not each occupy a slot')
  await memory.close()

  const plain = await service({ dedupeHits: false })
  for (const text of ['缓存过期时间默认 10 分钟', '缓存过期时间默认 10 分钟。', '缓存过期时间默认 10 分钟！']) {
    await plain.remember(identity, { content: text, kind: 'fact', scope: 'project', source: 'agent-tool', sessionId: 's' })
  }
  const raw = await plain.recall(identity, { query: '缓存过期', topK: 5, maxTokens: 512, minScore: 0.01, mode: 'tool' })
  assert.equal(raw.hits.length, 3, 'without dedupe every record fills a slot')
  await plain.close()
})

test('a newer fact supersedes an older conflicting value', async () => {
  const memory = await service({ supersedeOnWrite: true, supersedeThreshold: 0.6 })
  const old = await memory.remember(identity, { content: '灰度比例固定 5%，观察 30 分钟再全量', kind: 'decision', scope: 'project', source: 'agent-tool', sessionId: 'a' })
  const fresh = await memory.remember(identity, { content: '灰度比例调整为 10%，观察 30 分钟再全量', kind: 'decision', scope: 'project', source: 'agent-tool', sessionId: 'b' })
  assert.ok(fresh.warnings.some(warning => warning.includes('superseded')), 'the write reports the superseded record')

  const live = await memory.recall(identity, { query: '灰度比例', topK: 5, maxTokens: 512, minScore: 0.01, mode: 'tool' })
  assert.ok(live.hits.every(hit => hit.id !== old.id), 'the stale record no longer ranks')
  assert.ok(live.hits.some(hit => hit.id === fresh.id), 'the new record is visible')

  const listed = await memory.list(identity, { includeInvalidated: true })
  const stale = listed.items.find(item => item.id === old.id)
  assert.equal(stale?.invalidated, true)
  await memory.close()
})

test('supersede stays off by default', async () => {
  const memory = await service({})
  const old = await memory.remember(identity, { content: '发布窗口是每周三', kind: 'decision', scope: 'project', source: 'agent-tool', sessionId: 'a' })
  await memory.remember(identity, { content: '发布窗口是每周四', kind: 'decision', scope: 'project', source: 'agent-tool', sessionId: 'b' })
  const listed = await memory.list(identity, { includeInvalidated: true })
  assert.equal(listed.items.find(item => item.id === old.id)?.invalidated, false)
  await memory.close()
})
