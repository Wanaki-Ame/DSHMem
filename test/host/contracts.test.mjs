/**
 * Contract tests against the real DSH packages of the installed build: the tool
 * definitions must be accepted by `defineTool`, every canonical value must pass
 * the real JSON-Schema validator, the message source must be a valid user
 * message, and the storage-domain declaration must be accepted by
 * `defineDomain`.
 */

import assert from 'node:assert/strict'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { hostAvailable, hostSkipReason } from './bootstrap.mjs'
import { makeService, identity, tempDir } from '../helpers/core.mjs'
import { makeAgent, toolExec } from './helpers/fake-host.mjs'

const skip = hostAvailable ? false : hostSkipReason

/** Root of the installed `@deepseek-ai` packages. */
const packagesRoot = resolve(process.env.DSH_INSTALL_DIR ?? '', '..', '..')

/** Scope a value check to one tool's declared output. */
function assertValueValid(validate, tool, value) {
  const violations = validate(tool.output.schema, value, 'value')
  assert.deepEqual(violations, [], `${tool.name} value violates its output schema`)
}

test('host packages resolve and expose the expected helpers', { skip }, async () => {
  const tools = await import('@deepseek-ai/dsh-tools')
  const llm = await import('@deepseek-ai/dsh-llm')
  const storage = await import('@deepseek-ai/dsh-storage-domain')
  assert.equal(typeof tools.defineTool, 'function')
  assert.equal(typeof tools.validateJsonSchemaValue, 'function')
  assert.equal(typeof llm.createUserMessage, 'function')
  assert.equal(typeof storage.defineDomain, 'function')
  assert.equal(typeof storage.domainTable, 'function')
})

test('the settings form sees volatile fields and masks the API key', { skip }, async () => {
  const { Config } = await import('../../dist/config-schema.js')
  const schemaUrl = pathToFileURL(join(packagesRoot, '@deepseek-ai', 'dsh-settings', 'lib', 'types', 'schema.js')).href
  const { volatileForm } = await import(schemaUrl)
  const form = volatileForm(Config)
  assert.ok(form !== undefined, 'DSH only renders a plugin form when the schema has volatile fields')
  const apiKey = form.dict?.vector?.dict?.apiKey
  assert.ok(apiKey !== undefined, 'the vector.apiKey field reaches the form')
  assert.equal(apiKey.meta.role, 'secret')
  assert.equal(apiKey.meta.default, undefined, 'a secret field never ships a default')
  assert.equal(apiKey.meta.required, undefined)

  const { redactSecrets } = await import('@deepseek-ai/dsh-settings')
  const redacted = redactSecrets(form, { vector: { apiKey: 'sk-secret', model: 'text-embedding-3-small' } })
  assert.equal(redacted.value.vector?.apiKey, undefined, 'the key is stripped from settings reads')
  assert.ok(
    redacted.secrets.some(secret => secret.path.join('.') === 'vector.apiKey' && secret.set === true),
    'the form learns that a key is set without receiving it',
  )
})

