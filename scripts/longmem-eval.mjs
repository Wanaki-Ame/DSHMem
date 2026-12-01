/**
 * LongMemEval (oracle slice) retrieval evaluation.
 *
 * Each instance is its own memory corpus: the haystack turns are written as
 * memories, then the question is asked and we check whether the evidence
 * session (or the answer-bearing turn) reaches the top-k. This measures the
 * part a memory layer owns — retrieval — without an LLM answerer in the loop.
 *
 *   node scripts/longmem-eval.mjs            # lexical
 *   DSHMEM_EMBEDDING_KEY=... node scripts/longmem-eval.mjs --vector
 */

import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { AuditLog } from '../dist/governance/audit.js'
import { resolveConfig } from '../dist/config.js'
import { MemoryService } from '../dist/memory/service.js'
import { createEstimator } from '../dist/search/budget.js'
import { OpenAIEmbeddingProvider, readApiKey } from '../dist/providers/embedding.js'
import { VectorChannel } from '../dist/providers/vector-channel.js'
import { MemoryStore } from '../test/helpers/core.mjs'

const useVector = process.argv.includes('--vector')
const TOP_K = 10
const instances = JSON.parse(readFileSync(process.env.DSHMEM_SLICE ?? '.calib/longmem-slice.json', 'utf8'))

const provider = useVector
  ? new OpenAIEmbeddingProvider({
    baseUrl: process.env.DSHMEM_EMBEDDING_BASE_URL ?? 'https://api.openai.com/v1',
    model: process.env.DSHMEM_EMBEDDING_MODEL ?? 'text-embedding-3-small',
    apiKey: readApiKey('DSHMEM_EMBEDDING_KEY'),
  })
  : undefined

const identity = { sessionId: 'longmem', cwd: process.cwd(), projectKey: 'longmem' }

async function evaluate(instance) {
  const channels = provider === undefined
    ? []
    : [new VectorChannel(provider, {
      timeoutMs: Number(process.env.DSHMEM_VECTOR_TIMEOUT ?? 30_000),
      maxCandidates: Number(process.env.DSHMEM_MAX_CANDIDATES ?? 512),
      topK: 20,
      minScore: 0.45,
      cacheLimit: 4096,
    })]
  const service = new MemoryService({
    store: new MemoryStore(),
    config: resolveConfig({ maxContentChars: 4000, toolTopK: TOP_K, toolTokens: 4000 }),
    audit: new AuditLog({ fileEnabled: false, file: '', maxEntries: 10 }),
    estimator: createEstimator(),
    channels,
  })
  await service.init()
  const meta = new Map()
  for (const turn of instance.turns) {
    if (turn.content.trim() === '') continue
    const record = await service.remember(identity, {
      content: turn.content.slice(0, 4000),
      kind: 'fact',
      source: 'agent-tool',
      sessionId: turn.session,
    })
    meta.set(record.id, { session: turn.session, hasAnswer: turn.has_answer })
  }
  const started = performance.now()
  const result = await service.recall(identity, {
    query: instance.question,
    topK: TOP_K,
    maxTokens: 4000,
    minScore: 0.01,
    mode: 'tool',
  })
  const latency = Math.round(performance.now() - started)
  await service.close()

  const evidence = new Set(instance.answer_session_ids)
  const hitRecords = result.hits.map(hit => ({ meta: meta.get(hit.id), content: hit.content })).filter(hit => hit.meta !== undefined)
  const hits = hitRecords.map(hit => hit.meta)
  const evidenceRank = hits.findIndex(hit => evidence.has(hit.session))
  const answerRank = hits.findIndex(hit => hit.hasAnswer)
  const normalize = text => String(text).toLowerCase().replace(/[\\s,.!?'"”‘’]/gu, '')
  const answerText = normalize(instance.answer)
  const answerInHits = answerText !== '' && hitRecords.some(hit => normalize(hit.content).includes(answerText))
  return {
    id: instance.id,
    answerInHits,
    type: instance.type,
    question: instance.question,
    evidence,
    evidenceRank,
    answerRank,
    tokens: result.usage.tokens,
    latency,
    turns: instance.turns.length,
  }
}

const rows = []
for (const instance of instances) rows.push(await evaluate(instance))

function summarize(rows) {
  const hit = (row, rank) => (rank >= 0 ? 1 : 0)
  const byType = {}
  for (const row of rows) {
    const bucket = byType[row.type] ?? (byType[row.type] = { n: 0, evidence: 0, answer: 0, tokens: 0 })
    bucket.n += 1
    bucket.evidence += hit(row, row.evidenceRank)
    bucket.answer += hit(row, row.answerRank)
    bucket.tokens += row.tokens
  }
  const overall = {
    n: rows.length,
    evidenceAt5: rows.filter(row => row.evidenceRank >= 0 && row.evidenceRank < 5).length,
    answerAt5: rows.filter(row => row.answerRank >= 0 && row.answerRank < 5).length,
    evidenceAt10: rows.filter(row => row.evidenceRank >= 0).length,
    answerAt10: rows.filter(row => row.answerRank >= 0).length,
    answerableAt10: rows.filter(row => row.answerInHits).length,
    tokens: Math.round(rows.reduce((sum, row) => sum + row.tokens, 0) / rows.length),
    latencyP50: [...rows.map(row => row.latency)].sort((a, b) => a - b)[Math.floor(rows.length / 2)],
  }
  return { overall, byType }
}

const summary = summarize(rows)
console.log(JSON.stringify({ mode: useVector ? 'vector' : 'lexical', ...summary, rows: rows.map(row => ({
  id: row.id, type: row.type, answerInHits: row.answerInHits, evidenceRank: row.evidenceRank, answerRank: row.answerRank, tokens: row.tokens, q: row.question.slice(0, 60),
})) }, null, 1))



