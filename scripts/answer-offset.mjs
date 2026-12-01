/**
 * Where does the gold answer sit inside the recalled body?
 *
 *   node scripts/answer-offset.mjs <question_id>[,<question_id>...]
 */

import { readFileSync } from 'node:fs'
import { AuditLog } from '../dist/governance/audit.js'
import { resolveConfig } from '../dist/config.js'
import { MemoryService } from '../dist/memory/service.js'
import { createEstimator } from '../dist/search/budget.js'
import { MemoryStore } from '../test/helpers/core.mjs'

const ids = (process.argv[2] ?? '').split(',').filter(Boolean)
const instances = JSON.parse(readFileSync('.calib/batch-50-dedupe.json', 'utf8'))
const identity = { sessionId: 'offset', cwd: process.cwd(), projectKey: 'offset' }

for (const item of instances.filter(row => ids.includes(row.question_id))) {
  const sessions = item.haystack_sessions ?? []
  const sessionIds = item.haystack_session_ids ?? []
  const evidence = new Set(item.answer_session_ids ?? [])
  const keep = sessionIds.map((_, index) => index).filter(index => evidence.has(sessionIds[index]))
  const service = new MemoryService({
    store: new MemoryStore(),
    config: resolveConfig({ maxContentChars: 4000, toolTopK: 5, toolTokens: 4000 }),
    audit: new AuditLog({ fileEnabled: false, file: '', maxEntries: 10 }),
    estimator: createEstimator(),
  })
  await service.init()
  for (const index of keep.slice(0, 8)) {
    for (const turn of sessions[index] ?? []) {
      if ((turn.content ?? '').trim() === '') continue
      await service.remember(identity, { content: turn.content.slice(0, 4000), kind: 'fact', source: 'agent-tool', sessionId: sessionIds[index] })
    }
  }
  const result = await service.recall(identity, { query: item.question, topK: 5, maxTokens: 4000, minScore: 0.01, mode: 'tool' })
  const gold = String(item.answer).split('.')[0].trim().toLowerCase()
  console.log(`#${item.question_id} [${item.question_type}] gold="${gold.slice(0, 50)}"`)
  for (const [index, hit] of result.hits.entries()) {
    const body = hit.content.toLowerCase()
    const position = body.indexOf(gold.split(' ').slice(0, 3).join(' '))
    console.log(`  H${index + 1} len=${hit.content.length} answerAt=${position}`)
  }
  await service.close()
}
