/** Highest seq representable in the 12-digit zero-padded `CHG#` sort key. */
export const MAX_SEQ = 999_999_999_999

const PREFIX = 'v1.'
const BASE64URL = /^[A-Za-z0-9_-]+$/
const DECIMAL = /^(0|[1-9][0-9]{0,11})$/

/** Thrown for any `since` value that is not a cursor this backend issued. Routes map it to 400. */
export class InvalidCursorError extends Error {
  constructor() {
    super('Invalid cursor')
    this.name = 'InvalidCursorError'
  }
}

/** Opaque, versioned cursor: `v1.` + base64url(decimal seq). Seq 0 means "nothing yet". */
export function encodeCursor(seq: number): string {
  if (!Number.isSafeInteger(seq) || seq < 0 || seq > MAX_SEQ) {
    throw new RangeError('seq out of range')
  }
  return PREFIX + Buffer.from(String(seq), 'utf8').toString('base64url')
}

/**
 * Returns the seq a cursor covers. Strict: wrong prefix, non-base64url payload, non-canonical
 * encoding, or a payload that is not a canonical non-negative decimal within range all throw
 * InvalidCursorError (the message never echoes the input).
 */
export function decodeCursor(cursor: string): number {
  if (!cursor.startsWith(PREFIX)) throw new InvalidCursorError()
  const payload = cursor.slice(PREFIX.length)
  if (!BASE64URL.test(payload)) throw new InvalidCursorError()
  const text = Buffer.from(payload, 'base64url').toString('utf8')
  // Buffer decoding is lenient; requiring a round trip rejects any non-canonical payload.
  if (Buffer.from(text, 'utf8').toString('base64url') !== payload) throw new InvalidCursorError()
  if (!DECIMAL.test(text)) throw new InvalidCursorError()
  return Number(text)
}
