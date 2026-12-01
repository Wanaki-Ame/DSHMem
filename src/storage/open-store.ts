/**
 * Backend selection: prefer the profile's storage domain, fall back to a plain
 * JSON document when the host has no storage plugins. The fallback keeps the
 * plugin usable in a headless or minimal profile instead of failing to load.
 * @module dshmem/storage/open-store
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ResolvedConfig } from '../config.js'
import type { HostContext, StorageDomainFacilityLike } from '../host/types.js'
import { DomainStore } from './domain-store.js'
import { FileStore } from './file-store.js'
import { MarkdownStore } from './markdown-store.js'
import type { RecordStore } from './store.js'

/** Default fallback data root inside the DSH home directory. */
export function defaultDataRoot(): string {
  return join(homedir(), '.dsh', 'dshmem')
}

/**
 * Open the record store for this activation.
 * @param ctx - plugin context, used to look up the optional storage facility.
 * @param config - resolved configuration; `dataRoot` overrides the fallback root.
 * @param warn - diagnostics sink.
 * @returns the native domain store when available, otherwise a JSON file store.
 */
export async function openRecordStore(
  ctx: HostContext,
  config: ResolvedConfig,
  warn: (message: string) => void,
): Promise<RecordStore> {
  const root = config.dataRoot ?? defaultDataRoot()
  if (config.storage === 'markdown') return MarkdownStore.open(root, warn)
  if (config.storage === 'json') return FileStore.open(join(root, 'memories.json'), warn)
  const facility = ctx.get('storageDomain')
  if (isDomainFacility(facility)) {
    try {
      return await DomainStore.open(facility)
    } catch (error: unknown) {
      warn(
        `dshmem: the storage domain could not be opened (${error instanceof Error ? error.message : String(error)}); `
        + 'falling back to a JSON file store',
      )
    }
  }
  warn('dshmem: the storage domain is unavailable; using the JSON file store instead')
  return FileStore.open(join(root, 'memories.json'), warn)
}

/** Whether a service value exposes the domain facility surface this plugin uses. */
function isDomainFacility(value: unknown): value is StorageDomainFacilityLike {
  return typeof value === 'object'
    && value !== null
    && typeof (value as { open?: unknown }).open === 'function'
}

