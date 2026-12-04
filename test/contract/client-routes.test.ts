import { fileURLToPath } from 'node:url'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import payments from '@shadestack/module-payments'
import { callMollieWebhook, fakeMollie, paymentsPayments, storeMollieKey, type FakeMollie } from '@shadestack/module-payments/testing'
import { isShadeError, type ModuleAccount } from '@shadestack/module-sdk/server'
import { createEntry, grantCapability, memoryCounters, publishEntry, runQueuedJobs, testInstance, updateEmailSettings, type TestInstance } from '@shadestack/module-sdk/testing'
import { createCart, createMyOrders, createOrderStatus, getProduct, viewCart } from '../../client/src/index.ts'
import commerce from '../../module.ts'
import { routes } from '../../server/routes.ts'
import { commerceOrders, commerceStock } from '../../server/commerce.sql.ts'

/*
 * The client package against the shop's real routes: its route functions and its cart call the routes this module
 * serves at /api/v1/account/commerce/*, through a fetch that hands each request to the route's handler on a test
 * instance and answers as SHADE does (the declared answer only, errors as `{ error }` with their HTTP status). A route
 * change that breaks a frontend using the package fails here.
 */

const modulesDir = fileURLToPath(new URL('../../..', import.meta.url))

/** SHADE's HTTP status for each error code (the API's `ERROR_STATUS`). */
const STATUS: Record<string, number> = { VALIDATION: 422, UNAUTHORIZED: 401, FORBIDDEN: 403, NOT_FOUND: 404, CONFLICT: 409, RATE_LIMITED: 429, UNAVAILABLE: 503 }

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('the client package on the shop\'s routes', () => {
  let test: TestInstance
  let mollie: FakeMollie
  /** Checkout answers the server gave that the browser never got (the connection dropped). */
  let dropNextCheckout = false
  /** The visitor signed in on the site, for the account's routes; none by default. */
  let signedIn: ModuleAccount | undefined
  const form = { fullName: 'Ann de Vries', email: 'ann@example.org', line1: 'Voorbeeldstraat', houseNumber: '1', postalCode: '1011 AB', city: 'Amsterdam', country: 'NL' as const }

  /** An idempotent route's kept answers by key, as the API keeps them: a retry with the same body gets the answer again. */
  const kept = new Map<string, { body: string, status: number, answer: unknown }>()

  /** Runs a route's handler and answers as SHADE does: the declared answer, or the error with its status. */
  const answerOf = async (route: (typeof routes)[number], url: URL, init: RequestInit): Promise<{ status: number, answer: unknown }> => {
    try {
      const answer = await route.handler(test.ctx(null), {
        params: {},
        query: Object.fromEntries(url.searchParams),
        body: typeof init.body === 'string' ? JSON.parse(init.body) as unknown : undefined,
        headers: Object.fromEntries(new Headers(init.headers)),
        ip: '203.0.113.1',
        ...(signedIn ? { account: signedIn } : {})
      })
      return { status: 200, answer: route.answer ? route.answer.parse(answer) : answer }
    } catch (error) {
      if (!isShadeError(error)) throw error
      return { status: STATUS[error.code] ?? 500, answer: { error: { code: error.code, message: error.message, ...(error.issues ? { issues: error.issues } : {}), ...(error.key ? { key: error.key } : {}) } } }
    }
  }

  /** A fetch that serves the module's visitor routes as SHADE's account API does: the account's only to `signedIn`. */
  const shop: typeof fetch = async (input, init = {}) => {
    const url = new URL(String(input), 'https://example.org')
    const method = init.method ?? 'GET'
    const path = url.pathname.replace(/^\/api\/v1\/account\/commerce/, '')
    const route = routes.find(each => each.method === method && each.path === path && (each.auth === 'public' || each.auth === 'account'))
    if (!route || !url.pathname.startsWith('/api/v1/account/commerce/')) return json(404, { error: { code: 'NOT_FOUND', message: 'Not found' } })
    if (route.auth === 'account' && !signedIn) return json(401, { error: { code: 'UNAUTHORIZED', message: 'Sign in first' } })
    const key = new Headers(init.headers).get('idempotency-key')
    const body = typeof init.body === 'string' ? init.body : ''
    const before = route.idempotent && key ? kept.get(key) : undefined
    if (before && before.body !== body) return json(422, { error: { code: 'VALIDATION', message: 'This Idempotency-Key was used for a different request', key: 'api.errors.idempotencyKeyReused' } })
    const { status, answer } = before ?? await answerOf(route, url, init)
    if (route.idempotent && key && status < 500) kept.set(key, { body, status, answer })
    if (path === '/cart/checkout' && dropNextCheckout) {
      dropNextCheckout = false
      throw new TypeError('Failed to fetch')
    }
    return json(status, answer)
  }

  beforeAll(async () => {
    test = await testInstance([commerce, payments], {
      modulesDir,
      settings: { commerce: { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'] } },
      context: () => ({
        mail: { send: async () => {} },
        messages: { publish: async () => {}, subscribe: async () => async () => {} },
        counters: memoryCounters()
      })
    })
    await grantCapability(test.db, 'payments', 'network', { hosts: ['api.mollie.com'] })
    await updateEmailSettings(test.ctx(), { driver: 'smtp', fromName: 'Voorbeeld', fromAddress: 'winkel@voorbeeld.test', smtp: { host: 'smtp.voorbeeld.test', port: 587, secure: false, username: '' } })
    const mug = await createEntry(test.ctx(), 'commerce-products', { data: { title: 'Mok', slug: 'mok', variants: [{ sku: 'MOK', label: '', priceCents: 1250, trackStock: true }] } })
    await publishEntry(test.ctx(), 'commerce-products', mug.id, {})
    await test.owner.update(commerceStock).set({ onHand: 5 }).where(eq(commerceStock.sku, 'MOK'))
    await storeMollieKey({ ...test, db: test.owner })
    // A fresh database, migrations and products: more than the default 10 seconds on a busy machine.
  }, 60_000)
  // One fake Mollie for every checkout here: its payment ids count up, and the payments table holds each once.
  beforeAll(() => void (mollie = fakeMollie()))
  afterAll(async () => {
    mollie.restore()
    await test.close()
  })

  it('read a product and an empty cart, as a server rendering a page does', async () => {
    expect(await getProduct({ slug: 'mok', locale: 'nl' }, { fetch: shop })).toMatchObject({ title: 'Mok', choose: false, sku: 'MOK', variants: [{ sku: 'MOK', available: true }] })
    await expect(getProduct({ slug: 'geheim' }, { fetch: shop })).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' })
    expect(await viewCart({ locale: 'nl' }, { fetch: shop })).toMatchObject({ id: '', count: 0, lines: [], countries: expect.arrayContaining([{ code: 'NL', name: expect.any(String) }]) })
  })

  it('fill a cart, try a code, and check out once however often the answer is lost', async () => {
    const cart = createCart({ fetch: shop, storage: null, locale: 'nl' })
    expect(await cart.add('MOK', 2)).toMatchObject({ count: 2, lines: [{ sku: 'MOK', quantity: 2 }] })
    const id = cart.store.getSnapshot().data.id
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    await expect(cart.add('NOPE')).rejects.toMatchObject({ status: 422, code: 'VALIDATION' })
    expect(cart.store.getSnapshot().error?.issues).toEqual({ sku: '"NOPE" is not for sale' })
    expect(await cart.setCode('BESTAATNIET')).toMatchObject({ applied: false })
    expect(await cart.set('MOK', 1)).toMatchObject({ id, count: 1 })

    await expect(cart.checkout({ ...form, email: 'not an address' })).rejects.toMatchObject({ status: 422 })
    expect(Object.keys(cart.store.getSnapshot().error?.issues ?? {})).toEqual(['email'])
    // The server places the order but the browser never hears it: the retry, with the same key, gets that order.
    dropNextCheckout = true
    await expect(cart.checkout(form)).rejects.toThrow('Failed to fetch')
    const placed = await cart.checkout(form)
    expect(placed).toEqual({ order: expect.stringMatching(/^[0-9a-f-]{36}$/), number: expect.stringMatching(/^\d{4}-\d{6}$/), pay: expect.stringMatching(/^https:\/\//) })
    expect(await test.owner.select({ id: commerceOrders.id }).from(commerceOrders)).toEqual([{ id: placed.order }])
    expect(cart.store.getSnapshot()).toMatchObject({ status: 'idle', data: { id: '', view: null } })
  })

  it('show an order from checkout until it is paid, and a signed-in visitor\'s own orders', async () => {
    const cart = createCart({ fetch: shop, storage: null, locale: 'nl' })
    await cart.add('MOK')
    const placed = await cart.checkout(form)
    const order = createOrderStatus({ fetch: shop, order: placed.order })
    expect(await order.load()).toEqual({ number: placed.number, status: 'pending', tracking: null })
    // Mollie says it is paid, and the shop hears it from the payments module.
    const [payment] = await test.owner.select().from(paymentsPayments).where(eq(paymentsPayments.reference, placed.order))
    mollie.report(payment!.providerPaymentId!, { status: 'paid' })
    await callMollieWebhook(test, payment!.providerPaymentId!)
    await runQueuedJobs(test.ctx())
    expect(await order.load()).toEqual({ number: placed.number, status: 'paid', tracking: null })
    await expect(createOrderStatus({ fetch: shop, order: crypto.randomUUID() }).load()).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' })

    // Ann ordered as a guest; signed in with that address, the orders are hers, newest first.
    await expect(createMyOrders({ fetch: shop }).load()).rejects.toMatchObject({ status: 401, code: 'UNAUTHORIZED' })
    signedIn = { id: crypto.randomUUID(), email: 'ann@example.org', roles: [] }
    try {
      const mine = await createMyOrders({ fetch: shop, locale: 'en' }).load()
      expect(mine).toHaveLength(2)
      expect(mine[0]).toEqual({ id: placed.order, number: placed.number, placed: expect.stringMatching(/^\d{4}-\d\d-\d\dT/), status: 'paid', total: expect.stringMatching(/^€\d+\.\d\d$/) })
    } finally {
      signedIn = undefined
    }
  })
})
