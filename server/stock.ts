import { and, eq, inArray, isNotNull } from 'drizzle-orm'
import { assertCan, conflict, heldCounts, inTransaction, parseInput, recordAudit, releaseGroup, validation, type DbOrTx, type ServiceContext } from '@shadestack/module-sdk/server'
import * as z from 'zod'
import { SetStockInput, type StockLevel } from '../shared/schema.ts'
import { commerceStock } from './commerce.sql.ts'
import { commerceProducts, commerceProductsVersions, commerceProductsVersionsVariants } from './collections.generated.sql.ts'
import { toVatCategory, type VatCategory } from './eu-vat.ts'

/*
 * Stock (decision 0013): what can be bought and how much of it is left, and the business's counts. Stock is kept per
 * SKU; what orders being paid have reserved is held in SHADE's holds (decision 0002 point 21.5): one hold per tracked
 * SKU of an order (`skuResource`), in the order's group (`orderGroup`), until the order's reservation lapses.
 */

/** The hold resource of a SKU's stock. */
export const skuResource = (sku: string): string => `sku:${sku}`

/** The holds group of an order: its stock holds and its unpaid-order hold. */
export const orderGroup = (orderId: string): string => `order:${orderId}`

/** How many of each SKU orders being paid have reserved: the holds counting now. */
export async function reservedOf(ctx: ServiceContext, skus: readonly string[], at = new Date()): Promise<Map<string, number>> {
  const held = await heldCounts(ctx, skus.map(skuResource), { at })
  return new Map(skus.map(sku => [sku, held.get(skuResource(sku)) ?? 0]))
}

/** A published variant: what can be bought, at what price. */
export interface Variant {
  productId: string
  /** The product's category, for promotions on categories. */
  categoryId: string | null
  sku: string
  title: string
  priceCents: number
  trackStock: boolean
  vatCategory: VatCategory
  /** With packaging; 0 when not filled in (decision 0017). */
  weightGrams: number
}

/** The published variants with these SKUs (products' published versions only). */
export async function publishedVariants(db: DbOrTx, skus: readonly string[]): Promise<Map<string, Variant>> {
  if (!skus.length) return new Map()
  const rows = await db.select({
    productId: commerceProducts.id,
    categoryId: commerceProductsVersions.categoryId,
    title: commerceProductsVersions.title,
    sku: commerceProductsVersionsVariants.sku,
    label: commerceProductsVersionsVariants.label,
    priceCents: commerceProductsVersionsVariants.priceCents,
    trackStock: commerceProductsVersionsVariants.trackStock,
    weightGrams: commerceProductsVersionsVariants.weightGrams,
    vatCategory: commerceProductsVersions.vatCategory
  })
    .from(commerceProducts)
    .innerJoin(commerceProductsVersions, eq(commerceProducts.publishedVersionId, commerceProductsVersions.id))
    .innerJoin(commerceProductsVersionsVariants, eq(commerceProductsVersionsVariants.parentId, commerceProductsVersions.id))
    .where(and(isNotNull(commerceProducts.publishedVersionId), inArray(commerceProductsVersionsVariants.sku, [...skus])))
  return new Map(rows.filter(row => row.sku && row.priceCents !== null).map(row => [row.sku!, {
    productId: row.productId,
    categoryId: row.categoryId,
    sku: row.sku!,
    title: row.label ? `${row.title ?? ''} — ${row.label}` : row.title ?? '',
    priceCents: row.priceCents!,
    trackStock: row.trackStock,
    vatCategory: toVatCategory(row.vatCategory),
    weightGrams: row.weightGrams ?? 0
  }]))
}

/** Gives back an order's holds (failed, expired, cancelled): its stock and its place among the unpaid orders. In `ctx`'s transaction. */
export async function releaseReservations(ctx: ServiceContext, orderId: string, now: Date): Promise<void> {
  await releaseGroup(ctx, orderGroup(orderId), now)
}

/**
 * Stock signals for product pages. **Public**: never exact counts. Unknown or untracked SKUs are `untracked`;
 * nothing left is `out_of_stock`; three or fewer is `low`.
 */
