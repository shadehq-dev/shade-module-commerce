import { fileURLToPath } from 'node:url'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import payments from '@shadestack/plugin-payments'
import type { PaymentStatus } from '@shadestack/plugin-payments/shared'
import { callMollieWebhook, fakeMollie, paymentsPayments, storeMollieKey, type FakeMollie } from '@shadestack/plugin-payments/testing'
import { saveEntry, SYSTEM_ACTOR_ID } from '@shadestack/plugin-sdk/server'
import { createEntry, grantCapability, publishEntry, resolveDataSource, runQueuedJobs, tables, testInstance, updateEmailSettings, type TestInstance } from '@shadestack/plugin-sdk/testing'
import commerce from '../../plugin.ts'
import { checkoutCart, changeCart, productForCart, setCartCode, viewCart } from '../../server/cart.ts'
import { commerceCarts, commerceInvoices, commerceOrderDiscounts, commerceOrderLines, commerceOrders, commercePriceHistory, commercePromotions } from '../../server/commerce.sql.ts'
import { createPromotion, deletePromotion, endPromotion, issueCodes, listPromotions, updatePromotion } from '../../server/promotions.ts'
import { checkout, getOrder, releaseExpiredReservations, updateOrderStatus } from '../../server/service.ts'

/*
 * SH1 on the Voorbeeld sample's parts catalogue: a brake pad set (standard rate, in the Parts category) and a workshop
 * manual (reduced rate). Automatic promotions and codes at checkout, the order's use record, the VAT after the
 * discount, the price history and the lowest price of the last 30 days, and the team's rules for promotions.
 */

const pluginsDir = fileURLToPath(new URL('../../..', import.meta.url))
const address = { line1: 'Voorbeeldstraat 12', postalCode: '3511 AB', city: 'Utrecht', country: 'NL' as const }
const DAY = 24 * 3_600_000

