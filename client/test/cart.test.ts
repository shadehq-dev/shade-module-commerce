import { ShadeApiError } from '@shadestack/client'
import { announceKept, listenKept, writeKept, type KeptChange } from '@shadestack/client/kept'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCart, type CartState } from '../src/cart.ts'
import { CART, cartView, fakeFetch, inBrowser, memoryStorage, OTHER_CART, type Answer, type Call } from './testing/fixtures.ts'

/** The shop's routes as far as the cart uses them: one cart, `CART`, with `count` items. */
function shop(overrides: (call: Call) => Answer | undefined = () => undefined) {
  let count = 0
  return fakeFetch((call) => {
    const overridden = overrides(call)
    if (overridden) return overridden
    const path = call.url.pathname.replace('/api/v1/account/commerce', '')
    const body = (call.body ?? {}) as { cart?: string, quantity?: number }
    if (path === '/cart/view') return { body: cartView(call.url.searchParams.get('cart') ?? '', count) }
    if (path === '/cart/add') count += body.quantity ?? 1
    if (path === '/cart/set') count = body.quantity ?? 0
    if (path === '/cart/add' || path === '/cart/set') return { body: { id: body.cart || CART, count } }
    if (path === '/cart/code') return { body: { applied: false, message: 'Deze code werkt niet' } }
    if (path === '/cart/checkout') return { body: { order: 'a7f0c1d2-0000-4000-8000-000000000001', number: '2026-000001', pay: 'https://pay.test/1' } }
    return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'No such route' } } }
  })
}

const refusal = (status: number, code: string, issues?: { path: string, message: string }[], key?: string): Answer => ({ status, body: { error: { code, message: `${code} answer`, ...(issues ? { issues } : {}), ...(key ? { key } : {}) } } })

function statuses(state: { subscribe: (listener: (snapshot: CartState) => void) => () => void }) {
  const seen: string[] = []
  // Each status once in a row: the view arriving while it loads is a change too.
  state.subscribe(snapshot => void (seen.at(-1) !== snapshot.status && seen.push(snapshot.status)))
  return seen
}

afterEach(() => vi.unstubAllGlobals())

