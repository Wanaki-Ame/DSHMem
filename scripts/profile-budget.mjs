/**
 * Layered-budget experiment over a synthetic corpus.
 *
 *   node scripts/profile-budget.mjs [--records 5000] [--queries 200] [--json]
 *
 * The corpus is built in pairs: every tenth pair carries one profile-eligible
 * global preference and one ranked project fact that share a single rare token.
 * A query is that token, so both the pinned layer and the ranked layer always
 * have exactly one candidate — which makes the budget split measurable instead
 * of a ranking accident.
 *
 * For each budget configuration this prints average tokens, hits, target recall,
 * how often the pinned layer appears or is capped, and recall latency.
 *
 *   - `profileTokens=0`: one shared budget; a long profile record can consume it.
 *   - `profileTokens>0`: the profile layer is pinned; the ranked layer receives
 *     exactly the remainder.
 *
 * These are budget/plumbing metrics, not a claim about semantic answer quality.
 */

import { performance } from 'node:perf_hooks'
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
const RECORDS = Math.max(10, Number(value('--records', '5000')))
const QUERIES = Math.max(1, Number(value('--queries', '200')))
const BUDGETS = String(value('--budgets', '512,1024')).split(',').map(Number).filter(Number.isFinite)
const PROFILE_TOKENS = String(value('--profile-tokens', '0,64,128,256')).split(',').map(Number).filter(Number.isFinite)
const asJson = flag('--json')

/** Deterministic LCG so repeated runs compare like for like. */
function seeded(seed) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x100000000
  }
}
const random = seeded(20261201)

const FILLER = [
  '这条说明用来占位，模拟真实会话里较长的背景描述。',
  '补充：该结论来自上周的复盘，后续若有变化会再修正。',
  '相关上下文包括部署流程、回滚步骤与值班安排。',
  '这里还有一段更长的说明，用来把单条记忆推到中等长度，从而真正触发预算截断。',
]

function body(prefix, targetChars) {
  let text = prefix
  while ([...text].length < targetChars) text += FILLER[Math.floor(random() * FILLER.length)]
  return [...text].slice(0, targetChars).join('')
}

/** 10% of pairs carry a profile-eligible preference. */
const PROFILE_EVERY = 10
const PAIRS = Math.max(1, Math.floor(RECORDS / 2))

const profileRecords = []
const rankedRecords = []
for (let pair = 0; pair < PAIRS; pair += 1) {
  const token = `QT${pair}`
  if (pair % PROFILE_EVERY === 0) {
    profileRecords.push({
      content: body(`回答格式偏好 P${pair}，主题 ${token}，`, random() < 0.7 ? 520 : 120),
      kind: 'preference',
      scope: 'global',
      importance: 5,
      token,
    })
  }
  rankedRecords.push({
    content: body(`项目事实 F${pair}，主题 ${token}，`, random() < 0.2 ? 520 : random() < 0.5 ? 120 : 40),
    kind: pair % 3 === 0 ? 'decision' : 'fact',
    scope: 'project',
    importance: 3 + (pair % 2),
    token,
  })
}
// Filler records so the corpus matches --records and the index is realistically dense.
for (let index = 0; profileRecords.length + rankedRecords.length < RECORDS; index += 1) {
  rankedRecords.push({
    content: body(`项目事实 X${index}，主题 QF${index}，`, random() < 0.2 ? 520 : random() < 0.5 ? 120 : 40),
    kind: 'fact',
    scope: 'project',
    importance: 3,
    token: `QF${index}`,
  })
}

/** Queries target only pairs that have a profile record, so both layers exist. */
const profileTokensOnly = profileRecords.map(record => record.token)
const queries = []
for (let index = 0; index < Math.min(QUERIES, profileTokensOnly.length); index += 1) {
  const token = profileTokensOnly[Math.floor((index / Math.min(QUERIES, profileTokensOnly.length)) * profileTokensOnly.length)]
  queries.push({ query: token, expect: token })
}

const identity = { sessionId: 'profile-budget', cwd: process.cwd(), projectKey: 'profile-budget' }
const audit = () => new AuditLog({ fileEnabled: false, file: '', maxEntries: 10 })
const estimator = createEstimator()

