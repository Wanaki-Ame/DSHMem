/**
 * Markdown store: one `*.md` file per record, YAML frontmatter plus the memory
 * body. The directory is meant to be read, grepped, edited, and committed, so
 * the frontmatter only carries structured metadata; `content` stays verbatim.
 *
 * Layout: `<dataRoot>/memories/<id>.md`. A legacy `<dataRoot>/memories.json`
 * is imported once and renamed to `memories.json.migrated`.
 * @module dshmem/storage/markdown-store
 */

import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { memoryRecordSchema } from '../memory/record.js'
import type { MemoryRecord } from '../memory/record.js'
import type { RecordStore } from './store.js'

/** Sink for recoverable load diagnostics, such as one unreadable file. */
export type StoreWarn = (message: string) => void

/** Frontmatter keys written in this order. */
const KEYS = [
  'id', 'rev', 'kind', 'scope', 'scopeId', 'importance', 'tags', 'source',
  'sourceRef', 'createdAt', 'updatedAt', 'expiresAt', 'invalidatedAt', 'invalidReason', 'fingerprint',
] as const

/** Serialize one scalar or string list for a YAML line. */
function encode(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return `[${value.map(item => JSON.stringify(String(item))).join(', ')}]`
  if (typeof value === 'object') return JSON.stringify(value)
  return JSON.stringify(String(value))
}

/** Render one record as a Markdown document. */
export function serializeRecord(record: MemoryRecord): string {
  const lines = ['---']
  for (const key of KEYS) {
    const value = (record as unknown as Record<string, unknown>)[key]
    if (value === undefined || value === null) continue
    lines.push(`${key}: ${encode(value)}`)
  }
  lines.push('---', '', record.content, '')
  return lines.join('\n')
}

/** Parse a JSON-ish frontmatter scalar. */
function decode(raw: string): unknown {
  const text = raw.trim()
  if (text === '') return undefined
  if (text.startsWith('"') || text.startsWith('[') || text.startsWith('{') || text === 'true' || text === 'false') {
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  }
  const number = Number(text)
  return Number.isFinite(number) ? number : text
}

/**
 * Parse one Markdown document into a validated record.
 * @param text - whole file contents.
 * @returns the record, or `undefined` when the document is not one.
 */
export function parseRecord(text: string): MemoryRecord | undefined {
  if (!text.startsWith('---\n') && !text.startsWith('---\r\n')) return undefined
  const headerEnd = text.indexOf('\n---', 4)
  if (headerEnd === -1) return undefined
  const header = text.slice(4, headerEnd)
  const body = text.slice(headerEnd + 4).replace(/^\r?\n+/u, '')
  const fields: Record<string, unknown> = {}
  for (const line of header.split(/\r?\n/u)) {
    const match = /^([A-Za-z][A-Za-z0-9]*):\s?(.*)$/u.exec(line)
    if (match === null) continue
    const key = match[1]
    if (key === undefined) continue
    fields[key] = decode(match[2] ?? '')
  }
  const candidate = { ...fields, content: body.replace(/\n$/u, '') }
  try {
    return memoryRecordSchema.parse(candidate) as MemoryRecord
  } catch {
    return undefined
  }
}

/** One-file-per-record Markdown store. */
export class MarkdownStore implements RecordStore {
  readonly kind = 'markdown' as const
  readonly location: string

  private constructor(
    private readonly directory: string,
    private readonly warn: StoreWarn,
  ) {
    this.location = directory
  }

  /**
   * Open (or create) the Markdown directory, importing a legacy JSON document.
   * @param dataRoot - root that holds `memories/` and optionally `memories.json`.
   * @param warn - diagnostics sink.
   * @returns the opened store.
   */
  static async open(dataRoot: string, warn: StoreWarn = () => {}): Promise<MarkdownStore> {
    const directory = join(dataRoot, 'memories')
    await mkdir(directory, { recursive: true })
    const store = new MarkdownStore(directory, warn)
    await store.importLegacy(join(dataRoot, 'memories.json'))
    return store
  }

  /** Import a legacy single-JSON store once, then park it. */
  private async importLegacy(file: string): Promise<void> {
    let document: string
    try {
      document = await readFile(file, 'utf8')
    } catch {
      return
    }
    const existing = (await readdir(this.directory)).filter(name => name.endsWith('.md'))
    if (existing.length > 0) {
      this.warn(`dshmem: kept ${file} because ${this.directory} already holds Markdown records`)
      return
    }
    try {
      const parsed = JSON.parse(document) as { records?: MemoryRecord[] }
      for (const record of parsed.records ?? []) {
        try {
          await this.put(memoryRecordSchema.parse(record) as MemoryRecord)
        } catch {
          // Skip a single malformed legacy record rather than aborting the import.
        }
      }
      await rename(file, `${file}.migrated`)
    } catch (error) {
      this.warn(`dshmem: could not import ${file} (${error instanceof Error ? error.message : String(error)})`)
    }
  }

  async loadAll(): Promise<MemoryRecord[]> {
    const names = (await readdir(this.directory)).filter(name => name.endsWith('.md')).sort()
    const records: MemoryRecord[] = []
    for (const name of names) {
      try {
        const record = parseRecord(await readFile(join(this.directory, name), 'utf8'))
        if (record === undefined) this.warn(`dshmem: skipped ${name}; frontmatter did not validate`)
        else records.push(record)
      } catch (error) {
        this.warn(`dshmem: skipped ${name} (${error instanceof Error ? error.message : String(error)})`)
      }
    }
    return records
  }

  async put(record: MemoryRecord): Promise<void> {
    const file = join(this.directory, `${record.id}.md`)
    const temporary = `${file}.tmp`
    await writeFile(temporary, serializeRecord(record), { encoding: 'utf8', mode: 0o600 })
    await rename(temporary, file)
  }

  async delete(id: string): Promise<boolean> {
    try {
      await unlink(join(this.directory, `${id}.md`))
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
      throw error
    }
  }

  async close(): Promise<void> {
    // Every write is already durable; nothing to release.
  }
}


