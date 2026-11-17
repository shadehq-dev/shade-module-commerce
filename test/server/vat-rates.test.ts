import { fileURLToPath } from 'node:url'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import commerce from '../../plugin.ts'
import { commerceOrderLines, commerceOrders, commerceReservations, commerceVatRates } from '../../server/commerce.sql.ts'
import { changeCart, viewCart } from '../../server/cart.ts'
import { EU_VAT_RATES_AS_OF } from '../../server/eu-vat.ts'
import { checkout, listOrders } from '../../server/service.ts'
import { listVatRates, setVatRate } from '../../server/vat-rates.ts'
import { createEntry, listAudit, publishEntry, tables, TEST_DATABASE_URL, testInstance, type PaymentProvider, type TestInstance } from '@shadestack/plugin-sdk/testing'

const pluginsDir = fileURLToPath(new URL('../../..', import.meta.url))
const germany = { line1: 'Hauptstraße 1', postalCode: '10115', city: 'Berlin', country: 'DE' as const }

/** The shop's own VAT rates over the defaults (V1a, 16 November 2026). The site's time zone is Europe/Amsterdam. */
describe.skipIf(!TEST_DATABASE_URL)('commerce VAT rates', () => {
  let test: TestInstance
  let payments = 0
  const provider: PaymentProvider = {
    name: 'mollie',
    mode: 'test',
    createPayment: async () => ({ providerPaymentId: `tr_${++payments}vat`, checkoutUrl: `https://mollie.test/${payments}` }),
    getPayment: async () => ({ status: 'open', amountCents: 0, currency: 'EUR' }),
    cancel: async () => ({ status: 'canceled' as const }),
    refund: async () => ({ providerRefundId: 're_1' }),
    parseWebhook: () => ({ providerPaymentId: '' })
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
  afterAll(() => test.close())
  beforeEach(async () => {
    await test.db.delete(commerceVatRates)
    await test.db.delete(commerceReservations)
    await test.db.delete(commerceOrderLines)
    await test.db.delete(commerceOrders)
    await test.db.delete(tables.payments)
  })

  const ctx = (role: 'admin' | 'editor' | null = 'admin') => test.ctx(role)
  let orders = 0
  /** A German consumer orders one mug at `now`. */
  const order = (now: Date) => checkout(ctx(null), { lines: [{ sku: 'MOK', quantity: 1 }], email: `klant${++orders}@voorbeeld.test`, name: 'Klant', shippingAddress: germany, locale: 'en' }, { idempotencyKey: `vat-${orders}` }, now)
  const chargedLine = async (orderId: string) => (await test.db.select().from(commerceOrderLines).where(eq(commerceOrderLines.orderId, orderId)))[0]!.vatRate
  const cartVat = async (now: Date, extra: Record<string, string> = {}) => {
    const cart = await changeCart(ctx(null), { sku: 'MOK', quantity: 1 }, true)
    return viewCart(ctx(null), { cart: cart.id, locale: 'en', country: 'DE', ...extra }, now)
  }
  const germanStandard = async (now?: Date) => (await listVatRates(ctx(), now)).countries.find(entry => entry.country === 'DE')!.standard

  it('shows the defaults with their date, and only to plugin admins', async () => {
    const view = await listVatRates(ctx())
    expect(view).toMatchObject({ asOf: EU_VAT_RATES_AS_OF, timeZone: 'Europe/Amsterdam' })
    expect(view.countries).toHaveLength(27)
    expect(view.countries.find(entry => entry.country === 'FI')).toMatchObject({ standard: { default: 25.5, own: null, current: 25.5, pending: null }, reduced: { default: 13.5, current: 13.5 } })
    await expect(listVatRates(ctx('editor'))).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(setVatRate(ctx('editor'), { country: 'DE', kind: 'standard', rate: 20 })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('charges a rate of the shop\'s own in the cart and at checkout, audited with country and rate, and resets it', async () => {
    const now = new Date()
    expect((await cartVat(now)).vat).toEqual([{ rate: '19%', amount: '€1.90' }])

    await setVatRate(ctx(), { country: 'DE', kind: 'standard', rate: 20 })
    expect(await germanStandard()).toEqual({ default: 19, own: 20, current: 20, pending: null })
    // The same price, with 20% inside it (1190 × 20 / 120 = 198.33).
    expect((await cartVat(now)).vat).toEqual([{ rate: '20%', amount: '€1.98' }])
    const placed = await order(now)
    expect(await chargedLine(placed.orderId)).toBe(20)
    const [entry] = (await listAudit(ctx(), { action: 'commerce.vat-rates.update' })).items
    expect(entry).toMatchObject({ targetId: 'DE-standard', summary: 'VAT rate DE standard: 19% → 20%', meta: { country: 'DE', kind: 'standard', rate: 20 } })

    // A Dutch rate of its own changes the price a business abroad pays (the Dutch VAT comes off it).
    await setVatRate(ctx(), { country: 'NL', kind: 'standard', rate: 19 })
    expect((await cartVat(now, { vatNumber: 'DE123456789' })).total).toBe('€10.00')

    await setVatRate(ctx(), { country: 'DE', kind: 'standard', rate: null })
    expect(await germanStandard()).toEqual({ default: 19, own: null, current: 19, pending: null })
    expect((await cartVat(now)).vat).toEqual([{ rate: '19%', amount: '€1.90' }])
    expect((await listAudit(ctx(), { action: 'commerce.vat-rates.update', targetId: 'DE-standard' })).items[0]!.summary).toBe('VAT rate DE standard: back to the default 19%')
    // Setting the default again keeps no row of its own.
    await setVatRate(ctx(), { country: 'NL', kind: 'standard', rate: 21 })
    expect(await test.db.select().from(commerceVatRates)).toEqual([])
  })

  it('refuses rates outside 0–30, with more than one decimal, and start dates not after today', async () => {
    const now = new Date('2026-11-16T12:00:00Z')
    for (const rate of [-1, 30.5, 25.55]) {
      await expect(setVatRate(ctx(), { country: 'DE', kind: 'standard', rate }, now)).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'rate' }] })
    }
    await expect(setVatRate(ctx(), { country: 'US' as 'DE', kind: 'standard', rate: 20 }, now)).rejects.toMatchObject({ code: 'VALIDATION' })
    await expect(setVatRate(ctx(), { country: 'DE', kind: 'standard', pending: { rate: 20, from: '2026-11-16' } }, now)).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'pending.from' }] })
    await expect(setVatRate(ctx(), { country: 'DE', kind: 'standard', pending: { rate: 20, from: '2026-02-30' } }, now)).rejects.toMatchObject({ code: 'VALIDATION' })
    await setVatRate(ctx(), { country: 'IE', kind: 'reduced', rate: 13.5 }, now)
    await setVatRate(ctx(), { country: 'FI', kind: 'standard', rate: 25.5 }, now)
    await setVatRate(ctx(), { country: 'DK', kind: 'reduced', rate: 0 }, now)
    expect((await listVatRates(ctx(), now)).countries.find(entry => entry.country === 'DK')!.reduced).toMatchObject({ own: 0, current: 0 })
  })

  it('applies a pending rate from 00:00 on its date in the site\'s time zone', async () => {
    const today = new Date('2026-11-16T12:00:00Z')
    await setVatRate(ctx(), { country: 'DE', kind: 'standard', pending: { rate: 20, from: '2027-01-01' } }, today)
    expect(await germanStandard(today)).toEqual({ default: 19, own: null, current: 19, pending: { rate: 20, from: '2027-01-01' } })
    expect((await listAudit(ctx(), { action: 'commerce.vat-rates.update' })).items[0]!.summary).toBe('VAT rate DE standard: 20% from 2027-01-01')

    // Midnight in Amsterdam is 23:00 UTC in winter.
    const before = new Date('2026-12-31T22:59:59Z')
    const at = new Date('2026-12-31T23:00:00Z')
    const after = new Date('2027-01-02T09:00:00Z')
    expect((await cartVat(before)).vat[0]!.rate).toBe('19%')
    expect(await chargedLine((await order(before)).orderId)).toBe(19)
    expect((await cartVat(at)).vat[0]!.rate).toBe('20%')
    expect(await chargedLine((await order(at)).orderId)).toBe(20)
    expect(await chargedLine((await order(after)).orderId)).toBe(20)
    expect(await germanStandard(after)).toEqual({ default: 19, own: 20, current: 20, pending: null })

    // A pending rate can be taken away before it starts.
    await setVatRate(ctx(), { country: 'DE', kind: 'reduced', pending: { rate: 8, from: '2027-07-01' } }, today)
    await setVatRate(ctx(), { country: 'DE', kind: 'reduced', pending: null }, today)
    expect((await listVatRates(ctx(), today)).countries.find(entry => entry.country === 'DE')!.reduced).toEqual({ default: 7, own: null, current: 7, pending: null })
  })

  it('leaves orders already placed as they were charged', async () => {
    const now = new Date()
    const placed = await order(now)
    const [stored] = await test.db.select().from(commerceOrders).where(eq(commerceOrders.id, placed.orderId))
    await setVatRate(ctx(), { country: 'DE', kind: 'standard', rate: 22 })
    const after = (await listOrders(ctx(), {})).items.find(item => item.id === placed.orderId)!
    expect(after).toMatchObject({ vatCents: stored!.vatCents, vat: stored!.vat, lines: [{ vatRate: 19 }] })
    expect(stored!.vat).toEqual([{ rate: 19, grossCents: 1190, vatCents: 190 }])
  })
})
