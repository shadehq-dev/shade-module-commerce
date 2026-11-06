import { fileURLToPath } from 'node:url'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import commerce from '../../plugin'
import { commerceInvoices, commerceOrderLines, commerceOrders, commerceReservations, commerceStock } from '../../server/commerce.sql'
import { invoiceFile } from '../../server/invoices'
import { createEntry, findPersonalData, handlePaymentWebhook, publishEntry, tables, updateEmailSettings } from '@shadestack/plugin-sdk/testing'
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
import { categories, products } from '../../shared/collections'
import { checkout, listOrders, refundOrder } from '../../server/service'

const pluginsDir = fileURLToPath(new URL('../../..', import.meta.url))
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
  /** "Mollie" reports a status for the order's payment, and calls the webhook. */
  async function report(orderId: string, status: PaymentStatus, amountCents?: number) {
    const [payment] = await test.db.select().from(tables.payments).where((await import('drizzle-orm')).eq(tables.payments.reference, orderId))
    const remote = provider.remote.get(payment!.providerPaymentId!)!
    provider.remote.set(payment!.providerPaymentId!, { ...remote, status, ...(amountCents ? { amountCents } : {}) })
    await handlePaymentWebhook(ctx(null), { rawBody: `id=${payment!.providerPaymentId}`, headers: {} })
  }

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
})
