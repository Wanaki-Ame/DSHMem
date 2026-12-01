import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createEstimator, estimateTextTokens, packCandidates, packLayers, packLines, truncateToBudget } from '../dist/search/budget.js'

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

test('a calibration factor lowers the estimate and is reported in the id', () => {
  const conservative = createEstimator()
  const calibrated = createEstimator(undefined, 0.6)
  assert.ok(calibrated.estimate('运行测试') < conservative.estimate('运行测试'))
  assert.match(calibrated.id, /@0\.6/u)
  assert.equal(createEstimator().id, 'heuristic-cjk-v1')
})

test('truncation never splits a surrogate pair', () => {
  const estimator = createEstimator()
  const line = '😀'.repeat(40)
  const shortened = truncateToBudget('h', line, 12, estimator)
  assert.ok(shortened.endsWith('…'))
  // encodeURIComponent throws on a lone surrogate, which is the failure this guards.
  assert.doesNotThrow(() => encodeURIComponent(shortened))
})

test('the per-item cap leaves room for the next candidate', () => {
  const estimator = createEstimator()
  const candidates = [
    { text: `[p · fact · m1@1] ${'长'.repeat(400)}` },
    { text: '[p · fact · m2@1] 短' },
  ]
  const budget = 120
  const packed = packCandidates('h', candidates, budget, estimator, { perItemRatio: 0.5 })
  assert.equal(packed.accepted, 2)
  assert.deepEqual(packed.acceptedIndexes, [0, 1])
  assert.ok(packed.tokens <= budget)
  assert.ok(packed.text.includes('m1') && packed.text.includes('m2'))
})

test('a candidate that does not fit degrades to its stub', () => {
  const estimator = createEstimator()
  const packed = packCandidates('h', [
    { text: '[p · fact · m1@1] 第一条短记忆' },
    { text: `[p · fact · m2@1] ${'长'.repeat(500)}`, stub: '[p · fact · m2@1] 长…' },
  ], 80, estimator)
  assert.equal(packed.stubbed, 1)
  assert.deepEqual(packed.stubbedIndexes, [1])
  assert.ok(packed.text.includes('m2'))
  assert.ok(packed.text.includes('…'))
  assert.ok(packed.tokens <= 80)
})

test('dropped candidates are disclosed in the text and stay inside the budget', () => {
  const estimator = createEstimator()
  const packed = packCandidates('h', [
    { text: '[p · fact · m1@1] 第一条' },
    { text: '[p · fact · m2@1] 第二条' },
  ], 20, estimator, { disclose: true, footer: dropped => `（另有 ${dropped} 条未展示）` })
  assert.ok(packed.text.includes('未展示'))
  assert.equal(packed.droppedByBudget, 1)
  assert.ok(packed.tokens <= 40)
  assert.ok(estimator.estimate(packed.text) === packed.tokens)
})

test('the first-item ratio spreads the budget across candidates', () => {
  const estimator = createEstimator()
  const long = `[p · fact · m1@1] ${'长'.repeat(300)}`
  const short = '[p · fact · m2@1] 短'
  const greedy = packCandidates('h', [{ text: long }, { text: short }], 200, estimator)
  assert.equal(greedy.accepted, 1, 'the first hit may take the whole budget by default')
  const spread = packCandidates('h', [{ text: long }, { text: short }], 200, estimator, { firstItemRatio: 0.5 })
  assert.equal(spread.accepted, 2)
  assert.ok(spread.text.includes('m1') && spread.text.includes('m2'))
  assert.ok(spread.tokens <= 200)
})

test('the first-item ratio is respected by the single-candidate fallback', () => {
  const estimator = createEstimator()
  const long = `[p · fact · m1@1] ${'长'.repeat(400)}`
  const capped = packCandidates('h', [{ text: long }], 200, estimator, { firstItemRatio: 0.4 })
  assert.equal(capped.accepted, 1)
  assert.equal(capped.firstLineTruncated, true)
  assert.ok(capped.tokens <= 200)
  const full = packCandidates('h', [{ text: long }], 200, estimator)
  assert.ok(full.tokens > capped.tokens, 'the uncapped block keeps more of the body')
})

test('layers spend their own allowance and the next layer sees the remainder', () => {
  const estimator = createEstimator()
  const pinned = [{ text: '[global · preference · p1@1] 回答偏好：先给结论' }]
  const ranked = [{ text: '[project · fact · r1@1] 本仓库用 npm test 运行测试' }]
  const packed = packLayers('h', [{ candidates: pinned, extraTokens: 40 }, { candidates: ranked }], 200, estimator)
  assert.equal(packed.layers[0].accepted, 1)
  assert.equal(packed.layers[1].accepted, 1)
  assert.ok(packed.tokens <= 200)
  assert.equal(packed.acceptedIndexes.length, 2)
})

test('a pinned layer cannot borrow the ranked layer budget', () => {
  const estimator = createEstimator()
  const pinned = [{ text: `[global · preference · p1@1] ${'偏'.repeat(200)}` }]
  const ranked = [{ text: '[project · fact · r1@1] 运行测试用 npm test' }]
  const budget = 120
  const packed = packLayers('h', [{ candidates: pinned, extraTokens: 30 }, { candidates: ranked }], budget, estimator)
  const layerOneAccepted = packed.layers[0].accepted
  const layerTwoAccepted = packed.layers[1].accepted
  assert.equal(layerOneAccepted, 1, 'the pinned record is truncated into its slice, not dropped')
  assert.equal(layerTwoAccepted, 1, 'the ranked layer still gets the remaining budget')
  assert.ok(packed.tokens <= budget)
  assert.ok(packed.layers[0].dropped === 0)
})

test('the decay gate stops weak tail candidates', () => {
  const estimator = createEstimator()
  const packed = packCandidates('h', [
    { text: '[p · fact · m1@1] 强命中', score: 1 },
    { text: '[p · fact · m2@1] 弱命中', score: 0.1 },
  ], 200, estimator, { scoreDecay: 0.5 })
  assert.equal(packed.accepted, 1)
  assert.equal(packed.droppedByScore, 1)
  assert.deepEqual(packed.acceptedIndexes, [0])
})

test('the decay gate is off by default', () => {
  const estimator = createEstimator()
  const packed = packCandidates('h', [
    { text: '[p · fact · m1@1] 强命中', score: 1 },
    { text: '[p · fact · m2@1] 弱命中', score: 0.01 },
  ], 200, estimator)
  assert.equal(packed.accepted, 2)
  assert.equal(packed.droppedByScore, 0)
})
