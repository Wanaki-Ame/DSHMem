import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Distiller } from '../dist/providers/distill.js'
import { AuditLog } from '../dist/governance/audit.js'
import { resolveConfig } from '../dist/config.js'
import { makeService, identity } from './helpers/core.mjs'

function auditLog() {
  return new AuditLog({ fileEnabled: false, file: '', maxEntries: 50 })
}

test('distillation stores only candidates whose evidence is in the turn', async () => {
  const { service } = await makeService()
  const audit = auditLog()
  const distiller = new Distiller({
    provider: {
      id: 'test',
      async extract() {
        return [
          { content: '本仓库用 pnpm test 运行测试', kind: 'decision', evidence: '本仓库用 pnpm test 运行测试' },
          { content: '部署必须走审批', kind: 'decision', evidence: '一句话里根本没有这句' },
        ]
      },
    },
    service,
    config: resolveConfig({ distill: { enabled: true } }),
    audit,
    isSessionActive: () => true,
  })
  distiller.submit({
    sessionId: 'session-a',
    turn: 1,
    userText: '记住：本仓库用 pnpm test 运行测试',
    assistantText: '好的，已记录。',
  })
  await distiller.close()

  const listed = await service.list(identity(), { scope: 'session' })
  assert.equal(listed.total, 1)
  assert.equal(listed.items[0].preview, '本仓库用 pnpm test 运行测试')
  assert.equal(audit.count('distill', 'stored'), 1)
})

test('distillation is skipped when the session is gone', async () => {
  const { service } = await makeService()
  const audit = auditLog()
  const distiller = new Distiller({
    provider: { id: 'test', async extract() { return [{ content: 'x', evidence: 'abcdefg' }] } },
    service,
    config: resolveConfig({ distill: { enabled: true } }),
    audit,
    isSessionActive: () => false,
  })
  distiller.submit({ sessionId: 'session-z', userText: 'abcdefg' })
  await distiller.close()
  assert.equal((await service.list(identity(), { scope: 'session' })).total, 0)
  assert.equal(audit.count('distill', 'session-gone'), 1)
})

test('promotion stays disabled by default and is explicit when enabled', async () => {
  const first = await makeService()
  const provider = {
    id: 'test',
    async extract() {
      return [{ content: '项目约定使用覆盖式补丁', kind: 'decision', scope: 'project', evidence: '项目约定使用覆盖式补丁' }]
    },
  }
  const input = {
    sessionId: 'session-a',
    identity: identity(),
    userText: '记住：项目约定使用覆盖式补丁',
  }
  const defaultDistiller = new Distiller({
    provider,
    service: first.service,
    config: resolveConfig({ distill: { enabled: true } }),
    audit: auditLog(),
    isSessionActive: () => true,
  })
  defaultDistiller.submit(input)
  await defaultDistiller.close()
  assert.equal((await first.service.list(identity(), { scope: 'project' })).total, 0)
  assert.equal((await first.service.list(identity(), { scope: 'session' })).total, 1)

  const second = await makeService()
  const promoted = new Distiller({
    provider,
    service: second.service,
    config: resolveConfig({ distill: { enabled: true, allowPromotion: true } }),
    audit: auditLog(),
    isSessionActive: () => true,
  })
  promoted.submit(input)
  await promoted.close()
  assert.equal((await second.service.list(identity(), { scope: 'project' })).total, 1)
  assert.equal((await second.service.list(identity(), { scope: 'session' })).total, 0)
})

test('a provider failure is audited and leaves the turn untouched', async () => {
  const { service } = await makeService()
  const audit = auditLog()
  const distiller = new Distiller({
    provider: { id: 'test', async extract() { throw new Error('provider down') } },
    service,
    config: resolveConfig({ distill: { enabled: true, timeoutMs: 1000 } }),
    audit,
    isSessionActive: () => true,
  })
  distiller.submit({ sessionId: 'session-a', userText: '一些内容' })
  await distiller.close()
  assert.equal(audit.count('distill', 'failed'), 1)
})

test('the background queue is bounded and drops overflow', async () => {
  const { BoundedTaskQueue } = await import('../dist/providers/queue.js')
  const queue = new BoundedTaskQueue({ maxPending: 1, concurrency: 1 })
  let release
  const gate = new Promise(resolve => { release = resolve })
  assert.equal(queue.enqueue(async () => { await gate }), true)
  assert.equal(queue.enqueue(async () => {}), true)
  assert.equal(queue.enqueue(async () => {}), false)
  assert.equal(queue.droppedCount, 1)
  release()
  await queue.close()
})
