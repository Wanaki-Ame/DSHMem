/**
 * Real-composition smoke test: boot a Cordis app with the genuine storage,
 * system-prompt, tools, and native-executor plugins, then activate DSHMem in
 * it exactly as the profile does.
 *
 * This is the closest verification to a DSH restart that a test process can
 * perform: the plugin is loaded through a real plugin context, persists through
 * the real storage domain and JSON backend, and its tools are invoked through
 * the real registry and executor.
 */

import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { hostAvailable, hostSkipReason } from './bootstrap.mjs'
import { tempDir } from '../helpers/core.mjs'
import { makeAgent, userMessage } from './helpers/fake-host.mjs'

const skip = hostAvailable ? false : hostSkipReason

/** Call one tool through the registry and return its canonical value. */
async function callTool(root, agent, name, args) {
  const batch = await root.tools.execute({
    calls: [{
      type: 'tool-call',
      id: `call-${name}`,
      name,
      arguments: JSON.stringify(args),
    }],
    signal: new AbortController().signal,
    agent,
  })
  const settled = batch.results[0]
  assert.equal(settled.result.isError, false, `${name} failed: ${JSON.stringify(settled.result.content)}`)
  return settled.result.value
}

test('DSHMem activates in a real Cordis composition and persists through the storage domain', { skip }, async () => {
  const { Context } = await import('@deepseek-ai/cordis')
  const Storage = (await import('@deepseek-ai/dsh-storage')).default
  const jsonBackend = await import('@deepseek-ai/dsh-storage-json')
  const domain = await import('@deepseek-ai/dsh-storage-domain')
  const SystemPrompt = (await import('@deepseek-ai/dsh-system-prompt')).default
  const ToolsService = (await import('@deepseek-ai/dsh-tools')).default
  const nativeExecutor = await import('@deepseek-ai/dsh-tool-executor-native')
  const dshmem = await import('../../dist/index.js')

  const storageRoot = tempDir()
  const root = new Context()
  await root.plugin(Storage)
  await root.plugin(jsonBackend, { root: storageRoot })
  await root.plugin(domain, { backend: 'json' })
  await root.plugin(SystemPrompt)
  await root.plugin(ToolsService)
  await root.plugin(nativeExecutor)
  await root.plugin(dshmem, { storage: 'domain' })

  const names = root.tools.schemas().map(schema => schema.name).filter(name => name.startsWith('memory_'))
  assert.deepEqual(names.sort(), [
    'memory_forget',
    'memory_list',
    'memory_recall',
    'memory_remember',
    'memory_update',
  ])

  const { agent } = makeAgent({ cwd: process.cwd() })
  const created = await callTool(root, agent, 'memory_remember', {
    content: '本仓库用 npm test 运行测试',
    kind: 'decision',
    tags: ['test'],
  })
  assert.equal(created.status, 'created')

  const recalled = await callTool(root, agent, 'memory_recall', { query: '怎么运行测试' })
  assert.equal(recalled.hits.length, 1)
  assert.equal(recalled.hits[0].id, created.id)

  const listed = await callTool(root, agent, 'memory_list', {})
  assert.equal(listed.total, 1)

  // The plugin-owned domain wrote one document per record under the JSON root.
  const recordsDir = join(storageRoot, 'dshmem', 'records')
  assert.equal(existsSync(recordsDir), true, `expected ${recordsDir}`)
  assert.deepEqual(readdirSync(recordsDir), [`${created.id}.json`])

  // The pre-step hook runs inside the real event dispatcher.
  const messages = [userMessage('这个仓库怎么运行测试', 'user-message-1')]
  const decision = await root.waterfall(
    root,
    'agent/pre-step',
    { agent, messages, turn: 1, step: 1, signal: new AbortController().signal },
    async () => ({ kind: 'enter', messages }),
  )
  assert.equal(decision.messages.length, 2)
  assert.equal(decision.messages[1].source.kind, 'dshmem')
  assert.match(decision.messages[1].content[0].text, /npm test/u)

  const forgotten = await callTool(root, agent, 'memory_forget', {
    memoryId: created.id,
    expectedRev: created.rev,
  })
  assert.equal(forgotten.status, 'deleted')
  assert.deepEqual(readdirSync(recordsDir), [])

  await root.fiber.dispose()
})

