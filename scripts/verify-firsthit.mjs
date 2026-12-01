/**
 * Does injection now surface answers buried deep in long replies?
 *
 *   node scripts/verify-firsthit.mjs <id>[,<id>...]
 */

import { readFileSync } from 'node:fs'
import { AuditLog } from '../dist/governance/audit.js'
import { resolveConfig } from '../dist/config.js'
import { MemoryService } from '../dist/memory/service.js'
import { createEstimator } from '../dist/search/budget.js'
import { MemoryStore } from '../test/helpers/core.mjs'

const ids = (process.argv[2] ?? '').split(',').filter(Boolean)
const instances = JSON.parse(readFileSync('.calib/batch-50-dedupe.json', 'utf8'))
const identity = { sessionId: 'verify', cwd: process.cwd(), projectKey: 'verify' }

for (const item of instances.filter(row => ids.includes(row.question_id))) {
  const sessions = item.haystack_sessions ?? []
  const sessionIds = item.haystack_session_ids ?? []
  const evidence = new Set(item.answer_session_ids ?? [])
  const keep = sessionIds.map((_, index) => index).filter(index => evidence.has(sessionIds[index]))
  for (const index of sessionIds.map((_, position) => position)) {
    if (keep.length >= 8) break
    if (!keep.includes(index)) keep.push(index)
  }
  const service = new MemoryService({
    store: new MemoryStore(),
    config: resolveConfig({ autoRecallMinScore: 0.01, maxContentChars: 4000 }),
    audit: new AuditLog({ fileEnabled: false, file: '', maxEntries: 10 }),
    estimator: createEstimator(),
  })
  await service.init()
  for (const index of keep) {
    for (const turn of sessions[index] ?? []) {
      if ((turn.content ?? '').trim() === '') continue
      await service.remember(identity, { content: turn.content.slice(0, 4000), kind: 'fact', source: 'agent-tool', sessionId: sessionIds[index] })
    }
  }
  const result = await service.recall(identity, { query: item.question, mode: 'inject', minScore: 0.01, maxTokens: 512, topK: 4 })
  const gold = String(item.answer).split('.')[0].trim()
  console.log(`#${item.question_id} gold="${gold.slice(0, 40)}" tokens=${result.usage.tokens} hits=${result.hits.length} containsGold=${result.text.toLowerCase().includes(gold.toLowerCase())}`)
  console.log(`  block: ${result.text.replace(/\s+/gu, ' ').slice(0, 220)}…`)
  await service.close()
}
