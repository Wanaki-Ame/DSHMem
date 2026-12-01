/**
 * Optional date prefix in the injected block.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { renderMemoryBlock, renderRecordLine } from '../dist/context/block.js'

const record = {
  id: 'm1',
  rev: 2,
  scope: 'project',
  kind: 'decision',
  content: '灰度比例调整为 10%',
  updatedAt: '2026-11-29T10:00:00.000Z',
}

const estimator = { id: 'test', estimate: text => Math.ceil(text.length / 2) }

test('dates are omitted by default', () => {
  const line = renderRecordLine(record)
  assert.ok(!line.includes('2026-11-29'))
})

test('dates can be prefixed for temporal questions', () => {
  const line = renderRecordLine(record, 280, true)
  assert.ok(line.includes('2026-11-29'))
  const block = renderMemoryBlock('【记忆参考】', [record], 200, estimator, 280, true)
  assert.ok(block.text.includes('2026-11-29'))
})
