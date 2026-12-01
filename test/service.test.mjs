import assert from 'node:assert/strict'
import { test } from 'node:test'
import { codeOf, fakeClock, FailingStore, identity, makeService, MemoryStore } from './helpers/core.mjs'

const PNPM = '本仓库用 pnpm test 运行测试'
const OTHER_PROJECT = identity({ sessionId: 'session-b', cwd: 'C:\\Repo\\B', projectKey: 'c:\\repo\\b' })

test('remember stores one atomic statement and dedupes exact bodies', async () => {
  const { service } = await makeService()
  const input = { content: PNPM, kind: 'decision', source: 'agent-tool', sessionId: 'session-a' }
  const first = await service.remember(identity(), input)
  assert.equal(first.status, 'created')
  assert.equal(first.rev, 1)
  assert.equal(first.scope, 'project')
  assert.match(first.id, /^m[0-9a-z]{10}$/u)

  const again = await service.remember(identity(), input)
  assert.equal(again.status, 'existing')
  assert.equal(again.id, first.id)
  assert.equal(again.rev, 1)

  const withMetadata = await service.remember(identity(), { ...input, importance: 5 })
  assert.equal(withMetadata.status, 'existing-metadata-differs')
  assert.equal(withMetadata.id, first.id)
  assert.equal(withMetadata.warnings.length, 1)
})

test('recall finds a command from a natural-language question and ignores unrelated queries', async () => {
  const { service } = await makeService()
  await service.remember(identity(), { content: PNPM, kind: 'decision', source: 'agent-tool', sessionId: 'session-a' })
  const hit = await service.recall(identity(), { query: '这个仓库怎么运行测试' })
  assert.equal(hit.hits.length, 1)
  assert.ok(hit.hits[0].score >= 0.28, `score ${hit.hits[0].score}`)
  assert.equal(hit.hits[0].content, PNPM)
  assert.ok(hit.text.startsWith('【记忆参考】'))
  assert.ok(hit.text.includes('project'))
  assert.ok(hit.text.includes('@1'))

  const miss = await service.recall(identity(), { query: '猫粮推荐' })
  assert.equal(miss.hits.length, 0)
  assert.equal(miss.text, '')
})

test('query aliases and BM25 are opt-in lexical enhancements', async () => {
  const { service } = await makeService({ config: {
    lexicalMode: 'bm25',
    queryAliases: { '最新日志': '日志' },
  } })
  const created = await service.remember(identity(), { content: '七日杀日志在 C:\\Logs 目录', kind: 'fact', source: 'agent-tool', sessionId: 'session-a' })
  const result = await service.recall(identity(), { query: '最新日志' })
  assert.equal(result.hits[0]?.id, created.id)
})

test('stable profile records are opt-in and share the normal budget', async () => {
  const { service } = await makeService({ config: { autoProfile: true, profileTopK: 2 } })
  const global = await service.remember(identity(), {
    content: '用户偏好用中文回答',
    kind: 'preference',
    scope: 'global',
    importance: 5,
    source: 'agent-tool',
    sessionId: 'session-a',
  })
  await service.remember(identity(), { content: '项目用 pnpm test 运行测试', kind: 'decision', source: 'agent-tool', sessionId: 'session-a' })
  const result = await service.recall(identity(), {
    query: '中文回答偏好',
    includeProfile: true,
    profileTopK: 2,
    maxTokens: 80,
    mode: 'inject',
  })
  assert.ok(result.hits.some(hit => hit.id === global.id))
  assert.ok(result.usage.tokens <= 80)

  const unrelated = await service.recall(identity(), {
    query: '完全无关的查询',
    includeProfile: true,
    profileTopK: 2,
    mode: 'inject',
  })
  assert.equal(unrelated.hits.some(hit => hit.id === global.id), false)

  const kindFiltered = await service.recall(identity(), {
    query: '中文回答偏好',
    includeProfile: true,
    profileTopK: 2,
    kind: 'fact',
    mode: 'inject',
  })
  assert.equal(kindFiltered.hits.some(hit => hit.id === global.id), false)
})

