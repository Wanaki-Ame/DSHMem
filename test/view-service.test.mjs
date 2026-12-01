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

test('firstHitRatio caps how much of the top hit reaches the text', async () => {
  const body = `记忆甲：${'甲'.repeat(370)}`
  const greedy = await makeService()
  await seed(greedy.service, [body])
  const single = await greedy.service.recall(identity(), { query: '记忆', mode: 'inject', maxTokens: 400 })
  const cappedService = await makeService({ config: { firstHitRatio: 0.5 } })
  await seed(cappedService.service, [body])
  const capped = await cappedService.service.recall(identity(), { query: '记忆', mode: 'inject', maxTokens: 400 })
  const chars = result => [...result.text].length
  assert.ok(chars(capped) < chars(single), 'a smaller share means less body')
  assert.ok(capped.usage.tokens <= 400 && single.usage.tokens <= 400)
  await greedy.service.close()
  await cappedService.service.close()
})

test('a pinned profile layer gets its own budget and the ranked layer takes the rest', async () => {
  const { service } = await makeService({
    config: { autoProfile: true, profileTopK: 1, profileTokens: 64 },
  })
  await service.remember(identity(), {
    content: '回答偏好：先给结论，代码里用中文注释',
    kind: 'preference',
    scope: 'global',
    importance: 5,
    source: 'agent-tool',
    sessionId: 'session-a',
  })
  await service.remember(identity(), {
    content: '本仓库用 npm test 运行测试',
    kind: 'decision',
    source: 'agent-tool',
    sessionId: 'session-a',
  })
  const result = await service.recall(identity(), {
    query: '回答偏好 运行测试',
    includeProfile: true,
    profileTopK: 1,
    mode: 'inject',
    maxTokens: 512,
  })
  assert.deepEqual(result.view.layers, [
    { name: 'profile', records: 1 },
    { name: 'recall', records: 1 },
  ])
  const profileAt = result.text.indexOf('回答偏好')
  const recallAt = result.text.indexOf('npm test')
  assert.ok(profileAt >= 0 && recallAt >= 0, 'both layers are represented')
  assert.ok(profileAt < recallAt, 'the pinned layer is rendered first')
  assert.ok(result.usage.tokens <= 512)
  await service.close()
})

test('profileTokens=0 folds the stable records back into the ranked layer', async () => {
  const { service } = await makeService({
    config: { autoProfile: true, profileTopK: 1, profileTokens: 0 },
  })
  await service.remember(identity(), {
    content: '回答偏好：先给结论',
    kind: 'preference',
    scope: 'global',
    importance: 5,
    source: 'agent-tool',
    sessionId: 'session-a',
  })
  await service.remember(identity(), {
    content: '本仓库用 npm test 运行测试',
    kind: 'decision',
    source: 'agent-tool',
    sessionId: 'session-a',
  })
  const result = await service.recall(identity(), {
    query: '回答偏好 运行测试',
    includeProfile: true,
    profileTopK: 1,
    mode: 'inject',
    maxTokens: 512,
  })
  assert.deepEqual(result.view.layers, [{ name: 'recall', records: 2 }])
  await service.close()
})

test('a profile record that cannot fit its allowance is disclosed', async () => {
  const { service } = await makeService({
    config: { autoProfile: true, profileTopK: 1, profileTokens: 1 },
  })
  await service.remember(identity(), {
    content: `回答偏好：先给结论。${'补充说明'.repeat(20)}`,
    kind: 'preference',
    scope: 'global',
    importance: 5,
    source: 'agent-tool',
    sessionId: 'session-a',
  })
  await service.remember(identity(), {
    content: '本仓库用 npm test 运行测试',
    kind: 'decision',
    source: 'agent-tool',
    sessionId: 'session-a',
  })
  const result = await service.recall(identity(), {
    query: '回答偏好 运行测试',
    includeProfile: true,
    profileTopK: 1,
    mode: 'inject',
    maxTokens: 512,
  })
  assert.ok(result.view.diagnostics.some(diagnostic => diagnostic.code === 'profile-budget-capped'))
  assert.ok(result.usage.tokens <= 512)
  await service.close()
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
