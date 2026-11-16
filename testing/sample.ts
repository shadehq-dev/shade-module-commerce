import { randomUUID } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import type { PaymentStatus, ServiceContext } from '@shadestack/plugin-sdk/server'
import { handlePaymentWebhook, tables, type PaymentProvider } from '@shadestack/plugin-sdk/testing'
import { commerceOrders } from '../server/commerce.sql.ts'
import { checkout, refundOrder, updateOrderStatus } from '../server/service.ts'
import type { Address } from '../shared/schema.ts'

/*
 * Development only: sample orders for a local instance's screenshots (the SHADE workspace's `pnpm screenshots:sample`).
 * Never imported by plugin.ts, so not in the plugin's package. Each order goes the way a customer's goes, through the
 * plugin's own services: placed (`checkout`), paid as the payment provider reports it (core's payment webhook, with a
 * stand-in provider in memory as in this plugin's tests: nothing is sent to Mollie), then shipped
 * (`updateOrderStatus`) or refunded (`refundOrder`) by the shop. No row is written directly. Every name and address is
 * made up (`example.org`).
 */

type Outcome = 'paid' | 'shipped' | 'refunded'
/** `item`: which of the seed's SKUs the order takes (the first has the most stock). */
interface Customer { name: string, email: string, address: Address, outcome: Outcome, quantity: number, item: number }

const CUSTOMERS: readonly Customer[] = [
  { name: 'Tim Jacobs', email: 'tim@example.org', address: { line1: 'Voorbeeldplein 3', postalCode: '3512 GH', city: 'Utrecht', country: 'NL' }, outcome: 'shipped', quantity: 1, item: 0 },
  { name: 'Sara Hendriks', email: 'sara@example.org', address: { line1: 'Proeflaan 21', postalCode: '3701 EF', city: 'Zeist', country: 'NL' }, outcome: 'shipped', quantity: 2, item: 0 },
  { name: 'Lisa Janssens', email: 'lisa@example.org', address: { line1: 'Voorbeeldstraat 40', postalCode: '9000', city: 'Gent', country: 'BE' }, outcome: 'refunded', quantity: 1, item: 2 },
  { name: 'Finn Peters', email: 'finn@example.org', address: { line1: 'Voorbeeldlei 8', postalCode: '2000', city: 'Antwerpen', country: 'BE' }, outcome: 'paid', quantity: 1, item: 3 },
  { name: 'Emma Willems', email: 'emma@example.org', address: { line1: 'Proefweg 4', postalCode: '3811 CD', city: 'Amersfoort', country: 'NL' }, outcome: 'paid', quantity: 1, item: 1 },
  { name: 'Noah van Dijk', email: 'noah@example.org', address: { line1: 'Voorbeeldstraat 12', postalCode: '3511 AB', city: 'Utrecht', country: 'NL' }, outcome: 'paid', quantity: 2, item: 0 }
]

/** A payment provider in memory: payments are open until the seed reports them paid; refunds always succeed. */
function standInProvider() {
  const remote = new Map<string, { status: PaymentStatus, amountCents: number, currency: string }>()
  const provider: PaymentProvider = {
    name: 'mollie',
    mode: 'test',
    createPayment: async (input) => {
      const id = `tr_sample${randomUUID().replaceAll('-', '').slice(0, 12)}`
      remote.set(id, { status: 'open', amountCents: input.amountCents, currency: 'EUR' })
      return { providerPaymentId: id, checkoutUrl: `https://payments.example.org/${id}` }
    },
    getPayment: async id => remote.get(id)!,
    cancel: async (id) => {
      remote.set(id, { ...remote.get(id)!, status: 'canceled' })
      return { status: 'canceled' as const }
    },
    refund: async () => ({ providerRefundId: `re_sample${randomUUID().replaceAll('-', '').slice(0, 12)}` }),
    parseWebhook: ({ rawBody }) => ({ providerPaymentId: new URLSearchParams(rawBody).get('id')! })
  }
  return { provider, remote }
}

/**
 * Places the sample customers' orders for `skus` (published products' SKUs with stock, the first with the most)
 * and takes each to its outcome: three paid and waiting to ship, two shipped, one refunded. `ctx`: an admin's context
 * of this plugin (shipping and refunding need the shop's permissions). Each order has an idempotency key of its own,
 * so a second run adds nothing. Answers how many it placed.
 */
export async function seedSampleOrders(ctx: ServiceContext, options: { skus: readonly string[] }): Promise<{ placed: number }> {
  if (!options.skus.length) throw new Error('No SKUs to order: publish products with stock first')
  const keys = CUSTOMERS.map(customer => `sample-order-${customer.email}`)
  const known = new Set((await ctx.db.select({ key: commerceOrders.idempotencyKey }).from(commerceOrders).where(inArray(commerceOrders.idempotencyKey, keys))).map(row => row.key))
  const { provider, remote } = standInProvider()
  // This plugin's context with the stand-in as the payment provider, for this seed only.
  const shop = Object.create(ctx, { payments: { value: provider, enumerable: true } }) as ServiceContext

  let placed = 0
  for (const [n, customer] of CUSTOMERS.entries()) {
    if (known.has(keys[n]!)) continue
    const { orderId } = await checkout(shop, {
      lines: [{ sku: options.skus[customer.item % options.skus.length]!, quantity: customer.quantity }],
      email: customer.email,
      name: customer.name,
      shippingAddress: customer.address,
      locale: 'nl'
    }, { idempotencyKey: keys[n]! })
    const [payment] = await ctx.db.select().from(tables.payments).where(eq(tables.payments.reference, orderId))
    const id = payment?.providerPaymentId
    if (!id || !remote.has(id)) throw new Error(`The order of ${customer.name} has no payment`)
    remote.set(id, { ...remote.get(id)!, status: 'paid' })
    await handlePaymentWebhook(shop, { rawBody: `id=${id}`, headers: {} })
    if (customer.outcome === 'shipped') await updateOrderStatus(shop, orderId, { status: 'fulfilled' })
    if (customer.outcome === 'refunded') await refundOrder(shop, orderId, { reason: 'Retour: past niet' })
    placed++
  }
  return { placed }
}
