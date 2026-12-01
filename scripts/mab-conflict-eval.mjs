/**
 * MemoryAgentBench Conflict Resolution retrieval evaluation.
 *
 * Each case is a numbered fact list where later facts overwrite earlier ones,
 * followed by questions whose correct answer is the latest value. We load every
 * fact as a memory, ask each question, and check whether the gold answer lands
 * in the top-1 and top-5 hits — plus whether a stale conflicting fact ranks
 * above it.
 *
 *   node scripts/mab-conflict-eval.mjs [--case 4] [--limit 50] [--vector]
 */

import { readFileSync } from 'node:fs'
import { AuditLog } from '../dist/governance/audit.js'
import { resolveConfig } from '../dist/config.js'
import { MemoryService } from '../dist/memory/service.js'
import { createEstimator } from '../dist/search/budget.js'
import { MemoryStore } from '../test/helpers/core.mjs'

const args = process.argv.slice(2)
const flag = name => args.includes(name)
const value = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback
}

const cases = JSON.parse(readFileSync('.calib/mab/conflict.json', 'utf8'))
const caseIndex = Number(value('--case', '4'))
const limit = Number(value('--limit', '50'))
const spacing = Number(value('--spacing', '0'))
const topK = Number(value('--topk', '5'))
const caseData = cases[caseIndex]
if (caseData === undefined) throw new Error('case not found')

const normalize = text => String(text).toLowerCase().replace(/[\s,.!?'"“”‘’]/gu, '')

const service = new MemoryService({
  store: new MemoryStore(),
  config: resolveConfig({
    maxContentChars: 4000,
    maxRecordsPerScope: 40000,
    toolTopK: topK,
    toolTokens: 4000,
    recencyBand: Number(process.env.DSHMEM_RECENCY_BAND ?? '0'),
    dedupeHits: process.env.DSHMEM_DEDUPE !== '0',
    supersedeOnWrite: process.env.DSHMEM_SUPERSEDE === '1',
  }),
  audit: new AuditLog({ fileEnabled: false, file: '', maxEntries: 10 }),
  estimator: createEstimator(),
})
await service.init()

const identity = { sessionId: 'mab', cwd: process.cwd(), projectKey: 'mab' }
const startedAt = Date.now()
const ids = []
for (const fact of caseData.facts) {
  if (fact.text.trim() === '') continue
  const record = await service.remember(identity, {
    content: fact.text,
    kind: 'fact',
    source: 'agent-tool',
    sessionId: 'mab-session',
  })
  ids.push({ id: record.id, fact })
  if (spacing > 0) await new Promise(resolve => setTimeout(resolve, spacing))
}
console.error(`loaded ${ids.length} facts in ${Date.now() - startedAt}ms`)

const factOf = new Map(ids.map(entry => [entry.id, entry.fact]))
const rows = []
for (const question of caseData.questions.slice(0, limit)) {
  const result = await service.recall(identity, { query: question.question, topK, maxTokens: 4000, minScore: 0.01, mode: 'tool' })
  const hits = result.hits.map(hit => ({ ...hit, fact: factOf.get(hit.id) }))
  const answers = question.answers.map(normalize).filter(answer => answer.length > 2)
  const rankOf = predicate => {
    for (let index = 0; index < hits.length; index += 1) {
      if (predicate(hits[index])) return index
    }
    return -1
  }
  const answerRank = rankOf(hit => answers.some(answer => normalize(hit.content).includes(answer)))
  const goldFact = hits[answerRank]
  rows.push({
    id: question.id,
    question: question.question,
    answers: question.answers,
    answerRank,
    top1Fact: hits[0]?.fact ?? null,
    hitFacts: hits.map(hit => hit.fact),
    goldFactIndex: goldFact?.fact?.index,
  })
}

const summarize = subset => ({
  n: subset.length,
  answerAt1: subset.filter(row => row.answerRank === 0).length,
  answerAt5: subset.filter(row => row.answerRank >= 0).length,
})
const all = summarize(rows)
const byKind = {
  sh: summarize(rows.filter(row => row.id.includes('_sh_'))),
  mh: summarize(rows.filter(row => row.id.includes('_mh_'))),
}
console.log(JSON.stringify({ case: caseData.id, facts: caseData.facts.length, topK, overall: all, byKind, failures: rows.filter(row => row.answerRank < 0).slice(0, 8) }, null, 1))
await service.close()