describe('createCart', () => {
  it('starts idle, and shows an empty cart while the browser keeps none', async () => {
    const { fetch, calls } = shop()
    const cart = createCart({ fetch, storage: memoryStorage().storage, locale: 'nl' })
    const seen = statuses(cart.store)
    expect(cart.store.getSnapshot()).toEqual({ status: 'idle', data: { id: '', view: null, delivery: {} }, error: null })
    const view = await cart.load()
    expect(view.count).toBe(0)
    expect(seen).toEqual(['idle', 'loading', 'idle'])
    expect([...calls[0]!.url.searchParams]).toEqual([['cart', ''], ['locale', 'nl']])
    expect(cart.store.getSnapshot().data.view).toEqual(view)
  })

  it('replaces its state on every change, never changing a snapshot it gave', async () => {
    const { fetch } = shop()
    const cart = createCart({ fetch, storage: null })
    const before = cart.store.getSnapshot()
    await cart.add('MOK')
    expect(before).toEqual({ status: 'idle', data: { id: '', view: null, delivery: {} }, error: null })
    expect(cart.store.getSnapshot()).not.toBe(before)
  })

  it('keeps a new cart\'s id under shade.kept.cart as the starter components do, and tells the page', async () => {
    inBrowser()
    const { kept, storage } = memoryStorage()
    const told: KeptChange[] = []
    const stop = listenKept(change => void told.push(change))
    const { fetch, calls } = shop()
    const cart = createCart({ fetch, storage })
    const view = await cart.add('MOK', 2)
    expect(view).toMatchObject({ id: CART, count: 2 })
    expect(calls.map(call => call.url.pathname.split('/').pop())).toEqual(['add', 'view'])
    expect(calls[0]!.body).toEqual({ cart: '', sku: 'MOK', quantity: 2 })
    expect(kept.get('shade.kept.cart')).toBe(JSON.stringify(CART))
    expect(told).toEqual([{ name: 'cart', type: 'text', value: CART, from: expect.stringMatching(/^commerce-cart:/) }])
    // The same cart again: nothing new to keep or tell.
    await cart.add('MOK')
    expect(told).toHaveLength(1)
    stop()
    cart.stop()
  })

  it('starts from the cart a starter kept, and follows the starters\' changes and other tabs\'', async () => {
    inBrowser()
    const { storage } = memoryStorage()
    writeKept(storage, 'cart', CART)
    const { fetch, calls } = shop()
    const cart = createCart({ fetch, storage })
    await cart.load()
    expect(calls[0]!.url.searchParams.get('cart')).toBe(CART)
    // An island's Add to cart made another cart.
    announceKept({ name: 'cart', type: 'text', value: OTHER_CART, from: 'island-add-to-cart' })
    expect(cart.store.getSnapshot().data.id).toBe(OTHER_CART)
    await vi.waitFor(() => expect(cart.store.getSnapshot().data.view?.id).toBe(OTHER_CART))
    // Another tab checked out: its cart is empty now.
    globalThis.dispatchEvent(Object.assign(new Event('storage'), { key: 'shade.kept.cart', newValue: JSON.stringify('') }))
    expect(cart.store.getSnapshot().data.id).toBe('')
    // What is not a cart's id, or another kept state, is not the cart's.
    announceKept({ name: 'cart', type: 'text', value: '<script>', from: 'island' })
    announceKept({ name: 'order', type: 'text', value: CART, from: 'island' })
    expect(cart.store.getSnapshot().data.id).toBe('')
    cart.stop()
    announceKept({ name: 'cart', type: 'text', value: CART, from: 'island' })
    expect(cart.store.getSnapshot().data.id).toBe('')
  })

  it('works the totals out for the delivery it is given, and tries a code', async () => {
    const { fetch, calls } = shop()
    const cart = createCart({ fetch, storage: null, country: 'BE', locale: 'nl' })
    await cart.add('MOK')
    await cart.setDelivery({ country: 'DE', vatNumber: 'DE123456789' })
    expect(Object.fromEntries(calls.at(-1)!.url.searchParams)).toEqual({ cart: CART, country: 'DE', vatNumber: 'DE123456789', locale: 'nl' })
    expect(await cart.setCode('WELKOM')).toEqual({ applied: false, message: 'Deze code werkt niet' })
    expect(calls.at(-2)!.body).toEqual({ cart: CART, code: 'WELKOM', locale: 'nl' })
    await cart.remove('MOK')
    expect(cart.store.getSnapshot().data.view?.count).toBe(0)
  })

  it('shows the latest view it asked for, when an earlier answer comes later', async () => {
    const answers: ((answer: Answer) => void)[] = []
    const { fetch } = fakeFetch(() => new Promise<Answer>(resolve => void answers.push(resolve)))
    const cart = createCart({ fetch, storage: null })
    const first = cart.load()
    const second = cart.setDelivery({ country: 'BE' })
    answers[1]!({ body: { ...cartView(''), shipping: '€ 6,95' } })
    await second
    answers[0]!({ body: cartView('') })
    await first
    expect(cart.store.getSnapshot()).toMatchObject({ status: 'idle', data: { view: { shipping: '€ 6,95' } } })
  })

  it('rejects with ShadeApiError and holds the error with its issues by field', async () => {
    const { fetch } = shop(call => (call.url.pathname.endsWith('/cart/add') ? refusal(422, 'VALIDATION', [{ path: 'sku', message: '"X" is not for sale' }, { path: 'sku', message: 'second' }]) : undefined))
    const cart = createCart({ fetch, storage: null })
    await expect(cart.add('X')).rejects.toBeInstanceOf(ShadeApiError)
    expect(cart.store.getSnapshot()).toMatchObject({ status: 'error', error: { status: 422, code: 'VALIDATION', key: null, issues: { sku: '"X" is not for sale' } } })
    // The next action starts without it.
    await cart.load()
    expect(cart.store.getSnapshot()).toMatchObject({ status: 'idle', error: null })
  })

  it('holds a failure without an answer as one with no status', async () => {
    const { fetch } = fakeFetch(() => new TypeError('Failed to fetch'))
    const cart = createCart({ fetch, storage: null })
    await expect(cart.load()).rejects.toThrow('Failed to fetch')
    expect(cart.store.getSnapshot().error).toEqual({ status: null, code: null, key: null, message: 'Failed to fetch', issues: {} })
  })
})

