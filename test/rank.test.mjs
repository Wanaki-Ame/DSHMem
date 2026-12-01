import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareOrderable, jaccard, reciprocalRankFusion } from '../dist/search/rank.js'

test('reciprocal rank fusion prefers a candidate both channels agree on', () => {
  const fused = reciprocalRankFusion([
    { name: 'lexical', items: [{ id: 'a', score: 0.9 }, { id: 'b', score: 0.5 }] },
    { name: 'vector', items: [{ id: 'b', score: 0.8 }, { id: 'c', score: 0.7 }] },
  ])
  assert.deepEqual(fused.map(item => item.id), ['b', 'a', 'c'])
  assert.deepEqual(fused[0].channels.sort(), ['lexical', 'vector'])
  assert.equal(fused[0].best, 0.8)
})

test('fusion keeps the best raw score for thresholding', () => {
  const fused = reciprocalRankFusion([{ name: 'lexical', items: [{ id: 'a', score: 0.31 }] }])
  assert.equal(fused[0].best, 0.31)
})

test('fusion is deterministic for equal contributions', () => {
  const first = reciprocalRankFusion([{ name: 'x', items: [{ id: 'b', score: 1 }, { id: 'a', score: 1 }] }])
  const second = reciprocalRankFusion([{ name: 'x', items: [{ id: 'b', score: 1 }, { id: 'a', score: 1 }] }])
  assert.deepEqual(first.map(item => item.id), second.map(item => item.id))
  assert.deepEqual(first.map(item => item.id), ['b', 'a'])
})

test('tie-breaks prefer importance, then recency, then scope specificity', () => {
  const base = { id: 'a', importance: 3, updatedAt: '2026-01-01T00:00:00.000Z', specificity: 2 }
  assert.ok(compareOrderable({ ...base, importance: 5 }, base) < 0)
  assert.ok(compareOrderable({ ...base, updatedAt: '2026-02-01T00:00:00.000Z' }, base) < 0)
  assert.ok(compareOrderable({ ...base, specificity: 3 }, base) < 0)
  assert.equal(compareOrderable(base, { ...base }), 0)
})

test('jaccard measures overlap', () => {
  assert.equal(jaccard(new Set(['a', 'b']), new Set(['a', 'b'])), 1)
  assert.equal(jaccard(new Set(['a']), new Set(['b'])), 0)
  assert.equal(jaccard(new Set(), new Set(['b'])), 0)
  assert.ok(Math.abs(jaccard(new Set(['a', 'b']), new Set(['b', 'c'])) - 1 / 3) < 1e-9)
})