describe('promotions', () => {
  let test: TestInstance
  let mollie: FakeMollie
  let parts: string
  let pads: string

  const ctx = (role: 'admin' | 'editor' | null = 'admin') => test.ctx(role)
  const as = (role: 'shop-manager' | 'order-handler') => test.ctx('editor', { extra: { actor: { id: SYSTEM_ACTOR_ID, role: 'editor', name: 'Mia', customRole: `commerce.${role}` } } })
  const order = (lines: { sku: string, quantity: number }[], code?: string) =>
    checkout(ctx(null), { lines, email: 'noah@example.org', name: 'Noah van Dijk', shippingAddress: address, locale: 'nl', ...(code ? { code } : {}) }, { idempotencyKey: `key-${Math.random()}` })
  const iso = (ms: number) => new Date(ms).toISOString()
  /** A promotion that runs from a moment ago, with no end. */
  const running = (input: Record<string, unknown>) => createPromotion(ctx(), { startsAt: iso(Date.now() - 1000), ...input })

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
    test = await testInstance([commerce, payments], { pluginsDir, settings: { commerce: { shippingCents: 695, reservationMinutes: 30 } } })
    await grantCapability(test.db, 'payments', 'network', { hosts: ['api.mollie.com'] })
    await updateEmailSettings(ctx(), { driver: 'smtp', fromName: 'Voorbeeld', fromAddress: 'winkel@voorbeeld.test', smtp: { host: 'smtp.voorbeeld.test', port: 587, secure: false, username: '' } })
    // The parts catalogue, first published 60 days ago at its old prices.
    vi.setSystemTime(Date.now() - 60 * DAY)
    const category = await createEntry(ctx(), 'commerce-categories', { data: { title: 'Onderdelen', slug: 'onderdelen' } })
    await publishEntry(ctx(), 'commerce-categories', category.id, {})
    parts = category.id
    const set = await createEntry(ctx(), 'commerce-products', { data: { title: 'Remblokken set', slug: 'remblokken', category: parts, variants: [{ sku: 'REM-01', label: '', priceCents: 5_000, trackStock: false }] } })
    await publishEntry(ctx(), 'commerce-products', set.id, {})
    pads = set.id
    const manual = await createEntry(ctx(), 'commerce-products', { data: { title: 'Werkplaatshandboek', slug: 'handboek', vatCategory: 'reduced', variants: [{ sku: 'BOEK-01', label: '', priceCents: 1_090, trackStock: false }] } })
    await publishEntry(ctx(), 'commerce-products', manual.id, {})
    // 20 days ago the brake pads came down to 48.40.
    vi.setSystemTime(Date.now() + 40 * DAY)
    await saveEntry(ctx(), 'commerce-products', pads, { baseVersionId: set.meta.latestVersionId, data: { title: 'Remblokken set', slug: 'remblokken', category: parts, variants: [{ sku: 'REM-01', label: '', priceCents: 4_840, trackStock: false }] } })
    await publishEntry(ctx(), 'commerce-products', pads, {})
    vi.setSystemTime(Date.now() + 20 * DAY)
  }, 60_000)
  afterAll(async () => {
    vi.useRealTimers()
    await test.close()
  })
  afterEach(() => mollie.restore())
  beforeEach(async () => {
    vi.setSystemTime(Date.now() + 61_000)
    mollie = fakeMollie()
    await test.owner.delete(tables.holds)
    await test.owner.delete(commerceOrders)
    await test.owner.delete(commercePromotions)
    await test.owner.delete(paymentsPayments)
    await storeMollieKey({ ...test, db: test.owner })
  })

  it('keeps each SKU\'s price over time, from its publishing', async () => {
    const history = await test.owner.select().from(commercePriceHistory).where(eq(commercePriceHistory.sku, 'REM-01')).orderBy(commercePriceHistory.from)
    expect(history.map(period => [period.priceCents, period.to === null])).toEqual([[5_000, false], [4_840, true]])
    expect(history[0]!.to).toEqual(history[1]!.from)
  })

  it('takes an automatic promotion off before the VAT, and keeps it with the order', async () => {
    await running({ name: 'Onderdelenweek', kind: 'percent', trigger: 'automatic', percent: 10, scope: 'categories', categoryIds: [parts] })
    const placed = await order([{ sku: 'REM-01', quantity: 1 }, { sku: 'BOEK-01', quantity: 1 }])
    const [row] = await test.owner.select().from(commerceOrders)
    // 48.40 less 4.84, the manual as it is, and shipping.
    expect(row).toMatchObject({ subtotalCents: 4_356 + 1_090, shippingCents: 695, totalCents: 4_356 + 1_090 + 695 })
    const lines = await test.owner.select().from(commerceOrderLines).orderBy(commerceOrderLines.position)
    expect(lines.map(line => [line.sku, line.totalCents, line.discountCents])).toEqual([['REM-01', 4_840, 484], ['BOEK-01', 1_090, 0]])
    // The VAT is on 43.56 at 21%, not on 48.40.
    expect(row!.vat.find(line => line.rate === 21)!.grossCents - Math.round(695 * 4_356 / 5_446)).toBe(4_356)
    const shown = await getOrder(ctx(), placed.orderId)
    expect(shown.discounts).toEqual([{ name: 'Onderdelenweek', kind: 'percent', code: null, goodsCents: 484, shippingCents: 0 }])
  })

  it('applies a code once per use: the use is the order\'s, never the person\'s', async () => {
    const promotion = await createPromotion(as('shop-manager'), { name: 'Welkom', kind: 'amount', trigger: 'code', amountCents: 500, startsAt: iso(Date.now() - 1000) })
    const { codes } = await issueCodes(as('shop-manager'), promotion.id, { count: 1, uses: 1 })
    expect(codes).toHaveLength(1)
    await expect(order([{ sku: 'BOEK-01', quantity: 1 }], 'WRONG12345')).rejects.toMatchObject({ code: 'VALIDATION', issues: [{ path: 'code', message: 'This code does not work' }] })
    const placed = await order([{ sku: 'REM-01', quantity: 1 }, { sku: 'BOEK-01', quantity: 1 }], codes[0]!.toLowerCase())
    // 5.00 over 48.40 and 10.90, in proportion.
    const lines = await test.owner.select().from(commerceOrderLines).orderBy(commerceOrderLines.position)
    expect(lines.map(line => line.discountCents)).toEqual([408, 92])
    expect(await test.owner.select({ code: commerceOrderDiscounts.code, goodsCents: commerceOrderDiscounts.goodsCents }).from(commerceOrderDiscounts)).toEqual([{ code: codes[0], goodsCents: 500 }])
    // Used up: the same person or anyone else.
    await expect(order([{ sku: 'BOEK-01', quantity: 1 }], codes[0])).rejects.toMatchObject({ issues: [{ path: 'code' }] })
    expect((await listPromotions(ctx())).items[0]).toMatchObject({ id: promotion.id, orders: 1, codesIssued: 1 })
    void placed
  })

  /** "Mollie" reports a status for the order's payment, and calls the webhook. */
  async function report(orderId: string, status: PaymentStatus) {
    const [payment] = await test.owner.select().from(paymentsPayments).where(eq(paymentsPayments.reference, orderId))
    mollie.report(payment!.providerPaymentId!, { status })
    await callMollieWebhook(test, payment!.providerPaymentId!)
    await runQueuedJobs(ctx())
  }

  it('issues a code the team chose, and gives its use back when the order ends unpaid', async () => {
    const promotion = await running({ name: 'Zomer', kind: 'percent', trigger: 'code', percent: 10 })
    expect((await issueCodes(as('shop-manager'), promotion.id, { uses: 1, text: 'zomer25' })).codes).toEqual(['ZOMER25'])
    await expect(issueCodes(ctx(), promotion.id, { uses: 1, text: 'ZOMER25' })).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(issueCodes(ctx(), promotion.id, { count: 2, text: 'HERFST25' })).rejects.toMatchObject({ code: 'VALIDATION' })
    await expect(issueCodes(ctx(), promotion.id, { text: 'A-B' })).rejects.toMatchObject({ code: 'VALIDATION' })
    const used = () => order([{ sku: 'BOEK-01', quantity: 1 }], 'Zomer25')
    const refused = { code: 'VALIDATION', issues: [{ path: 'code', message: 'This code does not work' }] }

    // The payment fails: the use comes back, and the next order may use it.
    const failed = await used()
    await expect(used()).rejects.toMatchObject(refused)
    await report(failed.orderId, 'failed')
    // The reservation lapses.
    await used()
    expect((await releaseExpiredReservations(ctx(), new Date(Date.now() + 31 * 60_000))).released).toBe(1)
    // The team cancels it.
    const cancelled = await used()
    await updateOrderStatus(ctx(), cancelled.orderId, { status: 'cancelled' })
    // Paid after it was cancelled: the use is taken again, and the order keeps its discount.
    const third = await used()
    await expect(used()).rejects.toMatchObject(refused)
    await report(cancelled.orderId, 'paid')
    expect((await getOrder(ctx(), cancelled.orderId)).discounts).toMatchObject([{ code: 'ZOMER25' }])
    expect((await getOrder(ctx(), third.orderId)).discounts).toMatchObject([{ code: 'ZOMER25' }])
  })

  it('never passes a code\'s limit, also when two checkouts use it at once', async () => {
    const promotion = await running({ name: 'Eén keer', kind: 'percent', trigger: 'code', percent: 10 })
    const [code] = (await issueCodes(ctx(), promotion.id, {})).codes
    const results = await Promise.allSettled([order([{ sku: 'BOEK-01', quantity: 1 }], code), order([{ sku: 'BOEK-01', quantity: 1 }], code)])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect(await test.owner.select().from(commerceOrders)).toHaveLength(1)
  })

  it('gives the larger of a code that does not combine and the automatic promotion', async () => {
    await running({ name: 'Alles 10%', kind: 'percent', trigger: 'automatic', percent: 10 })
    const small = await running({ name: 'Klein', kind: 'percent', trigger: 'code', percent: 5 })
    const [code] = (await issueCodes(ctx(), small.id, { uses: 5 })).codes
    // The cart shows the automatic promotion and says why the code is not used.
    const cart = await changeCart(ctx(null), { cart: '', sku: 'REM-01', quantity: 1 }, true)
    expect(await setCartCode(ctx(null), { cart: cart.id, code: code!, locale: 'en' })).toEqual({ applied: true, message: '' })
    const view = await viewCart(ctx(null), { cart: cart.id, locale: 'en' })
    expect(view).toMatchObject({ code: code, codeMessage: 'The running promotion takes more off, so your code is not used.', discounts: [{ name: 'Alles 10%', amount: expect.stringContaining('4.84') }] })
    // Checkout places it with the automatic promotion, and the code keeps its use.
    await checkoutCart(ctx(null), { cart: cart.id, fullName: 'Noah van Dijk', email: 'noah@example.org', line1: 'Voorbeeldstraat', houseNumber: '12', postalCode: '3511 AB', city: 'Utrecht', country: 'NL' }, { idempotencyKey: 'cart-key', ip: null })
    expect(await test.owner.select({ name: commerceOrderDiscounts.name, code: commerceOrderDiscounts.code }).from(commerceOrderDiscounts)).toEqual([{ name: 'Alles 10%', code: null }])
    expect(await test.owner.select().from(commerceCarts).where(eq(commerceCarts.id, cart.id))).toEqual([])
  })

  it('refuses a code that does not work in the cart, without keeping it', async () => {
    const cart = await changeCart(ctx(null), { cart: '', sku: 'BOEK-01', quantity: 1 }, true)
    expect(await setCartCode(ctx(null), { cart: cart.id, code: 'NOTACODE1', locale: 'nl' })).toEqual({ applied: false, message: 'Deze code werkt niet.' })
    expect((await viewCart(ctx(null), { cart: cart.id })).code).toBe('')
  })

  it('makes shipping free with a code, and the invoice shows the discount', async () => {
    const free = await running({ name: 'Gratis verzending', kind: 'free-shipping', trigger: 'code' })
    await running({ name: 'Onderdelenweek', kind: 'percent', trigger: 'automatic', percent: 10, scope: 'skus', skus: ['REM-01'] })
    const [code] = (await issueCodes(ctx(), free.id, { uses: 10 })).codes
    const placed = await order([{ sku: 'REM-01', quantity: 1 }], code)
    const [row] = await test.owner.select().from(commerceOrders)
    // Free shipping (6.95) beats 10% off (4.84): the code alone.
    expect(row).toMatchObject({ shippingCents: 0, subtotalCents: 4_840, totalCents: 4_840 })
    const [payment] = await test.owner.select().from(paymentsPayments).where(eq(paymentsPayments.reference, placed.orderId))
    mollie.report(payment!.providerPaymentId!, { status: 'paid' })
    await callMollieWebhook(test, payment!.providerPaymentId!)
    await runQueuedJobs(ctx())
    expect(await test.owner.select({ totalCents: commerceInvoices.totalCents }).from(commerceInvoices)).toEqual([{ totalCents: 4_840 }])
  })

  it('shows the lowest price of the 30 days before a reduction on the product\'s pages', async () => {
    // No reduction: no was price, though the price came down 20 days ago from 50.00 (the base price lowered).
    expect(await productForCart(ctx(null), { slug: 'remblokken', locale: 'nl' })).toMatchObject({ was: expect.stringContaining('50,00') })
    await running({ name: 'Remmenweek', kind: 'percent', trigger: 'automatic', percent: 20, scope: 'skus', skus: ['REM-01'] })
    // 20% off 48.40 is 38.72; the lowest of the 30 days before the promotion is 48.40 (50.00 ended 20 days ago, inside the window, but higher).
    const product = await productForCart(ctx(null), { slug: 'remblokken', locale: 'nl' })
    expect(product).toMatchObject({ price: expect.stringContaining('38,72'), was: expect.stringContaining('48,40') })
    const grid = await resolveDataSource(ctx(), 'commerce.products', { sort: 'title', limit: 10 }, { locale: 'nl' })
    expect(grid.find(item => item.data.title === 'Remblokken set')!.data).toMatchObject({ price: expect.stringContaining('38,72'), was: expect.stringContaining('48,40') })
    expect(grid.find(item => item.data.title === 'Werkplaatshandboek')!.data).toMatchObject({ was: '' })
  })

  it('changes only the end of a promotion that started, and deletes only one that has not', async () => {
    const started = await running({ name: 'Loopt', kind: 'percent', trigger: 'automatic', percent: 10 })
    const input = { name: 'Loopt', kind: 'percent', trigger: 'automatic', percent: 10, startsAt: started.startsAt }
    await expect(updatePromotion(ctx(), started.id, { ...input, percent: 50 })).rejects.toMatchObject({ code: 'CONFLICT' })
    const until = iso(Date.now() + DAY)
    expect(await updatePromotion(ctx(), started.id, { ...input, endsAt: until })).toMatchObject({ endsAt: until, percent: 10 })
    await expect(deletePromotion(ctx(), started.id)).rejects.toMatchObject({ code: 'CONFLICT' })
    expect(await endPromotion(ctx(), started.id)).toMatchObject({ state: 'ended' })
    const later = await createPromotion(ctx(), { name: 'Straks', kind: 'amount', trigger: 'code', amountCents: 1_000, startsAt: iso(Date.now() + DAY) })
    expect(await updatePromotion(ctx(), later.id, { name: 'Straks', kind: 'amount', trigger: 'code', amountCents: 2_000, startsAt: later.startsAt })).toMatchObject({ amountCents: 2_000, state: 'scheduled' })
    expect(await deletePromotion(ctx(), later.id)).toEqual({ ok: true })
  })

  it('is the shop manager\'s: editors and order handlers may not', async () => {
    await expect(listPromotions(ctx('editor'))).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(listPromotions(as('order-handler'))).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(listPromotions(as('shop-manager'))).resolves.toEqual({ items: [] })
  })
})