test('recall matches paths, full-width text, and tags', async () => {
  const { service } = await makeService()
  const path = await service.remember(identity(), {
    content: '输出目录位于 E:\\BuildCache\\out',
    kind: 'fact',
    tags: ['build'],
    source: 'agent-tool',
    sessionId: 'session-a',
  })
  const byPath = await service.recall(identity(), { query: 'BuildCache' })
  assert.equal(byPath.hits[0]?.id, path.id)
  assert.ok(byPath.hits[0].score > 0.9)

  const byTag = await service.recall(identity(), { query: 'ｂｕｉｌｄ', tags: ['build'] })
  assert.equal(byTag.hits[0]?.id, path.id)

  const filteredOut = await service.recall(identity(), { query: 'BuildCache', tags: ['deploy'] })
  assert.equal(filteredOut.hits.length, 0)
})

test('project records stay inside one repository and global records cross projects', async () => {
  const { service } = await makeService()
  const local = await service.remember(identity(), { content: PNPM, kind: 'decision', source: 'agent-tool', sessionId: 'session-a' })
  await service.remember(identity(), { content: '报告默认用中文', kind: 'preference', scope: 'global', source: 'agent-tool', sessionId: 'session-a' })

  const otherProject = await service.recall(OTHER_PROJECT, { query: 'pnpm test' })
  assert.equal(otherProject.hits.length, 0)
  assert.equal(await service.update(OTHER_PROJECT, { memoryId: local.id, expectedRev: 1, content: 'x', source: 'agent-tool', sessionId: 'session-b' }).then(() => 'updated', error => codeOf(error)), 'NOT_FOUND')

  const globalHit = await service.recall(OTHER_PROJECT, { query: '报告 中文' })
  assert.equal(globalHit.hits.length, 1)
  assert.equal(globalHit.hits[0].scope, 'global')
})

test('session records are invisible to another session and vanish on disposal', async () => {
  const { service } = await makeService()
  await service.remember(identity(), { content: '本轮只验证 Windows', kind: 'scratch', scope: 'session', source: 'agent-tool', sessionId: 'session-a' })

  const sameSession = await service.recall(identity(), { query: '验证 Windows' })
  assert.equal(sameSession.hits.length, 1)

  const otherSession = await service.recall(identity({ sessionId: 'session-b' }), { query: '验证 Windows' })
  assert.equal(otherSession.hits.length, 0)

  assert.equal(service.forgetSession('session-a'), 1)
  const afterDispose = await service.recall(identity(), { query: '验证 Windows' })
  assert.equal(afterDispose.hits.length, 0)
})

test('scratch memories must stay session-scoped', async () => {
  const { service } = await makeService()
  const error = await service.remember(identity(), { content: '临时笔记', kind: 'scratch', source: 'agent-tool', sessionId: 'session-a' })
    .then(() => undefined, caught => caught)
  assert.equal(codeOf(error), 'INVALID_INPUT')
})

test('update bumps the revision, replaces the body, and rejects a stale revision', async () => {
  const { service } = await makeService()
  const created = await service.remember(identity(), { content: PNPM, kind: 'decision', source: 'agent-tool', sessionId: 'session-a' })
  const updated = await service.update(identity(), {
    memoryId: created.id,
    expectedRev: 1,
    content: '本仓库用 npm test 运行测试',
    source: 'agent-tool',
    sessionId: 'session-a',
  })
  assert.equal(updated.rev, 2)
  assert.equal(updated.id, created.id)

  const stale = await service.update(identity(), {
    memoryId: created.id,
    expectedRev: 1,
    content: '本仓库用 yarn test 运行测试',
    source: 'agent-tool',
    sessionId: 'session-a',
  }).then(() => undefined, caught => caught)
  assert.equal(codeOf(stale), 'REV_CONFLICT')

  const oldTerms = await service.recall(identity(), { query: 'pnpm' })
  assert.equal(oldTerms.hits.length, 0)
  const newTerms = await service.recall(identity(), { query: 'npm 运行测试' })
  assert.equal(newTerms.hits.length, 1)
  assert.equal(newTerms.hits[0].rev, 2)
})

test('update rejects a body that duplicates another live memory', async () => {
  const { service } = await makeService()
  const first = await service.remember(identity(), { content: '使用 pnpm test', kind: 'decision', source: 'agent-tool', sessionId: 'session-a' })
  const second = await service.remember(identity(), { content: '使用 npm test', kind: 'decision', source: 'agent-tool', sessionId: 'session-a' })
  const error = await service.update(identity(), {
    memoryId: second.id,
    expectedRev: 1,
    content: first.id === second.id ? '不可达' : '使用 pnpm test',
    source: 'agent-tool',
    sessionId: 'session-a',
  }).then(() => undefined, caught => caught)
  assert.equal(error?.code, 'DUPLICATE_MEMORY')
  assert.equal((await service.recall(identity(), { query: 'npm test' })).hits[0]?.id, second.id)
})

