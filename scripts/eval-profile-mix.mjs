/**
 * Does `autoProfile` help or pollute? Same corpus and 26 questions, toggling
 * only `includeProfile`. See `test/calibration/profile-mix.mjs` for the data.
 *
 *   node scripts/eval-profile-mix.mjs
 */

import { AuditLog } from '../dist/governance/audit.js'
import { resolveConfig } from '../dist/config.js'
import { MemoryService } from '../dist/memory/service.js'
import { createEstimator } from '../dist/search/budget.js'
import { MemoryStore } from '../test/helpers/core.mjs'
import { PROFILE, PROJECT, QUESTIONS } from '../test/calibration/profile-mix.mjs'

const identity = { sessionId: 'mix', cwd: process.cwd(), projectKey: 'mix' }
const topKFlag = process.argv.indexOf('--profile-top-k')
const profileTopK = topKFlag >= 0 ? Number(process.argv[topKFlag + 1]) : 3
if (!Number.isInteger(profileTopK) || profileTopK < 1 || profileTopK > 10) {
  throw new Error('--profile-top-k must be an integer from 1 to 10')
}

async function run(includeProfile) {
  const service = new MemoryService({
    store: new MemoryStore(),
    config: resolveConfig({ profileTopK }),
    audit: new AuditLog({ fileEnabled: false, file: '', maxEntries: 10 }),
    estimator: createEstimator(),
  })
  await service.init()
  const ids = new Map()
  for (const memory of PROJECT) {
    const record = await service.remember(identity, { content: memory.content, kind: memory.kind, scope: 'project', importance: memory.importance, source: 'agent-tool', sessionId: 'mix' })
    ids.set(record.id, memory.id)
  }
  for (const memory of PROFILE) {
    const record = await service.remember(identity, { content: memory.content, kind: memory.kind, scope: 'global', importance: memory.importance, source: 'agent-tool', sessionId: 'mix' })
    ids.set(record.id, memory.id)
  }
  const rows = []
  for (const question of QUESTIONS) {
    const result = await service.recall(identity, {
      query: question.query,
      topK: 4,
      maxTokens: 512,
      minScore: 0.28,
      mode: 'inject',
      ...includeProfile ? { includeProfile: true, profileTopK } : {},
    })
    const hitIds = result.hits.map(hit => ids.get(hit.id)).filter(Boolean)
    const injected = hitIds.length > 0
    const passed = question.family === 'negative'
      ? !injected
      : question.expect.every(id => hitIds.includes(id))
    rows.push({ ...question, hitIds, injected, passed, tokens: result.usage.tokens })
  }
  await service.close()
  return rows
}

function summarize(rows) {
  const byFamily = {}
  for (const row of rows) {
    const bucket = byFamily[row.family] ?? (byFamily[row.family] = { n: 0, pass: 0 })
    bucket.n += 1
    bucket.pass += row.passed ? 1 : 0
  }
  return {
    byFamily,
    injected: rows.filter(row => row.injected).length,
    tokens: Math.round(rows.reduce((sum, row) => sum + row.tokens, 0) / rows.length),
  }
}

const off = await run(false)
const on = await run(true)
console.log(JSON.stringify({
  off: summarize(off),
  on: summarize(on),
  detail: QUESTIONS.map((question, index) => ({
    q: question.query,
    family: question.family,
    off: off[index].hitIds,
    on: on[index].hitIds,
    offPass: off[index].passed,
    onPass: on[index].passed,
  })),
}, null, 1))
