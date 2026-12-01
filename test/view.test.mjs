import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMemoryView, viewDiagnostic } from '../dist/context/view.js'

const base = {
  kind: 'tool',
  query: '运行测试',
  limit: 800,
  used: 120,
  estimator: 'heuristic-cjk-v1',
  layers: [{ name: 'recall', records: 2 }],
  diagnostics: [],
  dropped: 0,
  stubbed: 0,
  refs: ['m1@1', 'm2@1'],
  text: '【记忆参考】\n[p · fact · m1@1] 用 npm test',
}

test('a view id is stable for identical inputs', () => {
  const first = createMemoryView(base)
  const second = createMemoryView(base)
  assert.equal(first.id, second.id)
  assert.match(first.id, /^view:[0-9a-f]{12}$/u)
})

test('a view id changes when what the model sees changes', () => {
  const original = createMemoryView(base)
  const changedText = createMemoryView({ ...base, text: `${base.text} ` })
  const changedBudget = createMemoryView({ ...base, limit: 1024 })
  const changedRefs = createMemoryView({ ...base, refs: ['m1@2', 'm2@1'] })
  assert.notEqual(original.id, changedText.id)
  assert.notEqual(original.id, changedBudget.id)
  assert.notEqual(original.id, changedRefs.id)
})

test('a view exposes budget, layers, and diagnostics and is frozen', () => {
  const view = createMemoryView({
    ...base,
    diagnostics: [viewDiagnostic('budget-stubbed', '1 match was shown as a stub')],
    stubbed: 1,
    dropped: 3,
  })
  assert.deepEqual(view.budget, { limit: 800, used: 120, estimator: 'heuristic-cjk-v1' })
  assert.deepEqual(view.layers, [{ name: 'recall', records: 2 }])
  assert.equal(view.diagnostics[0]?.code, 'budget-stubbed')
  assert.equal(view.dropped, 3)
  assert.equal(view.stubbed, 1)
  assert.equal(Object.isFrozen(view), true)
  assert.equal(Object.isFrozen(view.budget), true)
})

test('diagnostic codes are stable strings', () => {
  assert.equal(viewDiagnostic('vector-degraded', 'x').code, 'vector-degraded')
  assert.equal(viewDiagnostic('budget-dropped', 'x').code, 'budget-dropped')
})
