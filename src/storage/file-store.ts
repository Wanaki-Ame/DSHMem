/**
 * Dependency-free JSON store used when the DSH storage domain is unavailable
 * (unit tests, custom profiles, a headless host without storage plugins). One
 * file holds every record; each write replaces it atomically.
 * @module dshmem/storage/file-store
 */

import { closeSync, fsyncSync, openSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { MemoryError, storeFailure } from '../memory/errors.js'
import { memoryRecordSchema } from '../memory/record.js'
import type { MemoryRecord } from '../memory/record.js'
import type { RecordStore } from './store.js'

/** On-disk envelope written by this store. */
interface StoreFile {
  version: 1
  records: MemoryRecord[]
}

/** Sink for recoverable load diagnostics, such as one unreadable record. */
export type StoreWarn = (message: string) => void

/** Whole-file JSON store with atomic replacement and an in-memory mirror. */
export class FileStore implements RecordStore {
  readonly kind = 'file' as const
  readonly location: string
  private readonly records = new Map<string, MemoryRecord>()
  private closed = false

  /**
   * @param file - absolute path of the JSON document.
   * @param warn - sink for recoverable load diagnostics.
   */
  private constructor(
    private readonly file: string,
    private readonly warn: StoreWarn,
  ) {
    this.location = file
  }

  /**
   * Open (or create) a store rooted at one JSON document.
   * @param file - absolute path of the JSON document.
   * @param warn - sink for recoverable load diagnostics.
   * @returns the opened store.
   * @throws when the file exists but is not a readable store document.
   */
  static async open(file: string, warn: StoreWarn = () => {}): Promise<FileStore> {
    const store = new FileStore(file, warn)
    let document: string | undefined
    try {
      document = await readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw storeFailure(`cannot read the DSHMem store at ${file}`, error)
      }
      document = undefined
    }
    store.ingest(document)
    return store
  }

  /**
   * Build a store from already-loaded document text, without touching disk.
   * @param file - path used for diagnostics and later writes.
   * @param document - raw document text, or `undefined` for an empty store.
   * @param warn - sink for recoverable load diagnostics.
   * @returns an opened store with the same validation as {@link open}.
   */
  static fromText(file: string, document: string | undefined, warn: StoreWarn = () => {}): FileStore {
    const store = new FileStore(file, warn)
    store.ingest(document)
    return store
  }

  /** Parse a whole-file document into the in-memory mirror. */
  private ingest(document: string | undefined): void {
    if (document === undefined || document.trim() === '') return
    let parsed: unknown
    try {
      parsed = JSON.parse(document)
    } catch (error) {
      throw new MemoryError(
        'STORE_ERROR',
        `the DSHMem store at ${this.file} is not valid JSON; move it aside to start empty`,
        { path: this.file, cause: error },
      )
    }
    const envelope = parsed as Partial<StoreFile> | null
    if (envelope === null || typeof envelope !== 'object' || !Array.isArray(envelope.records)) {
      throw new MemoryError(
        'STORE_ERROR',
        `the DSHMem store at ${this.file} has an unexpected shape; expected { version: 1, records: [] }`,
        { path: this.file },
      )
    }
    for (const raw of envelope.records) {
      const result = memoryRecordSchema.safeParse(raw)
      if (!result.success) {
        this.warn(`dshmem: skipped one invalid record in ${this.file}: ${result.error.message}`)
        continue
      }
      this.records.set(result.data.id, result.data)
    }
  }

  /** @inheritdoc */
  loadAll(): Promise<MemoryRecord[]> {
    this.assertOpen()
    return Promise.resolve([...this.records.values()])
  }

  /** @inheritdoc */
  async put(record: MemoryRecord): Promise<void> {
    this.assertOpen()
    const previous = this.records.get(record.id)
    this.records.set(record.id, record)
    try {
      await this.persist()
    } catch (error) {
      if (previous === undefined) this.records.delete(record.id)
      else this.records.set(record.id, previous)
      throw storeFailure(`cannot write the DSHMem store at ${this.file}`, error)
    }
  }

  /** @inheritdoc */
  async delete(id: string): Promise<boolean> {
    this.assertOpen()
    const previous = this.records.get(id)
    if (previous === undefined) return false
    this.records.delete(id)
    try {
      await this.persist()
    } catch (error) {
      this.records.set(id, previous)
      throw storeFailure(`cannot write the DSHMem store at ${this.file}`, error)
    }
    return true
  }

  /** @inheritdoc */
  close(): Promise<void> {
    this.closed = true
    return Promise.resolve()
  }

  private assertOpen(): void {
    if (this.closed) throw new MemoryError('STORE_ERROR', `the DSHMem store at ${this.file} is closed`)
  }

  /** Replace the document: write a sibling temporary file, flush it, rename. */
  private async persist(): Promise<void> {
    const directory = dirname(this.file)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const document: StoreFile = { version: 1, records: [...this.records.values()] }
    const temporary = `${this.file}.${process.pid}.${Date.now()}.tmp`
    await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, 'utf8')
    await syncFile(temporary)
    await rename(temporary, this.file)
    await syncDirectory(directory)
  }
}

/** Flush one file's contents to the medium before it is renamed into place. */
async function syncFile(file: string): Promise<void> {
  const handle = openSync(file, 'r+')
  try {
    fsyncSync(handle)
  } finally {
    closeSync(handle)
  }
}

/**
 * Flush a directory entry on POSIX. Windows has no directory fsync; the rename
 * itself is the durability boundary there.
 * @param directory - directory holding the replaced file.
 */
async function syncDirectory(directory: string): Promise<void> {
  if (process.platform === 'win32') return
  let handle: number | undefined
  try {
    handle = openSync(directory, 'r')
    fsyncSync(handle)
  } catch {
    // Directory fsync is best effort; the rename already published the file.
  } finally {
    if (handle !== undefined) {
      try {
        closeSync(handle)
      } catch {
        // Nothing to release.
      }
    }
  }
}
