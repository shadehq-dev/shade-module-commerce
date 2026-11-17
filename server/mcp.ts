import { and, asc, count, eq, gte, inArray, lt, sql } from 'drizzle-orm'
import { addDays, assertCan, localParts, readSiteSettings, zonedInstant, type PluginMcpTool, type ServiceContext } from '@shadestack/plugin-sdk/server'
import * as z from 'zod'
import { commerceOrderLines, commerceOrders, commerceStock } from './commerce.sql.ts'
import { commerceProducts, commerceProductsVersions, commerceProductsVersionsVariants } from './collections.generated.sql.ts'
import { publishedVariants } from './stock.ts'

/*
 * The AI's read-only tools for the shop (SH4): an assistant can answer "what has to go out today?" from the same
 * orders and stock as the Orders and Stock screens. Each is `safe-for-ai`, gated by `commerce.read` (granted to `ai`),
 * and each handler checks it again. The screens' own action, `commerce.orders.read`, shows who ordered, so the AI never
 * holds it: these tools give numbers, products, quantities, amounts and the country a parcel goes to, and never a
 * customer's name, email address, street address, VAT number or company. Nothing refunds, ships or changes anything.
 * Amounts are the cents the order was charged, as the order holds them.
 */

/** A tool, safe for the AI and read-only (core checks its action at load and before each call). */
function tool<I extends z.ZodObject>(spec: { name: string, description: string, input: I, handler: (ctx: ServiceContext, input: z.output<I>) => Promise<unknown> }): PluginMcpTool {
  // Kept: core parses the input with `spec.input` before it calls the handler, which TypeScript can't relate to the
  // SDK's one handler type for every tool.
  return { spec: { ...spec, action: 'commerce.read', readOnly: true } as unknown as PluginMcpTool['spec'], exposure: 'safe-for-ai' }
}

/** Stock this low or lower counts as low, as the product pages' "low" does. */
const LOW_STOCK = 3

export const commerceTools: PluginMcpTool[] = [
  tool({
    name: 'commerce_orders_to_ship',
    description: 'The paid orders not shipped yet, oldest first (the first to ship): number, when it was paid, the amount in cents with its currency, the country it goes to, whether it was paid after the stock ran out (oversold: check the stock first), and what is in it (SKU, title, quantity). Also the total number waiting. Nothing about who ordered: no name, email address or street address.',
    input: z.object({ limit: z.number().int().min(1).max(50).default(20).describe('How many orders, 1 to 50') }),
    handler: async (ctx, input) => {
      assertCan(ctx.actor, 'commerce.read')
      const paid = eq(commerceOrders.status, 'paid')
      const [orders, [total]] = await Promise.all([
        ctx.db.select({ id: commerceOrders.id, number: commerceOrders.number, paidAt: commerceOrders.paidAt, totalCents: commerceOrders.totalCents, currency: commerceOrders.currency, shippingAddress: commerceOrders.shippingAddress, oversold: commerceOrders.oversold })
          .from(commerceOrders).where(paid).orderBy(asc(commerceOrders.createdAt), asc(commerceOrders.id)).limit(input.limit),
        ctx.db.select({ value: count() }).from(commerceOrders).where(paid)
      ])
      const lines = orders.length
        ? await ctx.db.select({ orderId: commerceOrderLines.orderId, sku: commerceOrderLines.sku, title: commerceOrderLines.title, quantity: commerceOrderLines.quantity })
          .from(commerceOrderLines).where(inArray(commerceOrderLines.orderId, orders.map(order => order.id))).orderBy(asc(commerceOrderLines.position))
        : []
      return {
        count: total?.value ?? 0,
        orders: orders.map(order => ({
          number: order.number,
          paidAt: order.paidAt?.toISOString() ?? null,
          totalCents: order.totalCents,
          currency: order.currency,
          country: order.shippingAddress.country,
          oversold: order.oversold,
          lines: lines.filter(line => line.orderId === order.id).map(({ sku, title, quantity }) => ({ sku, title, quantity }))
        }))
      }
    }
  }),
  tool({
    name: 'commerce_sales_today',
    description: 'What was sold on one day (today unless date is given) in the site\'s time zone: the orders paid that day, with their count, what was charged, the VAT in it and what has been refunded since, in cents, per currency. Totals only; no order and no customer is listed.',
    input: z.object({ date: z.iso.date().optional().describe('A date, such as 2026-11-18; today when left out') }),
    handler: async (ctx, input) => {
      assertCan(ctx.actor, 'commerce.read')
      const timeZone = (await readSiteSettings(ctx.db)).timeZone
      const date = input.date ?? localParts(new Date(), timeZone).date
      const rows = await ctx.db.select({
        currency: commerceOrders.currency,
        orders: count(),
        totalCents: sql<number>`coalesce(sum(${commerceOrders.totalCents}), 0)::int`,
        vatCents: sql<number>`coalesce(sum(${commerceOrders.vatCents}), 0)::int`,
        refundedCents: sql<number>`coalesce(sum(${commerceOrders.refundedCents}), 0)::int`
      }).from(commerceOrders).where(and(
        gte(commerceOrders.paidAt, zonedInstant(date, '00:00', timeZone)),
        lt(commerceOrders.paidAt, zonedInstant(addDays(date, 1), '00:00', timeZone))
      )).groupBy(commerceOrders.currency).orderBy(asc(commerceOrders.currency))
      return { date, timeZone, orders: rows.reduce((sum, row) => sum + row.orders, 0), currencies: rows }
    }
  }),
  tool({
    name: 'commerce_low_stock',
    description: 'The tracked products (SKUs) with 3 or fewer available, fewest first: SKU, title, on hand, reserved for orders being paid and available (on hand minus reserved). Products that do not track stock are not listed.',
    input: z.object({}),
    handler: async (ctx) => {
      assertCan(ctx.actor, 'commerce.read')
      const tracked = await ctx.db.select({ sku: commerceProductsVersionsVariants.sku })
        .from(commerceProducts)
        .innerJoin(commerceProductsVersions, eq(commerceProducts.publishedVersionId, commerceProductsVersions.id))
        .innerJoin(commerceProductsVersionsVariants, eq(commerceProductsVersionsVariants.parentId, commerceProductsVersions.id))
        .where(eq(commerceProductsVersionsVariants.trackStock, true))
        .limit(2_000)
      const variants = await publishedVariants(ctx.db, tracked.flatMap(row => row.sku ? [row.sku] : []))
      const stock = variants.size ? await ctx.db.select().from(commerceStock).where(inArray(commerceStock.sku, [...variants.keys()])) : []
      const bySku = new Map(stock.map(row => [row.sku, row]))
      const items = [...variants.values()].map((variant) => {
        const onHand = bySku.get(variant.sku)?.onHand ?? 0
        const reserved = bySku.get(variant.sku)?.reserved ?? 0
        return { sku: variant.sku, title: variant.title, onHand, reserved, available: onHand - reserved }
      }).filter(item => item.available <= LOW_STOCK).sort((a, b) => a.available - b.available || a.title.localeCompare(b.title))
      return { threshold: LOW_STOCK, count: items.length, items }
    }
  })
]
