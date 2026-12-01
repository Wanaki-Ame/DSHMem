/**
 * Opaque pagination cursors for `memory_list`. A cursor is bound to the filter
 * that produced it, so a page cannot be continued under different filters.
 * @module dshmem/memory/cursor
 */

/** Decoded cursor state. */
export interface ListCursor {
  /** Id of the last record on the previous page. */
  readonly id: string
  /** Filter fingerprint the cursor belongs to. */
  readonly filter: string
}

/**
 * Encode a cursor as URL-safe base64 without padding.
 * @param cursor - last id and its filter fingerprint.
 * @returns the opaque token.
 */
export function encodeCursor(cursor: ListCursor): string {
  return Buffer.from(JSON.stringify({ i: cursor.id, f: cursor.filter }), 'utf8').toString('base64url')
}

/**
 * Decode a cursor, tolerating anything a model may have mangled.
 * @param token - opaque token from a previous page.
 * @returns the cursor, or `undefined` when the token is not one of ours.
 */
export function decodeCursor(token: string): ListCursor | undefined {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'))
    if (parsed === null || typeof parsed !== 'object') return undefined
    const record = parsed as { i?: unknown; f?: unknown }
    if (typeof record.i !== 'string' || typeof record.f !== 'string' || record.i === '') return undefined
    return { id: record.i, filter: record.f }
  } catch {
    return undefined
  }
}
