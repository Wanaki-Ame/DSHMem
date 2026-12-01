import assert from 'node:assert/strict'
import { test } from 'node:test'
import { identity, makeService } from './helpers/core.mjs'

async function seed(service, contents) {
  for (const content of contents) {
    await service.remember(identity(), { content, kind: 'fact', source: 'agent-tool', sessionId: 'session-a' })
  }
}

test('recall returns a view envelope that matches its usage', async () => {
  const { service } = await makeService()
  await seed(service, ['本仓库用 npm test 运行测试'])
  const result = await service.recall(identity(), { query: '运行测试' })
  assert.equal(result.view.kind, 'tool')
  assert.equal(result.view.budget.limit, result.usage.budget)
  assert.equal(result.view.budget.used, result.usage.tokens)
  assert.equal(result.view.budget.estimator, result.usage.estimator)
  assert.match(result.view.id, /^view:[0-9a-f]{12}$/u)
  assert.deepEqual(result.view.layers, [{ name: 'recall', records: 1 }])
  assert.deepEqual(result.view.diagnostics, [])
})

test('automatic injection is labelled as an inject view', async () => {
  const { service } = await makeService()
  await seed(service, ['本仓库用 npm test 运行测试'])
  const result = await service.recall(identity(), { query: '运行测试', mode: 'inject', maxTokens: 512 })
  assert.equal(result.view.kind, 'inject')
  assert.equal(result.view.budget.limit, 512)
  assert.ok(result.view.budget.used <= 512)
})

test('two identical recalls produce the same view id', async () => {
  const { service } = await makeService()
  await seed(service, ['本仓库用 npm test 运行测试'])
  const first = await service.recall(identity(), { query: '运行测试', maxTokens: 256 })
  const second = await service.recall(identity(), { query: '运行测试', maxTokens: 256 })
  assert.equal(first.view.id, second.view.id)
})

test('a tight budget discloses what it dropped', async () => {
  const { service } = await makeService({ config: { dedupeHits: false } })
  await seed(service, [
    '运行测试的第 0 条补充说明，包含较长的中文描述以确保预算生效',
    '运行测试的第 1 条补充说明，包含较长的中文描述以确保预算生效',
    '运行测试的第 2 条补充说明，包含较长的中文描述以确保预算生效',
  ])
  const result = await service.recall(identity(), { query: '运行测试', topK: 3, maxTokens: 40 })
  assert.ok(result.usage.tokens <= 40)
  const codes = new Set(result.view.diagnostics.map(diagnostic => diagnostic.code))
  assert.ok(codes.has('budget-dropped') || codes.has('budget-stubbed') || codes.has('records-truncated'))
  assert.ok(result.text.length > 0, 'a disclosure still leaves a readable block')
})

test('a degraded vector channel is reported instead of hidden', async () => {
  const channel = { name: 'vector', rank: async () => { throw new Error('offline') } }
  const { service } = await makeService({ channels: [channel] })
  await seed(service, ['本仓库用 npm test 运行测试'])
  const result = await service.recall(identity(), { query: '运行测试' })
  const degraded = result.view.diagnostics.find(diagnostic => diagnostic.code === 'vector-degraded')
  assert.ok(degraded !== undefined)
  assert.match(degraded.message, /vector/u)
  assert.equal(result.hits.length, 1, 'lexical recall still answers')
})

test('a shortened first hit is reported instead of being silent', async () => {
  const { service } = await makeService()
  await seed(service, [`运行测试的命令说明：${'细节'.repeat(470)}`])
  const result = await service.recall(identity(), { query: '运行测试', mode: 'inject', maxTokens: 512 })
  assert.ok(result.hits.length > 0)
  assert.ok(result.view.diagnostics.some(diagnostic => diagnostic.code === 'first-hit-capped'))
  assert.ok(result.usage.tokens <= 512)
})

test('firstHitRatio trades body depth for breadth', async () => {
  const greedy = await makeService()
  const records = [
    `记忆甲：${'甲'.repeat(370)}`,
    `记忆乙：${'乙'.repeat(36)}`,
  ]
  await seed(greedy.service, records)
  const single = await greedy.service.recall(identity(), { query: '记忆', mode: 'inject', maxTokens: 400, topK: 2 })
  const spreadService = await makeService({ config: { firstHitRatio: 0.5 } })
  await seed(spreadService.service, records)
  const spread = await spreadService.service.recall(identity(), { query: '记忆', mode: 'inject', maxTokens: 400, topK: 2 })
  assert.equal(single.hits.filter(hit => hit.stub !== true).length, 1, 'default: one deep hit')
  assert.equal(spread.hits.filter(hit => hit.stub !== true).length, 2, 'capped: two shallower hits')
  await greedy.service.close()
  await spreadService.service.close()
})

test('a record shown as a stub is flagged in the structured hits', async () => {
  const { service } = await makeService({ config: { stubChars: 12, discloseTruncation: false } })
  await seed(service, [
    `记忆甲：${'甲'.repeat(90)}`,
    `记忆乙：${'乙'.repeat(90)}`,
  ])
  const result = await service.recall(identity(), { query: '记忆', maxTokens: 160, topK: 2 })
  assert.ok(result.hits.length === 2, 'both records are represented')
  assert.ok(result.hits.some(hit => hit.stub === true), 'the overflow record is a stub')
  const stub = result.hits.find(hit => hit.stub === true)
  assert.ok(result.text.includes(stub.id), 'the stub text carries the id')
  assert.ok(result.usage.tokens <= 160)
})
