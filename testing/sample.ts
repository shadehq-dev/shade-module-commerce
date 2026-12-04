import { inArray } from 'drizzle-orm'
import type { ServiceContext } from '@shadestack/module-sdk/server'
import { moduleContext, runQueuedJobs } from '@shadestack/module-sdk/testing'
import { fakeMollie, mollieWebhook } from '@shadestack/module-payments/testing'
import { commerceOrders } from '../server/commerce.sql.ts'
import { checkout, getOrder, refundOrder, updateOrderStatus } from '../server/service.ts'
import type { Address } from '../shared/schema.ts'

/*
 * Development only: sample orders for a local instance's screenshots (the SHADE workspace's `pnpm screenshots:sample`).
 * Never imported by module.ts, so not in the module's package. Each order goes the way a customer's goes, through the
 * module's own services: placed (`checkout`), paid as Mollie reports it (the payments module's webhook, with the
 * stand-in for Mollie of that module's tests: nothing is sent to Mollie), then shipped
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

/**
 * Places the sample customers' orders for `skus` (published products' SKUs with stock, the first with the most)
 * and takes each to its outcome: three paid and waiting to ship, two shipped, one refunded. `ctx`: an admin's context
 * of this module (shipping and refunding need the shop's permissions). Each order has an idempotency key of its own,
 * so a second run adds nothing. Answers how many it placed.
 */
export async function seedSampleOrders(ctx: ServiceContext, options: { skus: readonly string[] }): Promise<{ placed: number }> {
  if (!options.skus.length) throw new Error('No SKUs to order: publish products with stock first')
  const keys = CUSTOMERS.map(customer => `sample-order-${customer.email}`)
  const known = new Set((await ctx.db.select({ key: commerceOrders.idempotencyKey }).from(commerceOrders).where(inArray(commerceOrders.idempotencyKey, keys))).map(row => row.key))
  // The stand-in for Mollie (the payments module's own) takes the place of the network for this seed only.
  const mollie = fakeMollie()
  try {
    let placed = 0
    for (const [n, customer] of CUSTOMERS.entries()) {
      if (known.has(keys[n]!)) continue
      const { orderId } = await checkout(ctx, {
        lines: [{ sku: options.skus[customer.item % options.skus.length]!, quantity: customer.quantity }],
        email: customer.email,
        name: customer.name,
        shippingAddress: customer.address,
        locale: 'nl'
      }, { idempotencyKey: keys[n]! })
      // The payment as the shop knows it: the payments module's own table is its own.
      const id = (await getOrder(ctx, orderId)).providerPaymentId
      if (!id || !mollie.remote.has(id)) throw new Error(`The order of ${customer.name} has no payment`)
      // Mollie reports it paid and calls the payments module's webhook; the shop hears it when the queued jobs run.
      mollie.report(id, { status: 'paid' })
      await mollieWebhook(moduleContext(ctx, 'payments'), id)
      await runQueuedJobs(ctx)
      if (customer.outcome === 'shipped') await updateOrderStatus(ctx, orderId, { status: 'fulfilled' })
      if (customer.outcome === 'refunded') await refundOrder(ctx, orderId, { reason: 'Retour: past niet' })
      placed++
    }
    return { placed }
  } finally {
    mollie.restore()
  }
}