test('forget deletes once, reports absent afterwards, and rejects a stale revision', async () => {
  const { service } = await makeService()
  const created = await service.remember(identity(), { content: PNPM, kind: 'decision', source: 'agent-tool', sessionId: 'session-a' })
  const deleted = await service.forget(identity(), { memoryId: created.id, expectedRev: 1, source: 'agent-tool', sessionId: 'session-a' })
  assert.equal(deleted.status, 'deleted')
  assert.equal((await service.recall(identity(), { query: 'pnpm' })).hits.length, 0)

  const repeat = await service.forget(identity(), { memoryId: created.id, expectedRev: 1, source: 'agent-tool', sessionId: 'session-a' })
  assert.equal(repeat.status, 'absent')

  const another = await service.remember(identity(), { content: '第二条', kind: 'fact', source: 'agent-tool', sessionId: 'session-a' })
  const stale = await service.forget(identity(), { memoryId: another.id, expectedRev: 7, source: 'agent-tool', sessionId: 'session-a' })
    .then(() => undefined, caught => caught)
  assert.equal(codeOf(stale), 'REV_CONFLICT')
})

test('invalidate hides a record but keeps it for audit', async () => {
  const { service } = await makeService()
  const created = await service.remember(identity(), { content: PNPM, kind: 'decision', source: 'agent-tool', sessionId: 'session-a' })
  const revoked = await service.forget(identity(), {
    memoryId: created.id,
    expectedRev: 1,
    mode: 'invalidate',
    reason: '命令已变更',
    source: 'agent-tool',
    sessionId: 'session-a',
  })
  assert.equal(revoked.status, 'invalidated')
  assert.equal((await service.recall(identity(), { query: 'pnpm' })).hits.length, 0)
  assert.equal((await service.list(identity(), {})).items.length, 0)
  const audited = await service.list(identity(), { includeInvalidated: true })
  assert.equal(audited.items.length, 1)
  assert.equal(audited.items[0].invalidated, true)
})

test('expired records disappear from every read path without being deleted', async () => {
  const clock = fakeClock()
  const store = new MemoryStore()
  const { service } = await makeService({ clock, store })
  await service.remember(identity(), { content: '临时口令', kind: 'fact', ttlSeconds: 60, source: 'agent-tool', sessionId: 'session-a' })
  assert.equal((await service.list(identity(), {})).items.length, 1)
  clock.advance(61_000)
  assert.equal((await service.recall(identity(), { query: '临时口令' })).hits.length, 0)
  assert.equal((await service.list(identity(), {})).items.length, 0)
  assert.equal(store.records.size, 1)
})

test('includeInvalidated does not reveal expired records', async () => {
  const clock = fakeClock()
  const { service } = await makeService({ clock })
  await service.remember(identity(), { content: '临时口令', kind: 'fact', ttlSeconds: 60, source: 'agent-tool', sessionId: 'session-a' })
  clock.advance(61_000)
  assert.equal((await service.list(identity(), { includeInvalidated: true })).total, 0)
})

test('persisted session records are ignored during initialization', async () => {
  const store = new MemoryStore()
  store.records.set('persisted-session', {
    id: 'persisted-session',
    rev: 1,
    kind: 'scratch',
    scope: 'session',
    scopeId: 'session-a',
    content: '不应跨重启恢复',
    tags: [],
    importance: 3,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    source: 'agent-tool',
    sourceRef: { sessionId: 'session-a' },
    fingerprint: 'persisted-session',
  })
  const { service } = await makeService({ store })
  assert.equal((await service.list(identity(), { scope: 'session', includeInvalidated: true })).total, 0)
})

test('initialization is idempotent and closed services reject new operations', async () => {
  const { service } = await makeService()
  await service.init()
  await service.close()
  const error = await service.recall(identity(), { query: 'anything' }).then(() => undefined, caught => caught)
  assert.equal(error?.code, 'CLOSED')
})

