/**
 * Stable, model-readable failure codes. The host records a plain `Error`'s
 * message as the failure text, so the code is part of the message and callers
 * can branch on {@link MemoryError.code} inside the plugin.
 * @module dshmem/memory/errors
 */

/** Failure codes returned by memory operations. */
export type MemoryErrorCode =
  | 'SCOPE_UNAVAILABLE'
  | 'INVALID_INPUT'
  | 'REV_CONFLICT'
  | 'CAPACITY_REACHED'
  | 'READ_ONLY'
  | 'NOT_FOUND'
  | 'STORE_ERROR'
  | 'DUPLICATE_MEMORY'
  | 'CLOSED'
  | 'PROVIDER_UNAVAILABLE'

/** A memory operation failure with a stable code and an optional hint. */
export class MemoryError extends Error {
  /** Stable code, also prefixed onto the message. */
  readonly code: MemoryErrorCode
  /** Extra structured detail kept out of the model-facing message. */
  readonly detail: Readonly<Record<string, unknown>>

  /**
   * @param code - stable failure code.
   * @param message - model-readable explanation and next step.
   * @param detail - optional structured detail for logs and tests.
   */
  constructor(code: MemoryErrorCode, message: string, detail: Readonly<Record<string, unknown>> = {}) {
    super(`${code}: ${message}`)
    this.name = 'MemoryError'
    this.code = code
    this.detail = detail
  }
}

/**
 * Wrap an arbitrary failure as a {@link MemoryError} without losing its cause.
 * @param code - failure code to report.
 * @param message - model-readable explanation.
 * @param cause - original failure.
 * @returns the wrapped error.
 */
export function storeFailure(message: string, cause: unknown): MemoryError {
  return new MemoryError('STORE_ERROR', message, { cause })
}