function percentile(values, ratio) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((left, right) => left - right)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1))]
}

async function buildCorpus() {
  const store = new MemoryStore()
  const service = new MemoryService({ store, config: resolveConfig({ maxRecordsPerScope: 1_000_000 }), audit: audit(), estimator })
  await service.init()
  for (const record of profileRecords) {
    await service.remember(identity, {
      content: record.content,
      kind: record.kind,
      scope: record.scope,
      importance: record.importance,
      source: 'agent-tool',
      sessionId: 'corpus',
    })
  }
  const target = new Map()
  for (const record of rankedRecords) {
    const stored = await service.remember(identity, {
      content: record.content,
      kind: record.kind,
      scope: record.scope,
      importance: record.importance,
      source: 'agent-tool',
      sessionId: 'corpus',
    })
    target.set(record.token, stored.id)
  }
  await service.close()
  return { store, target }
}

/** Run one configuration and return its metrics. */
async function runConfig(store, targets, budget, profileTokens) {
  const service = new MemoryService({
    store,
    config: resolveConfig({
      autoProfile: true,
      profileTopK: 1,
      profileTokens,
      dedupeHits: false,
      maxRecordsPerScope: 1_000_000,
      injectTokens: budget,
      injectTopK: 4,
      toolTopK: 4,
      toolTokens: budget,
    }),
    audit: audit(),
    estimator,
  })
  await service.init()
  const rows = []
  for (const item of queries) {
    const started = performance.now()
    const result = await service.recall(identity, {
      query: item.query,
      topK: 4,
      maxTokens: budget,
      mode: 'inject',
      includeProfile: true,
      profileTopK: 1,
    })
    const elapsed = performance.now() - started
    const ids = result.hits.map(hit => hit.id)
    const codes = new Set(result.view.diagnostics.map(diagnostic => diagnostic.code))
    rows.push({
      tokens: result.usage.tokens,
      hits: result.hits.length,
      target: ids.includes(targets.get(item.expect)),
      profileLayer: result.view.layers.some(layer => layer.name === 'profile' && layer.records > 0),
      profileCapped: codes.has('profile-budget-capped'),
      elapsed,
    })
  }
  await service.close()
  const n = rows.length
  const percent = count => Math.round((count / n) * 1000) / 10
  return {
    label: `profileTokens=${profileTokens} budget=${budget}`,
    n,
    avgTokens: Math.round(rows.reduce((sum, row) => sum + row.tokens, 0) / n),
    avgHits: Math.round((rows.reduce((sum, row) => sum + row.hits, 0) / n) * 10) / 10,
    targetRecall: percent(rows.filter(row => row.target).length),
    profileLayer: percent(rows.filter(row => row.profileLayer).length),
    profileCapped: percent(rows.filter(row => row.profileCapped).length),
    p50: Math.round(percentile(rows.map(row => row.elapsed), 0.5) * 100) / 100,
    p95: Math.round(percentile(rows.map(row => row.elapsed), 0.95) * 100) / 100,
  }
}

const startedAt = performance.now()
const { store, target } = await buildCorpus()
const buildMs = Math.round(performance.now() - startedAt)

const results = []
for (const budget of BUDGETS) {
  for (const profileTokens of PROFILE_TOKENS) {
    results.push(await runConfig(store, target, budget, profileTokens))
  }
}

if (asJson) {
  console.log(JSON.stringify({ records: RECORDS, queries: queries.length, profileRecords: profileRecords.length, rankedRecords: rankedRecords.length, buildMs, results }, null, 1))
} else {
  console.log(`corpus: ${RECORDS} records (${profileRecords.length} profile / ${rankedRecords.length} ranked), ${queries.length} queries, built in ${buildMs} ms\n`)
  console.log('| 配置 | 平均 tokens | 平均命中 | 目标命中率 | profile 层出现率 | profile 被裁率 | p50 ms | p95 ms |')
  console.log('|---|---:|---:|---:|---:|---:|---:|---:|')
  for (const row of results) {
    console.log(`| ${row.label} | ${row.avgTokens} | ${row.avgHits} | ${row.targetRecall}% | ${row.profileLayer}% | ${row.profileCapped}% | ${row.p50} | ${row.p95} |`)
  }
}
