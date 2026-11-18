import { fileURLToPath } from 'node:url'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import commerce from '../../plugin.ts'
import { commerceInvoices, commerceOrderLines, commerceOrders, commerceReservations, commerceStock } from '../../server/commerce.sql.ts'
import { invoiceFile } from '../../server/invoices.ts'
import { ossSales } from '../../server/oss.ts'
import { createEntry, findPersonalData, handlePaymentWebhook, publishEntry, runQueuedJobs, tables, updateEmailSettings, setPluginSettings } from '@shadestack/plugin-sdk/testing'
import { findOrAddContact, type PaymentStatus } from '@shadestack/plugin-sdk/server'
import {
  testInstance,
  type EmailDriver,
  type PaymentProvider,
  type TestInstance
} from '@shadestack/plugin-sdk/testing'
import { checkout, listOrders, refundOrder } from '../../server/service.ts'

const pluginsDir = fileURLToPath(new URL('../../..', import.meta.url))
const address = { line1: 'Voorbeeldstraat 1', postalCode: '1011 AB', city: 'Amsterdam', country: 'NL' as const }

describe('commerce', () => {
  let test: TestInstance
  let sent: Parameters<EmailDriver['send']>[0][]
  /** The channels of the messages between containers: realtime updates (decision 0010 point 24). */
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
      webhookId: { field: 'id', pattern: /tr_[A-Za-z0-9]+/ }
    }
    return { value, remote, refunds, cancelled }
  }

  beforeAll(async () => {
    test = await testInstance([commerce], {
      pluginsDir,
      settings: { commerce: { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'] } },
      // What every context carries: the mail, the messages between containers and the payment provider of the moment.
      context: () => ({
        mail: { send: async message => void sent.push(message) },
        messages: { publish: async channel => void published.push(channel), subscribe: async () => async () => {} },
        ...(provider ? { payments: provider.value } : {})
      })
    })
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
  afterAll(() => test.close())
  beforeEach(async () => {
    sent = []
    published = []
    provider = fakeProvider()
    await test.db.delete(tables.queueOutbox)
    await test.db.delete(commerceReservations)
    await test.db.delete(commerceOrderLines)
    await test.db.delete(commerceOrders)
    await test.db.delete(tables.payments)
    await test.db.delete(commerceStock)
    await test.db.insert(commerceStock).values({ sku: 'MOK', onHand: 3, reserved: 0 })
  })

  // As core calls the plugin: its code reads its own settings only on such a context (decision 0008).
  const ctx = (role: 'admin' | 'editor' | 'ai' | null = 'admin') => test.ctx(role)

  const order = (lines: { sku: string, quantity: number }[], key = `key-${Math.random()}`) =>
    checkout(ctx(null), { lines, email: 'ann@example.org', name: 'Ann de Vries', shippingAddress: address, locale: 'nl' }, { idempotencyKey: key })
  /** "Mollie" reports a status for the order's payment, and calls the webhook. */
  async function report(orderId: string, status: PaymentStatus, amountCents?: number) {
    const [payment] = await test.db.select().from(tables.payments).where((await import('drizzle-orm')).eq(tables.payments.reference, orderId))
    const remote = provider.remote.get(payment!.providerPaymentId!)!
    provider.remote.set(payment!.providerPaymentId!, { ...remote, status, ...(amountCents ? { amountCents } : {}) })
    await handlePaymentWebhook(ctx(null), { rawBody: `id=${payment!.providerPaymentId}` })
  }

  it('makes an invoice when an order is paid, numbered without gaps, attached to the customer\'s email, and a credit invoice for a refund', async () => {
    await setPluginSettings(test.db, 'commerce', { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'], kvkNumber: '12345678', sellerVatNumber: 'NL123456789B01' })
    // The seller is the business's main location (SHADE's locations, decision 0055 point 7.3).
    await test.db.delete(tables.locations)
    await test.db.insert(tables.locations).values({ name: 'Voorbeeld B.V.', line1: 'Kade 9', postalCode: '1011 AA', city: 'Amsterdam', country: 'NL', main: true })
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
    await runQueuedJobs(ctx())
    const mail = sent.find(message => message.to.includes('ann@example.org') && message.attachments?.length)!
    expect(mail.text).toContain(`Je factuur ${first} zit in de bijlage.`)
    expect(mail.attachments).toMatchObject([{ filename: `factuur-${first}.pdf`, contentType: 'application/pdf' }])
    const pdf = pdfText(mail.attachments![0]!.content)
    expect(pdf.startsWith('%PDF-1.4')).toBe(true)
    for (const text of ['(Factuur)', `(${first})`, '(Voorbeeld B.V.)', '(Kade 9)', '(1011 AA Amsterdam)', '(KvK 12345678)', '(Btw-nummer NL123456789B01)', '(Ann de Vries)', '(Mok)', '(Verzending)', '(21%)', '(Totaal)']) expect(pdf).toContain(text)
    // Kept in the shop's private files; the team downloads it, with orders.read.
    const listed = (await listOrders(ctx(), {})).items.find(item => item.id === orderId)!
    expect(listed.invoices).toMatchObject([{ number: first, kind: 'invoice', totalCents: listed.totalCents }])
    const file = await invoiceFile(ctx('editor'), orderId, listed.invoices[0]!.id)
    expect(file).toMatchObject({ number: first, kind: 'invoice' })
    await expect(invoiceFile(ctx(null), orderId, listed.invoices[0]!.id)).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    await expect(invoiceFile(ctx(), second.orderId, listed.invoices[0]!.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    // One of SHADE's fiscal records (decision 0055 point 7.9): the PDF as issued, kept until the end of seven whole years.
    const [record] = await test.db.select().from(tables.fiscalRecords).where(eq(tables.fiscalRecords.number, first!))
    expect(record).toMatchObject({ owner: 'commerce', series: 'invoices', kind: 'invoice', contentType: 'application/pdf' })
    expect(record!.keptUntil.getUTCFullYear()).toBe(Number(first!.slice(0, 4)) + 7)
    expect(new TextDecoder('latin1').decode(record!.body)).toBe(pdf)

    // A part refund: a credit invoice for that amount, naming the invoice, emailed.
    sent = []
    await refundOrder(ctx(), orderId, { amountCents: 1000 })
    await runQueuedJobs(ctx())
    const [credit] = await test.db.select().from(commerceInvoices).where(and(eq(commerceInvoices.orderId, orderId), eq(commerceInvoices.kind, 'credit')))
    expect(credit).toMatchObject({ credits: first, totalCents: -1000 })
    // 21% of €10 including VAT is €1,74 VAT.
    expect(credit!.vatCents).toBe(-174)
    expect(sent.map(message => message.subject)).toEqual([expect.stringMatching(/^Terugbetaling van bestelling/)])
    expect(sent[0]!.attachments).toMatchObject([{ filename: `creditfactuur-${credit!.number}.pdf` }])
    const creditPdf = pdfText(sent[0]!.attachments![0]!.content)
    for (const text of ['(Creditfactuur)', `(${first})`, '(\\200\\240-10,00)']) expect(creditPdf).toContain(text)
    // In the person's data, kept by law until its date (SHADE's fiscal records).
    const found = await findPersonalData(ctx(), { email: 'ann@example.org' })
    expect(found.kinds.find(kind => kind.key === 'fiscal-records')?.records).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'credit', number: credit!.number, issuedBy: 'commerce' })]))
  })

  /** The Postgres error code of a refused write (drizzle wraps the driver's error as the cause). */
  const codeOf = async (write: PromiseLike<unknown>) => {
    try {
      await write
    } catch (error) {
      const { code } = ((error as { cause?: unknown }).cause ?? error) as { code?: string }
      return code
    }
    return undefined
  }

  it('keeps one invoice per order in the database, with as many credit invoices as refunds, and a paid order with its paid_at (the state machines audit, S2)', async () => {
    const [placed] = await test.db.insert(commerceOrders).values({ number: '2026-9001', status: 'pending', contactId: await findOrAddContact(ctx(), { email: 'ann@example.org' }), name: 'Ann', shippingAddress: address, subtotalCents: 1000, totalCents: 1000, expiresAt: new Date() }).returning()
    const invoice = { orderId: placed!.id, totalCents: 1000, vatCents: 174 }
    await test.db.insert(commerceInvoices).values({ ...invoice, number: '2026-9001', kind: 'invoice' })
    await test.db.insert(commerceInvoices).values({ ...invoice, number: '2026-9002', kind: 'credit', credits: '2026-9001' })
    await test.db.insert(commerceInvoices).values({ ...invoice, number: '2026-9003', kind: 'credit', credits: '2026-9001' })
    expect(await codeOf(test.db.insert(commerceInvoices).values({ ...invoice, number: '2026-9004', kind: 'invoice' }))).toBe('23505')
    // A paid order without paid_at is refused; with it, the same write is allowed.
    expect(await codeOf(test.db.update(commerceOrders).set({ status: 'paid' }).where(eq(commerceOrders.id, placed!.id)))).toBe('23514')
    await test.db.update(commerceOrders).set({ status: 'paid', paidAt: new Date() }).where(eq(commerceOrders.id, placed!.id))
  })

  it('gives the business’s One-Stop-Shop report its invoices and credit invoices at another EU country’s VAT, not reverse-charged sales (SHADE decision 0055 point 7.6)', async () => {
    await setPluginSettings(test.db, 'commerce', { shippingCents: 0, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'], oss: true, businessCustomers: true })
    try {
      const germany = { line1: 'Hauptstraße 1', postalCode: '10115', city: 'Berlin', country: 'DE' as const }
      const from = new Date()
      // A German consumer: the mug at Germany's 19% (€12.50 with €2.00 VAT).
      const consumer = await checkout(ctx(null), { lines: [{ sku: 'MOK', quantity: 1 }], email: 'kunde@example.de', name: 'Kunde', shippingAddress: germany, locale: 'en' }, { idempotencyKey: 'oss-consumer' })
      await report(consumer.orderId, 'paid')
      // A German business with a VAT number: reverse charge, not One-Stop-Shop.
      const business = await checkout(ctx(null), { lines: [{ sku: 'MOK', quantity: 1 }], email: 'firma@example.de', name: 'Firma', shippingAddress: germany, locale: 'en', business: { company: 'Firma GmbH', vatNumber: 'DE123456789' } }, { idempotencyKey: 'oss-business' })
      await report(business.orderId, 'paid')
      expect((await test.db.select({ check: commerceOrders.vatNumberCheck }).from(commerceOrders).where(eq(commerceOrders.id, business.orderId)))[0]!.check).toBe('format')
      // A Dutch consumer: Dutch VAT, not One-Stop-Shop.
      const dutch = await order([{ sku: 'POS-S', quantity: 1 }])
      await report(dutch.orderId, 'paid')
      // Half the German consumer's order back: a credit invoice of minus half its VAT.
      await refundOrder(ctx(), consumer.orderId, { amountCents: 625 })
      const sales = await ossSales(ctx(), { from, to: new Date(Date.now() + 60_000) })
      expect(sales).toEqual([
        { country: 'DE', rate: 19, grossCents: 1250, vatCents: 200, currency: 'EUR' },
        { country: 'DE', rate: 19, grossCents: -625, vatCents: -100, currency: 'EUR' }
      ])
      // Outside the period: nothing.
      expect(await ossSales(ctx(), { from: new Date(Date.now() + 60_000), to: new Date(Date.now() + 120_000) })).toEqual([])
    } finally {
      await setPluginSettings(test.db, 'commerce', { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'] })
    }
  })
})
