import { fileURLToPath } from 'node:url'
import { and, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaymentStatus } from '@shadestack/module-payments/shared'
import type { OrderStatus } from '../../shared/schema.ts'
import payments from '@shadestack/module-payments'
import { callMollieWebhook, fakeMollie, paymentsPayments, storeMollieKey, type FakeMollie } from '@shadestack/module-payments/testing'
import commerce from '../../module.ts'
import { commerceInvoices, commerceOrderLines, commerceOrders, commerceProfiles, commerceStock } from '../../server/commerce.sql.ts'
import { deleteMyProfile, myProfile, saveMyProfile } from '../../server/profile.ts'
import {
  createEntry,
  erasePersonalData,
  findPersonalData,
  getRetention,
  listAudit,
  publishEntry,
  purgeExpired,
  resolveDataSource,
  runQueuedJobs,
  tables,
  updateEmailSettings,
  setModuleSettings,
  grantCapability,
  memoryCounters
} from '@shadestack/module-sdk/testing'
import { findOrAddContact, SYSTEM_ACTOR_ID, visitorKey, withDb } from '@shadestack/module-sdk/server'
import {
  createVault,
  setInstalledModuleSwitch,
  testInstance,
  type EmailDriver,
  type TestInstance
} from '@shadestack/module-sdk/testing'
import { checkout, contactOrders, getOrder, listOrders, myOrders, ordersToShip, orderStatus, ordersToShipInbox, refundOrder, releaseExpiredReservations, searchOrders, setOrderTracking, toShipCount, updateOrderStatus } from '../../server/service.ts'
import { getStockLevels, listStock, reservedOf, setStock } from '../../server/stock.ts'
import { viewCart } from '../../server/cart.ts'
import { commerceProducts } from '../../server/collections.generated.sql.ts'

const modulesDir = fileURLToPath(new URL('../../..', import.meta.url))
const address = { line1: 'Voorbeeldstraat 1', postalCode: '1011 AB', city: 'Amsterdam', country: 'NL' as const }

