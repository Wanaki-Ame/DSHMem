/**
 * Measure the first-hit body cap: answer coverage and token cost.
 *
 *   node scripts/measure-firsthit.mjs [--limit 12]
 */

import { readFileSync } from 'node:fs'
import { AuditLog } from '../dist/governance/audit.js'
import { resolveConfig } from '../dist/config.js'
import { MemoryService } from '../dist/memory/service.js'
import { createEstimator } from '../dist/search/budget.js'
import { MemoryStore } from '../test/helpers/core.mjs'

const args = process.argv.slice(2)
const limit = Number(args.includes('--limit') ? args[args.indexOf('--limit') + 1] : 12)
const instances = JSON.parse(readFileSync('.calib/batch-50-dedupe.json', 'utf8')).slice(0, limit)
const identity = { sessionId: 'measure', cwd: process.cwd(), projectKey: 'measure' }

async function run(firstHitChars) {
  let tokens = 0
  let covered = 0
  let rows = 0
  for (const item of instances) {
    const sessions = item.haystack_sessions ?? []
    const sessionIds = item.haystack_session_ids ?? []
    const evidence = new Set(item.answer_session_ids ?? [])
    const keep = sessionIds.map((_, index) => index).filter(index => evidence.has(sessionIds[index]))
    for (const index of sessionIds.map((_, position) => position)) {
      if (keep.length >= 20) break
      if (!keep.includes(index)) keep.push(index)
    }
    const service = new MemoryService({
      store: new MemoryStore(),
      config: resolveConfig({ maxContentChars: 4000, firstHitChars, autoRecallMinScore: 0.01 }),
      audit: new AuditLog({ fileEnabled: false, file: '', maxEntries: 5 }),
      estimator: createEstimator(),
    })
    await service.init()
    for (const index of keep) {
      for (const turn of sessions[index] ?? []) {
        if ((turn.content ?? '').trim() === '') continue
        await service.remember(identity, { content: turn.content.slice(0, 4000), kind: 'fact', source: 'agent-tool', sessionId: sessionIds[index] })
      }
    }
    const result = await service.recall(identity, { query: item.question, mode: 'inject', maxTokens: 512, topK: 4, minScore: 0.01 })
    const gold = String(item.answer).split('.')[0].trim().toLowerCase()
    tokens += result.usage.tokens
    if (gold !== '' && result.text.toLowerCase().includes(gold)) covered += 1
    rows += 1
    await service.close()
  }
  return { rows, covered, avgTokens: Math.round(tokens / Math.max(1, rows)) }
}

const off = await run(120)
const on = await run(900)
console.log(JSON.stringify({ off, on }, null, 1))
