// Real-endpoint verification: embed, cosine recall, and RRF fusion through the
// real MemoryService with the configured OpenAI-compatible provider.
import { performance } from 'node:perf_hooks'
import { AuditLog } from '../dist/governance/audit.js'
import { resolveConfig } from '../dist/config.js'
import { MemoryService } from '../dist/memory/service.js'
import { createEstimator } from '../dist/search/budget.js'
import { OpenAIEmbeddingProvider, embeddingEndpoint, readApiKey } from '../dist/providers/embedding.js'
import { VectorChannel } from '../dist/providers/vector-channel.js'
import { MemoryStore } from '../test/helpers/core.mjs'

const baseUrl = process.env.DSHMEM_EMBEDDING_BASE_URL ?? 'https://api.openai.com/v1'
const model = process.env.DSHMEM_EMBEDDING_MODEL ?? 'text-embedding-3-small'
const key = readApiKey('DSHMEM_EMBEDDING_KEY')
if (key === '') {
  console.error('DSHMEM_EMBEDDING_KEY is empty')
  process.exit(2)
}

const provider = new OpenAIEmbeddingProvider({ baseUrl, model, apiKey: key })
const started = performance.now()
const first = await provider.embed(['记忆插件的向量召回测试'], AbortSignal.timeout(30_000))
console.log(JSON.stringify({ step: 'cold-embed', dimension: first[0]?.length, latencyMs: Math.round(performance.now() - started) }))
const warm = performance.now()
await provider.embed(['第二次请求'], AbortSignal.timeout(30_000))
console.log(JSON.stringify({ step: 'warm-embed', latencyMs: Math.round(performance.now() - warm) }))

const channel = new VectorChannel(provider, { timeoutMs: 30_000, maxCandidates: 50, topK: 5, minScore: 0.3, cacheLimit: 100 })
const identity = { sessionId: 'live', cwd: process.cwd(), projectKey: process.cwd() }
const service = new MemoryService({
  store: new MemoryStore(),
  config: resolveConfig({}),
  audit: new AuditLog({ fileEnabled: false, file: '', maxEntries: 20 }),
  estimator: createEstimator(),
  channels: [channel],
})
await service.init()
await service.remember(identity, { content: '用户偏好深色主题，界面一直用暗色配色。', kind: 'preference', source: 'agent-tool', sessionId: 'live' })
await service.remember(identity, { content: '部署必须走审批，生产环境不允许直接发布。', kind: 'decision', source: 'agent-tool', sessionId: 'live' })
await service.remember(identity, { content: '本仓库用 npm test 跑全套测试。', kind: 'decision', source: 'agent-tool', sessionId: 'live' })

for (const query of ['夜间配色怎么设置', '发布到线上要谁批准', '怎么跑测试']) {
  const recallStarted = performance.now()
  const result = await service.recall(identity, { query, minScore: 0.05, topK: 4, maxTokens: 512, mode: 'tool' })
  console.log(JSON.stringify({
    query,
    latencyMs: Math.round(performance.now() - recallStarted),
    hits: result.hits.map(hit => ({ score: Math.round(hit.score * 1000) / 1000, content: hit.content.slice(0, 30) })),
  }))
}
await service.close()
