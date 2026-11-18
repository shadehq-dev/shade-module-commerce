import { fileURLToPath } from 'node:url'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import commerce from '../../plugin.ts'
import { commerceOrderLines, commerceOrders, commerceReservations } from '../../server/commerce.sql.ts'
import { changeCart, viewCart } from '../../server/cart.ts'
import { checkout, listOrders } from '../../server/service.ts'
import { createEntry, publishEntry, stubVies, tables, testInstance, type PaymentProvider, type TestInstance } from '@shadestack/plugin-sdk/testing'

const pluginsDir = fileURLToPath(new URL('../../..', import.meta.url))
const germany = { line1: 'Hauptstraße 1', postalCode: '10115', city: 'Berlin', country: 'DE' as const }

/**
 * The business's VAT rates (SHADE's tax, decision 0055 point 7.6; the shop's own until EB4) and the VIES check, as the
 * cart and checkout charge them. The site's time zone is Europe/Amsterdam. The rates' screen, its permissions and its
 * audit are SHADE's tests (`shade/test/business/tax/server/tax.test.ts`).
 */
describe('commerce VAT rates', () => {
  let test: TestInstance
  let payments = 0
  const provider: PaymentProvider = {
    name: 'mollie',
    mode: 'test',
    createPayment: async () => ({ providerPaymentId: `tr_${++payments}vat`, checkoutUrl: `https://mollie.test/${payments}` }),
    getPayment: async () => ({ status: 'open', amountCents: 0, currency: 'EUR' }),
    cancel: async () => ({ status: 'canceled' as const }),
    refund: async () => ({ providerRefundId: 're_1' }),
    webhookId: { field: 'id', pattern: /tr_[A-Za-z0-9]+/ }
  }

  beforeAll(async () => {
    test = await testInstance([commerce], {
      pluginsDir,
      // One-Stop-Shop on and business customers: the delivery country's rates apply, and reverse charge.
      settings: { commerce: { shippingCents: 0, oss: true, businessCustomers: true } },
      context: () => ({ payments: provider })
    })
    // A mug at the standard rate (21% in the Netherlands, 19% in Germany by default).
    const mug = await createEntry(ctx(), 'commerce-products', { data: { title: 'Mok', slug: 'mok', variants: [{ sku: 'MOK', label: '', priceCents: 1190, trackStock: false }] } })
    await publishEntry(ctx(), 'commerce-products', mug.id, {})
  }, 60_000)
  afterAll(() => {
    stubVies({})
    return test.close()
  })
  beforeEach(async () => {
    await test.db.delete(tables.vatRates)
    await test.db.delete(tables.taxSettings)
    await test.db.delete(commerceReservations)
    await test.db.delete(commerceOrderLines)
    await test.db.delete(commerceOrders)
    await test.db.delete(tables.payments)
  })

  const ctx = (role: 'admin' | 'editor' | null = 'admin') => test.ctx(role)
  let orders = 0
  /** A German consumer (or business, with its VAT number) orders one mug at `now`. */
  const order = (now: Date, vatNumber?: string) => checkout(ctx(null), {
    lines: [{ sku: 'MOK', quantity: 1 }], email: `klant${++orders}@voorbeeld.test`, name: 'Klant', shippingAddress: germany, locale: 'en',
    ...(vatNumber ? { business: { company: 'Firma GmbH', vatNumber } } : {})
  }, { idempotencyKey: `vat-${orders}` }, now)
  const chargedLine = async (orderId: string) => (await test.db.select().from(commerceOrderLines).where(eq(commerceOrderLines.orderId, orderId)))[0]!.vatRate
  const cartVat = async (now: Date, extra: Record<string, string> = {}) => {
    const cart = await changeCart(ctx(null), { sku: 'MOK', quantity: 1 }, true)
    return viewCart(ctx(null), { cart: cart.id, locale: 'en', country: 'DE', ...extra }, now)
  }

  it('charges a rate of the business’s own in the cart and at checkout', async () => {
    const now = new Date()
    expect((await cartVat(now)).vat).toEqual([{ rate: '19%', amount: '€1.90' }])
    await test.db.insert(tables.vatRates).values({ country: 'DE', kind: 'standard', rate: 20 })
    // The same price, with 20% inside it (1190 × 20 / 120 = 198.33).
    expect((await cartVat(now)).vat).toEqual([{ rate: '20%', amount: '€1.98' }])
    expect(await chargedLine((await order(now)).orderId)).toBe(20)
    // A Dutch rate of its own changes the price a business abroad pays (the Dutch VAT comes off it).
    await test.db.insert(tables.vatRates).values({ country: 'NL', kind: 'standard', rate: 19 })
    expect((await cartVat(now, { vatNumber: 'DE123456789' })).total).toBe('€10.00')
  })

  it('charges a pending rate from 00:00 on its date in the site’s time zone', async () => {
    await test.db.insert(tables.vatRates).values({ country: 'DE', kind: 'standard', pendingRate: 20, pendingFrom: '2027-01-01' })
    // Midnight in Amsterdam is 23:00 UTC in winter.
    const before = new Date('2026-12-31T22:59:59Z')
    const at = new Date('2026-12-31T23:00:00Z')
    expect((await cartVat(before)).vat[0]!.rate).toBe('19%')
    expect(await chargedLine((await order(before)).orderId)).toBe(19)
    expect((await cartVat(at)).vat[0]!.rate).toBe('20%')
    expect(await chargedLine((await order(at)).orderId)).toBe(20)
  })

  it('leaves orders already placed as they were charged', async () => {
    const placed = await order(new Date())
    const [stored] = await test.db.select().from(commerceOrders).where(eq(commerceOrders.id, placed.orderId))
    await test.db.insert(tables.vatRates).values({ country: 'DE', kind: 'standard', rate: 22 })
    const after = (await listOrders(ctx(), {})).items.find(item => item.id === placed.orderId)!
    expect(after).toMatchObject({ vatCents: stored!.vatCents, vat: stored!.vat, lines: [{ vatRate: 19 }] })
    expect(stored!.vat).toEqual([{ rate: 19, grossCents: 1190, vatCents: 190 }])
  })

  it('reverse-charges a business on the format while VIES is off, and on VIES’s answer once it is on', async () => {
    const checkOf = async (orderId: string) => (await listOrders(ctx(), {})).items.find(item => item.id === orderId)!
    expect(await checkOf((await order(new Date(), 'DE123456789')).orderId)).toMatchObject({ reverseCharge: true, vatNumberCheck: 'format' })

    let valid: boolean | null = true
    stubVies({
      resolve: async () => ['147.67.34.30'],
      send: async () => (valid === null ? new Response('busy', { status: 503 }) : Response.json({ valid }))
    })
    await test.db.insert(tables.taxSettings).values({ vies: true })
    expect(await checkOf((await order(new Date(), 'DE123456789')).orderId)).toMatchObject({ reverseCharge: true, vatNumberCheck: 'vies' })
    // VIES says no: refused, on the number.
    valid = false
    await expect(order(new Date(), 'DE123456780')).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'business.vatNumber', message: 'This VAT number is not valid in VIES' }] })
    // VIES does not answer: the format decides, and the order says so.
    valid = null
    expect(await checkOf((await order(new Date(), 'DE123456781')).orderId)).toMatchObject({ reverseCharge: true, vatNumberCheck: 'format-vies-unanswered' })
    // A consumer is never checked.
    expect(await checkOf((await order(new Date())).orderId)).toMatchObject({ reverseCharge: false, vatNumberCheck: null })
  })
})
