import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createEstimator, estimateTextTokens, packLines } from '../dist/search/budget.js'

test('CJK text prices at least one token per character', () => {
  assert.ok(estimateTextTokens('运行测试') >= 4)
  assert.ok(estimateTextTokens('运行测试') > estimateTextTokens('abcd'))
})

test('empty text costs nothing', () => {
  assert.equal(estimateTextTokens(''), 0)
})

test('packs lines under the budget and skips what does not fit', () => {
  const estimator = createEstimator()
  const lines = ['short line', 'x'.repeat(400), 'another short line']
  const budget = estimator.estimate('header\nshort line\nanother short line') + 2
  const packed = packLines('header', lines, budget, estimator)
  assert.equal(packed.included, true)
  assert.ok(packed.tokens <= budget)
  assert.ok(packed.text.startsWith('header'))
  assert.equal(packed.truncated, true)
  assert.equal(packed.skipped, 1)
  assert.ok(!packed.text.includes('xxxx'))
})

test('a zero budget inserts nothing', () => {
  const estimator = createEstimator()
  const packed = packLines('header', ['line'], 0, estimator)
  assert.equal(packed.text, '')
  assert.equal(packed.included, false)
})

test('the host meter can only raise an estimate', () => {
  const estimator = createEstimator({ estimateMessage: () => 10_000 })
  assert.equal(estimator.estimate('short'), 10_000)
  assert.match(estimator.id, /host-meter/u)
})