describe('commerce', () => {
  let test: TestInstance
  let sent: Parameters<EmailDriver['send']>[0][]
  /** The channels of the messages between containers: realtime updates (decision 0014 point 11). */
  let published: string[]
  let mollie: FakeMollie
  let counters: ReturnType<typeof memoryCounters>

  beforeAll(async () => {
    // SHADE counts a module's calls to a host per minute for the whole process (120 at most): a minute passes between tests.
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
    test = await testInstance([commerce, payments], {
      modulesDir,
      settings: { commerce: { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'] } },
      // What every context carries: the mail, the messages between containers and the payment provider of the moment.
      context: () => ({
        mail: { send: async message => void sent.push(message) },
        messages: { publish: async channel => void published.push(channel), subscribe: async () => async () => {} },
        ...(counters ? { counters } : {})
      })
    })
    await grantCapability(test.db, 'payments', 'network', { hosts: ['api.mollie.com'] })
    await updateEmailSettings(ctx(), { driver: 'smtp', fromName: 'Voorbeeld', fromAddress: 'winkel@voorbeeld.test', smtp: { host: 'smtp.voorbeeld.test', port: 587, secure: false, username: '' } })
    // Two products: a mug with tracked stock (no rate set: standard 21% VAT), a poster in two sizes without, at 9%.
    const mug = await createEntry(ctx(), 'commerce-products', { data: { title: 'Mok', slug: 'mok', variants: [{ sku: 'MOK', label: '', priceCents: 1250, trackStock: true }] } })
    await publishEntry(ctx(), 'commerce-products', mug.id, {})
    const poster = await createEntry(ctx(), 'commerce-products', { data: { title: 'Poster', slug: 'poster', vatCategory: 'reduced', variants: [{ sku: 'POS-S', label: 'Klein', priceCents: 1500, trackStock: false }, { sku: 'POS-L', label: 'Groot', priceCents: 2500, trackStock: false }] } })
    await publishEntry(ctx(), 'commerce-products', poster.id, {})
    const draft = await createEntry(ctx(), 'commerce-products', { data: { title: 'Geheim', slug: 'geheim', variants: [{ sku: 'SECRET', priceCents: 100 }] } })
    void draft
    // A fresh database, migrations and products: more than the default 10 seconds on a busy machine.
  }, 60_000)
  afterAll(async () => {
    vi.useRealTimers()
    await test.close()
  })
  afterEach(() => mollie.restore())
  beforeEach(async () => {
    vi.setSystemTime(Date.now() + 61_000)
    sent = []
    published = []
    counters = memoryCounters()
    mollie = fakeMollie()
    await test.owner.delete(tables.queueOutbox)
    await test.owner.delete(tables.holds)
    await test.owner.delete(commerceOrderLines)
    await test.owner.delete(commerceOrders)
    await test.owner.delete(paymentsPayments)
    await storeMollieKey({ ...test, db: test.owner })
    await test.owner.delete(commerceStock)
    await test.owner.insert(commerceStock).values({ sku: 'MOK', onHand: 3 })
  })

  // As core calls the module: its code reads its own settings only on such a context (decision 0011).
  const ctx = (role: 'admin' | 'editor' | 'ai' | null = 'admin') => test.ctx(role)
  /** Runs the queued jobs (the order emails), as the worker does. */
  const deliver = () => runQueuedJobs(ctx())
  /** An editor with one of the shop's roles (module roles), as they sign in. */
  const as = (role: 'shop-manager' | 'order-handler' | 'stock-clerk') => test.ctx('editor', { extra: { actor: { id: SYSTEM_ACTOR_ID, role: 'editor', name: 'Mia', customRole: `commerce.${role}` } } })

  const order = (lines: { sku: string, quantity: number }[], key = `key-${Math.random()}`) =>
    checkout(ctx(null), { lines, email: 'ann@example.org', name: 'Ann de Vries', shippingAddress: address, locale: 'nl' }, { idempotencyKey: key })
  /** The mug's stock: on hand, and what orders being paid hold of it (SHADE's holds). */
  const stock = async () => ({ ...(await test.owner.select().from(commerceStock)).find(row => row.sku === 'MOK')!, reserved: (await reservedOf(ctx(), ['MOK'])).get('MOK') })
  /** "Mollie" reports a status for the order's payment, and calls the webhook. */
  async function report(orderId: string, status: PaymentStatus, amountCents?: number) {
    const [payment] = await test.owner.select().from(paymentsPayments).where(eq(paymentsPayments.reference, orderId))
    mollie.report(payment!.providerPaymentId!, { status, ...(amountCents ? { amountCents } : {}) })
    await callMollieWebhook(test, payment!.providerPaymentId!)
    await runQueuedJobs(ctx())
  }

  it('turns a cart into an order with the server\'s prices, reserves stock and starts the payment', async () => {
    const result = await order([{ sku: 'MOK', quantity: 2 }, { sku: 'POS-L', quantity: 1 }, { sku: 'MOK', quantity: 1 }], 'retry-me')
    expect(result.orderNumber).toMatch(/^\d{4}-000001$/)
    expect(result.checkoutUrl).toMatch(/^https:\/\/mollie\.test\/checkout\/tr_/)
    expect(mollie.created[0]!.redirectUrl).toBe(`https://example.org/bestelling?order=${result.orderId}`)

    const [row] = await test.owner.select().from(commerceOrders)
    expect(row!.terms).toBeNull() // no terms box ticked in this cart
    expect(row).toMatchObject({ status: 'pending', subtotalCents: 3 * 1250 + 2500, shippingCents: 495, totalCents: 3 * 1250 + 2500 + 495 })
    const lines = await test.owner.select().from(commerceOrderLines)
    expect(lines.map(line => [line.sku, line.quantity, line.title, line.vatRate])).toEqual([['MOK', 3, 'Mok', 21], ['POS-L', 1, 'Poster — Groot', 9]])
    // Prices include VAT; shipping (495) is split 297/198 by the goods at each rate (3750 at 21%, 2500 at 9%).
    expect(row).toMatchObject({ vatCents: 702 + 223, vat: [{ rate: 21, grossCents: 4047, vatCents: 702 }, { rate: 9, grossCents: 2698, vatCents: 223 }] })
    expect(await stock()).toMatchObject({ onHand: 3, reserved: 3 })

    // A retry with the same key is the same order and payment.
    expect(await order([{ sku: 'MOK', quantity: 1 }], 'retry-me')).toEqual(result)
    expect(await test.owner.select().from(commerceOrders)).toHaveLength(1)
    expect(await orderStatus(ctx(null), result.orderId)).toEqual({ number: result.orderNumber, status: 'pending', tracking: null })
  })

  it('refuses unknown, unpublished and sold-out items without reserving anything', async () => {
    const issues = await order([{ sku: 'NOPE', quantity: 1 }, { sku: 'SECRET', quantity: 1 }]).catch((error: { issues: { path: string }[] }) => error.issues.map(issue => issue.path))
    expect(issues).toEqual(['lines.0.sku', 'lines.1.sku'])
    await expect(order([{ sku: 'MOK', quantity: 4 }])).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await stock()).toMatchObject({ reserved: 0 })
    expect(await test.owner.select().from(commerceOrders)).toHaveLength(0)
  })

  it('refuses more than 99 of one SKU over several lines, naming the SKU', async () => {
    const error = await order([{ sku: 'MOK', quantity: 60 }, { sku: 'POS-S', quantity: 1 }, { sku: 'MOK', quantity: 60 }]).catch((caught: { code: string, issues: { path: string, message: string }[] }) => caught)
    expect(error).toMatchObject({ code: 'VALIDATION', issues: [{ path: 'lines', message: 'At most 99 of "MOK"' }] })
    expect(await test.owner.select().from(commerceOrders)).toHaveLength(0)
  })

  it('refuses a retry of an order that has no checkout to go back to', async () => {
    const lines = [{ sku: 'MOK', quantity: 1 }]
    // The payment could not be started: the order failed and holds no payment, so its key can't be used again.
    mollie.failCreate = async () => { throw new Error('Mollie is down') }
    await expect(order(lines, 'no-payment')).rejects.toThrow('The payment could not be started')
    mollie.failCreate = null
    await expect(order(lines, 'no-payment')).rejects.toMatchObject({ code: 'CONFLICT', message: 'This checkout did not go through. Please start again.' })
    // A payment that lost its checkout address, with the order still waiting: the same answer, and still one order each.
    const waiting = await order(lines, 'lost-address')
    await test.owner.update(paymentsPayments).set({ checkoutUrl: null }).where(eq(paymentsPayments.reference, waiting.orderId))
    await expect(order(lines, 'lost-address')).rejects.toMatchObject({ code: 'CONFLICT', message: 'This checkout did not go through. Please start again.' })
    expect(await test.owner.select().from(commerceOrders)).toHaveLength(2)
  })

  it.each<PaymentStatus>(['canceled', 'failed', 'expired'])('refuses a retry of an order whose payment was %s, not its old checkout address', async (status) => {
    const lines = [{ sku: 'MOK', quantity: 1 }]
    const placed = await order(lines, `ended-${status}`)
    await report(placed.orderId, status)
    await expect(order(lines, `ended-${status}`)).rejects.toMatchObject({ code: 'CONFLICT', message: 'This checkout did not go through. Please start again.' })
  })

  it.each<[OrderStatus, 'checkout' | 'done' | 'refused']>([
    ['pending', 'checkout'],
    ['paid', 'done'],
    ['fulfilled', 'done'],
    ['refunded', 'done'],
    ['failed', 'refused'],
    ['expired', 'refused'],
    ['cancelled', 'refused']
  ])('answers a retry of an order that is %s with %s', async (status, answer) => {
    const lines = [{ sku: 'MOK', quantity: 1 }]
    const placed = await order(lines, `status-${status}`)
    await test.owner.update(commerceOrders).set({ status, ...(status === 'paid' ? { paidAt: new Date() } : {}) }).where(eq(commerceOrders.id, placed.orderId))
    const retry = order(lines, `status-${status}`)
    if (answer === 'refused') return expect(retry).rejects.toMatchObject({ code: 'CONFLICT', message: 'This checkout did not go through. Please start again.' })
    if (answer === 'checkout') return expect(retry).resolves.toEqual(placed)
    // Nothing to pay: the order and its number, no address to pay at.
    return expect(retry).resolves.toEqual({ orderId: placed.orderId, orderNumber: placed.orderNumber, checkoutUrl: null })
  })

  it('never sells the last one twice', async () => {
    await test.owner.update(commerceStock).set({ onHand: 1 })
    const results = await Promise.allSettled(Array.from({ length: 4 }, () => order([{ sku: 'MOK', quantity: 1 }])))
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(await stock()).toMatchObject({ onHand: 1, reserved: 1 })
  })

  it('tells other systems about its orders: placed, paid, cancelled, refunded (webhooks, decision 0013 point 16)', async () => {
    await test.owner.delete(tables.webhookEndpoints)
    const vault = createVault('a-test-secret-that-is-long-enough-to-use')
    await test.owner.insert(tables.webhookEndpoints).values({ url: 'https://books.example/in', events: ['commerce.order.created', 'commerce.order.paid', 'commerce.order.cancelled', 'commerce.order.refunded'], secretSealed: vault.seal('whsec_c2VjcmV0') })
    // The shop emits its order events with each change (SHADE decision 0014); SHADE's webhooks send them to the addresses
    // that take them, while the shop's optional `webhooks` is on (tested in SHADE).
    await test.owner.delete(tables.events)
    const events = async () => (await test.owner.select().from(tables.events).orderBy(tables.events.at)).filter(row => row.source === 'commerce').map(row => ({ event: row.name, data: row.data as Record<string, unknown> }))
    await grantCapability(test.db, 'commerce', 'webhooks')
    const { orderId } = await order([{ sku: 'MOK', quantity: 1 }])
    await report(orderId, 'paid')
    await refundOrder(ctx(), orderId, { amountCents: 500 })
    const cancelled = await order([{ sku: 'MOK', quantity: 1 }])
    await report(cancelled.orderId, 'canceled')
    const sent = await events()
    expect(sent.map(entry => entry.event)).toEqual(['commerce.order.created', 'commerce.order.paid', 'commerce.order.refunded', 'commerce.order.created', 'commerce.order.cancelled'])
    // What a bookkeeping or warehouse system needs: who, where, what and the money.
    expect(sent[1]!.data).toMatchObject({ id: orderId, status: 'paid', email: 'ann@example.org', name: 'Ann de Vries', total: { amount: expect.any(Number), currency: 'EUR' }, lines: [{ sku: 'MOK', quantity: 1 }], paidAfterCancel: false })
    expect(sent[2]!.data).toMatchObject({ id: orderId, amount: { amount: 500, currency: 'EUR' }, refunded: { amount: 500, currency: 'EUR' } })
    expect(sent[4]!.data).toMatchObject({ id: cancelled.orderId, status: 'failed' })
    await test.owner.delete(tables.webhookEndpoints)
    await test.owner.delete(tables.moduleCapabilities)
  })

  it('tells the pages that show an order\'s status when it changes, once it is saved (realtime updates, decision 0014 point 11)', async () => {
    // Only the realtime topics: queued work (the order emails) is announced on the queue's channel too.
    const realtime = () => published.filter(channel => channel.startsWith('realtime:'))
    const updates = () => realtime().filter(channel => channel.startsWith('realtime:commerce:order:'))
    const { orderId } = await order([{ sku: 'MOK', quantity: 1 }])
    // The stock's live count changed (SHADE's holds tell its topic); the order's status is not told yet.
    expect([...new Set(realtime())].sort()).toEqual(['realtime:commerce:holds:orders', 'realtime:commerce:holds:sku:MOK'])
    expect(updates()).toEqual([])
    await report(orderId, 'paid')
    expect(updates()).toEqual([`realtime:commerce:order:${orderId}`])
    // A report that changes nothing tells no one.
    await report(orderId, 'paid')
    expect(updates()).toHaveLength(1)
    await refundOrder(ctx(), orderId, {})
    const lapsed = await order([{ sku: 'MOK', quantity: 1 }])
    await releaseExpiredReservations(ctx(), new Date(Date.now() + 31 * 60_000))
    expect(updates()).toEqual([`realtime:commerce:order:${orderId}`, `realtime:commerce:order:${orderId}`, `realtime:commerce:order:${lapsed.orderId}`])
    // The status route names that topic for the page that asks with the order's id.
    const route = commerce.server!.routes!.find(entry => entry.path === '/order-status')!
    expect(route.realtime!({ params: {}, query: { order: orderId.toUpperCase() }, body: undefined, headers: {}, ip: null })).toBe(`order:${orderId}`)
    expect(route.realtime!({ params: {}, query: { order: 'not-an-id' }, body: undefined, headers: {}, ip: null })).toBeNull()
  })

  it('shows a signed-in visitor the orders placed with their address only, newest first, in the page\'s language', async () => {
    const first = await order([{ sku: 'MOK', quantity: 1 }])
    await report(first.orderId, 'paid')
    const second = await order([{ sku: 'MOK', quantity: 1 }])
    await checkout(ctx(null), { lines: [{ sku: 'MOK', quantity: 1 }], email: 'bob@example.org', name: 'Bob', shippingAddress: address, locale: 'nl' }, { idempotencyKey: 'bob' })
    // Ann ordered as a guest; her account's address in other letters finds the orders all the same.
    const ann = { id: crypto.randomUUID(), email: 'Ann@example.org', roles: [] }
    const route = commerce.server!.routes!.find(entry => entry.path === '/my/orders')!
    expect(route.auth).toBe('account')
    const answer = await route.handler(ctx(null), { params: {}, query: { locale: 'en' }, body: undefined, headers: {}, ip: null, account: ann }) as { orders: { number: string, status: string, total: string }[] }
    expect(answer.orders.map(({ number, status }) => [number, status])).toEqual([[second.orderNumber, 'pending'], [first.orderNumber, 'paid']])
    // In the page's language: English asked, Dutch without one.
    expect(answer.orders[0]!.total).toMatch(/^€\d+\.\d\d$/)
    expect((await myOrders(ctx(null), ann, {})).orders[1]!.total).toMatch(/^€\s\d+,\d\d$/)
    expect(await myOrders(ctx(null), { id: crypto.randomUUID(), email: 'nobody@example.org', roles: [] }, {})).toEqual({ orders: [] })
    await expect(myOrders(ctx(null), undefined, {})).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
  })

  it('keeps a signed-in customer\'s delivery details on their account: their own only, found, exported and erased with it (SHADE decision 0009 point 16)', async () => {
    const [ann, bob] = await test.owner.insert(tables.accounts).values([
      { email: 'ann@example.org', name: 'Ann' },
      { email: 'bob@example.org', name: 'Bob' }
    ]).returning()
    // Confirmed: Better Auth's copy of each account keeps that (SHADE decision 0010).
    await test.owner.insert(tables.accountLogins).values([ann!, bob!].map(({ id, email, name }) => ({ id, email, name, emailVerified: true })))
    const asAnn = { id: ann!.id, email: ann!.email, roles: [] }
    const asBob = { id: bob!.id, email: bob!.email, roles: [] }
    expect(await myProfile(ctx(null), asAnn)).toEqual({ profile: null })
    expect(await saveMyProfile(ctx(null), asAnn, { name: 'Ann de Vries', shippingAddress: address })).toEqual({ profile: { name: 'Ann de Vries', shippingAddress: address } })
    // Saving again replaces it; one row per account.
    const moved = { ...address, line1: 'Kade 2' }
    await saveMyProfile(ctx(null), asAnn, { name: 'Ann de Vries', shippingAddress: moved })
    await saveMyProfile(ctx(null), asBob, { name: 'Bob', shippingAddress: address })
    expect(await myProfile(ctx(null), asAnn)).toEqual({ profile: { name: 'Ann de Vries', shippingAddress: moved } })
    await expect(saveMyProfile(ctx(null), asAnn, { name: '', shippingAddress: address })).rejects.toMatchObject({ code: 'VALIDATION' })
    await expect(saveMyProfile(ctx(null), undefined, { name: 'Ann', shippingAddress: address })).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    await expect(myProfile(ctx(null), undefined)).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    const routes = commerce.server!.routes!.filter(entry => entry.path === '/my/profile')
    expect(routes.map(route => [route.method, route.auth])).toEqual([['GET', 'account'], ['PUT', 'account'], ['DELETE', 'account']])

    // SHADE finds and erases it with the account, without a personal data source of the shop's.
    const found = await findPersonalData(ctx(), { email: 'ann@example.org' })
    expect(found.kinds.find(kind => kind.key === 'account-profiles')?.records).toMatchObject([{ plugin: 'commerce', name: 'Ann de Vries', shippingAddress: moved }])
    expect((await erasePersonalData(ctx(), { email: 'ann@example.org' })).deleted['account-profiles']).toBe(1)
    expect(await deleteMyProfile(ctx(null), asBob)).toEqual({ profile: null })
    expect(await test.owner.select().from(commerceProfiles)).toEqual([])
    await test.owner.delete(tables.accounts)
  })

  it('takes the stock when paid, once, and emails the customer and the shop', async () => {
    const { orderId } = await order([{ sku: 'MOK', quantity: 2 }])
    await report(orderId, 'paid')
    expect(await stock()).toMatchObject({ onHand: 1, reserved: 0 })
    expect((await orderStatus(ctx(null), orderId)).status).toBe('paid')
    // The emails are jobs written with the payment's change: none is lost when SHADE stops right after the commit.
    expect(sent).toEqual([])
    const emailJobs = async () => (await test.owner.select({ queue: tables.queueOutbox.queue }).from(tables.queueOutbox)).map(row => row.queue).filter(queue => queue === 'package:commerce:emails')
    expect(await emailJobs()).toEqual(['package:commerce:emails', 'package:commerce:emails'])
    // Mollie says the same again: nothing changes, and no more emails are made (the report runs the jobs, so these two go out now).
    await report(orderId, 'paid')
    expect(await stock()).toMatchObject({ onHand: 1, reserved: 0 })
    expect(await emailJobs()).toEqual(['package:commerce:emails', 'package:commerce:emails'])
    expect(sent.map(message => message.to)).toEqual([['ann@example.org'], ['winkel@voorbeeld.test']])
    expect(sent[0]!.subject).toMatch(/^Je bestelling \d{4}-\d{6} bij Voorbeeld$/)
    expect(sent[0]!.text).toContain('2 × Mok')
    // 2500 for the mugs plus 495 shipping, all at 21%: VAT 520 (decision 0017).
    expect(sent[0]!.text).toMatch(/waarvan btw 21%: €\s5,20/)
  })

  it('sends the order confirmation in the wording an admin edited on the Messages screen (SHADE decision 0013 point 25)', async () => {
    await test.owner.insert(tables.emailTemplates).values({ template: 'commerce.order-confirmation', language: 'nl', subject: 'Bedankt! Bestelling {orderNumber}', body: 'Hoi {name}, we pakken {orderNumber} in:\n\n{lines}' })
    try {
      const { orderId } = await order([{ sku: 'MOK', quantity: 1 }])
      await report(orderId, 'paid')
      await deliver()
      expect(sent[0]!.to).toEqual(['ann@example.org'])
      expect(sent[0]!.subject).toMatch(/^Bedankt! Bestelling \d{4}-\d{6}$/)
      expect(sent[0]!.text).toMatch(/^Hoi Ann[^,]*, we pakken \d{4}-\d{6} in:\n\n1 × Mok/)
    } finally {
      await test.owner.delete(tables.emailTemplates)
    }
  })

  it('does not undo a payment when the checkout fails after it, and refuses moves the table does not allow', async () => {
    // The order is paid (its webhook handled) just before the answer that starts the payment fails.
    mollie.failCreate = async () => {
      await test.owner.update(commerceOrders).set({ status: 'paid', paidAt: new Date() })
      throw new Error('Mollie is down')
    }
    await expect(order([{ sku: 'MOK', quantity: 1 }])).rejects.toThrow('The payment could not be started')
    const [paid] = await test.owner.select().from(commerceOrders)
    expect(paid!.status).toBe('paid')

    // Shipped orders do not go back: not cancelled, not shipped twice.
    await updateOrderStatus(ctx(), paid!.id, { status: 'fulfilled' })
    await expect(updateOrderStatus(ctx(), paid!.id, { status: 'cancelled' })).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(updateOrderStatus(ctx(), paid!.id, { status: 'fulfilled' })).rejects.toMatchObject({ code: 'CONFLICT' })
    expect((await test.owner.select().from(commerceOrders))[0]!.status).toBe('fulfilled')
  })

  it('gives the stock back when the payment fails, or the reservation lapses', async () => {
    const failed = await order([{ sku: 'MOK', quantity: 1 }])
    await report(failed.orderId, 'canceled')
    expect((await orderStatus(ctx(null), failed.orderId)).status).toBe('failed')

    const lapsed = await order([{ sku: 'MOK', quantity: 2 }])
    expect((await releaseExpiredReservations(ctx(), new Date(Date.now() + 31 * 60_000))).released).toBe(1)
    expect((await orderStatus(ctx(null), lapsed.orderId)).status).toBe('expired')
    // The schedule's change is in the audit log, like any other.
    expect((await listAudit(ctx(), { action: 'commerce.orders.expire', targetId: lapsed.orderId })).total).toBe(1)
    expect(await stock()).toMatchObject({ onHand: 3, reserved: 0 })

    // Paid after all: the stock is still there, so it is taken.
    await report(lapsed.orderId, 'paid')
    expect(await stock()).toMatchObject({ onHand: 1, reserved: 0 })
    expect((await listOrders(ctx(), { status: 'paid' })).items[0]).toMatchObject({ id: lapsed.orderId, oversold: false })
    // Released, then paid late: the hold stays released (it was given back), and the stock was taken from what was free.
    const holds = await test.owner.select().from(tables.holds).where(eq(tables.holds.group, `order:${lapsed.orderId}`))
    expect(holds.map(row => [row.resource, row.status]).sort()).toEqual([['orders', 'released'], ['sku:MOK', 'released']])
  })

  it('ends lapsed reservations in bounded runs, the longest due first (mess review 4e)', async () => {
    const first = await order([{ sku: 'MOK', quantity: 1 }])
    const second = await order([{ sku: 'MOK', quantity: 1 }])
    const third = await order([{ sku: 'MOK', quantity: 1 }])
    // Due one minute apart, so which goes first does not depend on the clock's resolution.
    for (const [minutes, placed] of [[1, first], [2, second], [3, third]] as const) {
      await test.owner.update(commerceOrders).set({ expiresAt: new Date(Date.now() + minutes * 60_000) }).where(eq(commerceOrders.id, placed.orderId))
    }
    const later = new Date(Date.now() + 31 * 60_000)
    expect((await releaseExpiredReservations(ctx(), later, 2)).released).toBe(2)
    expect((await orderStatus(ctx(null), first.orderId)).status).toBe('expired')
    expect((await orderStatus(ctx(null), second.orderId)).status).toBe('expired')
    expect((await orderStatus(ctx(null), third.orderId)).status).toBe('pending')
    expect((await releaseExpiredReservations(ctx(), later, 2)).released).toBe(1)
    expect((await orderStatus(ctx(null), third.orderId)).status).toBe('expired')
  })

  it('marks a late payment oversold when the stock is gone meanwhile', async () => {
    const late = await order([{ sku: 'MOK', quantity: 2 }])
    await releaseExpiredReservations(ctx(), new Date(Date.now() + 31 * 60_000))
    const other = await order([{ sku: 'MOK', quantity: 3 }])
    await report(other.orderId, 'paid')
    await report(late.orderId, 'paid')
    expect((await listOrders(ctx(), { search: '' })).items.find(item => item.id === late.orderId)).toMatchObject({ status: 'paid', oversold: true })
  })

  it('takes a payment that arrives after the order was cancelled, and tells the shop', async () => {
    const cancelled = await order([{ sku: 'MOK', quantity: 1 }])
    expect((await updateOrderStatus(ctx('editor'), cancelled.orderId, { status: 'cancelled' })).status).toBe('cancelled')
    sent = []
    // The customer pays on Mollie's page anyway: the money is taken, so the order is paid (never ignored).
    await report(cancelled.orderId, 'paid')
    expect((await listOrders(ctx(), { search: '' })).items.find(item => item.id === cancelled.orderId)).toMatchObject({ status: 'paid' })
    await deliver()
    expect(sent.map(message => message.to)).toEqual([['ann@example.org'], ['winkel@voorbeeld.test']])
    // The site is Dutch, so the shop hears it in Dutch (decision 0017).
    expect(sent[1]!.text).toContain('BETAALD NA ANNULERING')
  })

  it('hears about a payment made while the shop was off once it is on again', async () => {
    const paid = await order([{ sku: 'MOK', quantity: 1 }])
    setInstalledModuleSwitch(['commerce', 'payments'], ['payments'])
    await report(paid.orderId, 'paid')
    // Off: the shop is not told, so the order is still waiting.
    expect((await test.owner.select().from(commerceOrders)).find(row => row.id === paid.orderId)).toMatchObject({ status: 'pending' })
    sent = []
    setInstalledModuleSwitch(['commerce', 'payments'], ['commerce', 'payments'])
    // The payments module's event waits as a queued job while the shop is off; the shop acts when it is on and the jobs run.
    await deliver()
    expect((await listOrders(ctx(), { search: '' })).items.find(item => item.id === paid.orderId)).toMatchObject({ status: 'paid' })
    await deliver()
    expect(sent.map(message => message.to)).toEqual([['ann@example.org'], ['winkel@voorbeeld.test']])
    // Nothing left to pass on.
    sent = []
    await deliver()
    expect(sent).toEqual([])
  })

  it('lists a page of orders with a fixed number of queries, each as getOrder gives it', async () => {
    const paid = await order([{ sku: 'POS-S', quantity: 2 }, { sku: 'MOK', quantity: 1 }])
    await report(paid.orderId, 'paid')
    await order([{ sku: 'MOK', quantity: 1 }])
    await order([{ sku: 'POS-L', quantity: 1 }])
    // Counts the queries the list runs, whatever the number of orders on the page.
    let queries = 0
    const base = ctx()
    const db = new Proxy(base.db, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver) as unknown
        if (key !== 'select' || typeof value !== 'function') return value
        return (...args: unknown[]) => {
          queries++
          return (value as (...a: unknown[]) => unknown).apply(target, args)
        }
      }
    })
    expect((await listOrders(withDb(base, db), { perPage: 1 })).items).toHaveLength(1)
    const forOne = queries
    queries = 0
    const listed = await listOrders(withDb(base, db), { perPage: 3 })
    expect(listed.items).toHaveLength(3)
    // The page and its total, then the lines, the invoices and the payments of all its orders: as many for three as for one.
    expect(queries).toBe(forOne)
    // Compared on the module's own handle: the counting stand-in hides its scope from the payments module's call.
    for (const item of (await listOrders(ctx(), { perPage: 3 })).items) expect(item).toEqual(await getOrder(ctx(), item.id))
    expect(listed.items.find(item => item.id === paid.orderId)).toMatchObject({ invoices: [{ kind: 'invoice' }], lines: [{ sku: 'POS-S' }, { sku: 'MOK' }] })
  })

  it('lets the business ship, cancel and refund, with their permissions', async () => {
    const paid = await order([{ sku: 'POS-S', quantity: 2 }])
    await report(paid.orderId, 'paid')
    await expect(listOrders(ctx('ai'), {})).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect((await listOrders(ctx('editor'), { search: 'de vries' })).total).toBe(1)

    await expect(updateOrderStatus(ctx('editor'), paid.orderId, { status: 'cancelled' })).rejects.toMatchObject({ code: 'CONFLICT' })
    expect((await updateOrderStatus(ctx('editor'), paid.orderId, { status: 'fulfilled' })).status).toBe('fulfilled')
    // Refunding is its own action, which the editor defaults don't hold (module roles).
    await expect(refundOrder(ctx('editor'), paid.orderId, { amountCents: 1000 })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect((await refundOrder(as('shop-manager'), paid.orderId, { amountCents: 1000 })).refundedCents).toBe(1000)
    const refunded = await refundOrder(ctx(), paid.orderId, {})
    expect(refunded).toMatchObject({ status: 'refunded', refundedCents: 2 * 1500 + 495 })
    expect(mollie.refunds.map(refund => refund.amountCents)).toEqual([1000, 2 * 1500 + 495 - 1000])

    const pending = await order([{ sku: 'MOK', quantity: 1 }])
    expect((await updateOrderStatus(ctx('editor'), pending.orderId, { status: 'cancelled' })).status).toBe('cancelled')
    expect(await stock()).toMatchObject({ reserved: 0 })
  })

  it('ships with a carrier and tracking number, shown on the order page and in the email, and corrected after (SH3)', async () => {
    const pending = await order([{ sku: 'MOK', quantity: 1 }])
    await expect(setOrderTracking(ctx(), pending.orderId, { carrier: 'PostNL', trackingNumber: '3SABCD1234567' })).rejects.toMatchObject({ code: 'CONFLICT' })
    const paid = await order([{ sku: 'POS-S', quantity: 1 }])
    await report(paid.orderId, 'paid')
    await deliver()
    sent = []
    await expect(updateOrderStatus(ctx(), paid.orderId, { status: 'fulfilled', carrier: 'PostNL' })).rejects.toMatchObject({ code: 'VALIDATION' })
    const shipped = await updateOrderStatus(ctx('editor'), paid.orderId, { status: 'fulfilled', carrier: 'postnl', trackingNumber: '3S ABCD 1234567' })
    expect(shipped).toMatchObject({ status: 'fulfilled', carrier: 'postnl', trackingNumber: '3SABCD1234567' })
    await deliver()
    expect(sent[0]!.text).toContain('Verzonden met PostNL, trackingnummer 3SABCD1234567.')
    expect(sent[0]!.text).toContain('Volg je pakket: https://jouw.postnl.nl/track-and-trace/3SABCD1234567-NL-1011AB')
    expect(await orderStatus(ctx(null), paid.orderId)).toEqual({ number: shipped.number, status: 'fulfilled', tracking: { carrier: 'PostNL', number: '3SABCD1234567', url: 'https://jouw.postnl.nl/track-and-trace/3SABCD1234567-NL-1011AB' } })

    // Corrected after shipping, to a carrier the shop does not link to: shown by name, no link, no second email.
    sent = []
    await expect(setOrderTracking(ctx('ai'), paid.orderId, { carrier: 'Fietskoerier', trackingNumber: 'FK-0042' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(setOrderTracking(ctx(), paid.orderId, { carrier: 'Fietskoerier', trackingNumber: '<b>1</b>' })).rejects.toMatchObject({ code: 'VALIDATION' })
    expect(await setOrderTracking(ctx(), paid.orderId, { carrier: 'Fietskoerier', trackingNumber: 'FK-0042' })).toMatchObject({ carrier: 'Fietskoerier', trackingNumber: 'FK-0042' })
    await deliver()
    expect(sent).toEqual([])
    expect((await orderStatus(ctx(null), paid.orderId)).tracking).toEqual({ carrier: 'Fietskoerier', number: 'FK-0042', url: null })
  })

  it('gives its roles exactly their actions: only the shop manager refunds; the order handler and stock clerk do not (plugin roles)', async () => {
    const paid = await order([{ sku: 'POS-S', quantity: 1 }])
    await report(paid.orderId, 'paid')
    await expect(refundOrder(as('order-handler'), paid.orderId, { amountCents: 100 })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(refundOrder(as('stock-clerk'), paid.orderId, { amountCents: 100 })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(listOrders(as('stock-clerk'), {})).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect((await listOrders(as('order-handler'), {})).total).toBeGreaterThan(0)
    expect((await updateOrderStatus(as('order-handler'), paid.orderId, { status: 'fulfilled' })).status).toBe('fulfilled')
    expect((await refundOrder(as('shop-manager'), paid.orderId, { amountCents: 100 })).refundedCents).toBe(100)
  })

  it('records refunds of one order made at the same moment', async () => {
    const paid = await order([{ sku: 'POS-S', quantity: 2 }])
    await report(paid.orderId, 'paid')
    const before = mollie.refunds.length
    // Two partial refunds at once: both reach Mollie, and the order and the payment record both.
    await Promise.all([
      refundOrder(as('shop-manager'), paid.orderId, { amountCents: 1000 }),
      refundOrder(as('shop-manager'), paid.orderId, { amountCents: 500 })
    ])
    // Two "refund the rest" at once: one refunds what is left, the other finds nothing left to refund.
    const results = await Promise.allSettled([refundOrder(as('shop-manager'), paid.orderId, {}), refundOrder(as('shop-manager'), paid.orderId, {})])
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(mollie.refunds.slice(before)).toHaveLength(3)
    const total = 2 * 1500 + 495
    expect((await listOrders(ctx(), { search: '' })).items.find(item => item.id === paid.orderId)).toMatchObject({ status: 'refunded', refundedCents: total })
  })

  it('takes over a refund the payment holds but the order lost, when its retry comes', async () => {
    const paid = await order([{ sku: 'POS-S', quantity: 2 }])
    await report(paid.orderId, 'paid')
    const total = 2 * 1500 + 495
    // The credit invoice cannot be made (the order's invoice is missing): the order rolls back after Mollie refunded.
    const [invoice] = await test.owner.select().from(commerceInvoices).where(eq(commerceInvoices.orderId, paid.orderId))
    await test.owner.delete(commerceInvoices).where(eq(commerceInvoices.id, invoice!.id))
    await expect(refundOrder(as('shop-manager'), paid.orderId, {})).rejects.toThrow('has no invoice')
    expect(mollie.refunds.map(refund => refund.amountCents)).toEqual([total])
    expect((await listOrders(ctx(), { search: '' })).items.find(item => item.id === paid.orderId)).toMatchObject({ status: 'paid', refundedCents: 0 })
    await test.owner.insert(commerceInvoices).values(invoice!)
    // The retry records what Mollie already refunded, and asks Mollie for nothing more.
    expect(await refundOrder(as('shop-manager'), paid.orderId, {})).toMatchObject({ status: 'refunded', refundedCents: total })
    expect(mollie.refunds.map(refund => refund.amountCents)).toEqual([total])
    expect(await test.owner.$count(commerceInvoices, eq(commerceInvoices.kind, 'credit'))).toBe(1)
  })

  it('records a refund made in the dashboard of Mollie on the order once, with its credit invoice and email, and refunds only the rest later', async () => {
    const paid = await order([{ sku: 'POS-S', quantity: 2 }])
    await report(paid.orderId, 'paid')
    await deliver()
    sent = []
    const total = 2 * 1500 + 495
    // The business refunds €10 in Mollie's dashboard; Mollie calls the webhook (twice, as it may).
    const [payment] = await test.owner.select().from(paymentsPayments).where(eq(paymentsPayments.reference, paid.orderId))
    mollie.report(payment!.providerPaymentId!, { refundedCents: 1000 })
    await callMollieWebhook(test, payment!.providerPaymentId!)
    await callMollieWebhook(test, payment!.providerPaymentId!)
    await deliver()
    expect((await listOrders(ctx(), { search: '' })).items.find(item => item.id === paid.orderId)).toMatchObject({ status: 'paid', refundedCents: 1000 })
    expect(await test.owner.select({ totalCents: commerceInvoices.totalCents }).from(commerceInvoices).where(and(eq(commerceInvoices.orderId, paid.orderId), eq(commerceInvoices.kind, 'credit')))).toEqual([{ totalCents: -1000 }])
    await deliver()
    expect(sent.map(message => message.subject)).toEqual([expect.stringMatching(/^Terugbetaling van bestelling/)])
    expect(mollie.refunds).toEqual([])
    // The rest, through SHADE: only what is left reaches Mollie, and the order ends refunded with two credit invoices.
    expect(await refundOrder(as('shop-manager'), paid.orderId, {})).toMatchObject({ status: 'refunded', refundedCents: total })
    expect(mollie.refunds.map(refund => refund.amountCents)).toEqual([total - 1000])
    expect(await test.owner.$count(commerceInvoices, eq(commerceInvoices.kind, 'credit'))).toBe(2)
  })

  it('sets stock, never below what is reserved, and tells visitors only roughly how much is left', async () => {
    await order([{ sku: 'MOK', quantity: 2 }])
    await expect(setStock(ctx('editor'), 'MOK', { onHand: 1, expectedOnHand: 3 })).rejects.toMatchObject({ code: 'VALIDATION' })
    expect(await setStock(ctx('editor'), 'MOK', { onHand: 4, expectedOnHand: 3 })).toEqual({ sku: 'MOK', onHand: 4, reserved: 2 })
    expect(await getStockLevels(ctx(null), ['MOK', 'POS-S', 'NOPE'])).toEqual([
      { sku: 'MOK', availability: 'low' },
      { sku: 'POS-S', availability: 'untracked' },
      { sku: 'NOPE', availability: 'untracked' }
    ])
    expect(await listStock(ctx())).toContainEqual({ sku: 'MOK', title: expect.any(String), onHand: 4, reserved: 2 })
    // Bounded (mess review 4e): past its limit the list refuses rather than leave SKUs out.
    await expect(listStock(ctx(), 0)).rejects.toMatchObject({ code: 'CONFLICT' })
  })

  it('refuses a stock count based on a number that changed meanwhile, so a paid order is not counted back (concurrency pass C1)', async () => {
    // The Stock screen read 3; an order of 1 is paid while it is open.
    const paid = await order([{ sku: 'MOK', quantity: 1 }])
    await report(paid.orderId, 'paid')
    expect(await stock()).toMatchObject({ onHand: 2, reserved: 0 })
    await expect(setStock(ctx('editor'), 'MOK', { onHand: 8, expectedOnHand: 3 })).rejects.toMatchObject({ code: 'CONFLICT', message: 'The stock of MOK changed since you read it (now 2)' })
    expect(await stock()).toMatchObject({ onHand: 2 })
    // Two saves from one reading at the same moment: one counts, the other is told.
    const saves = await Promise.allSettled([7, 9].map(onHand => setStock(ctx('editor'), 'MOK', { onHand, expectedOnHand: 2 })))
    expect(saves.map(save => save.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(saves.find(save => save.status === 'rejected')).toMatchObject({ reason: { code: 'CONFLICT' } })
    const kept = saves.find(save => save.status === 'fulfilled') as PromiseFulfilledResult<{ onHand: number }>
    expect((await stock()).onHand).toBe(kept.value.onHand)
  })

  it('keeps the terms the customer accepted with the order', async () => {
    await checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: 'ann@example.org', name: 'Ann de Vries', shippingAddress: address, locale: 'nl', terms: 'Ik ga akkoord met de voorwaarden.' }, { idempotencyKey: 'terms-1' })
    const { items } = await listOrders(ctx(), {})
    expect(items[0]!.terms).toMatchObject({ text: 'Ik ga akkoord met de voorwaarden.', at: expect.any(String) })
  })

  it('ships for free from the threshold in the settings', async () => {
    const settings = { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'] }
    await setModuleSettings(test.db, 'commerce', { ...settings, freeShippingFromCents: 5000 })
    try {
      await order([{ sku: 'POS-L', quantity: 1 }])
      await order([{ sku: 'POS-L', quantity: 2 }])
      const rows = await test.owner.select().from(commerceOrders).orderBy(commerceOrders.subtotalCents)
      expect(rows.map(row => [row.subtotalCents, row.shippingCents, row.totalCents])).toEqual([[2500, 495, 2995], [5000, 0, 5000]])
      // Free shipping: the VAT is only the goods' (5000 at 9%).
      expect(rows[1]!.vat).toEqual([{ rate: 9, grossCents: 5000, vatCents: 413 }])
    } finally {
      await setModuleSettings(test.db, 'commerce', settings)
    }
  })

  it('offers its products as a data source, with a price ready to show', async () => {
    const items = await resolveDataSource(ctx(), 'commerce.products', { sort: 'price' })
    expect(items.map(item => [item.data.title, String(item.data.price).replace(/\s/g, ' '), item.data.sku])).toEqual([
      ['Mok', '€ 12,50', 'MOK'],
      ['Poster', 'vanaf € 15,00', '']
    ])
  })

  it('sorts every product by price, also beyond the first hundred', async () => {
    // The cheapest is the oldest of 102: it is not among the hundred newest.
    const cheap = await createEntry(ctx(), 'commerce-products', { data: { title: 'Sticker', slug: 'sticker', variants: [{ sku: 'STK', label: '', priceCents: 50, trackStock: false }] } })
    await publishEntry(ctx(), 'commerce-products', cheap.id, {})
    for (let index = 0; index < 100; index++) {
      const entry = await createEntry(ctx(), 'commerce-products', { data: { title: `Ding ${index}`, slug: `ding-${index}`, variants: [{ sku: `D${index}`, label: '', priceCents: 5000 + index, trackStock: false }] } })
      await publishEntry(ctx(), 'commerce-products', entry.id, {})
    }
    const items = await resolveDataSource(ctx(), 'commerce.products', { sort: 'price', limit: 2 })
    expect(items.map(item => item.data.title)).toEqual(['Sticker', 'Mok'])
  }, 60_000)

  it('keeps orders seven years (bookkeeping), then deletes them with their lines', async () => {
    const { kinds } = await getRetention(ctx())
    expect(kinds.find(kind => kind.key === 'commerce.orders')).toMatchObject({ days: 2557, minDays: 2557 })
    const now = new Date()
    const at = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000)
    const contactId = await findOrAddContact(ctx(), { email: 'ann@example.org' })
    const order = (number: string, createdAt: Date) => ({ number, status: 'paid' as const, contactId, name: 'Ann', shippingAddress: { line1: 'Kade 1', postalCode: '1011 AA', city: 'Amsterdam', country: 'NL' } as never, subtotalCents: 1000, totalCents: 1000, createdAt, expiresAt: createdAt, paidAt: createdAt })
    const [old] = await test.owner.insert(commerceOrders).values([order('2018-000001', at(2560)), order('2020-000001', at(2200))]).returning()
    await test.owner.insert(commerceOrderLines).values({ orderId: old!.id, position: 0, sku: 'X', title: 'X', unitCents: 1000, quantity: 1, totalCents: 1000 })
    expect(await purgeExpired(ctx(), now)).toMatchObject({ 'commerce.orders': 1 })
    expect((await test.owner.select().from(commerceOrders)).map(row => row.number)).toEqual(['2020-000001'])
    expect(await test.owner.$count(commerceOrderLines)).toBe(0)
  })

  it('keeps an order until its newest invoice is seven years old too, and takes the credit invoice with it', async () => {
    const now = new Date()
    const at = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000)
    const base = { status: 'paid' as const, contactId: await findOrAddContact(ctx(), { email: 'ann@example.org' }), name: 'Ann', shippingAddress: { line1: 'Kade 1', postalCode: '1011 AA', city: 'Amsterdam', country: 'NL' } as never, subtotalCents: 1000, totalCents: 1000, expiresAt: at(2600), paidAt: at(2600) }
    const [partly, whole] = await test.owner.insert(commerceOrders).values([{ ...base, number: '2019-000001', createdAt: at(2600) }, { ...base, number: '2019-000002', createdAt: at(2600) }]).returning()
    const invoice = { totalCents: 1000, vatCents: 174 }
    await test.owner.insert(commerceInvoices).values([
      { ...invoice, orderId: partly!.id, number: '2019-000001', kind: 'invoice', createdAt: at(2600) },
      { ...invoice, orderId: partly!.id, number: '2021-000001', kind: 'credit', credits: '2019-000001', totalCents: -500, createdAt: at(2000) },
      { ...invoice, orderId: whole!.id, number: '2019-000002', kind: 'invoice', createdAt: at(2600) }
    ])
    expect(await purgeExpired(ctx(), now)).toMatchObject({ 'commerce.orders': 1 })
    expect((await test.owner.select().from(commerceOrders)).map(row => row.number)).toEqual(['2019-000001'])
    expect(await test.owner.$count(commerceInvoices)).toBe(2)
  })

  it('deletes orders never paid after 90 days, never a paid or pending one (decision 27)', async () => {
    const { kinds } = await getRetention(ctx())
    expect(kinds.find(kind => kind.key === 'commerce.unpaid-orders')).toMatchObject({ days: 90, minDays: 30 })
    const now = new Date()
    const at = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000)
    const contactId = await findOrAddContact(ctx(), { email: 'ann@example.org' })
    const order = (number: string, status: 'paid' | 'pending' | 'expired' | 'failed', createdAt: Date) => ({ number, status, contactId, name: 'Ann', shippingAddress: { line1: 'Kade 1', postalCode: '1011 AA', city: 'Amsterdam', country: 'NL' } as never, subtotalCents: 1000, totalCents: 1000, createdAt, expiresAt: createdAt, paidAt: status === 'paid' ? createdAt : null })
    await test.owner.insert(commerceOrders).values([
      order('2026-000001', 'expired', at(100)),
      order('2026-000002', 'failed', at(100)),
      order('2026-000003', 'paid', at(100)),
      order('2026-000004', 'pending', at(100)),
      order('2026-000005', 'expired', at(10))
    ])
    expect(await purgeExpired(ctx(), now)).toMatchObject({ 'commerce.unpaid-orders': 2 })
    expect((await test.owner.select().from(commerceOrders)).map(row => row.number).sort()).toEqual(['2026-000003', '2026-000004', '2026-000005'])
  })

  it('hands over the orders of a customer by their contact, keeps the paid ones when asked to delete (bookkeeping law) and deletes those never paid', async () => {
    const paid = await order([{ sku: 'POS-S', quantity: 1 }])
    await report(paid.orderId, 'paid')
    const never = await order([{ sku: 'POS-S', quantity: 1 }])
    await report(never.orderId, 'failed')
    const waiting = await order([{ sku: 'POS-S', quantity: 1 }])
    const found = await findPersonalData(ctx(), { email: 'ANN@example.org' })
    expect(found.kinds.find(kind => kind.key === 'commerce.orders')!.records).toHaveLength(3)
    expect(found.kinds.find(kind => kind.key === 'commerce.orders')).toMatchObject({ erasable: true, keepReason: 'commerce.privacy.ordersKept', records: expect.arrayContaining([expect.objectContaining({ name: 'Ann de Vries', totalCents: 1500 + 495 })]) })
    // What was bought and the business details are in it.
    await test.owner.update(commerceOrders).set({ company: 'Ann Design', vatNumber: 'NL123456789B01' })
    const [record] = found.kinds.find(kind => kind.key === 'commerce.orders')!.records
    expect(record).toMatchObject({ lines: [{ sku: 'POS-S', quantity: 1, totalCents: 1500 }], shippingCents: 495, refundedCents: 0, locale: 'nl' })
    const business = await findPersonalData(ctx(), { email: 'ann@example.org' })
    expect(business.kinds.find(kind => kind.key === 'commerce.orders')!.records[0]).toMatchObject({ company: 'Ann Design', vatNumber: 'NL123456789B01' })
    // The failed order goes; the paid one and the one still waiting for its payment stay, and so does the contact.
    const erased = await erasePersonalData(ctx(), { email: 'ann@example.org' })
    expect(erased.deleted).toMatchObject({ 'commerce.orders': 1 })
    expect(erased.kept).toMatchObject({ 'commerce.orders': 2, 'contacts': 1 })
    expect((await test.owner.select({ id: commerceOrders.id }).from(commerceOrders)).map(row => row.id).sort()).toEqual([paid.orderId, waiting.orderId].sort())
  })

  it('lists a contact\'s orders for its panel on the People screen, to who may read orders (SHADE decision 0002 point 24.5)', async () => {
    const first = await order([{ sku: 'POS-S', quantity: 1 }])
    const second = await order([{ sku: 'POS-S', quantity: 1 }])
    await checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: 'bob@example.org', name: 'Bob', shippingAddress: address, locale: 'nl' }, { idempotencyKey: 'bob-panel' })
    const ann = await findOrAddContact(ctx(), { email: 'ann@example.org' })
    const route = commerce.server!.routes!.find(entry => entry.path === '/contacts/:id/orders')!
    const answer = await route.handler(ctx('editor'), { params: { id: ann }, query: {}, body: undefined, headers: {}, ip: null }) as { count: number, items: { id: string }[] }
    expect(answer.count).toBe(2)
    expect(answer.items.map(item => item.id).sort()).toEqual([first.orderId, second.orderId].sort())
    expect(await contactOrders(ctx(), 'not-an-id')).toEqual({ count: 0, items: [] })
    await expect(contactOrders(ctx('ai'), ann)).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('refuses a fourth unpaid order per email address and per IP, also when they come at once (security review S2)', async () => {
    const place = (email: string, ip: string | null, key = `cap-${Math.random()}`) =>
      checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email, name: 'Ann', shippingAddress: address, locale: 'nl' }, { idempotencyKey: key, ip })
    const first = await place('ann@example.org', '203.0.113.1', 'cap-first')
    await place('Ann@example.org', '203.0.113.2')
    await place('ann@example.org', null)
    // The address as typed, in other letters, from another IP: still the same customer.
    await expect(place('ANN@example.org', '203.0.113.3')).rejects.toMatchObject({ code: 'CONFLICT', key: 'commerce.errors.tooManyUnpaid' })
    // A retry of an order placed before still answers with that order.
    expect((await place('ann@example.org', '203.0.113.1', 'cap-first')).orderId).toBe(first.orderId)
    // The order's place among the unpaid orders is a hold (SHADE's holds, a quota per holder), held by the contact and
    // the IP's key for this cap only: not the address, nor a key another purpose would share.
    const [held] = await test.owner.select().from(tables.holds).where(and(eq(tables.holds.group, `order:${first.orderId}`), eq(tables.holds.resource, 'orders')))
    const ipKey = visitorKey(ctx(), 'commerce.unpaid', '203.0.113.1')!
    expect(held!.holders).toEqual([`contact:${await findOrAddContact(ctx(), { email: 'ann@example.org' })}`, `ip:${ipKey}`].sort())
    expect(ipKey).not.toBe(ctx().vault!.hash('203.0.113.1'))
    expect(held!.holders.join()).not.toContain('203.0.113.1')

    // Per IP, whatever the addresses.
    for (const email of ['bea@example.org', 'cas@example.org', 'dirk@example.org']) await place(email, '198.51.100.7')
    await expect(place('eva@example.org', '198.51.100.7')).rejects.toMatchObject({ code: 'CONFLICT', key: 'commerce.errors.tooManyUnpaid' })

    // A paid order, or one whose hold has lapsed, is no longer unpaid and open.
    await report(first.orderId, 'paid')
    await place('ann@example.org', '203.0.113.4')
    const bea = await test.owner.select({ id: commerceOrders.id }).from(commerceOrders).where(eq(commerceOrders.contactId, await findOrAddContact(ctx(), { email: 'bea@example.org' })))
    await test.owner.update(tables.holds).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(tables.holds.group, `order:${bea[0]!.id}`))
    await place('eva@example.org', '198.51.100.7')

    // Two at once with two unpaid already: only one gets through.
    await place('fien@example.org', '192.0.2.1')
    await place('fien@example.org', '192.0.2.2')
    const both = await Promise.allSettled([place('fien@example.org', '192.0.2.3'), place('fien@example.org', '192.0.2.4')])
    expect(both.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  })

  it('requires the terms when the shop says so, and ships only to its countries (decision 11)', async () => {
    await setModuleSettings(test.db, 'commerce', { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'], requireTerms: true })
    try {
      await expect(order([{ sku: 'POS-S', quantity: 1 }])).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'terms' }] })
      const placed = await checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: 'ann@example.org', name: 'Ann', shippingAddress: address, locale: 'nl', terms: 'Ik ga akkoord met de algemene voorwaarden.' }, { idempotencyKey: 'terms-required' })
      expect(placed.orderNumber).toBeTruthy()
      // Kept as proof by SHADE's terms acceptance (decision 0002 point 21.11): the text, for the order, goods.
      const [accepted] = await test.owner.select().from(tables.termsAcceptances).where(eq(tables.termsAcceptances.subjectId, placed.orderId))
      expect(accepted).toMatchObject({ owner: 'commerce', terms: 'checkout', text: 'Ik ga akkoord met de algemene voorwaarden.', subjectType: 'order', withdrawal: 'goods' })
    } finally {
      await setModuleSettings(test.db, 'commerce', { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'] })
    }
    const abroad = checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: 'ann@example.org', name: 'Ann', shippingAddress: { ...address, postalCode: '10001', country: 'US' as const }, locale: 'nl' }, { idempotencyKey: 'abroad' })
    await expect(abroad).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'shippingAddress.country' }] })
    // The postcode must be one of the country's (SHADE's locations, decision 0002 point 21.3).
    const german = checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: 'ann@example.org', name: 'Ann', shippingAddress: { ...address, postalCode: '10115' }, locale: 'nl' }, { idempotencyKey: 'postcode' })
    await expect(german).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'shippingAddress.postalCode' }] })
  })

  it('forgets the IP\'s key once an order is no longer unpaid: paid, failed, expired or cancelled (security review S2)', async () => {
    const place = (key: string) => checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: `${key}@example.org`, name: 'Ann', shippingAddress: address, locale: 'nl' }, { idempotencyKey: key, ip: '203.0.113.20' })
    // The order's unpaid-order hold: who holds it, and whether it still counts.
    const ipHashOf = async (id: string) => {
      const [held] = await test.owner.select().from(tables.holds).where(and(eq(tables.holds.group, `order:${id}`), eq(tables.holds.resource, 'orders')))
      return held!.holders.find(holder => holder.startsWith('ip:')) ?? null
    }
    const [paid, failed, expired] = [await place('paid'), await place('failed'), await place('expired')]
    expect(await ipHashOf(paid.orderId)).toEqual(expect.any(String))
    await report(paid.orderId, 'paid')
    await report(failed.orderId, 'canceled')
    await test.owner.update(commerceOrders).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(commerceOrders.id, expired.orderId))
    await releaseExpiredReservations(ctx())
    const cancelled = await place('cancelled')
    await updateOrderStatus(ctx(), cancelled.orderId, { status: 'cancelled' })
    const placed = [paid, failed, expired, cancelled]
    expect(await Promise.all(placed.map(order => ipHashOf(order.orderId)))).toEqual([null, null, null, null])
    expect((await Promise.all(placed.map(order => orderStatus(ctx(null), order.orderId)))).map(row => row.status)).toEqual(['paid', 'failed', 'expired', 'cancelled'])
  })

  it('asks for the shop\'s own terms text in the page\'s language, and keeps only a text it set (security review S9)', async () => {
    const terms = (termsTexts?: { language: string, text: string }[]) => setModuleSettings(test.db, 'commerce', { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'], requireTerms: true, ...(termsTexts ? { termsTexts } : {}) })
    const place = (text: string, key: string) => checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: `${key}@example.org`, name: 'Ann', shippingAddress: address, locale: 'nl', terms: text }, { idempotencyKey: key })
    const site = (others: { code: string, visible: boolean }[]) => test.owner.update(tables.settings).set({ values: { siteName: 'Voorbeeld', siteUrl: 'https://example.org', languages: { default: 'nl', others }, defaultSeo: { titleTemplate: '%s' } } as never })
    try {
      // The defaults: the module's own text in each of the site's languages.
      await site([{ code: 'en', visible: true }])
      await terms()
      expect((await viewCart(ctx(null), { locale: 'nl' })).termsText).toBe('Ik ga akkoord met de algemene voorwaarden.')
      expect((await viewCart(ctx(null), { locale: 'en' })).termsText).toBe('I agree to the terms and conditions.')
      // The shop's own, in each language; a page in another language gets the site's default language's.
      await terms([{ language: 'nl', text: 'Ik ken de voorwaarden van Voorbeeld.' }, { language: 'en', text: 'I know the terms of Voorbeeld.' }])
      expect((await viewCart(ctx(null), { locale: 'en' })).termsText).toBe('I know the terms of Voorbeeld.')
      expect((await viewCart(ctx(null), { locale: 'de' })).termsText).toBe('Ik ken de voorwaarden van Voorbeeld.')
      // Any of its languages is taken (a customer may switch); another text is refused, and the shop's text is kept.
      await expect(place('Ik ga akkoord met wat ik zelf schrijf.', 'own')).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'terms' }] })
      await expect(place('Ik ga akkoord met de algemene voorwaarden.', 'old')).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'terms' }] })
      const placed = await place('  I know the terms of Voorbeeld. ', 'english')
      const [row] = await test.owner.select().from(commerceOrders).where(eq(commerceOrders.id, placed.orderId))
      expect(row!.terms).toMatchObject({ text: 'I know the terms of Voorbeeld.' })
    } finally {
      await site([])
      await setModuleSettings(test.db, 'commerce', { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'] })
    }
  })

  it('sends the customer back to the order page in their language', async () => {
    await test.owner.update(tables.settings).set({ values: { siteName: 'Voorbeeld', siteUrl: 'https://example.org', languages: { default: 'nl', others: [{ code: 'en', visible: true }] }, defaultSeo: { titleTemplate: '%s' } } as never })
    try {
      const english = await checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: 'ann@example.org', name: 'Ann', shippingAddress: address, locale: 'en' }, { idempotencyKey: 'english' })
      expect(mollie.created.at(-1)!.redirectUrl).toBe(`https://example.org/en/bestelling?order=${english.orderId}`)
      const dutch = await order([{ sku: 'POS-S', quantity: 1 }])
      expect(mollie.created.at(-1)!.redirectUrl).toBe(`https://example.org/bestelling?order=${dutch.orderId}`)
    } finally {
      await test.owner.update(tables.settings).set({ values: { siteName: 'Voorbeeld', siteUrl: 'https://example.org', languages: { default: 'nl', others: [] }, defaultSeo: { titleTemplate: '%s' } } as never })
    }
  })

  it('refuses to publish a product with a SKU another product sells, or twice in itself', async () => {
    const copy = await createEntry(ctx(), 'commerce-products', { data: { title: 'Mok 2', slug: 'mok-2', variants: [{ sku: 'MOK', label: '', priceCents: 900 }] } })
    await expect(publishEntry(ctx(), 'commerce-products', copy.id, {})).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'data.variants.0.sku', message: 'Another product already sells this SKU: Mok' }] })
    const twice = await createEntry(ctx(), 'commerce-products', { data: { title: 'Dubbel', slug: 'dubbel', variants: [{ sku: 'DUO', label: 'A', priceCents: 900 }, { sku: 'DUO', label: 'B', priceCents: 900 }] } })
    await expect(publishEntry(ctx(), 'commerce-products', twice.id, {})).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'data.variants.1.sku' }] })
    // Publishing the mug again with its own SKU is fine.
    const mug = (await test.owner.select().from(commerceProducts)).find(row => row.slug === 'mok')!
    await expect(publishEntry(ctx(), 'commerce-products', mug.id, {})).resolves.toBeTruthy()
  })

  it('publishes only one of two products that sell one SKU, published at the same moment (concurrency pass C2)', async () => {
    const [kop, beker] = await Promise.all(['Kop', 'Beker'].map(title =>
      createEntry(ctx(), 'commerce-products', { data: { title, slug: `samen-${title.toLowerCase()}`, variants: [{ sku: 'SAMEN', label: '', priceCents: 900, trackStock: true }] } })))
    const results = await Promise.allSettled([kop!, beker!].map(entry => publishEntry(ctx(), 'commerce-products', entry.id, {})))
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: 'VALIDATION', issues: [{ path: 'data.variants.0.sku' }] } })
  })

  it('cancels the payment at Mollie with the order, emails when shipped, and counts what is to ship (decision 12)', async () => {
    const pending = await order([{ sku: 'POS-S', quantity: 1 }])
    await updateOrderStatus(ctx(), pending.orderId, { status: 'cancelled' })
    expect(mollie.cancelled).toHaveLength(1)
    expect((await test.owner.select().from(paymentsPayments).where(eq(paymentsPayments.reference, pending.orderId)))[0]?.status).toBe('canceled')

    const paid = await order([{ sku: 'POS-L', quantity: 1 }])
    await report(paid.orderId, 'paid')
    expect(await toShipCount(ctx('editor'))).toEqual({ count: 1 })
    await expect(toShipCount(ctx('ai'))).rejects.toMatchObject({ code: 'FORBIDDEN' })
    // The dashboard's list: the same order, with its number, customer and total.
    expect(await ordersToShip(ctx('editor'))).toMatchObject({ count: 1, items: [{ id: paid.orderId, name: 'Ann de Vries', totalCents: expect.any(Number) }] })
    await expect(ordersToShip(ctx('ai'))).rejects.toMatchObject({ code: 'FORBIDDEN' })
    // SHADE's Inbox: the order by its number, the customer under it.
    expect((await ordersToShipInbox(ctx('editor'))).items).toEqual([{ id: paid.orderId, title: expect.any(String), detail: 'Ann de Vries', at: expect.any(String), to: `/plugins/commerce/orders?status=paid&order=${paid.orderId}` }])
    await expect(ordersToShipInbox(ctx('ai'))).rejects.toMatchObject({ code: 'FORBIDDEN' })
    // SHADE's search palette: by number, name or email, opening the list searched for that order.
    const number = (await getOrder(ctx(), paid.orderId)).number
    const found = { id: paid.orderId, title: number, detail: 'Ann de Vries', to: `/plugins/commerce/orders?search=${encodeURIComponent(number)}&order=${paid.orderId}` }
    expect((await searchOrders(ctx('editor'), { q: number })).items).toEqual([found])
    expect((await searchOrders(ctx('editor'), { q: 'de vries' })).items).toContainEqual(found)
    expect((await searchOrders(ctx('editor'), { q: 'ANN@example' })).items).toContainEqual(found)
    expect((await searchOrders(ctx('editor'), { q: 'nobody-by-this-name' })).items).toEqual([])
    await expect(searchOrders(ctx('editor'), { q: 'a' })).rejects.toMatchObject({ code: 'VALIDATION' })
    await expect(searchOrders(ctx('ai'), { q: number })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await deliver()
    sent = []
    const shipped = await updateOrderStatus(ctx(), paid.orderId, { status: 'fulfilled' })
    expect(shipped.providerPaymentId).toMatch(/^tr_/)
    await deliver()
    expect(sent).toMatchObject([{ to: ['ann@example.org'], subject: `Je bestelling ${shipped.number} is onderweg` }])
    expect(sent[0]!.text).toContain('Voorbeeldstraat 1')
    expect(await toShipCount(ctx())).toEqual({ count: 0 })
    expect(await ordersToShip(ctx())).toEqual({ count: 0, items: [] })
    expect(await ordersToShipInbox(ctx())).toEqual({ items: [] })
  })

  it('charges a country its own shipping when the shop sets one', async () => {
    await setModuleSettings(test.db, 'commerce', { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'], shippingCountries: [{ country: 'NL' }, { country: 'BE', cents: 995 }] })
    try {
      const belgium = await checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: 'ann@example.org', name: 'Ann', shippingAddress: { ...address, postalCode: '1000', country: 'BE' }, locale: 'nl' }, { idempotencyKey: 'belgium-1' })
      const netherlands = await order([{ sku: 'POS-S', quantity: 1 }])
      const rows = await test.owner.select().from(commerceOrders)
      expect(rows.find(row => row.id === belgium.orderId)?.shippingCents).toBe(995)
      expect(rows.find(row => row.id === netherlands.orderId)?.shippingCents).toBe(495)
    } finally {
      await setModuleSettings(test.db, 'commerce', { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'] })
    }
  })

  it('adds the weight surcharge of the parcel to the shipping (decision 0017)', async () => {
    const heavy = await createEntry(ctx(), 'commerce-products', { data: { title: 'Bank', slug: 'bank', variants: [{ sku: 'BANK', label: '', priceCents: 2000, trackStock: false, weightGrams: 3000 }] } })
    await publishEntry(ctx(), 'commerce-products', heavy.id, {})
    await setModuleSettings(test.db, 'commerce', { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'], shippingWeights: [{ fromGrams: 5000, cents: 700 }] })
    try {
      // One bench weighs 3 kg (under the band), two weigh 6 kg; the poster weighs nothing.
      const one = await order([{ sku: 'BANK', quantity: 1 }, { sku: 'POS-S', quantity: 1 }])
      const two = await order([{ sku: 'BANK', quantity: 2 }])
      const rows = await test.owner.select().from(commerceOrders)
      expect(rows.find(row => row.id === one.orderId)?.shippingCents).toBe(495)
      expect(rows.find(row => row.id === two.orderId)?.shippingCents).toBe(495 + 700)
    } finally {
      await setModuleSettings(test.db, 'commerce', { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'] })
    }
  })

  it('charges the VAT of the delivery country with One-Stop-Shop, and none to a business abroad (decision 0017)', async () => {
    const settings = { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'] }
    await setModuleSettings(test.db, 'commerce', { ...settings, oss: true, businessCustomers: true })
    try {
      const germany = { ...address, postalCode: '10115', country: 'DE' as const }
      // A consumer in Germany: the same price, German VAT in it (the poster's 9% becomes 7%).
      const consumer = await checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: 'ann@example.org', name: 'Ann', shippingAddress: germany, locale: 'en' }, { idempotencyKey: 'oss-1' })
      // A German business: the price without Dutch VAT, and no VAT (reverse charge).
      const business = await checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: 'inkoop@firma.de', name: 'Bert', shippingAddress: germany, locale: 'en', business: { company: 'Firma GmbH', vatNumber: 'de 123 456 789' } }, { idempotencyKey: 'rc-1' })
      const { items } = await listOrders(ctx(), {})
      const oss = items.find(order => order.id === consumer.orderId)!
      expect(oss).toMatchObject({ totalCents: 1500 + 495, vatCountry: 'DE', reverseCharge: false, lines: [{ vatRate: 7 }] })
      expect(oss.vat.map(line => line.rate)).toEqual([7])
      const rc = items.find(order => order.id === business.orderId)!
      expect(rc).toMatchObject({ reverseCharge: true, vatCountry: 'NL', company: 'Firma GmbH', vatNumber: 'DE123456789', vatCents: 0, vat: [], lines: [{ unitCents: 1376, vatRate: 0 }] })
      // The confirmation says so, for the bookkeeping.
      sent = []
      await report(business.orderId, 'paid')
      await deliver()
      expect(sent[0]!.text).toContain('VAT reverse-charged (Article 196 VAT Directive): Firma GmbH, VAT number DE123456789')
      // A number that is not the delivery country's is refused, not silently charged VAT.
      await expect(checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: 'x@firma.de', name: 'X', shippingAddress: germany, business: { company: 'X', vatNumber: 'BE0123456789' } }, { idempotencyKey: 'rc-2' }))
        .rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'business.vatNumber' }] })
    } finally {
      await setModuleSettings(test.db, 'commerce', settings)
    }
  })

  it('knows VAT for every EU country, ships only to its shipping countries, and exports at 0% (K3)', async () => {
    const settings = { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'] }
    const czechia = { ...address, postalCode: '110 00', country: 'CZ' as const }
    // Czechia is not among the default shipping countries.
    await expect(checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: 'ann@example.org', name: 'Ann', shippingAddress: czechia }, { idempotencyKey: 'cz-0' }))
      .rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'shippingAddress.country' }] })
    await setModuleSettings(test.db, 'commerce', { ...settings, oss: true, businessCustomers: true, shippingCountries: [{ country: 'NL' }, { country: 'CZ' }, { country: 'US', cents: 1995 }] })
    try {
      // A consumer in Czechia with One-Stop-Shop: the same price, the Czech reduced rate in it.
      const consumer = await checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: 'ann@example.org', name: 'Ann', shippingAddress: czechia, locale: 'en' }, { idempotencyKey: 'cz-1' })
      // A customer in the United States: the price without Dutch VAT (the poster's 9%, shipping in proportion), at 0%.
      const us = { ...address, postalCode: '10001', country: 'US' as const }
      const exported = await checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: 'bob@example.com', name: 'Bob', shippingAddress: us, locale: 'en' }, { idempotencyKey: 'us-1' })
      // A business outside the EU needs no EU VAT number, and is not reverse-charged.
      const business = await checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: 'buy@firm.com', name: 'Cy', shippingAddress: us, locale: 'en', business: { company: 'Firm Inc', vatNumber: '12-3456789' } }, { idempotencyKey: 'us-2' })
      const { items } = await listOrders(ctx(), {})
      expect(items.find(order => order.id === consumer.orderId)).toMatchObject({ totalCents: 1500 + 495, vatCountry: 'CZ', lines: [{ vatRate: 12 }] })
      const exportOrder = items.find(order => order.id === exported.orderId)!
      expect(exportOrder).toMatchObject({ vatCountry: 'US', reverseCharge: false, vatCents: 0, lines: [{ unitCents: 1376, vatRate: 0 }], shippingCents: 1830, totalCents: 1376 + 1830 })
      expect(exportOrder.vat).toEqual([{ rate: 0, grossCents: 1376 + 1830, vatCents: 0 }])
      expect(items.find(order => order.id === business.orderId)).toMatchObject({ vatCountry: 'US', reverseCharge: false, company: 'Firm Inc', vatCents: 0 })
      // The confirmation says it is an export.
      sent = []
      await report(exported.orderId, 'paid')
      await deliver()
      expect(sent[0]!.text).toContain('Export outside the EU: 0% VAT (Article 146 VAT Directive)')
    } finally {
      await setModuleSettings(test.db, 'commerce', settings)
    }
  })
})
