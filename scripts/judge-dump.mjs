/**
 * Rebuild selected questions and dump full top-5 hits for human/LLM judging.
 *
 *   node scripts/judge-dump.mjs id1,id2,... [--topk 5] [--chars 600]
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { AuditLog } from '../dist/governance/audit.js'
import { resolveConfig } from '../dist/config.js'
import { MemoryService } from '../dist/memory/service.js'
import { createEstimator } from '../dist/search/budget.js'
import { MemoryStore } from '../test/helpers/core.mjs'

const args = process.argv.slice(2)
const ids = (args[0] ?? '').split(',').filter(Boolean)
const topk = Number(args.includes('--topk') ? args[args.indexOf('--topk') + 1] : 5)
const chars = Number(args.includes('--chars') ? args[args.indexOf('--chars') + 1] : 600)
const instances = JSON.parse(readFileSync('.calib/batch-50-dedupe.json', 'utf8'))
const picked = instances.filter(item => ids.includes(item.question_id))

const identity = { sessionId: 'judge', cwd: process.cwd(), projectKey: 'judge' }
const out = []
for (const item of picked) {
  const sessions = item.haystack_sessions ?? []
  const sessionIds = item.haystack_session_ids ?? []
  const evidence = new Set(item.answer_session_ids ?? [])
  const keep = sessionIds.map((_, index) => index).filter(index => evidence.has(sessionIds[index]))
  // Add deterministic distractors from the pre-sliced instance: the first 20 non-evidence sessions.
  for (const index of sessionIds.map((_, position) => position)) {
    if (keep.length >= 20) break
    if (!evidence.has(sessionIds[index]) && !keep.includes(index)) keep.push(index)
  }
  const service = new MemoryService({
    store: new MemoryStore(),
    config: resolveConfig({ maxContentChars: 4000, toolTopK: topk, toolTokens: 4000 }),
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
  const result = await service.recall(identity, { query: item.question, topK: topk, maxTokens: 4000, minScore: 0.01, mode: 'tool' })
  out.push({
    id: item.question_id,
    type: item.question_type,
    question: item.question,
    answer: item.answer,
    hits: result.hits.map(hit => hit.content.slice(0, chars)),
  })
  await service.close()
}
writeFileSync('.calib/judge-full.json', JSON.stringify(out, null, 1))
for (const row of out) {
  console.log(`#${row.id} [${row.type}] ${row.question.slice(0, 100)}`)
  console.log(`  GOLD: ${String(row.answer).slice(0, 100)}`)
  row.hits.slice(0, 3).forEach((hit, index) => console.log(`  H${index + 1}: ${hit.slice(0, chars).replace(/\s+/gu, ' ')}`))
}
