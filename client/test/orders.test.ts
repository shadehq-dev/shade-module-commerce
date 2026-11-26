import { ShadeApiError } from '@shadestack/client'
import { announceKept, writeKept } from '@shadestack/client/kept'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMyOrders, createOrderStatus } from '../src/orders.ts'
import { fakeEventSource, fakeFetch, inBrowser, memoryStorage, type Answer, type Call } from './testing/fixtures.ts'

const ORDER = 'a7f0c1d2-0000-4000-8000-000000000001'
const OTHER_ORDER = 'a7f0c1d2-0000-4000-8000-000000000002'

const status = (value: string) => ({ number: '2026-000001', status: value, tracking: null })

/** `GET /order-status` answering each order with the next of `statuses` (the last one again once they run out). */
function shop(statuses: (string | Answer)[]) {
  return fakeFetch((call: Call) => {
    const next = statuses.length > 1 ? statuses.shift()! : statuses[0]!
    if (!call.url.pathname.endsWith('/order-status')) return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'No such route' } } }
    return typeof next === 'string' ? { body: status(next) } : next
  })
}

const asked = (calls: Call[]) => calls.map(call => call.url.searchParams.get('order'))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('createOrderStatus', () => {
  it('shows the order the browser keeps, and follows it live until it is paid', async () => {
    inBrowser()
    const sources = fakeEventSource()
    const { storage } = memoryStorage()
    writeKept(storage, 'order', ORDER)
    const { fetch, calls } = shop(['pending', 'paid'])
    const order = createOrderStatus({ fetch, storage })
    expect(order.store.getSnapshot()).toEqual({ status: 'idle', data: { id: '', order: null }, error: null })
    expect(await order.load()).toEqual(status('pending'))
    expect(order.store.getSnapshot()).toEqual({ status: 'idle', data: { id: ORDER, order: status('pending') }, error: null })
    // Listening at the route's own address, with the visitor's cookies.
    expect(sources).toEqual([{ url: `/api/v1/account/commerce/order-status?order=${ORDER}`, withCredentials: true, closed: false, changed: expect.any(Function) }])
    // SHADE says the order changed: asked again at once, paid, and no longer followed.
    sources[0]!.changed()
    await vi.waitFor(() => expect(order.store.getSnapshot().data.order?.status).toBe('paid'))
    expect(asked(calls)).toEqual([ORDER, ORDER])
    expect(sources[0]!.closed).toBe(true)
    order.stop()
  })

  it('asks again every 30 seconds without server-sent events, for two minutes at most', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    inBrowser()
    const { fetch, calls } = shop(['pending'])
    const order = createOrderStatus({ fetch, order: ORDER })
    await order.load()
    await vi.advanceTimersByTimeAsync(29_000)
    expect(calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls).toHaveLength(2)
    // At 30, 60, 90 and 120 seconds, then no more.
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(calls).toHaveLength(5)
    // Loading again follows it anew.
    await order.load()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(calls).toHaveLength(7)
    order.stop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toHaveLength(7)
  })

  it('follows an order awaiting approval until it settles, through its payment', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    inBrowser()
    const sources = fakeEventSource()
    const { fetch, calls } = shop(['awaiting-approval', 'pending', 'paid'])
    const order = createOrderStatus({ fetch, order: ORDER })
    await order.load()
    expect(sources).toEqual([{ url: `/api/v1/account/commerce/order-status?order=${ORDER}`, withCredentials: true, closed: false, changed: expect.any(Function) }])
    // Approved: asked again at once, and followed on while its payment is processed, with the same events.
    sources[0]!.changed()
    await vi.waitFor(() => expect(order.store.getSnapshot().data.order?.status).toBe('pending'))
    expect(sources[0]!.closed).toBe(false)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(order.store.getSnapshot().data.order?.status).toBe('paid')
    expect(calls).toHaveLength(3)
    expect(sources).toHaveLength(1)
    expect(sources[0]!.closed).toBe(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toHaveLength(3)
  })

  it('follows nothing for an order that has settled', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    inBrowser()
    for (const settled of ['paid', 'failed', 'expired', 'fulfilled', 'cancelled', 'refunded']) {
      const sources = fakeEventSource()
      const { fetch, calls } = shop([settled])
      await createOrderStatus({ fetch, order: ORDER }).load()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(calls).toHaveLength(1)
      expect(sources).toEqual([])
    }
  })

  it('asks nothing while there is no order, and shows the one a checkout keeps', async () => {
    inBrowser()
    const { storage } = memoryStorage()
    const { fetch, calls } = shop(['pending'])
    const order = createOrderStatus({ fetch, storage })
    expect(await order.load()).toBeNull()
    expect(calls).toEqual([])
    expect(order.store.getSnapshot()).toEqual({ status: 'idle', data: { id: '', order: null }, error: null })
    // The Cart starter (or the package's cart) placed an order.
    announceKept({ name: 'order', type: 'text', value: ORDER, from: 'island-cart' })
    await vi.waitFor(() => expect(order.store.getSnapshot().data).toEqual({ id: ORDER, order: status('pending') }))
    // Another tab placed another; what is not an order's id, or another kept state, is not the order's.
    globalThis.dispatchEvent(Object.assign(new Event('storage'), { key: 'shade.kept.order', newValue: JSON.stringify(OTHER_ORDER) }))
    expect(order.store.getSnapshot().data).toEqual({ id: OTHER_ORDER, order: null })
    await vi.waitFor(() => expect(asked(calls)).toEqual([ORDER, OTHER_ORDER]))
    announceKept({ name: 'order', type: 'text', value: '<script>', from: 'island' })
    announceKept({ name: 'cart', type: 'text', value: ORDER, from: 'island' })
    expect(order.store.getSnapshot().data.id).toBe(OTHER_ORDER)
    order.stop()
    announceKept({ name: 'order', type: 'text', value: ORDER, from: 'island' })
    expect(order.store.getSnapshot().data.id).toBe(OTHER_ORDER)
  })

  it('shows the order it is given, whatever the browser keeps', async () => {
    inBrowser()
    const { storage } = memoryStorage()
    writeKept(storage, 'order', OTHER_ORDER)
    const { fetch, calls } = shop(['paid'])
    const order = createOrderStatus({ fetch, storage, order: ORDER })
    await order.load()
    announceKept({ name: 'order', type: 'text', value: OTHER_ORDER, from: 'island' })
    expect(asked(calls)).toEqual([ORDER])
    expect(order.store.getSnapshot().data.id).toBe(ORDER)
  })

  it('rejects with ShadeApiError for an unknown order, and holds a failure while following, which ends it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    inBrowser()
    const sources = fakeEventSource()
    const unknown = createOrderStatus({ fetch: shop([{ status: 404, body: { error: { code: 'NOT_FOUND', message: 'Order not found' } } }]).fetch, order: ORDER })
    await expect(unknown.load()).rejects.toBeInstanceOf(ShadeApiError)
    expect(unknown.store.getSnapshot()).toMatchObject({ status: 'error', data: { order: null }, error: { status: 404, code: 'NOT_FOUND' } })

    const { fetch, calls } = shop(['pending', new TypeError('Failed to fetch'), 'paid'])
    const order = createOrderStatus({ fetch, order: ORDER })
    await order.load()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(order.store.getSnapshot()).toMatchObject({ status: 'error', data: { order: status('pending') }, error: { status: null, message: 'Failed to fetch' } })
    expect(sources.at(-1)!.closed).toBe(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toHaveLength(2)
  })

  it('on a server, asks the order it is given once, and reads, hears and follows nothing', async () => {
    const sources = fakeEventSource()
    const { fetch, calls } = shop(['pending'])
    expect(await createOrderStatus({ fetch }).load()).toBeNull()
    expect(await createOrderStatus({ fetch, order: ORDER, baseUrl: 'https://api.voorbeeld.test' }).load()).toEqual(status('pending'))
    expect(calls.map(call => call.url.href)).toEqual([`https://api.voorbeeld.test/api/v1/account/commerce/order-status?order=${ORDER}`])
    expect(sources).toEqual([])
  })
})

