/** Whether this runs in a browser: the stores touch its storage, events and timers only there. */
export const inBrowser = (): boolean => typeof window !== 'undefined'

/** A cart's or an order's id as the browser keeps it: a UUID, or `''` for none. */
export const isKeptId = (value: unknown): value is string => typeof value === 'string' && (value === '' || /^[0-9a-f-]{36}$/i.test(value))

/** A random UUID, also where the page is not a secure context (no `crypto.randomUUID`). */
export function randomId(): string {
  const { crypto } = globalThis
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 0x0f) | 0x40
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
