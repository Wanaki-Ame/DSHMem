/**
 * Contract test for the hand-authored browser half: it must parse, expose the
 * cordis plugin shape, and register the bundle/row configuration slots the
 * Plugins page looks up.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

test('the client bundle registers the configuration slots', async () => {
  let descriptor
  globalThis.window = { __ModuleLoader__: { load: value => { descriptor = value } } }
  try {
    await import(`../client/client.js?cache=${Date.now()}`)
  } finally {
    delete globalThis.window
  }
  assert.ok(descriptor !== undefined, 'the bundle calls window.__ModuleLoader__.load')
  assert.equal(descriptor.id, 'dshmem')

  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    useSyncExternalStore: () => ({ status: 'loading' }),
    useState: () => [null, () => {}],
    useEffect: () => {},
    useCallback: fn => fn,
  }
  const exports = descriptor.factory(name => {
    if (name === 'react') return react
    throw new Error(`unexpected require: ${name}`)
  })
  assert.equal(typeof exports.apply, 'function')
  assert.deepEqual(exports.inject, ['slots', 'locale', 'configForms'])

  const registered = []
  const ctx = {
    effect: run => { run() },
    locale: { register: () => {}, bind: () => key => key },
    configForms: {
      get: () => ({ subscribe: () => () => {}, getSnapshot: () => ({ status: 'loading' }), mutate: async () => true }),
      describe: () => ({ subscribe: () => () => {}, getSnapshot: () => ({ status: 'idle', view: undefined }) }),
    },
    slots: {
      inject: (_name, run) => run(),
      register: options => { registered.push(options); return () => {} },
    },
  }
  exports.apply(ctx)
  assert.deepEqual(registered, [
    { name: 'plugins.bundle.config', key: 'dshmem' },
    { name: 'plugins.row.config', key: 'dshmem#dshmem' },
  ])
})