describe('checkout', () => {
  const form = { fullName: 'Sam de Vries', email: 'sam@voorbeeld.test', line1: 'Dorpsstraat', houseNumber: '1', postalCode: '1234 AB', city: 'Utrecht', country: 'NL' as const }
  const keys = (calls: Call[]) => calls.filter(call => call.url.pathname.endsWith('/cart/checkout')).map(call => call.headers['idempotency-key'])

  it('sends the same key on every retry of one attempt, then empties the browser\'s cart', async () => {
    inBrowser()
    const { kept, storage } = memoryStorage()
    writeKept(storage, 'cart', CART)
    const failures: Answer[] = [new TypeError('Failed to fetch'), refusal(503, 'UNAVAILABLE', undefined, 'api.errors.maintenance'), refusal(429, 'RATE_LIMITED')]
    const { fetch, calls } = shop(call => (call.url.pathname.endsWith('/cart/checkout') ? failures.shift() : undefined))
    const cart = createCart({ fetch, storage, locale: 'nl' })
    const told: KeptChange[] = []
    const stop = listenKept(change => void told.push(change))
    await cart.load()
    for (let i = 0; i < 3; i++) await expect(cart.checkout(form)).rejects.toThrow()
    expect(cart.store.getSnapshot().error).toMatchObject({ status: 429, code: 'RATE_LIMITED' })
    const placed = await cart.checkout(form)
    expect(placed).toEqual({ order: 'a7f0c1d2-0000-4000-8000-000000000001', number: '2026-000001', pay: 'https://pay.test/1' })
    const sent = keys(calls)
    expect(sent).toHaveLength(4)
    expect(new Set(sent).size).toBe(1)
    expect(sent[0]).toMatch(/^[0-9a-f-]{36}$/)
    expect(calls.at(-1)!.body).toEqual({ ...form, cart: CART, locale: 'nl' })
    expect(cart.store.getSnapshot()).toMatchObject({ status: 'idle', data: { id: '', view: null } })
    expect(kept.get('shade.kept.cart')).toBe('""')
    // The order is kept for the order page, as the Cart starter keeps it, and told to the page's Order status.
    expect(kept.get('shade.kept.order')).toBe(JSON.stringify(placed.order))
    expect(told).toContainEqual({ name: 'order', type: 'text', value: placed.order, from: expect.stringMatching(/^commerce-cart:/) })
    stop()
    // The next order is a new attempt.
    await cart.add('MOK')
    await cart.checkout(form)
    expect(new Set(keys(calls)).size).toBe(2)
    cart.stop()
  })

  it('starts a new attempt after a refusal', async () => {
    const answers: Answer[] = [refusal(409, 'CONFLICT', undefined, 'commerce.errors.tooManyUnpaid')]
    const { fetch, calls } = shop(call => (call.url.pathname.endsWith('/cart/checkout') ? answers.shift() : undefined))
    const cart = createCart({ fetch, storage: null })
    await cart.add('MOK')
    await expect(cart.checkout(form)).rejects.toMatchObject({ status: 409, key: 'commerce.errors.tooManyUnpaid' })
    expect(cart.store.getSnapshot().error).toMatchObject({ code: 'CONFLICT', key: 'commerce.errors.tooManyUnpaid' })
    await cart.checkout(form)
    const sent = keys(calls)
    expect(sent).toHaveLength(2)
    expect(sent[0]).not.toBe(sent[1])
  })

  it('keeps the key while the attempt still runs on SHADE, and starts a new attempt for a changed form', async () => {
    const answers: Answer[] = [refusal(409, 'CONFLICT', undefined, 'api.errors.idempotencyKeyRunning'), refusal(500, 'INTERNAL')]
    const { fetch, calls } = shop(call => (call.url.pathname.endsWith('/cart/checkout') ? answers.shift() : undefined))
    const cart = createCart({ fetch, storage: null })
    await cart.add('MOK')
    await expect(cart.checkout(form)).rejects.toMatchObject({ status: 409 })
    await expect(cart.checkout(form)).rejects.toMatchObject({ status: 500 })
    await cart.checkout({ ...form, city: 'Amersfoort' })
    const [first, second, third] = keys(calls)
    expect(second).toBe(first)
    expect(third).not.toBe(first)
  })
})

describe('on a server', () => {
  it('touches no storage and hears no page, also when an action runs', async () => {
    let touched = 0
    const touch = () => {
      touched++
      return memoryStorage().storage
    }
    const own = { localStorage: Object.getOwnPropertyDescriptor(globalThis, 'localStorage'), sessionStorage: Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage') }
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: touch })
    Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get: touch })
    try {
      const { fetch } = shop()
      const cart = createCart({ fetch })
      await cart.load()
      await cart.add('MOK')
      expect(touched).toBe(0)
      expect(cart.store.getSnapshot().data.id).toBe(CART)
      // Two carts made on one server never share their state.
      expect(createCart({ fetch }).store.getSnapshot().data.id).toBe('')
    } finally {
      for (const [name, descriptor] of Object.entries(own)) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor)
        else Reflect.deleteProperty(globalThis, name)
      }
    }
  })
})
