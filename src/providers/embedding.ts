/**
 * Built-in OpenAI-compatible embedding provider.
 *
 * It exists so a real vector channel needs no extra package: point
 * `vector.baseUrl` at any `/v1`-style endpoint and name the model. The key is
 * read from an environment variable at activation, never from configuration, so
 * profile files and exported settings stay secret-free.
 * @module dshmem/providers/embedding
 */

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { VectorProvider } from './types.js'

/** Inputs for {@link OpenAIEmbeddingProvider}. */
export interface OpenAIEmbeddingOptions {
  /** Base URL including the version segment, for example `https://api.openai.com/v1`. */
  readonly baseUrl: string
  /** Model name, for example `text-embedding-3-small`. */
  readonly model: string
  /** Bearer token. */
  readonly apiKey: string
  /** Requested vector size; omitted or 0 keeps the model default. */
  readonly dimensions?: number
  /** Inputs per HTTP request. */
  readonly batchSize?: number
  /** Requests allowed in flight at once (1-5). */
  readonly concurrency?: number
  /** Transport override, mainly for tests. */
  readonly fetch?: typeof fetch
}

/** Inputs per request; small enough for gateways with tight body limits. */
export const DEFAULT_EMBEDDING_BATCH = 64

/** Most requests in flight at once; gateways usually accept five. */
export const DEFAULT_EMBEDDING_CONCURRENCY = 5

/**
 * Read an API key from the environment.
 * @param name - environment variable name; an empty name yields an empty key.
 * @returns the trimmed value, or an empty string when unset.
 */
export function readApiKey(name: string): string {
  if (name === '') return ''
  const value = process.env[name]
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * Read an API key from a file, for launch environments that cannot carry an
 * environment variable (a desktop shortcut started from Explorer, for example).
 * @param path - absolute path or `~/`-relative path; empty yields an empty key.
 * @returns the trimmed first non-empty line, or an empty string when unreadable.
 */
export function readApiKeyFile(path: string): string {
  if (path.trim() === '') return ''
  const expanded = path.trim().startsWith('~')
    ? join(homedir(), path.trim().replace(/^~[\\/]?/u, ''))
    : path.trim()
  const absolute = isAbsolute(expanded) ? expanded : join(process.cwd(), expanded)
  try {
    const text = readFileSync(absolute, 'utf8')
    const line = text.split(/\r?\n/u).map(value => value.trim()).find(value => value !== '' && !value.startsWith('#'))
    return line ?? ''
  } catch {
    return ''
  }
}

/**
 * Resolve the key: inline configuration first, then the key file, then the
 * environment. Inline keys live in the profile patch (masked in the form but
 * still on disk), so a file or variable keeps the secret out of configuration.
 * @param envName - environment variable name.
 * @param file - key file path; may be empty.
 * @param inline - key configured directly in the settings form.
 * @returns the key and where it came from.
 */
export function resolveApiKey(envName: string, file = '', inline = ''): { key: string; source: 'config' | 'file' | 'env' | 'none' } {
  if (inline.trim() !== '') return { key: inline.trim(), source: 'config' }
  const fromFile = readApiKeyFile(file)
  if (fromFile !== '') return { key: fromFile, source: 'file' }
  const fromEnv = readApiKey(envName)
  if (fromEnv !== '') return { key: fromEnv, source: 'env' }
  return { key: '', source: 'none' }
}

/**
 * Normalize a base URL: trim, drop trailing slashes, and append the endpoint.
 * @param baseUrl - configured base URL with or without a trailing slash.
 * @returns the absolute embeddings endpoint.
 */
export function embeddingEndpoint(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/u, '')
  return `${base}/embeddings`
}

/** Worst-case detail kept from a failed response body. */
const ERROR_DETAIL_LIMIT = 200

/** OpenAI-compatible embeddings over `fetch`. */
export class OpenAIEmbeddingProvider implements VectorProvider {
  readonly id: string
  /** Learned from the first response when not configured. */
  dimension?: number
  private readonly endpoint: string
  private readonly fetchImpl: typeof fetch
  private readonly batchSize: number
  private readonly concurrency: number

  constructor(private readonly options: OpenAIEmbeddingOptions) {
    if (options.baseUrl.trim() === '') throw new TypeError('dshmem: vector.baseUrl must not be empty')
    if (options.model.trim() === '') throw new TypeError('dshmem: vector.model must not be empty')
    if (options.apiKey === '') throw new TypeError('dshmem: embedding API key is empty')
    this.endpoint = embeddingEndpoint(options.baseUrl)
    this.fetchImpl = options.fetch ?? globalThis.fetch
    this.batchSize = Math.max(1, Math.floor(options.batchSize ?? DEFAULT_EMBEDDING_BATCH))
    this.concurrency = Math.min(5, Math.max(1, Math.floor(options.concurrency ?? DEFAULT_EMBEDDING_CONCURRENCY)))
    const requested = options.dimensions !== undefined && options.dimensions > 0 ? options.dimensions : undefined
    this.dimension = requested
    this.id = `openai:${options.model}`
  }

  /**
   * Embed texts in bounded batches.
   * @param texts - texts to embed, in order.
   * @param signal - cancellation signal forwarded to `fetch`.
   * @returns one vector per input, in the same order.
   * @throws when the endpoint rejects the request or returns a malformed body.
   */
  async embed(texts: readonly string[], signal: AbortSignal): Promise<readonly (readonly number[])[]> {
    if (texts.length === 0) return []
    const input = texts.map(text => (text.trim() === '' ? ' ' : text))
    const batches: string[][] = []
    for (let start = 0; start < input.length; start += this.batchSize) {
      batches.push(input.slice(start, start + this.batchSize))
    }
    // Bounded fan-out: at most `concurrency` requests in flight, order kept.
    const vectors = new Array<number[][]>(batches.length)
    let next = 0
    const worker = async (): Promise<void> => {
      while (true) {
        const index = next
        next += 1
        const batch = batches[index]
        if (batch === undefined) return
        vectors[index] = await this.request(batch, signal)
      }
    }
    await Promise.all(Array.from({ length: Math.min(this.concurrency, batches.length) }, worker))
    return vectors.flat()
  }

  /** One HTTP round trip. */
  private async request(batch: readonly string[], signal: AbortSignal): Promise<number[][]> {
    const body: Record<string, unknown> = { model: this.options.model, input: batch, encoding_format: 'float' }
    if (this.dimension !== undefined) body.dimensions = this.dimension
    const response = await this.fetchImpl(this.endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.options.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(`embedding request failed with ${response.status}${detail === '' ? '' : `: ${detail.slice(0, ERROR_DETAIL_LIMIT)}`}`)
    }
    const payload = await response.json() as { data?: unknown }
    const data = payload.data
    if (!Array.isArray(data) || data.length !== batch.length) {
      throw new Error(`embedding response returned ${Array.isArray(data) ? data.length : 'no'} vectors for ${batch.length} inputs`)
    }
    const vectors: number[][] = []
    for (const item of data) {
      const vector = (item as { embedding?: unknown }).embedding
      if (!Array.isArray(vector) || vector.length === 0) throw new Error('embedding response contained a missing vector')
      const numbers: number[] = []
      for (const value of vector) {
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('embedding response contained a non-numeric component')
        numbers.push(value)
      }
      if (this.dimension === undefined) this.dimension = numbers.length
      else if (this.dimension !== numbers.length) {
        throw new Error(`embedding dimension changed from ${this.dimension} to ${numbers.length}`)
      }
      vectors.push(numbers)
    }
    return vectors
  }
}