test('volatile config wrappers resolve to plain values', { skip }, async () => {
  const { resolveConfig: cordisResolve } = await import('@deepseek-ai/cordis')
  const { Config } = await import('../../dist/config-schema.js')
  const { resolveConfig } = await import('../../dist/config.js')
  const wrapped = cordisResolve(Config, {
    autoRecallMinScore: 0.31,
    header: '【自定义】',
    vector: { enabled: true, baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-live', model: 'text-embedding-3-small' },
  })
  const plain = resolveConfig(wrapped)
  assert.equal(plain.vector.apiKey, 'sk-live')
  assert.equal(plain.vector.baseUrl, 'https://api.openai.com/v1')
  assert.equal(plain.vector.model, 'text-embedding-3-small')
  assert.equal(plain.autoRecallMinScore, 0.31)
  assert.equal(plain.header, '【自定义】')
})

test('the five tool definitions are accepted and their values validate', { skip }, async () => {
  const { validateJsonSchemaValue } = await import('@deepseek-ai/dsh-tools')
  const { createMemoryTools } = await import('../../dist/tools/definitions.js')
  const { IdentityResolver } = await import('../../dist/host/identity.js')
  const { service, config } = await makeService()
  const tools = createMemoryTools({ service, resolver: new IdentityResolver(), config })
  assert.deepEqual(tools.map(tool => tool.name).sort(), [
    'memory_forget',
    'memory_list',
    'memory_recall',
    'memory_remember',
    'memory_update',
  ])
  for (const tool of tools) {
    assert.equal(typeof tool.execute, 'function')
    assert.equal(tool.parameters.type, 'object')
    assert.equal(typeof tool.output.render, 'function')
  }

  const { agent } = makeAgent()
  const exec = toolExec(agent)
  const remember = tools.find(tool => tool.name === 'memory_remember')
  const recall = tools.find(tool => tool.name === 'memory_recall')
  const update = tools.find(tool => tool.name === 'memory_update')
  const list = tools.find(tool => tool.name === 'memory_list')
  const forget = tools.find(tool => tool.name === 'memory_forget')

  const created = await remember.execute({ content: '本仓库用 npm test 运行测试', kind: 'decision', tags: ['test'] }, exec)
  assertValueValid(validateJsonSchemaValue, remember, created)
  assert.equal(created.status, 'created')
  const rendered = remember.output.render({ content: 'x', kind: 'decision' }, created)
  assert.equal(rendered[0].type, 'text')
  assert.match(rendered[0].text, /Saved/u)

  const found = await recall.execute({ query: '怎么运行测试' }, exec)
  assertValueValid(validateJsonSchemaValue, recall, found)
  assert.equal(found.hits.length, 1)
  assert.equal(found.hits[0].id, created.id)
  assert.ok(found.usage.tokens > 0)
  const recallText = recall.output.render({ query: 'x' }, found)
  assert.match(recallText[0].text, /【记忆参考】/u)

  const updated = await update.execute({ memoryId: created.id, expectedRev: 1, content: '本仓库用 pnpm test 运行测试' }, exec)
  assertValueValid(validateJsonSchemaValue, update, updated)
  assert.equal(updated.rev, 2)

  const listed = await list.execute({}, exec)
  assertValueValid(validateJsonSchemaValue, list, listed)
  assert.equal(listed.items.length, 1)
  assert.equal(listed.items[0].rev, 2)

  const forgotten = await forget.execute({ memoryId: created.id, expectedRev: 2 }, exec)
  assertValueValid(validateJsonSchemaValue, forget, forgotten)
  assert.equal(forgotten.status, 'deleted')

  const empty = await recall.execute({ query: '怎么运行测试' }, exec)
  assertValueValid(validateJsonSchemaValue, recall, empty)
  assert.equal(empty.hits.length, 0)
  assert.equal(recall.output.render({ query: 'x' }, empty)[0].text, 'No matching memories.')
})

test('invalid arguments are rejected by the host before the tool body runs', { skip }, async () => {
  const { createMemoryTools } = await import('../../dist/tools/definitions.js')
  const { IdentityResolver } = await import('../../dist/host/identity.js')
  const { service, config } = await makeService()
  const tools = createMemoryTools({ service, resolver: new IdentityResolver(), config })
  const remember = tools.find(tool => tool.name === 'memory_remember')
  const { agent } = makeAgent()
  await assert.rejects(
    remember.execute({ content: 'x', kind: 'nonsense' }, toolExec(agent)),
    /invalid arguments/u,
  )
})

test('the injected snapshot is a valid user message', { skip }, async () => {
  const { createUserMessage } = await import('@deepseek-ai/dsh-llm')
  const block = '【记忆参考】\n[project · decision · m0000000001@1] 本仓库用 npm test 运行测试'
  const message = createUserMessage({
    content: [{ type: 'text', text: block }],
    source: {
      kind: 'dshmem',
      form: 'snapshot',
      sections: [{ name: 'dshmem', text: block }],
      inputId: 'user-message-1',
    },
  })
  assert.equal(message.role, 'user')
  assert.equal(message.source.kind, 'dshmem')
  assert.equal(message.source.inputId, 'user-message-1')
  assert.equal(message.content[0].text, block)
  assert.match(message.id, /\S/u)
})

test('the storage domain declaration is accepted by the real defineDomain', { skip }, async () => {
  const { DOMAIN_SPEC } = await import('../../dist/storage/domain-store.js')
  assert.equal(DOMAIN_SPEC.name, 'dshmem')
  assert.equal(DOMAIN_SPEC.version, 1)
  assert.equal(DOMAIN_SPEC.layout, 'per-record')
  assert.deepEqual(Object.keys(DOMAIN_SPEC.tables), ['records'])
  assert.equal(typeof DOMAIN_SPEC.tables.records.valueSchema.parse, 'function')
  const parsed = DOMAIN_SPEC.tables.records.valueSchema.parse({
    id: 'm0000000001',
    rev: 1,
    kind: 'fact',
    scope: 'project',
    scopeId: 'c:\\repo\\a',
    content: 'x',
    tags: [],
    importance: 3,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    source: 'agent-tool',
    fingerprint: 'f',
  })
  assert.equal(parsed.id, 'm0000000001')
})

test('the configuration schema materializes defaults', { skip }, async () => {
  const { Config } = await import('../../dist/index.js')
  const { resolveConfig } = await import('../../dist/config.js')
  assert.equal(typeof Config, 'function')
  // Volatile fields arrive as live wrappers; the plugin's resolver unwraps them.
  const resolved = resolveConfig(Config({}))
  assert.equal(resolved.enabled, true)
  assert.equal(resolved.injectTokens, 512)
  assert.equal(resolved.vector.enabled, false)
  assert.equal(resolved.vector.model, 'text-embedding-3-small')
  assert.equal(resolved.vector.apiKey, '')
})

test('a file-backed activation writes records the service can reload', { skip }, async () => {
  const { FileStore } = await import('../../dist/storage/file-store.js')
  const file = join(tempDir(), 'memories.json')
  const first = await makeService({ store: await FileStore.open(file) })
  await first.service.remember(identity(), {
    content: '本仓库用 pnpm test 运行测试',
    kind: 'decision',
    source: 'agent-tool',
    sessionId: 'session-a',
  })
  await first.service.close()

  const second = await makeService({ store: await FileStore.open(file) })
  const hit = await second.service.recall(identity(), { query: 'pnpm' })
  assert.equal(hit.hits.length, 1)
})
