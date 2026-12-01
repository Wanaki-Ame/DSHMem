import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  DEFAULT_EMBEDDING_BATCH,
  OpenAIEmbeddingProvider,
  embeddingEndpoint,
  readApiKey,
  readApiKeyFile,
  resolveApiKey,
} from '../dist/providers/embedding.js'
import { VectorChannel } from '../dist/providers/vector-channel.js'
import { makeService, identity } from './helpers/core.mjs'

/** Deterministic 3-dimension vectors: 深色/夜间 share a direction, 中文 another. */
function vectorFor(text) {
  if (text.includes('深色') || text.includes('夜间')) return [1, 0, 0]
  if (text.includes('中文')) return [0, 1, 0]
  return [0, 0, 1]
}

/** Run one callback against a local OpenAI-compatible embeddings server. */
async function withServer(handler, run) {
  const requests = []
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    requests.push({ url: request.url, auth: request.headers.authorization, body })
    const reply = handler(body, request)
    response.writeHead(reply.status ?? 200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(reply.json ?? {}))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  try {
    return await run({ baseUrl: `http://127.0.0.1:${address.port}/v1`, requests })
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
}

test('parses vectors, sends the key, and learns the dimension', async () => {
  await withServer(
    body => ({ json: { data: body.input.map(text => ({ embedding: vectorFor(text) })) } }),
    async ({ baseUrl, requests }) => {
      const provider = new OpenAIEmbeddingProvider({ baseUrl, model: 'text-embedding-3-small', apiKey: 'sk-test' })
      const vectors = await provider.embed(['深色主题', '部署走审批'], new AbortController().signal)
      assert.deepEqual(vectors, [[1, 0, 0], [0, 0, 1]])
      assert.equal(provider.dimension, 3)
      assert.equal(requests[0].url, '/v1/embeddings')
      assert.equal(requests[0].auth, 'Bearer sk-test')
      assert.equal(requests[0].body.model, 'text-embedding-3-small')
      assert.deepEqual(requests[0].body.input, ['深色主题', '部署走审批'])
    },
  )
})

test('splits long inputs into batches and forwards dimensions', async () => {
  await withServer(
    body => ({ json: { data: body.input.map(() => ({ embedding: [0.1, 0.2] })) } }),
    async ({ baseUrl, requests }) => {
      const provider = new OpenAIEmbeddingProvider({
        baseUrl,
        model: 'text-embedding-3-small',
        apiKey: 'k',
        dimensions: 2,
        batchSize: 2,
      })
      const vectors = await provider.embed(['a', 'b', 'c', 'd', 'e'], new AbortController().signal)
      assert.equal(vectors.length, 5)
      assert.equal(requests.length, 3)
      assert.deepEqual(requests.map(request => request.body.input.length), [2, 2, 1])
      assert.equal(requests[0].body.dimensions, 2)
    },
  )
})

test('surfaces an HTTP failure with its status and detail', async () => {
  await withServer(
    () => ({ status: 401, json: { error: { message: 'lab token denied' } } }),
    async ({ baseUrl }) => {
      const provider = new OpenAIEmbeddingProvider({ baseUrl, model: 'm', apiKey: 'bad' })
      await assert.rejects(provider.embed(['x'], new AbortController().signal), /401.*lab token denied/su)
    },
  )
})

test('rejects a response that does not match the input count', async () => {
  await withServer(
    () => ({ json: { data: [{ embedding: [1, 2, 3] }] } }),
    async ({ baseUrl }) => {
      const provider = new OpenAIEmbeddingProvider({ baseUrl, model: 'm', apiKey: 'k' })
      await assert.rejects(provider.embed(['a', 'b'], new AbortController().signal), /1 vectors for 2 inputs/u)
    },
  )
})

test('reads the key from the environment and normalizes the base URL', () => {
  assert.equal(embeddingEndpoint('https://api.openai.com/v1/'), 'https://api.openai.com/v1/embeddings')
  process.env.DSHMEM_TEST_KEY = '  sk-env  '
  try {
    assert.equal(readApiKey('DSHMEM_TEST_KEY'), 'sk-env')
  } finally {
    delete process.env.DSHMEM_TEST_KEY
  }
  assert.equal(readApiKey('DSHMEM_TEST_KEY'), '')
  assert.equal(readApiKey(''), '')
  assert.ok(DEFAULT_EMBEDDING_BATCH >= 16)
  assert.throws(() => new OpenAIEmbeddingProvider({ baseUrl: '', model: 'm', apiKey: 'k' }), /baseUrl/u)
  assert.throws(() => new OpenAIEmbeddingProvider({ baseUrl: 'http://x/v1', model: 'm', apiKey: '' }), /API key/u)
})

test('resolves the key from a file before the environment', () => {
  const directory = mkdtempSync(join(tmpdir(), 'dshmem-key-'))
  const file = join(directory, 'embedding.key')
  writeFileSync(file, '# token below\n  sk-from-file  \n', 'utf8')
  process.env.DSHMEM_TEST_KEY = 'sk-from-env'
  try {
    assert.equal(readApiKeyFile(file), 'sk-from-file')
    assert.deepEqual(resolveApiKey('DSHMEM_TEST_KEY', file), { key: 'sk-from-file', source: 'file' })
    assert.deepEqual(resolveApiKey('DSHMEM_TEST_KEY', ''), { key: 'sk-from-env', source: 'env' })
    assert.deepEqual(resolveApiKey('DSHMEM_TEST_KEY', file, 'sk-from-config'), { key: 'sk-from-config', source: 'config' })
    assert.deepEqual(resolveApiKey('DSHMEM_ABSENT_KEY', '', '  sk-inline  '), { key: 'sk-inline', source: 'config' })
    assert.deepEqual(resolveApiKey('DSHMEM_TEST_KEY', join(directory, 'missing.key')), { key: 'sk-from-env', source: 'env' })
    assert.deepEqual(resolveApiKey('DSHMEM_ABSENT_KEY', ''), { key: '', source: 'none' })
    assert.equal(readApiKeyFile(''), '')
  } finally {
    delete process.env.DSHMEM_TEST_KEY
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a real vector channel recovers a synonym-only match through the service', async () => {
  await withServer(
    body => ({ json: { data: body.input.map(text => ({ embedding: vectorFor(text) })) } }),
    async ({ baseUrl }) => {
      const channel = new VectorChannel(
        new OpenAIEmbeddingProvider({ baseUrl, model: 'text-embedding-3-small', apiKey: 'k' }),
        { timeoutMs: 2000, maxCandidates: 50, topK: 5, minScore: 0.5, cacheLimit: 100 },
      )
      const { service } = await makeService({ channels: [channel] })
      await service.remember(identity(), {
        content: '用户偏好深色主题',
        kind: 'preference',
        source: 'agent-tool',
        sessionId: 'session-a',
      })
      const lexicalOnly = await service.recall(identity(), { query: '夜间配色', minScore: 0.05 })
      assert.equal(lexicalOnly.hits.length, 0, 'no shared token, so the lexical channel finds nothing')

      const fused = await service.recall(identity(), { query: '夜间配色', minScore: 0.05, mode: 'tool' })
      assert.equal(fused.hits.length, 1)
      assert.equal(fused.hits[0].content, '用户偏好深色主题')
      assert.ok(fused.text.includes('深色主题'))
    },
  )
})

test('a failing embedding endpoint degrades to lexical recall', async () => {
  await withServer(
    () => ({ status: 500, json: { error: 'boom' } }),
    async ({ baseUrl }) => {
      const channel = new VectorChannel(
        new OpenAIEmbeddingProvider({ baseUrl, model: 'm', apiKey: 'k' }),
        { timeoutMs: 2000, maxCandidates: 50, topK: 5, minScore: 0.5, cacheLimit: 100 },
      )
      const { service } = await makeService({ channels: [channel] })
      await service.remember(identity(), {
        content: '用户偏好深色主题',
        kind: 'preference',
        source: 'agent-tool',
        sessionId: 'session-a',
      })
      const result = await service.recall(identity(), { query: '深色主题', minScore: 0.05 })
      assert.equal(result.hits[0]?.content, '用户偏好深色主题')
    },
  )
})
