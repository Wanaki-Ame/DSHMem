/**
 * Dump a stratified judging sample: 4 questions per type, top-5 hits.
 *
 *   node scripts/judge-dump2.mjs [--per-type 4] [--chars 300]
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { AuditLog } from '../dist/governance/audit.js'
import { resolveConfig } from '../dist/config.js'
import { MemoryService } from '../dist/memory/service.js'
import { createEstimator } from '../dist/search/budget.js'
import { MemoryStore } from '../test/helpers/core.mjs'

const args = process.argv.slice(2)
const value = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback)
const perType = Number(value('--per-type', '4'))
const chars = Number(value('--chars', '300'))
const topk = Number(value('--topk', '5'))

const instances = JSON.parse(readFileSync('.calib/batch-50-dedupe.json', 'utf8'))
const byType = new Map()
for (const item of instances) {
  const bucket = byType.get(item.question_type) ?? []
  bucket.push(item)
  byType.set(item.question_type, bucket)
}
const picked = []
for (const [type, items] of byType) picked.push(...items.slice(0, perType))

const identity = { sessionId: 'judge', cwd: process.cwd(), projectKey: 'judge' }
const out = []
for (const item of picked) {
  const sessions = item.haystack_sessions ?? []
  const sessionIds = item.haystack_session_ids ?? []
  const evidence = new Set(item.answer_session_ids ?? [])
  // Same corpus rule as the batch runner: evidence first, then up to 20 sessions total.
  const keep = sessionIds.map((_, index) => index).filter(index => evidence.has(sessionIds[index]))
  for (const index of sessionIds.map((_, position) => position)) {
    if (keep.length >= 20) break
    if (!keep.includes(index)) keep.push(index)
  }
  const service = new MemoryService({
    store: new MemoryStore(),
    config: resolveConfig({ maxContentChars: 4000, toolTopK: topk, toolTokens: 4000 }),
    audit: new AuditLog({ fileEnabled: false, file: '', maxEntries: 10 }),
    estimator: createEstimator(),
  })
  await service.init()
  for (const index of keep.slice(0, 20)) {
    for (const turn of sessions[index] ?? []) {
      if ((turn.content ?? '').trim() === '') continue
      await service.remember(identity, { content: turn.content.slice(0, 4000), kind: 'fact', source: 'agent-tool', sessionId: sessionIds[index] })
    }
  }
  const result = await service.recall(identity, { query: item.question, topK: topk, maxTokens: 4000, minScore: 0.01, mode: 'tool' })
  out.push({
    id: item.question_id,
    type: item.question_type,
    question: item.question,
    answer: item.answer,
    hits: result.hits.map(hit => hit.content.replace(/\s+/gu, ' ').slice(0, chars)),
  })
  await service.close()
}
writeFileSync('.calib/judge-24.json', JSON.stringify(out, null, 1))
console.log(`rows ${out.length}`)
