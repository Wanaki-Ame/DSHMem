/**
 * The top hit gets a larger body cap so answers deep inside long replies
 * survive injection, and a block that cannot fit at all still returns a
 * truncated first line instead of nothing.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderMemoryBlock } from '../dist/context/block.js'
import { packLines } from '../dist/search/budget.js'
import { AuditLog } from '../dist/governance/audit.js'
import { resolveConfig } from '../dist/config.js'
import { MemoryService } from '../dist/memory/service.js'
import { createEstimator } from '../dist/search/budget.js'
import { MemoryStore } from './helpers/core.mjs'

const identity = { sessionId: 'first-hit', cwd: process.cwd(), projectKey: 'first-hit' }
const estimator = createEstimator()

async function service(config) {
  const instance = new MemoryService({
    store: new MemoryStore(),
    config: resolveConfig(config),
    audit: new AuditLog({ fileEnabled: false, file: '', maxEntries: 10 }),
    estimator,
  })
  await instance.init()
  return instance
}

// A body whose answer sits past the old 280-char injection cap.
const BODY = `清单说明：${'项目'.repeat(300)}答案是 ABSINTHE。`

test('the top hit keeps its deep answer under the default cap', async () => {
  const memory = await service({})
  const record = await memory.remember(identity, { content: BODY, kind: 'fact', scope: 'project', source: 'agent-tool', sessionId: 'a' })
  const injected = await memory.recall(identity, { query: '清单', mode: 'inject', maxTokens: 1024 })
  assert.equal(injected.hits[0]?.id, record.id)
  assert.ok(injected.text.includes('ABSINTHE'), 'the deep answer survives injection')
  await memory.close()
})

test('a smaller cap drops the deep answer again', async () => {
  const memory = await service({ firstHitChars: 120 })
  await memory.remember(identity, { content: BODY, kind: 'fact', scope: 'project', source: 'agent-tool', sessionId: 'a' })
  const injected = await memory.recall(identity, { query: '清单', mode: 'inject', maxTokens: 1024 })
  assert.ok(!injected.text.includes('ABSINTHE'))
  await memory.close()
})

test('an oversized line is truncated instead of dropping the block', () => {
  const record = {
    id: 'm1',
    rev: 1,
    scope: 'project',
    kind: 'fact',
    content: `运行测试：${'细节'.repeat(400)}`,
    updatedAt: '2026-11-29T10:00:00.000Z',
  }
  const block = renderMemoryBlock('【记忆参考】', [record], 40, estimator, 280)
  assert.equal(block.included, true)
  assert.equal(block.truncated, true)
  assert.deepEqual(block.ids, ['m1'])
  assert.ok(block.text.length < record.content.length)

  const empty = packLines('【记忆参考】', [], 40, estimator)
  assert.equal(empty.included, false)
})
