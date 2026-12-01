/**
 * Persistence contract shared by the DSH storage-domain backend and the
 * dependency-free JSON fallback. Only global and project records reach a
 * store; session records live in the service's memory map.
 * @module dshmem/storage/store
 */

import type { MemoryRecord } from '../memory/record.js'

/** A durable record collection addressed by record id. */
export interface RecordStore {
  /** Backend identity, reported by diagnostics. */
  readonly kind: 'domain' | 'file' | 'markdown'
  /** Human-readable location, used in error messages. */
  readonly location: string

  /**
   * Read every persisted record once at activation.
   * @returns validated records.
   */
  loadAll(): Promise<MemoryRecord[]>

  /**
   * Insert or replace one record durably.
   * @param record - the complete record.
   */
  put(record: MemoryRecord): Promise<void>

  /**
   * Delete one record durably.
   * @param id - record id.
   * @returns whether a record existed.
   */
  delete(id: string): Promise<boolean>

  /** Release the backend handle; idempotent. */
  close(): Promise<void>
}

