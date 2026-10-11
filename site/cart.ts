/**
 * The browser's cart (no server state until checkout): SKUs and quantities in localStorage. Prices are shown from
 * the shop's current prices and always computed again by the server at checkout. Used by the commerce blocks.
 */

export interface CartLine {
  sku: string
  quantity: number
}

export const CART_STORAGE_KEY = 'shade-cart'
/** Fired on `window` after every change, so blocks on the page can update. */
export const CART_EVENT = 'shade:cart'
const MAX_QUANTITY = 99

/** Current lines; empty when storage is missing, blocked or corrupt (invalid lines are dropped). */
export function readCart(): CartLine[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(CART_STORAGE_KEY) ?? '[]') as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((line: { sku?: unknown, quantity?: unknown }) =>
      typeof line?.sku === 'string' && line.sku.length <= 64 && Number.isInteger(line.quantity) && (line.quantity as number) > 0
        ? [{ sku: line.sku, quantity: Math.min(line.quantity as number, MAX_QUANTITY) }]
        : [])
  } catch {
    return []
  }
}

function save(lines: CartLine[]): void {
  try {
    if (lines.length) localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(lines))
    else localStorage.removeItem(CART_STORAGE_KEY)
  } catch {
    // Storage blocked: the cart lives as long as the page.
  }
  window.dispatchEvent(new CustomEvent(CART_EVENT, { detail: lines }))
}

/** Adds to a SKU's quantity (at most 99 per line). */
export function addToCart(sku: string, quantity = 1): void {
  const lines = readCart()
  const line = lines.find(entry => entry.sku === sku)
  if (line) line.quantity = Math.min(line.quantity + quantity, MAX_QUANTITY)
  else lines.push({ sku, quantity: Math.min(quantity, MAX_QUANTITY) })
  save(lines)
}

/** Sets a line's quantity; 0 removes it. */
export function setQuantity(sku: string, quantity: number): void {
  save(readCart().flatMap(line => line.sku !== sku ? [line] : quantity > 0 ? [{ sku, quantity: Math.min(quantity, MAX_QUANTITY) }] : []))
}

export function clearCart(): void {
  save([])
}

/** The number of items, for a cart badge. */
export const cartCount = (): number => readCart().reduce((sum, line) => sum + line.quantity, 0)

/** The visitor API's address, from the page's meta tag. */
export const visitorApi = (): string => document.querySelector<HTMLMetaElement>('meta[name="shade-visitor-api"]')?.content ?? ''

/** Euros in the page's language. */
export const money = (cents: number, locale: string): string => new Intl.NumberFormat(locale === 'en' ? 'en-GB' : 'nl-NL', { style: 'currency', currency: 'EUR' }).format(cents / 100)
