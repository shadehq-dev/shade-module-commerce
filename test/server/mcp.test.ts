import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createEntry, publishEntry, tables, testInstance, validatePlugin, type TestInstance } from '@shadestack/plugin-sdk/testing'
import { findOrAddContact, hold } from '@shadestack/plugin-sdk/server'
import payments from '@shadestack/plugin-payments'
import commerce from '../../plugin.ts'
import { commerceOrderLines, commerceOrders, commerceStock } from '../../server/commerce.sql.ts'
import { commerceTools } from '../../server/mcp.ts'

// The AI's read-only tools (SH4): what they are declared as, who they refuse, and what they answer.
describe('the MCP tools', () => {
  let test: TestInstance
  const address = { line1: 'Voorbeeldstraat 1', postalCode: '1011 AB', city: 'Amsterdam', country: 'NL' as const }

  beforeAll(async () => {
    test = await testInstance([commerce, payments], { pluginsDir: fileURLToPath(new URL('../../..', import.meta.url)) })
    const admin = test.ctx('admin')
    const mug = await createEntry(admin, 'commerce-products', { data: { title: 'Mok', slug: 'mok', variants: [{ sku: 'MOK', label: '', priceCents: 1250, trackStock: true }] } })
    await publishEntry(admin, 'commerce-products', mug.id, {})
    const bowl = await createEntry(admin, 'commerce-products', { data: { title: 'Kom', slug: 'kom', variants: [{ sku: 'KOM', label: '', priceCents: 900, trackStock: true }] } })
    await publishEntry(admin, 'commerce-products', bowl.id, {})
    const poster = await createEntry(admin, 'commerce-products', { data: { title: 'Poster', slug: 'poster', variants: [{ sku: 'POS', label: '', priceCents: 1500, trackStock: false }] } })
    await publishEntry(admin, 'commerce-products', poster.id, {})
  }, 60_000)
  afterAll(() => test.close())
  beforeEach(async () => {
    await test.owner.delete(tables.holds)
    await test.owner.delete(commerceOrderLines)
    await test.owner.delete(commerceOrders)
    await test.owner.delete(commerceStock)
  })

  const run = (name: string, input: Record<string, unknown>, role: 'admin' | 'editor' | 'ai' | null = 'ai') => {
    const { spec } = commerceTools.find(tool => tool.spec.name === name)!
    return spec.handler(test.ctx(role), spec.input.parse(input))
  }
  const tables_ = () => Promise.all([commerceOrders, commerceOrderLines, commerceStock].map(table => test.owner.select().from(table)))

  async function seed() {
    const later = new Date(Date.now() + 3600_000)
    const base = { contactId: await findOrAddContact(test.ctx('admin'), { email: 'ann@example.org' }), name: 'Ann de Vries', company: 'Voorbeeld BV', vatNumber: 'NL123456789B01', shippingAddress: address, subtotalCents: 1250, totalCents: 1250, vatCents: 217, expiresAt: later }
    const [paid, shipped, pending] = await test.owner.insert(commerceOrders).values([
      { ...base, number: '2026-1', status: 'paid', paidAt: new Date(), refundedCents: 250 },
      { ...base, number: '2026-2', status: 'fulfilled', paidAt: new Date() },
      { ...base, number: '2026-3', status: 'pending' }
    ]).returning()
    await test.owner.insert(commerceOrderLines).values([
      { orderId: paid!.id, position: 0, sku: 'MOK', title: 'Mok', unitCents: 1250, quantity: 1, totalCents: 1250 },
      { orderId: shipped!.id, position: 0, sku: 'MOK', title: 'Mok', unitCents: 1250, quantity: 1, totalCents: 1250 },
      { orderId: pending!.id, position: 0, sku: 'MOK', title: 'Mok', unitCents: 1250, quantity: 1, totalCents: 1250 }
    ])
    await test.owner.insert(commerceStock).values([{ sku: 'MOK', onHand: 2 }, { sku: 'KOM', onHand: 40 }])
    // The pending order's mug, held for it (SHADE's holds).
    await hold(test.ctx('admin'), { resource: 'sku:MOK', expiresAt: later, group: `order:${pending!.id}` })
  }

  it('are safe for the AI, read-only and gated by commerce.read, which the plugin grants to ai (the loader checks it)', () => {
    expect(commerceTools.map(tool => tool.spec.name)).toEqual(['commerce_orders_to_ship', 'commerce_sales_today', 'commerce_low_stock'])
    for (const { spec, exposure } of commerceTools) {
      expect({ exposure, action: spec.action, readOnly: spec.readOnly, destructive: spec.destructive }).toEqual({ exposure: 'safe-for-ai', action: 'commerce.read', readOnly: true, destructive: undefined })
    }
    expect(commerce.permissions?.grants?.ai).toEqual(['commerce.read'])
    expect(() => validatePlugin(commerce)).not.toThrow()
  })

  it('refuse an actor without commerce.read', async () => {
    for (const { spec } of commerceTools) {
      for (const role of [null, 'editor'] as const) {
        await expect(spec.handler(test.ctx(role), spec.input.parse({}))).rejects.toMatchObject({ code: expect.stringMatching(/^(FORBIDDEN|UNAUTHORIZED)$/) })
      }
    }
  })

  it('answer from the orders and the stock, give nothing about who ordered, and change nothing', async () => {
    await seed()
    const before = JSON.stringify(await tables_())

    const toShip = await run('commerce_orders_to_ship', {}) as { count: number, orders: { number: string, country: string, lines: unknown[] }[] }
    expect(toShip.count).toBe(1)
    expect(toShip.orders).toMatchObject([{ number: '2026-1', totalCents: 1250, currency: 'EUR', country: 'NL', oversold: false, lines: [{ sku: 'MOK', title: 'Mok', quantity: 1 }] }])

    const sales = await run('commerce_sales_today', {}) as { orders: number, currencies: unknown[] }
    expect(sales.orders).toBe(2)
    expect(sales.currencies).toEqual([{ currency: 'EUR', orders: 2, totalCents: 2500, vatCents: 434, refundedCents: 250 }])
    expect((await run('commerce_sales_today', { date: '2020-01-01' }) as { orders: number }).orders).toBe(0)

    // Only the mug is low (2 on hand, 1 reserved); the bowl is well stocked and the poster does not track stock.
    expect(await run('commerce_low_stock', {})).toEqual({ threshold: 3, count: 1, items: [{ sku: 'MOK', title: 'Mok', onHand: 2, reserved: 1, available: 1 }] })

    // Not a name, email address, street, postal code, company or VAT number leaves.
    const everything = JSON.stringify([toShip, sales])
    for (const secret of ['Ann', 'example.org', 'Voorbeeldstraat', '1011', 'Voorbeeld BV', 'NL123456789B01']) expect(everything).not.toContain(secret)
    expect(JSON.stringify(await tables_())).toBe(before)
  })
})
