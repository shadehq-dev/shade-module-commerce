import { fileURLToPath } from 'node:url'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { PaymentStatus } from '@shadestack/plugin-payments/shared'
import payments from '@shadestack/plugin-payments'
import { callMollieWebhook, fakeMollie, paymentsPayments, storeMollieKey, type FakeMollie } from '@shadestack/plugin-payments/testing'
import commerce from '../../plugin.ts'
import { commerceCarts, commerceOrderLines, commerceOrders, commerceStock } from '../../server/commerce.sql.ts'
import { changeCart, checkoutCart, productForCart, viewCart } from '../../server/cart.ts'
import { CartAnswer, CartCheckoutAnswer, ProductAnswer } from '../../shared/schema.ts'
import { createEntry, grantCapability, publishEntry, purgeExpired, runQueuedJobs, tables, updateEmailSettings } from '@shadestack/plugin-sdk/testing'
import type { ServiceContext } from '@shadestack/plugin-sdk/server'
import {
  testInstance,
  type EmailDriver,
  type TestInstance
} from '@shadestack/plugin-sdk/testing'
import { orderStatus } from '../../server/service.ts'
import { setStock } from '../../server/stock.ts'

/** Counters in memory, as the payments plugin's tests give them. */
function memoryCounters(): NonNullable<ServiceContext['counters']> {
  const counts = new Map<string, number>()
  return {
    hit: async (key, window) => {
      const count = (counts.get(key) ?? 0) + 1
      counts.set(key, count)
      return { count, allowed: count <= window.limit, resetAt: Date.now() + window.windowMs }
    },
    peek: async key => counts.get(key) ?? 0,
    reset: async key => void counts.delete(key),
    keys: async prefix => [...counts.keys()].filter(key => key.startsWith(prefix))
  }
}

const pluginsDir = fileURLToPath(new URL('../../..', import.meta.url))

