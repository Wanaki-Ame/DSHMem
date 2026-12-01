/**
 * Regression gate for the calibrated automatic-recall defaults.
 *
 * These numbers come from the calibration run. If a scoring change, a new
 * default, or a token-budget change moves them, this test fails and the
 * calibration has to be re-run instead of silently shipping a worse operating
 * point.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolveConfig } from '../dist/config.js'
import { AuditLog } from '../dist/governance/audit.js'
import { MemoryService } from '../dist/memory/service.js'
import { createEstimator } from '../dist/search/budget.js'
import { featuresOf } from '../dist/search/tokenize.js'
import { BANK } from './calibration/bank.mjs'
import { NEGATIVES, POSITIVES } from './calibration/queries.mjs'
import { MemoryStore } from './helpers/core.mjs'

const IDENTITY = { sessionId: 'gate-session', cwd: process.cwd(), projectKey: process.cwd() }

/** Build the bank with production defaults. */
async function buildService(overrides = {}) {
  const service = new MemoryService({
    store: new MemoryStore(),
    config: resolveConfig(overrides),
    audit: new AuditLog({ fileEnabled: false, file: '', maxEntries: 10 }),
    estimator: createEstimator(),
  })
  await service.init()
  const ids = new Map()
  for (const entry of BANK) {
    const result = await service.remember(IDENTITY, {
      content: entry.content,
      kind: entry.kind,
      scope: entry.scope,
      tags: entry.tags,
      importance: entry.importance,
      source: 'agent-tool',
      sessionId: IDENTITY.sessionId,
    })
    ids.set(entry.slug, result.id)
  }
  return { service, ids }
}

/** Positives that share a distinctive token or identifier with the expected memory. */
function reachablePositives() {
  const documents = BANK.map(entry => ({ slug: entry.slug, features: featuresOf(`${entry.content} ${entry.tags.join(' ')}`) }))
  const df = new Map()
  for (const document of documents) {
    for (const token of document.features.tokens) df.set(token, (df.get(token) ?? 0) + 1)
  }
  const rareLimit = Math.max(2, Math.round(BANK.length * 0.05))
  return POSITIVES.filter(item => {
    const query = featuresOf(item.text)
    for (const document of documents.filter(entry => item.expect.includes(entry.slug))) {
      for (const identifier of query.identifiers) {
        if (document.features.identifiers.has(identifier)) return true
      }
      for (const token of query.tokens) {
        const frequency = df.get(token) ?? 0
        if (frequency > 0 && frequency <= rareLimit && document.features.tokens.has(token)) return true
      }
    }
    return false
  })
}

test('calibrated defaults keep reachable recall and false injections in bounds', async () => {
  const config = resolveConfig({})
  assert.equal(config.autoRecallMinScore, 0.28, 'calibration was measured at 0.28')
  assert.equal(config.injectTokens, 512)
  assert.equal(config.injectTopK, 4)
  assert.equal(config.firstHitRatio, 1, 'the calibrated operating point keeps one deep first hit')

  const { service, ids } = await buildService()
  const reachable = new Set(reachablePositives().map(item => item.text))

  let reachableHits = 0
  let reachableTotal = 0
  for (const item of POSITIVES) {
    const result = await service.recall(IDENTITY, {
      query: item.text,
      minScore: config.autoRecallMinScore,
      topK: config.injectTopK,
      maxTokens: config.injectTokens,
      mode: 'inject',
    })
    assert.ok(result.usage.tokens <= config.injectTokens, `budget exceeded for "${item.text}"`)
    if (!reachable.has(item.text)) continue
    reachableTotal += 1
    const expected = item.expect.map(slug => ids.get(slug))
    if (result.hits.some(hit => expected.includes(hit.id))) reachableHits += 1
  }
  const reachableRecall = reachableHits / reachableTotal
  assert.ok(
    reachableRecall >= 0.45,
    `reachable recall fell to ${(reachableRecall * 100).toFixed(1)}% (calibrated 52.2%)`,
  )

  let smallTalkHits = 0
  let projectHits = 0
  for (const item of NEGATIVES) {
    const result = await service.recall(IDENTITY, {
      query: item.text,
      minScore: config.autoRecallMinScore,
      topK: config.injectTopK,
      maxTokens: config.injectTokens,
      mode: 'inject',
    })
    if (result.hits.length === 0) continue
    if (item.group === 'smalltalk') smallTalkHits += 1
    if (item.group === 'in-project') projectHits += 1
  }
  assert.equal(smallTalkHits, 0, 'small talk must never inject')
  assert.ok(projectHits <= 2, `${projectHits}/25 ordinary coding asks injected (calibrated 1/25)`)
  await service.close()
})

test('a zero injection budget suppresses automatic recall even with matches', async () => {
  const { service } = await buildService({ injectTokens: 0 })
  const result = await service.recall(IDENTITY, {
    query: '怎么跑测试',
    minScore: 0.28,
    topK: 4,
    maxTokens: 0,
    mode: 'inject',
  })
  assert.equal(result.text, '')
  assert.equal(result.hits.length, 0)
  assert.equal(result.usage.tokens, 0)
  await service.close()
})
