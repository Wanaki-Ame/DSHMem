import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { test } from 'node:test'

const run = promisify(execFile)

test('memory audit distinguishes score claims from latency measurements', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dshmem-audit-'))
  await mkdir(root, { recursive: true })
  const base = {
    rev: 1,
    kind: 'fact',
    scope: 'project',
    scopeId: 'audit',
    tags: ['eval'],
    importance: 3,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    source: 'user',
    fingerprint: 'audit',
  }
  await writeFile(join(root, 'latency.json'), JSON.stringify({ record: { ...base, id: 'latency', content: 'p50 多 0.45 秒，向量并发 5。' } }))
  await writeFile(join(root, 'stale.json'), JSON.stringify({ record: { ...base, id: 'stale', content: '旧配置相似度下限 0.45。' } }))

  const { stdout } = await run(process.execPath, ['scripts/audit-memory.mjs', '--root', root], { cwd: new URL('..', import.meta.url) })
  const report = JSON.parse(stdout)
  assert.equal(report.total, 2)
  assert.deepEqual(report.stale.map(item => item.id), ['stale'])
  assert.equal(report.expired.length, 0)
  assert.equal(report.quality.missingKinds.includes('preference'), true)

  await run(process.execPath, ['scripts/audit-memory.mjs', '--root', root, '--strict'], { cwd: new URL('..', import.meta.url) })
    .then(() => assert.fail('strict audit should reject stale records'), error => assert.equal(error.code, 1))
})