export async function getStockLevels(ctx: ServiceContext, skus: readonly string[]): Promise<StockLevel[]> {
  const variants = await publishedVariants(ctx.db, skus)
  const tracked = [...variants.values()].filter(variant => variant.trackStock).map(variant => variant.sku)
  const stock = tracked.length ? await ctx.db.select().from(commerceStock).where(inArray(commerceStock.sku, tracked)) : []
  const reserved = await reservedOf(ctx, tracked)
  return skus.map((sku) => {
    if (!variants.get(sku)?.trackStock) return { sku, availability: 'untracked' as const }
    const row = stock.find(entry => entry.sku === sku)
    const available = row ? row.onHand - (reserved.get(sku) ?? 0) : 0
    return { sku, availability: available <= 0 ? 'out_of_stock' as const : available <= 3 ? 'low' as const : 'in_stock' as const }
  })
}

/**
 * Every tracked SKU of the published products with its stock, for the Stock screen. At most `limit` (2,000): past that
 * it refuses with CONFLICT rather than leave SKUs out unseen. Permission `commerce.orders.read`.
 */
export async function listStock(ctx: ServiceContext, limit = 2_000): Promise<{ sku: string, title: string, onHand: number, reserved: number }[]> {
  assertCan(ctx.actor, 'commerce.orders.read')
  const rows = await ctx.db.select({ sku: commerceProductsVersionsVariants.sku })
    .from(commerceProducts)
    .innerJoin(commerceProductsVersions, eq(commerceProducts.publishedVersionId, commerceProductsVersions.id))
    .innerJoin(commerceProductsVersionsVariants, eq(commerceProductsVersionsVariants.parentId, commerceProductsVersions.id))
    .where(eq(commerceProductsVersionsVariants.trackStock, true))
    .limit(limit + 1)
  if (rows.length > limit) throw conflict('There are more tracked SKUs than the stock list can show')
  const variants = await publishedVariants(ctx.db, rows.flatMap(row => row.sku ? [row.sku] : []))
  const stock = variants.size ? await ctx.db.select().from(commerceStock).where(inArray(commerceStock.sku, [...variants.keys()])) : []
  const bySku = new Map(stock.map(row => [row.sku, row]))
  const reserved = await reservedOf(ctx, [...variants.keys()])
  return [...variants.values()].sort((a, b) => a.title.localeCompare(b.title)).map((variant) => {
    const row = bySku.get(variant.sku)
    return { sku: variant.sku, title: variant.title, onHand: row?.onHand ?? 0, reserved: reserved.get(variant.sku) ?? 0 }
  })
}

/**
 * Sets how many of a SKU are in stock (a count, a delivery, a return). Permission `commerce.stock.manage`.
 * The input carries the count it replaces (`expectedOnHand`, as the Stock screen read it): CONFLICT when it changed
 * meanwhile, say an order was paid, so that order is not counted back (concurrency pass C1). VALIDATION below what
 * pending orders have reserved. Audited with before and after.
 */
export async function setStock(ctx: ServiceContext, sku: string, input: z.input<typeof SetStockInput>): Promise<{ sku: string, onHand: number, reserved: number }> {
  assertCan(ctx.actor, 'commerce.stock.manage')
  const { onHand, expectedOnHand } = parseInput(SetStockInput, input)
  if (!sku || sku.length > 64) throw validation('Invalid input', [{ path: 'sku', message: 'Not a SKU' }])
  return inTransaction(ctx, async (inTx) => {
    const tx = inTx.db
    await tx.insert(commerceStock).values({ sku }).onConflictDoNothing()
    // The stock row's lock: a checkout locks it too before it holds, so nothing is held while this counts.
    const [current] = await tx.select().from(commerceStock).where(eq(commerceStock.sku, sku)).for('update')
    if (current!.onHand !== expectedOnHand) throw conflict(`The stock of ${sku} changed since you read it (now ${current!.onHand})`)
    const reserved = (await reservedOf(inTx, [sku])).get(sku) ?? 0
    if (onHand < reserved) throw validation('Invalid input', [{ path: 'onHand', message: `${reserved} are reserved for orders being paid` }])
    const [row] = await tx.update(commerceStock).set({ onHand }).where(eq(commerceStock.sku, sku)).returning()
    await recordAudit(tx, ctx, { action: 'commerce.stock.manage', targetType: 'commerce-stock', targetId: sku, summary: `Stock of ${sku}: ${current!.onHand} → ${onHand}` })
    return { sku, onHand: row!.onHand, reserved }
  })
}
