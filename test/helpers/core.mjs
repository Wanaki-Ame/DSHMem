/**
 * Shared fixtures for the pure-core tests. Nothing here imports a DSH package:
 * the memory core must stay testable in a plain Node process.
 */

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AuditLog } from '../../dist/governance/audit.js'
import { MemoryService } from '../../dist/memory/service.js'
import { createEstimator } from '../../dist/search/budget.js'
import { resolveConfig } from '../../dist/config.js'

/** In-memory {@link RecordStore} that records its calls. */
export class MemoryStore {
  kind = 'file'
  location = 'memory://test'
  records = new Map()
  puts = 0
  deletes = 0
  closed = false

  async loadAll() {
    return [...this.records.values()]
  }

  async put(record) {
    this.puts += 1
    this.records.set(record.id, record)
  }

  async delete(id) {
    this.deletes += 1
    return this.records.delete(id)
  }

  async close() {
    this.closed = true
  }
}

/** A store that fails every write, for error-path tests. */
export class FailingStore extends MemoryStore {
  async put() {
    throw new Error('disk full')
  }
}

/** A controllable clock: starts at 2026-01-01T00:00:00Z and advances by hand. */
export function fakeClock(start = Date.parse('2026-01-01T00:00:00Z')) {
  let current = start
  return {
    now: () => current,
    advance: (ms) => {
      current += ms
    },
  }
}

/**
 * Build a memory service over a fresh in-memory store.
 * @param {object} [options] configuration overrides, store, channels, clock.
 */
export async function makeService(options = {}) {
  const clock = options.clock ?? fakeClock()
  const store = options.store ?? new MemoryStore()
  const config = resolveConfig(options.config)
  const audit = new AuditLog({ fileEnabled: false, file: '', maxEntries: 200 })
  const service = new MemoryService({
    store,
    config,
    audit,
    estimator: createEstimator(),
    channels: options.channels ?? [],
    now: clock.now,
    warn: options.warn,
  })
  await service.init()
  return { service, store, config, audit, clock }
}

/** Identity of a caller inside one repository. */
export function identity(overrides = {}) {
  return {
    sessionId: 'session-a',
    cwd: 'C:\\Repo\\A',
    projectKey: 'c:\\repo\\a',
    ...overrides,
  }
}

/** A temporary directory that the OS can clean up later. */
export function tempDir() {
  return mkdtempSync(join(tmpdir(), 'dshmem-test-'))
}

/** Read one error's stable code, if it carries one. */
export function codeOf(error) {
  return error?.code
}
