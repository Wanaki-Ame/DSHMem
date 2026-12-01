import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { FileStore } from '../dist/storage/file-store.js'
import { codeOf, identity, makeService, tempDir } from './helpers/core.mjs'

test('storage configuration keeps explicit Markdown and uses JSON when domain is unavailable', async () => {
  const { resolveConfig } = await import('../dist/config.js')
  const { openRecordStore } = await import('../dist/storage/open-store.js')
  assert.equal(resolveConfig({ storage: 'markdown' }).storage, 'markdown')
  const store = await openRecordStore({ get: () => undefined }, resolveConfig({ storage: 'domain', dataRoot: tempDir() }), () => {})
  assert.equal(store.kind, 'file')
  assert.match(store.location, /memories\.json$/u)
  await store.close()
})

test('records survive a close and reopen of the JSON store', async () => {
  const file = join(tempDir(), 'memories.json')
  const store = await FileStore.open(file)
  const first = await makeService({ store })
  const created = await first.service.remember(identity(), {
    content: '本仓库用 pnpm test 运行测试',
    kind: 'decision',
    source: 'agent-tool',
    sessionId: 'session-a',
  })
  await first.service.close()

  const document = JSON.parse(await readFile(file, 'utf8'))
  assert.equal(document.version, 1)
  assert.equal(document.records.length, 1)
  assert.equal(document.records[0].id, created.id)

  const reopened = await FileStore.open(file)
  const second = await makeService({ store: reopened })
  const hit = await second.service.recall(identity(), { query: '运行测试' })
  assert.equal(hit.hits.length, 1)
  assert.equal(hit.hits[0].id, created.id)
  assert.equal(hit.hits[0].rev, 1)
})

test('a corrupt store file is reported instead of overwritten', async () => {
  const file = join(tempDir(), 'memories.json')
  await writeFile(file, '{ this is not json', 'utf8')
  const error = await FileStore.open(file).then(() => undefined, caught => caught)
  assert.equal(codeOf(error), 'STORE_ERROR')
  assert.match(error.message, /not valid JSON/u)
  assert.match(error.message, /memories\.json/u)
  assert.equal(await readFile(file, 'utf8'), '{ this is not json')
})

test('an unexpected document shape is rejected', async () => {
  const file = join(tempDir(), 'memories.json')
  await writeFile(file, JSON.stringify({ version: 1 }), 'utf8')
  const error = await FileStore.open(file).then(() => undefined, caught => caught)
  assert.equal(codeOf(error), 'STORE_ERROR')
})

test('one invalid record is skipped with a warning and the rest load', async () => {
  const file = join(tempDir(), 'memories.json')
  const store = await FileStore.open(file)
  const first = await makeService({ store })
  await first.service.remember(identity(), {
    content: '可加载的记录',
    kind: 'fact',
    source: 'agent-tool',
    sessionId: 'session-a',
  })
  await first.service.close()

  const document = JSON.parse(await readFile(file, 'utf8'))
  document.records.push({ id: 'broken', rev: 'not-a-number' })
  await writeFile(file, JSON.stringify(document), 'utf8')

  const warnings = []
  const reopened = await FileStore.open(file, message => warnings.push(message))
  assert.equal((await reopened.loadAll()).length, 1)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /invalid record/u)
})