describe('commerce', () => {
  let test: TestInstance
  let sent: Parameters<EmailDriver['send']>[0][]
  /** The channels of the messages between containers: realtime updates (decision 0010 point 24). */
  let published: string[]
  let mollie: FakeMollie
  let counters: ReturnType<typeof memoryCounters>

  beforeAll(async () => {
    test = await testInstance([commerce, payments], {
      pluginsDir,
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
  afterAll(() => test.close())
  afterEach(() => mollie.restore())
  beforeEach(async () => {
    sent = []
    published = []
    counters = memoryCounters()
    mollie = fakeMollie()
    await test.db.delete(tables.queueOutbox)
    await test.db.delete(tables.holds)
    await test.db.delete(commerceOrderLines)
    await test.db.delete(commerceOrders)
    await test.db.delete(paymentsPayments)
    await storeMollieKey(test)
    await test.db.delete(commerceStock)
    await test.db.insert(commerceStock).values({ sku: 'MOK', onHand: 3 })
  })

  // As core calls the plugin: its code reads its own settings only on such a context (decision 0008).
  const ctx = (role: 'admin' | 'editor' | 'ai' | null = 'admin') => test.ctx(role)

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
      // The shop's shipping countries in their order (the 14 by default), the first chosen.
      expect(shown.countries[0]).toEqual({ code: 'NL', name: 'Nederland' })
      expect(shown.countries).toHaveLength(14)
      // Set to 0, a line goes; an unknown or empty cart shows empty.
      expect(await changeCart(ctx(null), { cart: first.id, sku: 'POS-L', quantity: 0 }, false)).toEqual({ id: first.id, count: 3 })
      expect(await view('')).toMatchObject({ id: '', count: 0, lines: [] })
      expect(await view('3f1c2b9e-5a4d-4e6f-8a7b-1c2d3e4f5a6b')).toMatchObject({ id: '', count: 0 })
    })

    it('keeps both products when two are added to one cart at the same moment', async () => {
      const cart = await changeCart(ctx(null), { cart: '', sku: 'POS-S' }, true)
      await Promise.all([
        changeCart(ctx(null), { cart: cart.id, sku: 'MOK' }, true),
        changeCart(ctx(null), { cart: cart.id, sku: 'POS-L' }, true)
      ])
      const [row] = await test.db.select({ lines: commerceCarts.lines }).from(commerceCarts).where(eq(commerceCarts.id, cart.id))
      expect(row!.lines.map(line => line.sku).sort()).toEqual(['MOK', 'POS-L', 'POS-S'])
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
      await expect(checkoutCart(ctx(null), { ...form, website: 'spam.example' }, { idempotencyKey: 'bot', ip: null })).rejects.toMatchObject({ code: 'VALIDATION' })
      const placed = await checkoutCart(ctx(null), form, { idempotencyKey: 'cart-1', ip: null })
      expect(CartCheckoutAnswer.safeParse(placed).success).toBe(true)
      expect(await orderStatus(ctx(null), placed.order)).toEqual({ number: placed.number, status: 'pending', tracking: null })
      const [row] = await test.db.select().from(commerceOrders)
      expect(row).toMatchObject({ name: 'Ann de Vries', totalCents: 1250 + 495 })
      expect(await test.db.select().from(commerceCarts).where(eq(commerceCarts.id, cart.id))).toEqual([])
      await expect(checkoutCart(ctx(null), form, { idempotencyKey: 'cart-2', ip: null })).rejects.toMatchObject({ code: 'VALIDATION' })
    })

    it('puts a separate house number after the street, and keeps a KvK number given for a business with the order', async () => {
      const form = { fullName: 'Ann de Vries', email: 'ann@example.org', line1: 'Voorbeeldstraat', houseNumber: '12', postalCode: '1011 AB', city: 'Amsterdam', country: 'NL', locale: 'nl', website: '' }
      const first = await changeCart(ctx(null), { cart: '', sku: 'MOK' }, true)
      await checkoutCart(ctx(null), { ...form, cart: first.id, isBusiness: true, company: 'Voorbeeld B.V.', vatNumber: 'NL123456789B01', kvkNumber: '12345678' }, { idempotencyKey: 'cart-kvk', ip: null })
      const second = await changeCart(ctx(null), { cart: '', sku: 'MOK' }, true)
      await checkoutCart(ctx(null), { ...form, cart: second.id, houseNumber: '', isBusiness: true, company: 'Voorbeeld B.V.', vatNumber: 'NL123456789B01', kvkNumber: '' }, { idempotencyKey: 'cart-nokvk', ip: null })
      const rows = await test.db.select().from(commerceOrders).orderBy(commerceOrders.createdAt)
      expect(rows.map(row => [row.shippingAddress.line1, row.company, row.kvkNumber])).toEqual([['Voorbeeldstraat 12', 'Voorbeeld B.V.', '12345678'], ['Voorbeeldstraat', 'Voorbeeld B.V.', null]])
      await expect(checkoutCart(ctx(null), { ...form, cart: first.id, kvkNumber: '123' }, { idempotencyKey: 'cart-bad', ip: null })).rejects.toMatchObject({ code: 'VALIDATION' })
    })

    it('checks out what is still for sale when a product left the sale, and refuses a cart with nothing left', async () => {
      const cart = await changeCart(ctx(null), { cart: '', sku: 'MOK' }, true)
      const gone = await changeCart(ctx(null), { cart: '', sku: 'POS-S' }, true)
      // A poster's SKU was renamed after it was added: the cart still holds the old one.
      await test.db.update(commerceCarts).set({ lines: [{ sku: 'MOK', quantity: 1 }, { sku: 'OLD-SKU', quantity: 2 }] }).where(eq(commerceCarts.id, cart.id))
      await test.db.update(commerceCarts).set({ lines: [{ sku: 'OLD-SKU', quantity: 2 }] }).where(eq(commerceCarts.id, gone.id))
      const form = { fullName: 'Ann de Vries', email: 'ann@example.org', line1: 'Voorbeeldstraat 1', postalCode: '1011 AB', city: 'Amsterdam', country: 'NL', locale: 'nl', website: '', elapsedMs: 5000 }
      const shown = await viewCart(ctx(null), { cart: cart.id, locale: 'nl' })
      await checkoutCart(ctx(null), { ...form, cart: cart.id }, { idempotencyKey: 'cart-dead', ip: null })
      const [row] = await test.db.select().from(commerceOrders)
      expect(shown.lines.map(line => line.sku)).toEqual(['MOK'])
      expect(row).toMatchObject({ totalCents: 1250 + 495 })
      expect(await test.db.select({ sku: commerceOrderLines.sku }).from(commerceOrderLines)).toEqual([{ sku: 'MOK' }])
      await expect(checkoutCart(ctx(null), { ...form, cart: gone.id }, { idempotencyKey: 'cart-none', ip: null })).rejects.toMatchObject({ code: 'VALIDATION' })
    })

    it('gives a product\'s variants with their prices and whether they can be bought now', async () => {
      await setStock(ctx(), 'MOK', { onHand: 2, expectedOnHand: 3 })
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