test('capacity refuses new records and reclaims only dead ones', async () => {
  const clock = fakeClock()
  const { service } = await makeService({ clock, config: { maxRecordsPerScope: 3 } })
  for (const index of [0, 1, 2]) {
    await service.remember(identity(), { content: `项目事实 ${index}`, kind: 'fact', source: 'agent-tool', sessionId: 'session-a' })
  }
  const full = await service.remember(identity(), { content: '项目事实 3', kind: 'fact', source: 'agent-tool', sessionId: 'session-a' })
    .then(() => undefined, caught => caught)
  assert.equal(codeOf(full), 'CAPACITY_REACHED')

  const sessionConfig = { maxRecordsPerScope: 2 }
  const second = await makeService({ clock, config: sessionConfig })
  for (const index of [0, 1]) {
    await second.service.remember(identity(), {
      content: `草稿 ${index}`,
      kind: 'scratch',
      scope: 'session',
      ttlSeconds: 1,
      source: 'agent-tool',
      sessionId: 'session-a',
    })
  }
  clock.advance(2000)
  const created = await second.service.remember(identity(), {
    content: '临时结论',
    kind: 'fact',
    scope: 'session',
    source: 'agent-tool',
    sessionId: 'session-a',
  })
  assert.equal(created.status, 'created')
  assert.equal(second.store.records.size, 0, 'no persisted session record')
})

test('list paginates with a filter-bound cursor', async () => {
  const clock = fakeClock()
  const { service } = await makeService({ clock })
  for (const index of [0, 1, 2, 3, 4]) {
    await service.remember(identity(), { content: `事实 ${index}`, kind: 'fact', source: 'agent-tool', sessionId: 'session-a' })
    clock.advance(1000)
  }
  const first = await service.list(identity(), { pageSize: 2 })
  assert.equal(first.items.length, 2)
  assert.equal(first.total, 5)
  assert.ok(first.nextCursor)

  const second = await service.list(identity(), { pageSize: 2, cursor: first.nextCursor })
  assert.equal(second.items.length, 2)
  assert.ok(second.nextCursor)
  assert.notEqual(second.items[0].id, first.items[0].id)

  const third = await service.list(identity(), { pageSize: 2, cursor: second.nextCursor })
  assert.equal(third.items.length, 1)
  assert.equal(third.nextCursor, undefined)

  const wrongFilter = await service.list(identity(), { pageSize: 2, cursor: first.nextCursor, kind: 'decision' })
    .then(() => undefined, caught => caught)
  assert.equal(codeOf(wrongFilter), 'INVALID_INPUT')
})

test('recall respects the token budget and reports truncation', async () => {
  const { service } = await makeService({ config: { dedupeHits: false } })
  for (const index of [0, 1, 2]) {
    await service.remember(identity(), {
      content: `运行测试的第 ${index} 条补充说明，包含较长的中文描述以确保预算生效`,
      kind: 'fact',
      source: 'agent-tool',
      sessionId: 'session-a',
    })
  }
  const result = await service.recall(identity(), { query: '运行测试', topK: 3, maxTokens: 40 })
  assert.ok(result.usage.tokens <= 40, `used ${result.usage.tokens}`)
  assert.ok(result.hits.length < 3)
  assert.equal(result.truncated, true)
  assert.equal(result.hasMore, true)
})

test('explicit recall shows more of a long body than an automatic snapshot', async () => {
  const { service } = await makeService()
  const body = `运行测试的命令说明：${'细节'.repeat(470)}`
  await service.remember(identity(), { content: body, kind: 'fact', source: 'agent-tool', sessionId: 'session-a' })
  const injected = await service.recall(identity(), { query: '运行测试', mode: 'inject', maxTokens: 512 })
  const recalled = await service.recall(identity(), { query: '运行测试', mode: 'tool' })
  assert.ok(injected.text.includes('…'))
  assert.ok([...recalled.text].length > [...injected.text].length)
  assert.equal(injected.hits[0].content, body, 'structured hits keep the full body as written')
})

test('full-width punctuation is stored and rendered as written, but still matches ASCII input', async () => {
  const { service } = await makeService()
  const body = '测试命令是 npm test：先构建，再跑测试。'
  const created = await service.remember(identity(), { content: body, kind: 'decision', source: 'agent-tool', sessionId: 'session-a' })
  const recalled = await service.recall(identity(), { query: 'npm test：先构建', mode: 'tool' })
  assert.equal(recalled.hits.length, 1)
  assert.equal(recalled.hits[0].content, body, 'stored text keeps full-width punctuation')
  assert.ok(recalled.text.includes('：'), 'rendered block keeps full-width punctuation')

  const ascii = await service.recall(identity(), { query: 'npm test:先构建', mode: 'tool' })
  assert.equal(ascii.hits[0]?.id, created.id, 'NFKC matching still finds the ASCII spelling')

  const duplicate = await service.remember(identity(), {
    content: '测试命令是 npm test:先构建,再跑测试。',
    kind: 'decision',
    source: 'agent-tool',
    sessionId: 'session-a',
  })
  assert.equal(duplicate.status, 'existing', 'width-insensitive fingerprint dedupes the two spellings')
  assert.equal(duplicate.id, created.id)
})

