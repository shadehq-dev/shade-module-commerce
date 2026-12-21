import { fileURLToPath } from 'node:url'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import payments from '@shadestack/module-payments'
import { fakeMollie, paymentsPayments, storeMollieKey, type FakeMollie } from '@shadestack/module-payments/testing'
import commerce from '../../module.ts'
import { commerceOrderLines, commerceOrders } from '../../server/commerce.sql.ts'
import { changeCart, viewCart } from '../../server/cart.ts'
import { checkout, listOrders } from '../../server/service.ts'
import { createEntry, publishEntry, stubVies, tables, grantCapability, testInstance, type TestInstance } from '@shadestack/module-sdk/testing'

const modulesDir = fileURLToPath(new URL('../../..', import.meta.url))
const germany = { line1: 'Hauptstraße 1', postalCode: '10115', city: 'Berlin', country: 'DE' as const }

/**
 * The business's VAT rates (SHADE's tax, decision 0002 point 21.6; the shop's own until EB4) and the VIES check, as the
 * cart and checkout charge them. The site's time zone is Europe/Amsterdam. The rates' screen, its permissions and its
 * audit are SHADE's tests (`shade/test/business/tax/server/tax.test.ts`).
 */
describe('commerce VAT rates', () => {
  let test: TestInstance
  let mollie: FakeMollie

  beforeAll(async () => {
    test = await testInstance([commerce, payments], {
      modulesDir,
      // One-Stop-Shop on and business customers: the delivery country's rates apply, and reverse charge.
      settings: { commerce: { shippingCents: 0, oss: true, businessCustomers: true } }
    })
    await grantCapability(test.db, 'payments', 'network', { hosts: ['api.mollie.com'] })
    // A mug at the standard rate (21% in the Netherlands, 19% in Germany by default).
    const mug = await createEntry(ctx(), 'commerce-products', { data: { title: 'Mok', slug: 'mok', variants: [{ sku: 'MOK', label: '', priceCents: 1190, trackStock: false }] } })
    await publishEntry(ctx(), 'commerce-products', mug.id, {})
  }, 60_000)
  afterAll(() => {
    stubVies({})
    return test.close()
  })
  beforeEach(async () => {
    mollie = fakeMollie()
    await storeMollieKey({ ...test, db: test.owner })
    await test.owner.delete(tables.vatRates)
    await test.owner.delete(tables.taxSettings)
    await test.owner.delete(tables.holds)
    await test.owner.delete(commerceOrderLines)
    await test.owner.delete(commerceOrders)
    await test.owner.delete(paymentsPayments)
  })

  afterEach(() => mollie.restore())

  const ctx = (role: 'admin' | 'editor' | null = 'admin') => test.ctx(role)
  let orders = 0
  /** A German consumer (or business, with its VAT number) orders one mug at `now`. */
  const order = (now: Date, vatNumber?: string) => checkout(ctx(null), {
    lines: [{ sku: 'MOK', quantity: 1 }], email: `klant${++orders}@voorbeeld.test`, name: 'Klant', shippingAddress: germany, locale: 'en',
    ...(vatNumber ? { business: { company: 'Firma GmbH', vatNumber } } : {})
  }, { idempotencyKey: `vat-${orders}` }, now)
  const chargedLine = async (orderId: string) => (await test.owner.select().from(commerceOrderLines).where(eq(commerceOrderLines.orderId, orderId)))[0]!.vatRate
  const cartVat = async (now: Date, extra: Record<string, string> = {}) => {
    const cart = await changeCart(ctx(null), { sku: 'MOK', quantity: 1 }, true)
    return viewCart(ctx(null), { cart: cart.id, locale: 'en', country: 'DE', ...extra }, now)
  }

  it('charges a rate of the business’s own in the cart and at checkout', async () => {
    const now = new Date()
    expect((await cartVat(now)).vat).toEqual([{ rate: '19%', amount: '€1.90' }])
    await test.owner.insert(tables.vatRates).values({ country: 'DE', kind: 'standard', rate: 20 })
    // The same price, with 20% inside it (1190 × 20 / 120 = 198.33).
    expect((await cartVat(now)).vat).toEqual([{ rate: '20%', amount: '€1.98' }])
    expect(await chargedLine((await order(now)).orderId)).toBe(20)
    // The Dutch standard rate (21%, from the EU rates data in the business module) comes off the price a
    // business abroad pays: 1190 / 1.21 = 983.
    await test.owner.insert(tables.vatRates).values({ country: 'NL', kind: 'standard', rate: 21 })
    expect((await cartVat(now, { vatNumber: 'DE123456789' })).total).toBe('€9.83')
  })

  it('charges a pending rate from 00:00 on its date in the site’s time zone', async () => {
    await test.owner.insert(tables.vatRates).values({ country: 'DE', kind: 'standard', pendingRate: 20, pendingFrom: '2027-01-01' })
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
    const [stored] = await test.owner.select().from(commerceOrders).where(eq(commerceOrders.id, placed.orderId))
    await test.owner.insert(tables.vatRates).values({ country: 'DE', kind: 'standard', rate: 22 })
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
    await test.owner.insert(tables.taxSettings).values({ vies: true })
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
