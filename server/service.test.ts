import { fileURLToPath } from 'node:url'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import commerce from '../plugin'
import { commerceCarts, commerceInvoices, commerceOrderLines, commerceOrders, commerceReservations, commerceStock } from './commerce.sql'
import { invoiceFile } from './invoices'
import { changeCart, checkoutCart, productForCart, viewCart } from './cart'
import { CartAnswer, CartCheckoutAnswer, ProductAnswer } from '../shared/schema'
import {
  createEntry,
  deliverMissedPaymentStatuses,
  erasePersonalData,
  findPersonalData,
  getRetention,
  handlePaymentWebhook,
  listAudit,
  listPayments,
  publishEntry,
  purgeExpired,
  resolveDataSource,
  tables,
  updateEmailSettings
} from '@shadestack/plugin-sdk/testing'
import { SYSTEM_ACTOR_ID, type PaymentStatus, type ServiceContext } from '@shadestack/plugin-sdk/server'
import {
  TEST_DATABASE_URL,
  builtinCollections,
  clearCollections,
  createTestDatabase,
  createVault,
  loadPlugins,
  noopHooks,
  registerCollectionActions,
  registerCollections,
  pluginContext,
  resetPermissions,
  setPluginSwitch,
  type EmailDriver,
  type PaymentProvider,
  type TestDatabase
} from '@shadestack/plugin-sdk/testing'
import { categories, products } from '../shared/collections'
import { cartLines, checkout, getStockLevels, shippingCents, listOrders, orderStatus, refundOrder, releaseExpiredReservations, setStock, toShipCount, updateOrderStatus } from './service'
import { commerceProducts } from './collections.generated.sql'

const pluginsDir = fileURLToPath(new URL('../..', import.meta.url))
const address = { line1: 'Voorbeeldstraat 1', postalCode: '1011 AB', city: 'Amsterdam', country: 'NL' as const }

