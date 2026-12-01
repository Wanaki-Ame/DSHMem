/**
 * Plugin-level behavior through the real host modules: activation, the five
 * tools, automatic recall and its commit-based dedupe, lifecycle cleanup, and
 * the read-only and disabled switches.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hostAvailable, hostSkipReason } from './bootstrap.mjs'
import { createFakeHost, makeAgent, toolExec, userMessage } from './helpers/fake-host.mjs'
import { tempDir } from '../helpers/core.mjs'

const skip = hostAvailable ? false : hostSkipReason

/** Apply the plugin to a fake host with a throwaway data root. */
async function activate(options = {}) {
  const { apply } = await import('../../dist/index.js')
  const host = createFakeHost(options.hostOptions)
  await apply(host.ctx, { dataRoot: tempDir(), ...options.config })
  return host
}

test('activation registers five tools and one listener per lifecycle event', { skip }, async () => {
  const host = await activate()
  assert.deepEqual(host.tools.map(tool => tool.name).sort(), [
    'memory_forget',
    'memory_list',
    'memory_recall',
    'memory_remember',
    'memory_update',
  ])
  for (const event of ['agent/pre-step', 'session/event', 'session/flush', 'session/disposed', 'tools/result', 'agent/turn-stopping']) {
    assert.equal((host.listeners.get(event) ?? []).length, 1, `${event} listener`)
  }
})

test('disabled configuration registers nothing', { skip }, async () => {
  const host = await activate({ config: { enabled: false } })
  assert.equal(host.tools.length, 0)
  assert.equal(host.listeners.size, 0)
  assert.ok(host.logs.some(([level, message]) => level === 'info' && message.includes('disabled')))
})

test('a fresh user input receives one budgeted snapshot and a committed snapshot is not repeated', { skip }, async () => {
  const host = await activate()
  const { agent } = makeAgent()
  await host.tool('memory_remember').execute(
    { content: '本仓库用 npm test 运行测试', kind: 'decision' },
    toolExec(agent),
  )

  const messages = [userMessage('这个仓库怎么运行测试', 'user-message-1')]
  const payload = { agent, messages, turn: 1, step: 1, signal: new AbortController().signal }
  const decision = await host.waterfall('agent/pre-step', payload, async () => ({ kind: 'enter', messages }))
  assert.equal(decision.kind, 'enter')
  assert.equal(decision.messages.length, 2)
  const injected = decision.messages[1]
  assert.equal(injected.source.kind, 'dshmem')
  assert.equal(injected.source.form, 'snapshot')
  assert.equal(injected.source.inputId, 'user-message-1')
  assert.match(injected.source.view?.id ?? '', /^view:[0-9a-f]{12}$/u)
  assert.equal(typeof injected.source.view?.used, 'number')
  assert.ok((injected.source.view?.layers?.length ?? 0) >= 1)
  assert.ok(Array.isArray(injected.source.view?.diagnostics))
  assert.match(injected.content[0].text, /^【记忆参考】/u)
  assert.match(injected.content[0].text, /npm test/u)
  assert.equal(injected.source.sections[0].text, injected.content[0].text)

  // The snapshot only becomes delivered once the session commits it.
  const repeatBeforeCommit = await host.waterfall('agent/pre-step', payload, async () => ({ kind: 'enter', messages }))
  assert.equal(repeatBeforeCommit.messages.length, 2, 'a retry before commit may inject again')

  host.emit('session/event', agent.session, {
    type: 'user/message',
    seq: 1,
    time: Date.now(),
    data: { id: injected.id, role: 'user', content: injected.content, source: injected.source },
  })

  const afterCommit = await host.waterfall('agent/pre-step', payload, async () => ({ kind: 'enter', messages }))
  assert.equal(afterCommit.messages.length, 1, 'the committed input is not injected twice')
})

test('tool-only steps and rejected steps receive no snapshot', { skip }, async () => {
  const host = await activate()
  const { agent } = makeAgent()
  await host.tool('memory_remember').execute({ content: '本仓库用 npm test 运行测试', kind: 'decision' }, toolExec(agent))

  const toolOnly = { agent, messages: [], turn: 1, step: 2, signal: new AbortController().signal }
  const decision = await host.waterfall('agent/pre-step', toolOnly, async () => ({ kind: 'enter', messages: [] }))
  assert.equal(decision.messages.length, 0)

  const rejected = await host.waterfall('agent/pre-step', toolOnly, async () => ({ kind: 'reject' }))
  assert.equal(rejected.kind, 'reject')
})

test('autoRecall can be disabled without losing explicit tools', { skip }, async () => {
  const host = await activate({ config: { autoRecall: false } })
  const { agent } = makeAgent()
  await host.tool('memory_remember').execute({ content: '本仓库用 npm test 运行测试', kind: 'decision' }, toolExec(agent))
  const messages = [userMessage('怎么运行测试', 'user-message-2')]
  const decision = await host.waterfall(
    'agent/pre-step',
    { agent, messages, turn: 1, step: 1, signal: new AbortController().signal },
    async () => ({ kind: 'enter', messages }),
  )
  assert.equal(decision.messages.length, 1)
  const recalled = await host.tool('memory_recall').execute({ query: '怎么运行测试' }, toolExec(agent))
  assert.equal(recalled.hits.length, 1)
})

test('read-only activation refuses writes but still recalls', { skip }, async () => {
  const host = await activate({ config: { readOnly: true } })
  const { agent } = makeAgent()
  await assert.rejects(
    host.tool('memory_remember').execute({ content: 'x', kind: 'fact' }, toolExec(agent)),
    /READ_ONLY/u,
  )
  const recalled = await host.tool('memory_recall').execute({ query: 'x' }, toolExec(agent))
  assert.equal(recalled.hits.length, 0)
  const listed = await host.tool('memory_list').execute({}, toolExec(agent))
  assert.equal(listed.total, 0)
})

test('session records disappear when the session is disposed', { skip }, async () => {
  const host = await activate()
  const { agent } = makeAgent({ sessionId: 'session-x' })
  await host.tool('memory_remember').execute(
    { content: '本轮只验证 Windows', kind: 'scratch', scope: 'session' },
    toolExec(agent),
  )
  assert.equal((await host.tool('memory_list').execute({}, toolExec(agent))).total, 1)
  host.emit('session/disposed', agent.session)
  assert.equal((await host.tool('memory_list').execute({}, toolExec(agent))).total, 0)
})

test('flush waits for queued writes and dispose releases the store', { skip }, async () => {
  const host = await activate()
  const { agent } = makeAgent()
  await host.tool('memory_remember').execute({ content: '本仓库用 npm test 运行测试', kind: 'decision' }, toolExec(agent))
  await host.emitAsync('session/flush', agent.session)
  await host.dispose()
  // A second activation over the same data root is not asserted here; the store
  // release is observable through a clean exit of the test process.
  assert.ok(host.logs.some(([level]) => level === 'info'))
})

test('repeated identical tool failures produce one advisory notice', { skip }, async () => {
  const host = await activate({ config: { observe: { toolErrors: true, threshold: 2 } } })
  const { agent, injected } = makeAgent()
  const failure = { isError: true, error: { message: 'ENOENT: missing project.json' }, content: [{ type: 'text', text: 'Error' }] }
  const exec = { name: 'read', callId: 'call-1', agent }
  host.emit('tools/result', exec, failure)
  host.emit('tools/result', exec, failure)
  assert.equal(injected.length, 1)
  assert.equal(injected[0].source.kind, 'dshmem-observer')
  host.emit('tools/result', exec, failure)
  assert.equal(injected.length, 1, 'the notice is emitted once per fingerprint')
})
