/**
 * Markdown backend: readable one-file-per-record storage, legacy JSON import,
 * and byte-level round-tripping of the structured fields.
 */

import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { MarkdownStore, parseRecord, serializeRecord } from '../dist/storage/markdown-store.js'

const record = {
  id: 'm1',
  rev: 2,
  kind: 'decision',
  scope: 'project',
  scopeId: 'e:\\codex\\dshmem',
  content: '部署必须先跑 pnpm verify：失败就停。',
  tags: ['发布', '流程'],
  importance: 4,
  createdAt: '2026-11-23T08:00:00.000Z',
  updatedAt: '2026-11-23T09:30:00.000Z',
  source: 'agent-tool',
  sourceRef: { sessionId: 'session-a', eventSeq: 3 },
  fingerprint: 'abc123',
}

async function temporaryRoot() {
  return mkdtemp(join(tmpdir(), 'dshmem-md-'))
}

test('a record round-trips through Markdown frontmatter and body', () => {
  const text = serializeRecord(record)
  assert.ok(text.startsWith('---\n'))
  assert.ok(text.includes('content') === false, 'the body is not repeated in frontmatter')
  assert.ok(text.endsWith(`${record.content}\n`))
  const parsed = parseRecord(text)
  assert.deepEqual(parsed, record)
})

test('the store writes one file per record and reloads it', async () => {
  const root = await temporaryRoot()
  const first = await MarkdownStore.open(root)
  await first.put(record)
  await first.close()

  const file = join(root, 'memories', 'm1.md')
  assert.match(await readFile(file, 'utf8'), /scope: "project"/)

  const second = await MarkdownStore.open(root)
  const loaded = await second.loadAll()
  assert.equal(loaded.length, 1)
  assert.deepEqual(loaded[0], record)
  assert.equal(await second.delete('m1'), true)
  assert.equal(await second.delete('m1'), false)
  assert.deepEqual(await second.loadAll(), [])
})

test('a legacy JSON document is imported once and parked', async () => {
  const root = await temporaryRoot()
  await writeFile(join(root, 'memories.json'), JSON.stringify({ version: 1, records: [record] }), 'utf8')
  const store = await MarkdownStore.open(root)
  assert.deepEqual(await store.loadAll(), [record])
  const migrated = await readFile(join(root, 'memories.json.migrated'), 'utf8')
  assert.match(migrated, /m1/)
})
