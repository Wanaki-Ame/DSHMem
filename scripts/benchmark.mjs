/**
 * LOCOMO-style benchmark: lexical recall vs lexical + real vector recall.
 *
 * Usage:
 *   node scripts/benchmark.mjs                 # lexical coverage mode
 *   node scripts/benchmark.mjs --bm25          # opt-in BM25 comparison
 *   DSHMEM_QUERY_ALIASES_JSON='{"凭证":"登录凭证"}' node scripts/benchmark.mjs
 *   DSHMEM_EMBEDDING_KEY=... node scripts/benchmark.mjs --vector
 *   ... --json                                # machine-readable output
 */

import { performance } from 'node:perf_hooks'
import { AuditLog } from '../dist/governance/audit.js'
import { resolveConfig } from '../dist/config.js'
import { MemoryService } from '../dist/memory/service.js'
import { createEstimator } from '../dist/search/budget.js'
import { OpenAIEmbeddingProvider, readApiKey } from '../dist/providers/embedding.js'
import { VectorChannel } from '../dist/providers/vector-channel.js'
import { MemoryStore } from '../test/helpers/core.mjs'
import { MEMORIES, QUESTIONS, THRESHOLD } from '../test/benchmark/dataset.mjs'

const args = new Set(process.argv.slice(2))
const useVector = args.has('--vector')
const lexicalMode = args.has('--bm25') ? 'bm25' : 'coverage'
const asJson = args.has('--json')
const TOP_K = 5

const identity = { sessionId: 'benchmark', cwd: process.cwd(), projectKey: process.cwd() }

function makeAudit() {
  return new AuditLog({ fileEnabled: false, file: '', maxEntries: 10 })
}

async function buildService(vector) {
  const channels = []
  if (vector) {
    const key = readApiKey('DSHMEM_EMBEDDING_KEY')
    if (key === '') throw new Error('--vector needs DSHMEM_EMBEDDING_KEY')
    const provider = new OpenAIEmbeddingProvider({
      baseUrl: process.env.DSHMEM_EMBEDDING_BASE_URL ?? 'https://api.openai.com/v1',
      model: process.env.DSHMEM_EMBEDDING_MODEL ?? 'text-embedding-3-small',
      apiKey: key,
    })
    const minScore = Number(process.env.DSHMEM_VECTOR_MIN_SCORE ?? '0.45')
    channels.push(new VectorChannel(provider, { timeoutMs: 30_000, maxCandidates: 64, topK: 12, minScore, cacheLimit: 512 }))
  }
  const service = new MemoryService({
    store: new MemoryStore(),
    config: resolveConfig({
      toolTopK: TOP_K,
      toolTokens: 2000,
      lexicalMode,
      queryAliases: parseAliases(),
    }),
    audit: makeAudit(),
    estimator: createEstimator(),
    channels,
  })
  await service.init()
  const byContent = new Map()
  for (const memory of MEMORIES) {
    const record = await service.remember(identity, {
      content: memory.content,
      kind: memory.kind,
      source: 'agent-tool',
      sessionId: `session-${memory.session}`,
    })
    byContent.set(record.id, memory.id)
  }
  return { service, byContent }
}

function parseAliases() {
  const raw = process.env.DSHMEM_QUERY_ALIASES_JSON
  if (raw === undefined || raw.trim() === '') return {}
  try {
    const value = JSON.parse(raw)
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {}
  } catch {
    throw new Error('DSHMEM_QUERY_ALIASES_JSON must be a JSON object')
  }
}

function percentile(values, ratio) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1))
  return sorted[index]
}

async function run(vector) {
  const { service, byContent } = await buildService(vector)
  const rows = []
  for (const question of QUESTIONS) {
    const started = performance.now()
    const result = await service.recall(identity, {
      query: question.query,
      topK: TOP_K,
      maxTokens: 2000,
      minScore: 0.01,
      mode: 'tool',
    })
    const latency = performance.now() - started
    const hits = result.hits.map(hit => ({
      memoryId: byContent.get(hit.id) ?? hit.id,
      score: Math.round(hit.score * 1000) / 1000,
    }))
    const ids = hits.map(hit => hit.memoryId)
    const expected = question.expected
    const clean = question.family !== 'negative'
    const passed = clean
      ? expected.every(id => ids.includes(id))
      : hits.every(hit => hit.score < THRESHOLD)
    rows.push({
      id: question.id,
      family: question.family,
      query: question.query,
      expected,
      hits,
      passed,
      top1: clean && ids[0] !== undefined ? ids[0] : undefined,
      latency: Math.round(latency),
      tokenCost: result.usage.tokens,
    })
  }
  await service.close()
  return rows
}

function summarize(rows) {
  const byFamily = {}
  for (const row of rows) {
    const bucket = byFamily[row.family] ?? (byFamily[row.family] = { total: 0, passed: 0 })
    bucket.total += 1
    if (row.passed) bucket.passed += 1
  }
  const cleanRows = rows.filter(row => row.family !== 'negative')
  return {
    overall: { total: rows.length, passed: rows.filter(row => row.passed).length },
    families: Object.fromEntries(Object.entries(byFamily).map(([family, value]) => [family, `${value.passed}/${value.total}`])),
    top1: `${cleanRows.filter(row => row.top1 === row.expected[0]).length}/${cleanRows.length}`,
    averageTokens: Math.round(rows.reduce((sum, row) => sum + row.tokenCost, 0) / rows.length),
    latencyP50: percentile(rows.map(row => row.latency), 0.5),
    latencyP95: percentile(rows.map(row => row.latency), 0.95),
  }
}

const lexical = await run(false)
const vectorRows = useVector ? await run(true) : undefined

if (asJson) {
  console.log(JSON.stringify({ lexicalMode, aliases: parseAliases(), lexical: { rows: lexical, summary: summarize(lexical) }, vector: vectorRows === undefined ? null : { rows: vectorRows, summary: summarize(vectorRows) } }, null, 2))
} else {
  const lines = []
  lines.push('| 题 | 类型 | 查询 | 词法命中 | 词法#1 | 向量命中 | 向量#1 |')
  lines.push('|---|---|---|---|---|---|---|')
  for (let index = 0; index < QUESTIONS.length; index += 1) {
    const left = lexical[index]
    const right = vectorRows?.[index]
    const format = row => row === undefined
      ? '—'
      : `${row.passed ? '✔' : '✖'} ${row.hits.map(hit => hit.memoryId ?? '-').join(',') || '(空)'}`
    lines.push(`| ${left.id} | ${left.family} | ${left.query} | ${format(left)} | ${left.top1 ?? '—'} | ${format(right)} | ${right?.top1 ?? '—'} |`)
  }
  console.log(lines.join('\n'))
  console.log(`\nlexicalMode: ${lexicalMode}`)
  console.log('\nlexical:', JSON.stringify(summarize(lexical)))
  if (vectorRows !== undefined) console.log('vector :', JSON.stringify(summarize(vectorRows)))
}




