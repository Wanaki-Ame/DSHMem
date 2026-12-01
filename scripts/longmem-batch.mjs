/**
 * Batch LongMemEval-S retrieval evaluation over a stratified sample.
 *
 *   node scripts/longmem-batch.mjs --limit 50 [--vector] [--out file.json]
 *
 * Loads the full `longmemeval_s` split, samples `limit` questions stratified by
 * question type, rebuilds each question's corpus from its evidence sessions
 * plus real distractor sessions, and reports retrieval metrics.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { AuditLog } from '../dist/governance/audit.js'
import { resolveConfig } from '../dist/config.js'
import { MemoryService } from '../dist/memory/service.js'
import { createEstimator } from '../dist/search/budget.js'
import { OpenAIEmbeddingProvider, readApiKey } from '../dist/providers/embedding.js'
import { VectorChannel } from '../dist/providers/vector-channel.js'
import { MemoryStore } from '../test/helpers/core.mjs'

const args = process.argv.slice(2)
const flag = name => args.includes(name)
const value = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback
}

const LIMIT = Number(value('--limit', '50'))
const SESSIONS = Number(value('--sessions', '50'))
const TOP_K = 10
const useVector = flag('--vector')
const outPath = value('--out', '')

const data = JSON.parse(readFileSync('.calib/longmemeval_s.json', 'utf8'))
const byType = new Map()
for (const item of data) {
  const bucket = byType.get(item.question_type) ?? []
  bucket.push(item)
  byType.set(item.question_type, bucket)
}

// Seeded deterministic shuffle so repeated runs compare like for like.
function seeded(seed) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x100000000
  }
}
const random = seeded(42)

const types = [...byType.keys()].sort()
const share = LIMIT / data.length
const picked = []
for (const type of types) {
  const pool = [...byType.get(type)]
  for (let index = pool.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1))
    ;[pool[index], pool[swap]] = [pool[swap], pool[index]]
  }
  const take = Math.max(1, Math.round(pool.length * share))
  picked.push(...pool.slice(0, take))
}
const instances = picked.slice(0, LIMIT)
if (outPath !== '') writeFileSync(outPath, JSON.stringify(instances))

const provider = useVector
  ? new OpenAIEmbeddingProvider({
    baseUrl: process.env.DSHMEM_EMBEDDING_BASE_URL ?? 'https://api.openai.com/v1',
    model: process.env.DSHMEM_EMBEDDING_MODEL ?? 'text-embedding-3-small',
    apiKey: readApiKey('DSHMEM_EMBEDDING_KEY'),
  })
  : undefined

const identity = { sessionId: 'batch', cwd: process.cwd(), projectKey: 'batch' }
const rows = []
let index = 0

for (const item of instances) {
  index += 1
  const startedAt = Date.now()
  const sessions = item.haystack_sessions ?? []
  const ids = item.haystack_session_ids ?? []
  const evidence = new Set(item.answer_session_ids ?? [])
  const distractors = ids.map((_, index) => index).filter(index => !evidence.has(ids[index]))
  const keep = ids.map((_, index) => index).filter(index => evidence.has(ids[index]))
  while (keep.length < SESSIONS && distractors.length > 0) {
    keep.push(distractors.splice(Math.floor(random() * distractors.length), 1)[0])
  }
  keep.sort()

  const channels = provider === undefined
    ? []
    : [new VectorChannel(provider, { timeoutMs: 300_000, maxCandidates: 600, topK: 20, minScore: 0.45, cacheLimit: 4096 })]
  const service = new MemoryService({
    store: new MemoryStore(),
    config: resolveConfig({
      maxContentChars: 4000,
      toolTopK: TOP_K,
      toolTokens: 4000,
      recencyBand: Number(process.env.DSHMEM_RECENCY_BAND ?? '0'),
      dedupeHits: process.env.DSHMEM_DEDUPE !== '0',
      scoreDecay: Number(process.env.DSHMEM_SCORE_DECAY ?? '0'),
    }),
    audit: new AuditLog({ fileEnabled: false, file: '', maxEntries: 10 }),
    estimator: createEstimator(),
    channels,
  })
  await service.init()
  const meta = new Map()
  for (const index of keep) {
    const sessionId = ids[index]
    for (const turn of sessions[index] ?? []) {
      if ((turn.content ?? '').trim() === '') continue
      const record = await service.remember(identity, {
        content: turn.content.slice(0, 4000),
        kind: 'fact',
        source: 'agent-tool',
        sessionId,
      })
      meta.set(record.id, { session: sessionId, hasAnswer: Boolean(turn.has_answer) })
    }
  }
  const result = await service.recall(identity, { query: item.question, topK: TOP_K, maxTokens: 4000, minScore: 0.01, mode: 'tool' })
  const hits = result.hits.map(hit => meta.get(hit.id)).filter(Boolean)
  const evidenceRank = hits.findIndex(hit => evidence.has(hit.session))
  const covered = new Set(hits.filter(hit => evidence.has(hit.session)).map(hit => hit.session))
  const evidenceHitCount = covered.size
  const answerRank = hits.findIndex(hit => hit.hasAnswer)
  const normalize = text => String(text).toLowerCase().replace(/[\s,.!?'"“”‘’]/gu, '')
  const answerText = normalize(item.answer)
  const answerInHits = answerText !== '' && result.hits.some(hit => normalize(hit.content).includes(answerText))
  rows.push({
    id: item.question_id,
    type: item.question_type,
    evidenceRank,
    answerRank,
    answerInHits,
    evidenceHitCount,
    evidenceTotal: evidence.size,
    turns: [...meta.values()].length,
    tokens: result.usage.tokens,
    elapsedMs: Date.now() - startedAt,
    question: item.question,
    answer: item.answer,
    topHits: result.hits.slice(0, 3).map(hit => hit.content.slice(0, 220).replace(/\s+/gu, ' ')),
  })
  await service.close()
  console.error(`[${index}/${instances.length}] ${item.question_type} turns=${meta.size} ${Date.now() - startedAt}ms`)
}

const percentile = (values, ratio) => {
  if (values.length === 0) return 0
  const sorted = [...values].sort((left, right) => left - right)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1))]
}

const percentiles = subset => {
  const values = subset.map(row => row.elapsedMs).filter(value => typeof value === 'number')
  return values.length === 0 ? {} : { p50Ms: percentile(values, 0.5), p95Ms: percentile(values, 0.95) }
}

const summarize = (subset) => {
  const n = subset.length
  const ratio = count => `${count}/${n}`
  return {
    n,
    evidenceAt5: ratio(subset.filter(row => row.evidenceRank >= 0 && row.evidenceRank < 5).length),
    answerAt5: ratio(subset.filter(row => row.answerRank >= 0 && row.answerRank < 5).length),
    answerAt10: ratio(subset.filter(row => row.answerRank >= 0).length),
    answerInHits: ratio(subset.filter(row => row.answerInHits).length),
    multiEvidence: (() => {
      const multi = subset.filter(row => row.evidenceTotal >= 2)
      if (multi.length === 0) return '0/0'
      return `${multi.filter(row => row.evidenceHitCount >= row.evidenceTotal).length}/${multi.length}`
    })(),
    tokens: Math.round(subset.reduce((sum, row) => sum + row.tokens, 0) / Math.max(1, n)),
    ...percentiles(subset),
  }
}

const byFamily = {}
for (const type of types) byFamily[type] = summarize(rows.filter(row => row.type === type))
const report = { mode: useVector ? 'vector' : 'lexical', limit: rows.length, overall: summarize(rows), byFamily, rows }
if (flag('--judge')) {
  const perType = new Map()
  const picked = []
  for (const row of rows) {
    const count = perType.get(row.type) ?? 0
    if (count >= 4) continue
    perType.set(row.type, count + 1)
    picked.push({ id: row.id, type: row.type, question: row.question, answer: row.answer, topHits: row.topHits })
  }
  writeFileSync('.calib/judge-sheet.json', JSON.stringify(picked, null, 1))
  console.error(`judge sheet: ${picked.length} rows`)
}
console.log(JSON.stringify(report, null, 1))
if (outPath !== '') writeFileSync(`${outPath}.report.json`, JSON.stringify(report, null, 1))