describe.skipIf(!TEST_DATABASE_URL)('commerce', () => {
  let test: TestDatabase
  let sent: Parameters<EmailDriver['send']>[0][]
  /** The channels of the messages between containers: live updates (decision 0010 point 24). */
  let published: string[]
  let provider: ReturnType<typeof fakeProvider>

  /** A payment provider in memory: tests set what "Mollie" reports. */
  function fakeProvider() {
    const remote = new Map<string, { status: PaymentStatus, amountCents: number, currency: string }>()
    const refunds: number[] = []
    const cancelled: string[] = []
    const value: PaymentProvider = {
      name: 'mollie',
      mode: 'test',
      createPayment: async (input) => {
        const id = `tr_${remote.size + 1}abcd`
        remote.set(id, { status: 'open', amountCents: input.amountCents, currency: 'EUR' })
        return { providerPaymentId: id, checkoutUrl: `https://mollie.test/${id}?back=${encodeURIComponent(input.redirectUrl)}` }
      },
      getPayment: async id => remote.get(id)!,
      cancel: async (id) => {
        cancelled.push(id)
        remote.set(id, { ...remote.get(id)!, status: 'canceled' })
        return { status: 'canceled' as const }
      },
      refund: async (_id, amountCents) => {
        // Takes a moment, like a real call, so refunds started together really overlap.
        await new Promise(resolve => setTimeout(resolve, 20))
        refunds.push(amountCents)
        return { providerRefundId: 're_1' }
      },
      parseWebhook: ({ rawBody }) => ({ providerPaymentId: new URLSearchParams(rawBody).get('id')! })
    }
    return { value, remote, refunds, cancelled }
  }

  beforeAll(async () => {
    registerCollections([...builtinCollections, categories, products])
    registerCollectionActions([...builtinCollections, categories, products])
    test = await createTestDatabase()
    await loadPlugins([commerce], { db: test.db, migrate: true, pluginsDir })
    setPluginSwitch(['commerce'], ['commerce'])
    await test.db.insert(tables.settings).values({
      id: 1,
      values: { siteName: 'Voorbeeld', siteUrl: 'https://example.org', languages: { default: 'nl', others: [] }, defaultSeo: { titleTemplate: '%s' } } as never
    })
    await updateEmailSettings(ctx(), { driver: 'smtp', fromName: 'Voorbeeld', fromAddress: 'winkel@voorbeeld.test', smtp: { host: 'smtp.voorbeeld.test', port: 587, secure: false, username: '' } })
    await test.db.insert(tables.plugins).values({ name: 'commerce', enabled: true, settings: { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'] } })
    // Two products: a mug with tracked stock (no rate set: standard 21% VAT), a poster in two sizes without, at 9%.
    const mug = await createEntry(ctx(), 'commerce-products', { data: { title: 'Mok', slug: 'mok', variants: [{ sku: 'MOK', label: '', priceCents: 1250, trackStock: true }] } })
    await publishEntry(ctx(), 'commerce-products', mug.id, {})
    const poster = await createEntry(ctx(), 'commerce-products', { data: { title: 'Poster', slug: 'poster', vatRate: '9', variants: [{ sku: 'POS-S', label: 'Klein', priceCents: 1500, trackStock: false }, { sku: 'POS-L', label: 'Groot', priceCents: 2500, trackStock: false }] } })
    await publishEntry(ctx(), 'commerce-products', poster.id, {})
    const draft = await createEntry(ctx(), 'commerce-products', { data: { title: 'Geheim', slug: 'geheim', variants: [{ sku: 'SECRET', priceCents: 100 }] } })
    void draft
    // A fresh database, migrations and products: more than the default 10 seconds on a busy machine.
  }, 60_000)
  afterAll(async () => {
    setPluginSwitch([], [])
    clearCollections()
    resetPermissions()
    await test.drop()
  })
  beforeEach(async () => {
    sent = []
    published = []
    provider = fakeProvider()
    await test.db.delete(commerceReservations)
    await test.db.delete(commerceOrderLines)
    await test.db.delete(commerceOrders)
    await test.db.delete(tables.payments)
    await test.db.delete(commerceStock)
    await test.db.insert(commerceStock).values({ sku: 'MOK', onHand: 3, reserved: 0 })
  })

  // As core calls the plugin: its code reads its own settings only on such a context (decision 0008).
  function ctx(role: 'admin' | 'editor' | 'ai' | null = 'admin'): ServiceContext {
    return pluginContext({
      db: test.db,
      actor: role ? { id: SYSTEM_ACTOR_ID, role, name: 'CLI' } : null,
      via: role ? 'admin' : 'api',
      get files(): never {
        throw new Error('unused')
      },
      rebuild: { request: () => {}, flush: async () => {} },
      hooks: noopHooks,
      vault: createVault('a-test-secret-that-is-long-enough-to-use'),
      apiUrl: 'https://admin.example.org',
      mail: { send: async message => void sent.push(message) },
      messages: { publish: async channel => void published.push(channel), subscribe: async () => async () => {} },
      ...(provider ? { payments: provider.value } : {})
    }, 'commerce')
  }

  const order = (lines: { sku: string, quantity: number }[], key = `key-${Math.random()}`) =>
    checkout(ctx(null), { lines, email: 'ann@example.org', name: 'Ann de Vries', shippingAddress: address, locale: 'nl' }, { idempotencyKey: key })
  const stock = async () => (await test.db.select().from(commerceStock)).find(row => row.sku === 'MOK')!
  /** "Mollie" reports a status for the order's payment, and calls the webhook. */
  async function report(orderId: string, status: PaymentStatus, amountCents?: number) {
    const [payment] = await test.db.select().from(tables.payments).where((await import('drizzle-orm')).eq(tables.payments.reference, orderId))
    const remote = provider.remote.get(payment!.providerPaymentId!)!
    provider.remote.set(payment!.providerPaymentId!, { ...remote, status, ...(amountCents ? { amountCents } : {}) })
    await handlePaymentWebhook(ctx(null), { rawBody: `id=${payment!.providerPaymentId}`, headers: {} })
  }

  it('turns a cart into an order with the server\'s prices, reserves stock and starts the payment', async () => {
    const result = await order([{ sku: 'MOK', quantity: 2 }, { sku: 'POS-L', quantity: 1 }, { sku: 'MOK', quantity: 1 }], 'retry-me')
    expect(result.orderNumber).toMatch(/^\d{4}-000001$/)
    expect(result.checkoutUrl).toContain(encodeURIComponent(`https://example.org/bestelling?order=${result.orderId}`))

    const [row] = await test.db.select().from(commerceOrders)
    expect(row!.terms).toBeNull() // no terms box ticked in this cart
    expect(row).toMatchObject({ status: 'pending', subtotalCents: 3 * 1250 + 2500, shippingCents: 495, totalCents: 3 * 1250 + 2500 + 495 })
    const lines = await test.db.select().from(commerceOrderLines)
    expect(lines.map(line => [line.sku, line.quantity, line.title, line.vatRate])).toEqual([['MOK', 3, 'Mok', 21], ['POS-L', 1, 'Poster — Groot', 9]])
    // Prices include VAT; shipping (495) is split 297/198 by the goods at each rate (3750 at 21%, 2500 at 9%).
    expect(row).toMatchObject({ vatCents: 702 + 223, vat: [{ rate: 21, grossCents: 4047, vatCents: 702 }, { rate: 9, grossCents: 2698, vatCents: 223 }] })
    expect(await stock()).toMatchObject({ onHand: 3, reserved: 3 })

    // A retry with the same key is the same order and payment.
    expect(await order([{ sku: 'MOK', quantity: 1 }], 'retry-me')).toEqual(result)
    expect(await test.db.select().from(commerceOrders)).toHaveLength(1)
    expect(await orderStatus(ctx(null), result.orderId)).toEqual({ number: result.orderNumber, status: 'pending' })
  })

  it('refuses unknown, unpublished and sold-out items without reserving anything', async () => {
    const issues = await order([{ sku: 'NOPE', quantity: 1 }, { sku: 'SECRET', quantity: 1 }]).catch((error: { issues: { path: string }[] }) => error.issues.map(issue => issue.path))
    expect(issues).toEqual(['lines.0.sku', 'lines.1.sku'])
    await expect(order([{ sku: 'MOK', quantity: 4 }])).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await stock()).toMatchObject({ reserved: 0 })
    expect(await test.db.select().from(commerceOrders)).toHaveLength(0)
  })

  it('never sells the last one twice', async () => {
    await test.db.update(commerceStock).set({ onHand: 1 })
    const results = await Promise.allSettled(Array.from({ length: 4 }, () => order([{ sku: 'MOK', quantity: 1 }])))
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(await stock()).toMatchObject({ onHand: 1, reserved: 1 })
  })

  it('tells other systems about its orders: placed, paid, cancelled, refunded (webhooks, decision 0010 point 20)', async () => {
    await test.db.delete(tables.webhookEndpoints)
    const vault = createVault('a-test-secret-that-is-long-enough-to-use')
    await test.db.insert(tables.webhookEndpoints).values({ url: 'https://books.example/in', events: ['commerce.order.created', 'commerce.order.paid', 'commerce.order.cancelled', 'commerce.order.refunded'], secretSealed: vault.seal('whsec_c2VjcmV0') })
    const events = async () => (await test.db.select().from(tables.webhookDeliveries).orderBy(tables.webhookDeliveries.createdAt)).map(row => ({ event: row.event, data: row.payload as Record<string, unknown> }))
    // Optional and off until an admin switches it on: nothing is sent.
    await order([{ sku: 'MOK', quantity: 1 }])
    expect(await events()).toEqual([])
    await test.db.insert(tables.pluginCapabilities).values({ plugin: 'commerce', capability: 'webhooks', state: 'active', params: {} })
    const { orderId } = await order([{ sku: 'MOK', quantity: 1 }])
    await report(orderId, 'paid')
    await refundOrder(ctx(), orderId, { amountCents: 500 })
    const cancelled = await order([{ sku: 'MOK', quantity: 1 }])
    await report(cancelled.orderId, 'canceled')
    const sent = await events()
    expect(sent.map(entry => entry.event)).toEqual(['commerce.order.created', 'commerce.order.paid', 'commerce.order.refunded', 'commerce.order.created', 'commerce.order.cancelled'])
    // What a bookkeeping or warehouse system needs: who, where, what and the money.
    expect(sent[1]!.data).toMatchObject({ id: orderId, status: 'paid', email: 'ann@example.org', name: 'Ann de Vries', currency: 'EUR', totalCents: expect.any(Number), lines: [{ sku: 'MOK', quantity: 1 }], paidAfterCancel: false })
    expect(sent[2]!.data).toMatchObject({ id: orderId, amountCents: 500, refundedCents: 500 })
    expect(sent[4]!.data).toMatchObject({ id: cancelled.orderId, status: 'failed' })
    await test.db.delete(tables.webhookEndpoints)
    await test.db.delete(tables.pluginCapabilities)
  })

  it('tells the pages that show an order\'s status when it changes, once it is saved (live, decision 0010 point 24)', async () => {
    const { orderId } = await order([{ sku: 'MOK', quantity: 1 }])
    expect(published).toEqual([])
    await report(orderId, 'paid')
    expect(published).toEqual([`live:commerce:order:${orderId}`])
    // A report that changes nothing tells no one.
    await report(orderId, 'paid')
    expect(published).toHaveLength(1)
    await refundOrder(ctx(), orderId, {})
    const lapsed = await order([{ sku: 'MOK', quantity: 1 }])
    await releaseExpiredReservations(ctx(), new Date(Date.now() + 31 * 60_000))
    expect(published).toEqual([`live:commerce:order:${orderId}`, `live:commerce:order:${orderId}`, `live:commerce:order:${lapsed.orderId}`])
    // The status route names that topic for the page that asks with the order's id.
    const route = commerce.server!.routes!.find(entry => entry.path === '/order-status')!
    expect(route.live!({ params: {}, query: { order: orderId.toUpperCase() }, body: undefined, headers: {}, ip: null })).toBe(`order:${orderId}`)
    expect(route.live!({ params: {}, query: { order: 'not-an-id' }, body: undefined, headers: {}, ip: null })).toBeNull()
  })

  it('makes an invoice when an order is paid, numbered without gaps, attached to the customer\'s email, and a credit invoice for a refund', async () => {
    await test.db.update(tables.plugins).set({ settings: { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'], invoiceSeller: 'Voorbeeld B.V.\nVoorbeeldstraat 1\n1011 AB Amsterdam', kvkNumber: '12345678', sellerVatNumber: 'NL123456789B01' } }).where(eq(tables.plugins.name, 'commerce'))
    const pdfText = (content: string) => new TextDecoder('latin1').decode(Uint8Array.from(atob(content), char => char.charCodeAt(0)))
    // An order never paid gets no invoice; the next one paid gets the next number.
    const unpaid = await order([{ sku: 'MOK', quantity: 1 }])
    await report(unpaid.orderId, 'canceled')
    const { orderId } = await order([{ sku: 'MOK', quantity: 2 }])
    await report(orderId, 'paid')
    const second = await order([{ sku: 'POS-L', quantity: 1 }])
    await report(second.orderId, 'paid')
    const invoices = await test.db.select().from(commerceInvoices).orderBy(commerceInvoices.number)
    expect(invoices.map(row => [row.orderId, row.kind])).toEqual([[orderId, 'invoice'], [second.orderId, 'invoice']])
    const [first, next] = invoices.map(row => row.number)
    expect(first).toMatch(/^\d{4}-\d{4}$/)
    expect(Number(next!.slice(5))).toBe(Number(first!.slice(5)) + 1)
    // Paid again (Mollie tells twice): still one invoice.
    await report(orderId, 'paid')
    expect(await test.db.select().from(commerceInvoices).where(eq(commerceInvoices.orderId, orderId))).toHaveLength(1)
    // The customer's email carries it; it says who sells and what, with the VAT.
    const mail = sent.find(message => message.to.includes('ann@example.org') && message.attachments?.length)!
    expect(mail.text).toContain(`Je factuur ${first} zit in de bijlage.`)
    expect(mail.attachments).toMatchObject([{ filename: `factuur-${first}.pdf`, contentType: 'application/pdf' }])
    const pdf = pdfText(mail.attachments![0]!.content)
    expect(pdf.startsWith('%PDF-1.4')).toBe(true)
    for (const text of ['(Factuur)', `(${first})`, '(Voorbeeld B.V.)', '(KvK 12345678)', '(Btw-nummer NL123456789B01)', '(Ann de Vries)', '(Mok)', '(Verzending)', '(21%)', '(Totaal)']) expect(pdf).toContain(text)
    // Kept in the shop's private files; the team downloads it, with orders.read.
    const listed = (await listOrders(ctx(), {})).items.find(item => item.id === orderId)!
    expect(listed.invoices).toMatchObject([{ number: first, kind: 'invoice', totalCents: listed.totalCents }])
    const file = await invoiceFile(ctx('editor'), orderId, listed.invoices[0]!.id)
    expect(file).toMatchObject({ number: first, kind: 'invoice' })
    await expect(invoiceFile(ctx(null), orderId, listed.invoices[0]!.id)).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    await expect(invoiceFile(ctx(), second.orderId, listed.invoices[0]!.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(await test.db.select({ key: tables.pluginFileData.key }).from(tables.pluginFileData).where(eq(tables.pluginFileData.key, `invoices/${first}.pdf`))).toHaveLength(1)

    // A part refund: a credit invoice for that amount, naming the invoice, emailed.
    sent = []
    await refundOrder(ctx(), orderId, { amountCents: 1000 })
    const [credit] = await test.db.select().from(commerceInvoices).where(and(eq(commerceInvoices.orderId, orderId), eq(commerceInvoices.kind, 'credit')))
    expect(credit).toMatchObject({ credits: first, totalCents: -1000 })
    // 21% of €10 including VAT is €1,74 VAT.
    expect(credit!.vatCents).toBe(-174)
    expect(sent.map(message => message.subject)).toEqual([expect.stringMatching(/^Terugbetaling van bestelling/)])
    expect(sent[0]!.attachments).toMatchObject([{ filename: `creditfactuur-${credit!.number}.pdf` }])
    const creditPdf = pdfText(sent[0]!.attachments![0]!.content)
    for (const text of ['(Creditfactuur)', `(${first})`, '(\\200\\240-10,00)']) expect(creditPdf).toContain(text)
    // In the person's data, kept with the orders.
    const found = await findPersonalData(ctx(), { email: 'ann@example.org' })
    expect(JSON.stringify(found)).toContain(credit!.number)
  })

  it('takes the stock when paid, once, and emails the customer and the shop', async () => {
    const { orderId } = await order([{ sku: 'MOK', quantity: 2 }])
    await report(orderId, 'paid')
    await report(orderId, 'paid')
    expect(await stock()).toMatchObject({ onHand: 1, reserved: 0 })
    expect((await orderStatus(ctx(null), orderId)).status).toBe('paid')
    expect(sent.map(message => message.to)).toEqual([['ann@example.org'], ['winkel@voorbeeld.test']])
    expect(sent[0]!.subject).toMatch(/^Je bestelling \d{4}-\d{6} bij Voorbeeld$/)
    expect(sent[0]!.text).toContain('2 × Mok')
    // 2500 for the mugs plus 495 shipping, all at 21%: VAT 520 (decision 0018).
    expect(sent[0]!.text).toMatch(/waarvan btw 21%: €\s5,20/)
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
    expect(sent.map(message => message.to)).toEqual([['ann@example.org'], ['winkel@voorbeeld.test']])
    // The site is Dutch, so the shop hears it in Dutch (decision 0018).
    expect(sent[1]!.text).toContain('BETAALD NA ANNULERING')
  })

  it('hears about a payment made while the shop was off once it is on again', async () => {
    const paid = await order([{ sku: 'MOK', quantity: 1 }])
    setPluginSwitch(['commerce'], [])
    await report(paid.orderId, 'paid')
    // Off: the shop is not told, so the order is still waiting.
    expect((await test.db.select().from(commerceOrders)).find(row => row.id === paid.orderId)).toMatchObject({ status: 'pending' })
    sent = []
    setPluginSwitch(['commerce'], ['commerce'])
    expect(await deliverMissedPaymentStatuses(ctx(), 'commerce')).toBe(1)
    expect((await listOrders(ctx(), { search: '' })).items.find(item => item.id === paid.orderId)).toMatchObject({ status: 'paid' })
    expect(sent.map(message => message.to)).toEqual([['ann@example.org'], ['winkel@voorbeeld.test']])
    // Nothing left to pass on.
    expect(await deliverMissedPaymentStatuses(ctx(), 'commerce')).toBe(0)
  })

  it('lets the business ship, cancel and refund, with their permissions', async () => {
    const paid = await order([{ sku: 'POS-S', quantity: 2 }])
    await report(paid.orderId, 'paid')
    await expect(listOrders(ctx('ai'), {})).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect((await listOrders(ctx('editor'), { search: 'de vries' })).total).toBe(1)

    await expect(updateOrderStatus(ctx('editor'), paid.orderId, { status: 'cancelled' })).rejects.toMatchObject({ code: 'CONFLICT' })
    expect((await updateOrderStatus(ctx('editor'), paid.orderId, { status: 'fulfilled' })).status).toBe('fulfilled')
    expect((await refundOrder(ctx('editor'), paid.orderId, { amountCents: 1000 })).refundedCents).toBe(1000)
    const refunded = await refundOrder(ctx('editor'), paid.orderId, {})
    expect(refunded).toMatchObject({ status: 'refunded', refundedCents: 2 * 1500 + 495 })
    expect(provider.refunds).toEqual([1000, 2 * 1500 + 495 - 1000])

    const pending = await order([{ sku: 'MOK', quantity: 1 }])
    expect((await updateOrderStatus(ctx('editor'), pending.orderId, { status: 'cancelled' })).status).toBe('cancelled')
    expect(await stock()).toMatchObject({ reserved: 0 })
  })

  it('records refunds of one order made at the same moment', async () => {
    const paid = await order([{ sku: 'POS-S', quantity: 2 }])
    await report(paid.orderId, 'paid')
    const before = provider.refunds.length
    // Two partial refunds at once: both reach Mollie, and the order and the payment record both.
    await Promise.all([
      refundOrder(ctx('editor'), paid.orderId, { amountCents: 1000 }),
      refundOrder(ctx('editor'), paid.orderId, { amountCents: 500 })
    ])
    // Two "refund the rest" at once: one refunds what is left, the other finds nothing left to refund.
    const results = await Promise.allSettled([refundOrder(ctx('editor'), paid.orderId, {}), refundOrder(ctx('editor'), paid.orderId, {})])
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(provider.refunds.slice(before)).toHaveLength(3)
    const total = 2 * 1500 + 495
    expect((await listOrders(ctx(), { search: '' })).items.find(item => item.id === paid.orderId)).toMatchObject({ status: 'refunded', refundedCents: total })
  })

  it('sets stock, never below what is reserved, and tells visitors only roughly how much is left', async () => {
    await order([{ sku: 'MOK', quantity: 2 }])
    await expect(setStock(ctx('editor'), 'MOK', { onHand: 1 })).rejects.toMatchObject({ code: 'VALIDATION' })
    expect(await setStock(ctx('editor'), 'MOK', { onHand: 4 })).toEqual({ sku: 'MOK', onHand: 4, reserved: 2 })
    expect(await getStockLevels(ctx(null), ['MOK', 'POS-S', 'NOPE'])).toEqual([
      { sku: 'MOK', availability: 'low' },
      { sku: 'POS-S', availability: 'untracked' },
      { sku: 'NOPE', availability: 'untracked' }
    ])
  })

  it('prices a cart at the current prices, leaving out what is no longer sold', async () => {
    expect(await cartLines(ctx(null), ['POS-L', 'SECRET', 'MOK'])).toEqual([
      { sku: 'POS-L', title: 'Poster — Groot', priceCents: 2500, vatRate: 9, weightGrams: 0 },
      { sku: 'MOK', title: 'Mok', priceCents: 1250, vatRate: 21, weightGrams: 0 }
    ])
  })

  it('keeps the terms the customer accepted with the order', async () => {
    await checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: 'ann@example.org', name: 'Ann de Vries', shippingAddress: address, locale: 'nl', terms: 'Ik ga akkoord met de voorwaarden.' }, { idempotencyKey: 'terms-1' })
    const { items } = await listOrders(ctx(), {})
    expect(items[0]!.terms).toMatchObject({ text: 'Ik ga akkoord met de voorwaarden.', at: expect.any(String) })
  })

  it('ships for free from the threshold in the settings', async () => {
    const settings = { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'] }
    await test.db.update(tables.plugins).set({ settings: { ...settings, freeShippingFromCents: 5000 } }).where(eq(tables.plugins.name, 'commerce'))
    try {
      expect(await shippingCents(ctx(null))).toEqual({ shippingCents: 495, freeShippingFromCents: 5000, shippingByCountry: {}, shippingByWeight: [], requireTerms: false, oss: false, businessCustomers: false })
      await order([{ sku: 'POS-L', quantity: 1 }])
      await order([{ sku: 'POS-L', quantity: 2 }])
      const rows = await test.db.select().from(commerceOrders).orderBy(commerceOrders.subtotalCents)
      expect(rows.map(row => [row.subtotalCents, row.shippingCents, row.totalCents])).toEqual([[2500, 495, 2995], [5000, 0, 5000]])
      // Free shipping: the VAT is only the goods' (5000 at 9%).
      expect(rows[1]!.vat).toEqual([{ rate: 9, grossCents: 5000, vatCents: 413 }])
    } finally {
      await test.db.update(tables.plugins).set({ settings }).where(eq(tables.plugins.name, 'commerce'))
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
    const order = (number: string, createdAt: Date) => ({ number, status: 'paid' as const, email: 'ann@example.org', name: 'Ann', shippingAddress: { line1: 'Kade 1', postalCode: '1011 AA', city: 'Amsterdam', country: 'NL' } as never, subtotalCents: 1000, totalCents: 1000, createdAt, expiresAt: createdAt })
    const [old] = await test.db.insert(commerceOrders).values([order('2018-000001', at(2560)), order('2020-000001', at(2200))]).returning()
    await test.db.insert(commerceOrderLines).values({ orderId: old!.id, position: 0, sku: 'X', title: 'X', unitCents: 1000, quantity: 1, totalCents: 1000 })
    expect(await purgeExpired(ctx(), now)).toMatchObject({ 'commerce.orders': 1 })
    expect((await test.db.select().from(commerceOrders)).map(row => row.number)).toEqual(['2020-000001'])
    expect(await test.db.$count(commerceOrderLines)).toBe(0)
  })

  it('deletes orders never paid after 90 days, never a paid or pending one (decision 27)', async () => {
    const { kinds } = await getRetention(ctx())
    expect(kinds.find(kind => kind.key === 'commerce.unpaid-orders')).toMatchObject({ days: 90, minDays: 30 })
    const now = new Date()
    const at = (days: number) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000)
    const order = (number: string, status: 'paid' | 'pending' | 'expired' | 'failed', createdAt: Date) => ({ number, status, email: 'ann@example.org', name: 'Ann', shippingAddress: { line1: 'Kade 1', postalCode: '1011 AA', city: 'Amsterdam', country: 'NL' } as never, subtotalCents: 1000, totalCents: 1000, createdAt, expiresAt: createdAt, paidAt: status === 'paid' ? createdAt : null })
    await test.db.insert(commerceOrders).values([
      order('2026-000001', 'expired', at(100)),
      order('2026-000002', 'failed', at(100)),
      order('2026-000003', 'paid', at(100)),
      order('2026-000004', 'pending', at(100)),
      order('2026-000005', 'expired', at(10))
    ])
    expect(await purgeExpired(ctx(), now)).toMatchObject({ 'commerce.unpaid-orders': 2 })
    expect((await test.db.select().from(commerceOrders)).map(row => row.number).sort()).toEqual(['2026-000003', '2026-000004', '2026-000005'])
  })

  it('hands over the orders of a customer, and keeps them when asked to delete (bookkeeping law)', async () => {
    await order([{ sku: 'POS-S', quantity: 1 }])
    const found = await findPersonalData(ctx(), { email: 'ANN@example.org' })
    expect(found.kinds.find(kind => kind.key === 'commerce.orders')).toMatchObject({ erasable: false, keepReason: 'commerce.privacy.ordersKept', records: [{ name: 'Ann de Vries', totalCents: 1500 + 495 }] })
    expect((await erasePersonalData(ctx(), { email: 'ann@example.org' })).kept).toMatchObject({ 'commerce.orders': 1 })
    expect(await test.db.$count(commerceOrders)).toBe(1)
  })

  it('requires the terms when the shop says so, and ships only to its countries (decision 11)', async () => {
    await test.db.update(tables.plugins).set({ settings: { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'], requireTerms: true } }).where(eq(tables.plugins.name, 'commerce'))
    try {
      expect((await shippingCents(ctx(null))).requireTerms).toBe(true)
      await expect(order([{ sku: 'POS-S', quantity: 1 }])).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'terms' }] })
      const placed = await checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: 'ann@example.org', name: 'Ann', shippingAddress: address, locale: 'nl', terms: 'Ik ga akkoord met de algemene voorwaarden.' }, { idempotencyKey: 'terms-required' })
      expect(placed.orderNumber).toBeTruthy()
    } finally {
      await test.db.update(tables.plugins).set({ settings: { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'] } }).where(eq(tables.plugins.name, 'commerce'))
    }
    const abroad = checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: 'ann@example.org', name: 'Ann', shippingAddress: { ...address, country: 'US' as never }, locale: 'nl' }, { idempotencyKey: 'abroad' })
    await expect(abroad).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'shippingAddress.country' }] })
  })

  it('sends the customer back to the order page in their language', async () => {
    await test.db.update(tables.settings).set({ values: { siteName: 'Voorbeeld', siteUrl: 'https://example.org', languages: { default: 'nl', others: [{ code: 'en', visible: true }] }, defaultSeo: { titleTemplate: '%s' } } as never })
    try {
      const english = await checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: 'ann@example.org', name: 'Ann', shippingAddress: address, locale: 'en' }, { idempotencyKey: 'english' })
      expect(decodeURIComponent(english.checkoutUrl)).toContain(`https://example.org/en/bestelling?order=${english.orderId}`)
      const dutch = await order([{ sku: 'POS-S', quantity: 1 }])
      expect(decodeURIComponent(dutch.checkoutUrl)).toContain(`https://example.org/bestelling?order=${dutch.orderId}`)
    } finally {
      await test.db.update(tables.settings).set({ values: { siteName: 'Voorbeeld', siteUrl: 'https://example.org', languages: { default: 'nl', others: [] }, defaultSeo: { titleTemplate: '%s' } } as never })
    }
  })

  it('refuses to publish a product with a SKU another product sells, or twice in itself', async () => {
    const copy = await createEntry(ctx(), 'commerce-products', { data: { title: 'Mok 2', slug: 'mok-2', variants: [{ sku: 'MOK', label: '', priceCents: 900 }] } })
    await expect(publishEntry(ctx(), 'commerce-products', copy.id, {})).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'data.variants.0.sku', message: 'Another product already sells this SKU: Mok' }] })
    const twice = await createEntry(ctx(), 'commerce-products', { data: { title: 'Dubbel', slug: 'dubbel', variants: [{ sku: 'DUO', label: 'A', priceCents: 900 }, { sku: 'DUO', label: 'B', priceCents: 900 }] } })
    await expect(publishEntry(ctx(), 'commerce-products', twice.id, {})).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'data.variants.1.sku' }] })
    // Publishing the mug again with its own SKU is fine.
    const mug = (await test.db.select().from(commerceProducts)).find(row => row.slug === 'mok')!
    await expect(publishEntry(ctx(), 'commerce-products', mug.id, {})).resolves.toBeTruthy()
  })

  it('cancels the payment at Mollie with the order, emails when shipped, and counts what is to ship (decision 12)', async () => {
    const pending = await order([{ sku: 'POS-S', quantity: 1 }])
    await updateOrderStatus(ctx(), pending.orderId, { status: 'cancelled' })
    expect(provider.cancelled).toHaveLength(1)
    expect((await listPayments(ctx(), {})).items.find(payment => payment.reference === pending.orderId)?.status).toBe('canceled')

    const paid = await order([{ sku: 'POS-L', quantity: 1 }])
    await report(paid.orderId, 'paid')
    expect(await toShipCount(ctx('editor'))).toEqual({ count: 1 })
    await expect(toShipCount(ctx('ai'))).rejects.toMatchObject({ code: 'FORBIDDEN' })
    sent = []
    const shipped = await updateOrderStatus(ctx(), paid.orderId, { status: 'fulfilled' })
    expect(shipped.providerPaymentId).toMatch(/^tr_/)
    expect(sent).toMatchObject([{ to: ['ann@example.org'], subject: `Je bestelling ${shipped.number} is onderweg` }])
    expect(sent[0]!.text).toContain('Voorbeeldstraat 1')
    expect(await toShipCount(ctx())).toEqual({ count: 0 })
  })

  it('shows the compare-at price of the cheapest variant', async () => {
    const sale = await createEntry(ctx(), 'commerce-products', { data: { title: 'Aanbieding', slug: 'aanbieding', variants: [{ sku: 'SALE', label: '', priceCents: 1000, compareAtCents: 1500 }] } })
    await publishEntry(ctx(), 'commerce-products', sale.id, {})
    const plain = await createEntry(ctx(), 'commerce-products', { data: { title: 'Aa gewoon', slug: 'aa-gewoon', variants: [{ sku: 'PLAIN', label: '', priceCents: 1000 }] } })
    await publishEntry(ctx(), 'commerce-products', plain.id, {})
    const items = await resolveDataSource(ctx(), 'commerce.products', { sort: 'title', limit: 100 }, { locale: 'nl' })
    const sold = items.find(item => item.data.title === 'Aanbieding')!.data
    expect(sold.price).toMatch(/^€\s10,00$/)
    expect(sold.compareAt).toMatch(/^€\s15,00$/)
    expect(items.find(item => item.data.title === 'Aa gewoon')?.data.compareAt).toBe('')
  })

  it('charges a country its own shipping when the shop sets one', async () => {
    await test.db.update(tables.plugins).set({ settings: { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'], shippingCountries: [{ country: 'BE', cents: 995 }] } }).where(eq(tables.plugins.name, 'commerce'))
    try {
      expect((await shippingCents(ctx(null))).shippingByCountry).toEqual({ BE: 995 })
      const belgium = await checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: 'ann@example.org', name: 'Ann', shippingAddress: { ...address, country: 'BE' }, locale: 'nl' }, { idempotencyKey: 'belgium-1' })
      const netherlands = await order([{ sku: 'POS-S', quantity: 1 }])
      const rows = await test.db.select().from(commerceOrders)
      expect(rows.find(row => row.id === belgium.orderId)?.shippingCents).toBe(995)
      expect(rows.find(row => row.id === netherlands.orderId)?.shippingCents).toBe(495)
    } finally {
      await test.db.update(tables.plugins).set({ settings: { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'] } }).where(eq(tables.plugins.name, 'commerce'))
    }
  })

  it('adds the weight surcharge of the parcel to the shipping (decision 0018)', async () => {
    const heavy = await createEntry(ctx(), 'commerce-products', { data: { title: 'Bank', slug: 'bank', variants: [{ sku: 'BANK', label: '', priceCents: 2000, trackStock: false, weightGrams: 3000 }] } })
    await publishEntry(ctx(), 'commerce-products', heavy.id, {})
    await test.db.update(tables.plugins).set({ settings: { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'], shippingWeights: [{ fromGrams: 5000, cents: 700 }] } }).where(eq(tables.plugins.name, 'commerce'))
    try {
      expect((await shippingCents(ctx(null))).shippingByWeight).toEqual([{ fromGrams: 5000, cents: 700 }])
      expect((await cartLines(ctx(null), ['BANK'])).map(line => line.weightGrams)).toEqual([3000])
      // One bench weighs 3 kg (under the band), two weigh 6 kg; the poster weighs nothing.
      const one = await order([{ sku: 'BANK', quantity: 1 }, { sku: 'POS-S', quantity: 1 }])
      const two = await order([{ sku: 'BANK', quantity: 2 }])
      const rows = await test.db.select().from(commerceOrders)
      expect(rows.find(row => row.id === one.orderId)?.shippingCents).toBe(495)
      expect(rows.find(row => row.id === two.orderId)?.shippingCents).toBe(495 + 700)
    } finally {
      await test.db.update(tables.plugins).set({ settings: { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'] } }).where(eq(tables.plugins.name, 'commerce'))
    }
  })

  it('charges the VAT of the delivery country with One-Stop-Shop, and none to a business abroad (decision 0018)', async () => {
    const settings = { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'] }
    await test.db.update(tables.plugins).set({ settings: { ...settings, oss: true, businessCustomers: true } }).where(eq(tables.plugins.name, 'commerce'))
    try {
      const germany = { ...address, country: 'DE' as const }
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
      expect(sent[0]!.text).toContain('VAT reverse-charged (Article 196 VAT Directive): Firma GmbH, VAT number DE123456789')
      // A number that is not the delivery country's is refused, not silently charged VAT.
      await expect(checkout(ctx(null), { lines: [{ sku: 'POS-S', quantity: 1 }], email: 'x@firma.de', name: 'X', shippingAddress: germany, business: { company: 'X', vatNumber: 'BE0123456789' } }, { idempotencyKey: 'rc-2' }))
        .rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'business.vatNumber' }] })
    } finally {
      await test.db.update(tables.plugins).set({ settings }).where(eq(tables.plugins.name, 'commerce'))
    }
  })

  describe('the cart on the server (the shop\'s starter components)', () => {
    const view = (cart: string, extra: Record<string, string> = {}) => viewCart(ctx(null), { cart, locale: 'nl', ...extra })
    /** Money as `Intl` writes it, with a no-break space after the euro sign in Dutch. */
    const eur = (text: string) => text.replace(' ', '\u00a0')

    it('adds to a new cart, then the same one, and shows it at today\'s prices with shipping and VAT', async () => {
      const first = await changeCart(ctx(null), { cart: '', sku: 'MOK', quantity: '2' }, true)
      expect(first).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), count: 2 })
      expect(await changeCart(ctx(null), { cart: first.id, sku: 'POS-L' }, true)).toEqual({ id: first.id, count: 3 })
      expect(await changeCart(ctx(null), { cart: first.id, sku: 'MOK', quantity: 1 }, true)).toEqual({ id: first.id, count: 4 })
      const shown = await view(first.id)
      expect(CartAnswer.safeParse(shown).error?.issues ?? []).toEqual([])
      expect(shown).toMatchObject({
        id: first.id,
        count: 4,
        lines: [{ sku: 'MOK', title: 'Mok', quantity: 3, amount: eur('€ 37,50') }, { sku: 'POS-L', title: 'Poster — Groot', quantity: 1, amount: eur('€ 25,00') }],
        shipping: eur('€ 4,95'),
        total: eur('€ 67,45'),
        vat: [{ rate: '21%' }, { rate: '9%' }],
        reverseCharge: false
      })
      expect(shown.countries[0]).toEqual({ code: 'NL', name: 'Nederland' })
      // Set to 0, a line goes; an unknown or empty cart shows empty.
      expect(await changeCart(ctx(null), { cart: first.id, sku: 'POS-L', quantity: 0 }, false)).toEqual({ id: first.id, count: 3 })
      expect(await view('')).toMatchObject({ id: '', count: 0, lines: [] })
      expect(await view('3f1c2b9e-5a4d-4e6f-8a7b-1c2d3e4f5a6b')).toMatchObject({ id: '', count: 0 })
    })

    it('takes only what is for sale, at most 99 of one', async () => {
      await expect(changeCart(ctx(null), { cart: '', sku: 'SECRET' }, true)).rejects.toMatchObject({ code: 'VALIDATION' })
      const cart = await changeCart(ctx(null), { cart: '', sku: 'POS-S', quantity: 60 }, true)
      expect((await changeCart(ctx(null), { cart: cart.id, sku: 'POS-S', quantity: 60 }, true)).count).toBe(99)
      await expect(changeCart(ctx(null), { cart: cart.id, sku: 'POS-S', quantity: 100 }, false)).rejects.toMatchObject({ code: 'VALIDATION' })
    })

    it('checks out a cart with its form, as checkout does with lines, and then removes it', async () => {
      const cart = await changeCart(ctx(null), { cart: '', sku: 'MOK' }, true)
      const form = { cart: cart.id, fullName: 'Ann de Vries', email: 'ann@example.org', line1: 'Voorbeeldstraat 1', postalCode: '1011 AB', city: 'Amsterdam', country: 'NL', locale: 'nl', website: '', elapsedMs: 5000 }
      await expect(checkoutCart(ctx(null), { ...form, website: 'spam.example' }, { idempotencyKey: 'bot' })).rejects.toMatchObject({ code: 'VALIDATION' })
      const placed = await checkoutCart(ctx(null), form, { idempotencyKey: 'cart-1' })
      expect(CartCheckoutAnswer.safeParse(placed).success).toBe(true)
      expect(await orderStatus(ctx(null), placed.order)).toEqual({ number: placed.number, status: 'pending' })
      const [row] = await test.db.select().from(commerceOrders)
      expect(row).toMatchObject({ name: 'Ann de Vries', totalCents: 1250 + 495 })
      expect(await test.db.select().from(commerceCarts).where(eq(commerceCarts.id, cart.id))).toEqual([])
      await expect(checkoutCart(ctx(null), form, { idempotencyKey: 'cart-2' })).rejects.toMatchObject({ code: 'VALIDATION' })
    })

    it('gives a product\'s variants with their prices and whether they can be bought now', async () => {
      await setStock(ctx(), 'MOK', { onHand: 2 })
      const mug = await productForCart(ctx(null), { slug: 'mok', locale: 'nl' })
      expect(ProductAnswer.safeParse(mug).success).toBe(true)
      expect(mug).toMatchObject({ title: 'Mok', choose: false, sku: 'MOK', price: eur('€ 12,50'), variants: [{ sku: 'MOK', available: true, low: true }] })
      expect(await productForCart(ctx(null), { slug: 'poster' })).toMatchObject({ choose: true, variants: [{ sku: 'POS-S', label: 'Klein', price: eur('€ 15,00') }, { sku: 'POS-L' }] })
      await expect(productForCart(ctx(null), { slug: 'geheim' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    })

    it('leaves carts behind 30 days after their last change', async () => {
      const cart = await changeCart(ctx(null), { cart: '', sku: 'MOK' }, true)
      await test.db.update(commerceCarts).set({ updatedAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(commerceCarts.id, cart.id))
      await purgeExpired(ctx())
      expect(await test.db.select().from(commerceCarts).where(eq(commerceCarts.id, cart.id))).toEqual([])
    })
  })
})