test('near-duplicate bodies are stored but flagged', async () => {
  const { service } = await makeService()
  await service.remember(identity(), { content: '部署前先运行全部单元测试', kind: 'decision', source: 'agent-tool', sessionId: 'session-a' })
  const similar = await service.remember(identity(), {
    content: '部署之前先运行全部单元测试',
    kind: 'decision',
    source: 'agent-tool',
    sessionId: 'session-a',
  })
  assert.equal(similar.status, 'created')
  assert.equal(similar.warnings.length, 1)
  assert.match(similar.warnings[0], /memory_update/u)
})

test('a store failure leaves no phantom record and surfaces STORE_ERROR', async () => {
  const { service } = await makeService({ store: new FailingStore() })
  const error = await service.remember(identity(), { content: PNPM, kind: 'decision', source: 'agent-tool', sessionId: 'session-a' })
    .then(() => undefined, caught => caught)
  assert.equal(codeOf(error), 'STORE_ERROR')
  assert.equal(service.stats().records, 0)
  assert.equal((await service.recall(identity(), { query: 'pnpm' })).hits.length, 0)
})

test('read-only mode refuses writes but keeps reads working', async () => {
  const { service } = await makeService()
  await service.remember(identity(), { content: PNPM, kind: 'decision', source: 'agent-tool', sessionId: 'session-a' })
  const readOnly = await makeService({ store: new MemoryStore(), config: { readOnly: true } })
  const error = await readOnly.service.remember(identity(), { content: 'x', kind: 'fact', source: 'agent-tool', sessionId: 'session-a' })
    .then(() => undefined, caught => caught)
  assert.equal(codeOf(error), 'READ_ONLY')
  assert.equal((await service.recall(identity(), { query: 'pnpm' })).hits.length, 1)
})

test('a caller cannot raise the configured recall caps', async () => {
  const { service } = await makeService({ config: { toolTopK: 1, toolTokens: 30 } })
  for (const index of [0, 1, 2]) {
    await service.remember(identity(), { content: `项目事实 ${index}`, kind: 'fact', source: 'agent-tool', sessionId: 'session-a' })
  }
  const result = await service.recall(identity(), { query: '项目事实', topK: 50, maxTokens: 100_000 })
  assert.ok(result.hits.length <= 1)
  assert.ok(result.usage.budget <= 30)
})

test('vector channels are fused with lexical candidates and degrade on failure', async () => {
  const channel = {
    name: 'stub-vector',
    async rank(query, documents) {
      if (query.includes('夜间配色')) {
        const match = documents.find(document => document.text.includes('深色主题'))
        return match === undefined ? [] : [{ id: match.id, score: 0.9 }]
      }
      throw new Error('provider down')
    },
  }
  const { service } = await makeService({ channels: [channel] })
  const target = await service.remember(identity(), { content: '用户偏好深色主题', kind: 'preference', source: 'agent-tool', sessionId: 'session-a' })
  await service.remember(identity(), { content: '报告默认用中文', kind: 'preference', source: 'agent-tool', sessionId: 'session-a' })

  const fused = await service.recall(identity(), { query: '夜间配色', minScore: 0.2 })
  assert.equal(fused.hits[0]?.id, target.id)

  const degraded = await service.recall(identity(), { query: '中文', minScore: 0.2 })
  assert.equal(degraded.hits.length, 1, 'lexical recall still works when the channel throws')
})

test('recall propagates cancellation to optional channels', async () => {
  let aborted = false
  const channel = {
    name: 'cancellable',
    rank: (_query, _documents, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        aborted = true
        reject(signal.reason ?? new DOMException('aborted', 'AbortError'))
      }, { once: true })
    }),
  }
  const { service } = await makeService({ channels: [channel] })
  await service.remember(identity(), { content: '可用于触发向量通道', kind: 'fact', source: 'agent-tool', sessionId: 'session-a' })
  const controller = new AbortController()
  const pending = service.recall(identity(), { query: '触发向量', signal: controller.signal })
  controller.abort()
  await assert.rejects(pending, error => error?.name === 'AbortError')
  assert.equal(aborted, true)
})
