import assert from 'node:assert/strict'
import { test } from 'node:test'
import { VectorChannel } from '../dist/providers/vector-channel.js'

/** Deterministic provider: "深色" maps to [1, 0] and everything else to [0, 1]. */
function stubProvider(calls) {
  return {
    id: 'stub',
    dimension: 2,
    async embed(texts) {
      calls.push([...texts])
      return texts.map(text => (text.includes('深色') ? [1, 0] : [0, 1]))
    },
  }
}

const options = { timeoutMs: 1000, maxCandidates: 10, topK: 5, minScore: 0.5, cacheLimit: 16 }

test('ranks documents by cosine similarity above the floor', async () => {
  const calls = []
  const channel = new VectorChannel(stubProvider(calls), options)
  const ranked = await channel.rank('深色主题', [
    { id: 'a', text: '用户偏好深色主题' },
    { id: 'b', text: '部署走审批' },
  ], new AbortController().signal)
  assert.deepEqual(ranked.map(item => item.id), ['a'])
  assert.ok(ranked[0].score > 0.99)
})

test('embeddings are cached across queries', async () => {
  const calls = []
  const channel = new VectorChannel(stubProvider(calls), options)
  const documents = [{ id: 'a', text: '用户偏好深色主题' }]
  await channel.rank('深色', documents, new AbortController().signal)
  await channel.rank('深色界面', documents, new AbortController().signal)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1], ['深色界面'], 'only the new query is embedded')
})

test('a slow provider rejects so the service can degrade to lexical recall', async () => {
  const channel = new VectorChannel({
    id: 'slow',
    embed: () => new Promise(() => {}),
  }, { ...options, timeoutMs: 20 })
  await assert.rejects(
    channel.rank('query', [{ id: 'a', text: 'doc' }], new AbortController().signal),
    /timed out/u,
  )
})

test('a vector deadline degrades this turn but keeps warming the cache', async () => {
  let aborted = false
  let calls = 0
  const channel = new VectorChannel({
    id: 'slow-but-warm',
    embed: async () => {
      calls += 1
      await new Promise(resolve => setTimeout(resolve, 40))
      return [[1, 0], [1, 0]]
    },
  }, { ...options, timeoutMs: 15 })
  const signal = new AbortController().signal
  signal.addEventListener('abort', () => { aborted = true })
  await assert.rejects(channel.rank('query', [{ id: 'a', text: 'doc' }], signal))
  assert.equal(aborted, false, 'the deadline must not cancel the embedding request')
  await new Promise(resolve => setTimeout(resolve, 80))
  const second = await channel.rank('query', [{ id: 'a', text: 'doc' }], new AbortController().signal)
  assert.equal(calls, 1, 'the finished background embedding is cached, not repeated')
  assert.equal(second.length, 1)
})

