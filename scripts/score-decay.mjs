/**
 * scoreDecay calibration over the repository's two offline corpora.
 *
 *   node scripts/score-decay.mjs [--decays 0,0.4,0.5,0.6,0.8] [--json]
 *
 * `scoreDecay` stops filling once the next hit scores below
 * `best × decay^rank`. It is off by default because it can change calibrated
 * recall; this script measures both sides of that trade at once:
 *
 *   - the 16-question LOCOMO-style replay (answer coverage, token cost);
 *   - the calibration bank (reachable recall, small-talk and ordinary-request
 *     false injections), which is the gate `test/calibration.test.mjs` enforces.
 *
 * A decay setting is only worth a default change if the calibration gate keeps
 * its bounds and the replay does not lose passes while paying fewer tokens.
 */

import { AuditLog } from '../dist/governance/audit.js'
import { resolveConfig } from '../dist/config.js'
import { MemoryService } from '../dist/memory/service.js'
import { createEstimator } from '../dist/search/budget.js'
import { featuresOf } from '../dist/search/tokenize.js'
import { BANK } from '../test/calibration/bank.mjs'
import { NEGATIVES, POSITIVES } from '../test/calibration/queries.mjs'
import { MEMORIES, QUESTIONS, THRESHOLD } from '../test/benchmark/dataset.mjs'
import { MemoryStore } from '../test/helpers/core.mjs'

const args = process.argv.slice(2)
const flag = name => args.includes(name)
const value = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback
}
const DECAYS = String(value('--decays', '0,0.4,0.5,0.6,0.8')).split(',').map(Number).filter(Number.isFinite)
const asJson = flag('--json')

const identity = { sessionId: 'score-decay', cwd: process.cwd(), projectKey: process.cwd() }
const audit = () => new AuditLog({ fileEnabled: false, file: '', maxEntries: 10 })
const estimator = createEstimator()

async function serviceFor(overrides) {
  const service = new MemoryService({
    store: new MemoryStore(),
    config: resolveConfig(overrides),
    audit: audit(),
    estimator,
  })
  await service.init()
  return service
}

/** Build the 25-memory replay corpus. */
async function benchmarkService(scoreDecay) {
  const service = await serviceFor({ toolTopK: 5, toolTokens: 2000, scoreDecay })
  const byRecord = new Map()
  for (const memory of MEMORIES) {
    const record = await service.remember(identity, {
      content: memory.content,
      kind: memory.kind,
      source: 'agent-tool',
      sessionId: `session-${memory.session}`,
    })
    byRecord.set(record.id, memory.id)
  }
  return { service, byRecord }
}

async function runBenchmark(scoreDecay) {
  const { service, byRecord } = await benchmarkService(scoreDecay)
  let passed = 0
  let tokens = 0
  let hits = 0
  for (const question of QUESTIONS) {
    const result = await service.recall(identity, {
      query: question.query,
      topK: 5,
      maxTokens: 2000,
      minScore: 0.01,
      mode: 'tool',
    })
    const ids = result.hits.map(hit => byRecord.get(hit.id) ?? hit.id)
    const clean = question.family !== 'negative'
    const ok = clean
      ? question.expected.every(id => ids.includes(id))
      : result.hits.every(hit => hit.score < THRESHOLD)
    if (ok) passed += 1
    tokens += result.usage.tokens
    hits += result.hits.length
  }
  await service.close()
  return {
    passed: `${passed}/${QUESTIONS.length}`,
    avgTokens: Math.round(tokens / QUESTIONS.length),
    avgHits: Math.round((hits / QUESTIONS.length) * 10) / 10,
  }
}

/** Reachable positives: queries sharing a rare token or identifier with the expected record. */
function reachablePositives() {
  const documents = BANK.map(entry => ({ slug: entry.slug, features: featuresOf(`${entry.content} ${entry.tags.join(' ')}`) }))
  const df = new Map()
  for (const document of documents) {
    for (const token of document.features.tokens) df.set(token, (df.get(token) ?? 0) + 1)
  }
  const rareLimit = Math.max(2, Math.round(BANK.length * 0.05))
  return new Set(POSITIVES.filter(item => {
    const query = featuresOf(item.text)
    for (const document of documents.filter(entry => item.expect.includes(entry.slug))) {
      for (const identifier of query.identifiers) {
        if (document.features.identifiers.has(identifier)) return true
      }
      for (const token of query.tokens) {
        const frequency = df.get(token) ?? 0
        if (frequency > 0 && frequency <= rareLimit && document.features.tokens.has(token)) return true
      }
    }
    return false
  }).map(item => item.text))
}

async function runCalibration(scoreDecay) {
  const { service, ids } = await (async () => {
    const instance = await serviceFor({ scoreDecay })
    const map = new Map()
    for (const entry of BANK) {
      const record = await instance.remember(identity, {
        content: entry.content,
        kind: entry.kind,
        scope: entry.scope,
        tags: entry.tags,
        importance: entry.importance,
        source: 'agent-tool',
        sessionId: identity.sessionId,
      })
      map.set(entry.slug, record.id)
    }
    return { service: instance, ids: map }
  })()
  const reachable = reachablePositives()
  let recallHits = 0
  let recallTotal = 0
  let tokens = 0
  for (const item of POSITIVES) {
    const result = await service.recall(identity, {
      query: item.text,
      minScore: 0.28,
      topK: 4,
      maxTokens: 512,
      mode: 'inject',
    })
    tokens += result.usage.tokens
    if (!reachable.has(item.text)) continue
    recallTotal += 1
    const expected = item.expect.map(slug => ids.get(slug))
    if (result.hits.some(hit => expected.includes(hit.id))) recallHits += 1
  }
  let smalltalk = 0
  let ordinary = 0
  for (const item of NEGATIVES) {
    const result = await service.recall(identity, {
      query: item.text,
      minScore: 0.28,
      topK: 4,
      maxTokens: 512,
      mode: 'inject',
    })
    if (result.hits.length === 0) continue
    if (item.group === 'smalltalk') smalltalk += 1
    if (item.group === 'in-project') ordinary += 1
  }
  await service.close()
  return {
    reachable: `${recallHits}/${recallTotal} (${((recallHits / recallTotal) * 100).toFixed(1)}%)`,
    smalltalk,
    ordinary,
    avgTokens: Math.round((tokens / POSITIVES.length) * 10) / 10,
  }
}

const rows = []
for (const scoreDecay of DECAYS) {
  rows.push({ scoreDecay, replay: await runBenchmark(scoreDecay), calibration: await runCalibration(scoreDecay) })
}

if (asJson) {
  console.log(JSON.stringify({ decays: DECAYS, rows }, null, 1))
} else {
  console.log('| scoreDecay | 16 题回放 | 平均 tokens | 平均命中 | 可达召回 | 寒暄误注入 | 普通误注入 | 注入平均 tokens |')
  console.log('|---|---|---:|---:|---|---:|---:|---:|')
  for (const row of rows) {
    const { replay, calibration } = row
    console.log(`| ${row.scoreDecay} | ${replay.passed} | ${replay.avgTokens} | ${replay.avgHits} | ${calibration.reachable} | ${calibration.smalltalk} | ${calibration.ordinary} | ${calibration.avgTokens} |`)
  }
}
