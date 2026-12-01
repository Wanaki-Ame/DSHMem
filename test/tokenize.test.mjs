import assert from 'node:assert/strict'
import { test } from 'node:test'
import { featuresOf, looksLikeProfileIntent, queryFeaturesOf } from '../dist/search/tokenize.js'

test('normalizes width and case before matching', () => {
  const query = featuresOf('ＰＮＰＭ TEST')
  assert.ok(query.tokens.has('pnpm'))
  assert.ok(query.tokens.has('test'))
})

test('extracts CJK bigrams, trigrams, and a short phrase', () => {
  const features = featuresOf('运行测试')
  assert.ok(features.tokens.has('运行'))
  assert.ok(features.tokens.has('行测'))
  assert.ok(features.tokens.has('测试'))
  assert.ok(features.tokens.has('运行测'))
  assert.ok(features.tokens.has('运行测试'))
})

test('keeps paths and commands as identifiers and tail segments', () => {
  const features = featuresOf('E:\\BuildCache\\out')
  assert.ok(features.identifiers.has('e:\\buildcache\\out'))
  assert.ok(features.tokens.has('buildcache'))
  assert.ok(features.tokens.has('out'))
})

test('a single CJK character produces no CJK token', () => {
  const features = featuresOf('猫')
  assert.equal(features.tokens.size, 0)
})

test('unrelated phrases share no tokens', () => {
  const left = featuresOf('夜间配色')
  const right = featuresOf('用户偏好深色主题')
  const shared = [...left.tokens].filter(token => right.tokens.has(token))
  assert.deepEqual(shared, [])
})

test('query features remove conversational fillers but keep domain terms', () => {
  const features = queryFeaturesOf('你看最新日志，修复这个自动压缩问题')
  assert.equal(features.tokens.has('你看'), false)
  assert.equal(features.tokens.has('这个'), false)
  assert.equal(features.tokens.has('问题'), false)
  assert.ok(features.tokens.has('日志'))
  assert.ok(features.tokens.has('压缩'))
  assert.ok(features.tokens.has('自动'))
})

test('profile intent admits work-style questions but rejects creative prompts', () => {
  assert.equal(looksLikeProfileIntent('帮我写个总结'), true)
  assert.equal(looksLikeProfileIntent('文件怎么引用给你'), true)
  assert.equal(looksLikeProfileIntent('写一首关于秋天的诗'), false)
  assert.equal(looksLikeProfileIntent('红烧肉怎么做才不腻'), false)
})