describe('createMyOrders', () => {
  const mine = { orders: [{ id: ORDER, number: '2026-000001', placed: '2026-11-26T09:00:00.000Z', status: 'paid', total: '€ 12,50' }] }

  it('loads the signed-in visitor\'s orders in the page\'s language', async () => {
    const { fetch, calls } = fakeFetch(() => ({ body: mine }))
    const orders = createMyOrders({ fetch, locale: 'nl' })
    expect(orders.store.getSnapshot()).toEqual({ status: 'idle', data: { orders: null }, error: null })
    const loading = orders.load()
    expect(orders.store.getSnapshot().status).toBe('loading')
    expect(await loading).toEqual(mine.orders)
    expect(orders.store.getSnapshot()).toEqual({ status: 'idle', data: mine, error: null })
    expect(calls[0]!.url.pathname + calls[0]!.url.search).toBe('/api/v1/account/commerce/my/orders?locale=nl')
    expect(calls[0]!.credentials).toBe('include')
  })

  it('holds a 401 for a visitor who isn\'t signed in, to ask them to sign in', async () => {
    const { fetch } = fakeFetch(() => ({ status: 401, body: { error: { code: 'UNAUTHORIZED', message: 'Sign in first' } } }))
    const orders = createMyOrders({ fetch })
    await expect(orders.load()).rejects.toMatchObject({ status: 401 })
    expect(orders.store.getSnapshot()).toMatchObject({ status: 'error', data: { orders: null }, error: { status: 401, code: 'UNAUTHORIZED' } })
  })
})
