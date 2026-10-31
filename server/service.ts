import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm'
import * as z from 'zod'
import {
  SYSTEM_ACTOR_ID,
  assertCan,
  cancelPayment,
  conflict,
  createCheckout,
  getPaymentById,
  getPluginSettings,
  hasCapability,
  languageGroups,
  likePattern,
  normalizeUuid,
  notFound,
  pageOf,
  parseInput,
  readSiteSettings,
  recordAudit,
  refundPayment,
  sendEmail,
  sendLiveUpdate,
  sendWebhookEvent,
  toIso,
  toIsoOrNull,
  validation,
  type DbOrTx,
  type Paginated,
  type Payment,
  type PublishCheck,
  type ServiceContext
} from '@shadestack/plugin-sdk/server'
import { CheckoutInput, OrderListQuery, RefundInput, SetStockInput, UpdateOrderStatusInput, type CheckoutResult, type Order, type OrderStatus, type StockLevel } from '../shared/schema'
import { commerceOrderLines, commerceOrderNumbers, commerceOrders, commerceReservations, commerceStock } from './commerce.sql'
import { invoiceAttachment, invoicesOf, issueCredit, issueInvoice, type IssuedInvoice, type Seller } from './invoices'
import { shippingFor, toVatRate, totalVat, type VatRate, type WeightBand } from '../shared/vat'
import { chargeOrder, HOME_COUNTRY, isReverseCharge, isVatNumberOf, normalizeVatNumber } from '../shared/eu-vat'
import { commerceProducts, commerceProductsVersions, commerceProductsVersionsVariants } from './collections.generated.sql'

/*
 * The shop (decision 0010): checkout with stock reservations, payment through the payments service,
 * orders and stock for the business. Prices and stock come from the server, never from the browser.
 */

type OrderRow = typeof commerceOrders.$inferSelect

const userIdOf = (ctx: ServiceContext) => (ctx.actor && ctx.actor.id !== SYSTEM_ACTOR_ID ? ctx.actor.id : null)

/** The plugin's settings, with defaults. */
export async function shopSettings(ctx: ServiceContext) {
  const values = await getPluginSettings(ctx, 'commerce')
  const number = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback)
  const address = z.email().max(254)
  return {
    shippingCents: number(values.shippingCents, 0),
    /** Shipping to a country of its own, in cents, by country code (*Shipping per country*). */
    byCountry: Object.fromEntries((Array.isArray(values.shippingCountries) ? values.shippingCountries as { country?: unknown, cents?: unknown }[] : [])
      .flatMap(row => (typeof row.country === 'string' && typeof row.cents === 'number' ? [[row.country, row.cents]] : []))) as Record<string, number>,
    /** Surcharges from a parcel weight (*Shipping by weight*, decision 0018). */
    byWeight: (Array.isArray(values.shippingWeights) ? values.shippingWeights as { fromGrams?: unknown, cents?: unknown }[] : [])
      .flatMap(row => (typeof row.fromGrams === 'number' && typeof row.cents === 'number' ? [{ fromGrams: row.fromGrams, cents: row.cents }] : []))
      .sort((a, b) => a.fromGrams - b.fromGrams),
    freeShippingFromCents: number(values.freeShippingFromCents, 0),
    reservationMinutes: number(values.reservationMinutes, 30),
    /** Slug of the page that shows the order's status, where Mollie sends the customer back. */
    confirmationPath: typeof values.confirmationPath === 'string' && values.confirmationPath ? values.confirmationPath : 'bestelling',
    notify: (typeof values.notify === 'string' ? values.notify : '').split(/[\s,;]+/).filter(entry => address.safeParse(entry).success),
    /** Checkout needs the customer to accept the terms (decision 11). */
    requireTerms: values.requireTerms === true,
    /** One-Stop-Shop: VAT at the delivery country's rate for consumers in other EU countries (decision 0018). */
    oss: values.oss === true,
    /** Businesses in other EU countries with a VAT number buy without VAT (reverse charge, decision 0018). */
    businessCustomers: values.businessCustomers === true,
    /** Who sells, on the invoices: name and address lines, KvK and VAT numbers. */
    seller: {
      lines: (typeof values.invoiceSeller === 'string' ? values.invoiceSeller : '').split('\n').map(line => line.trim()).filter(Boolean),
      kvkNumber: typeof values.kvkNumber === 'string' ? values.kvkNumber.trim() : '',
      vatNumber: typeof values.sellerVatNumber === 'string' ? values.sellerVatNumber.trim() : ''
    } satisfies Seller
  }
}

/** `/en` when the customer ordered in another visible language than the default; empty for the default. */
function orderPagePrefix(site: { languages: { default: string, others: { code: string, visible: boolean }[] } }, locale: string | undefined): string {
  const code = locale?.split('-')[0]
  return code && code !== site.languages.default && site.languages.others.some(other => other.code === code && other.visible) ? `/${code}` : ''
}

/** A published variant: what can be bought, at what price. */
export interface Variant {
  productId: string
  sku: string
  title: string
  priceCents: number
  trackStock: boolean
  vatRate: VatRate
  /** With packaging; 0 when not filled in (decision 0018). */
  weightGrams: number
}

/** The published variants with these SKUs (products' published versions only). */
export async function publishedVariants(db: DbOrTx, skus: readonly string[]): Promise<Map<string, Variant>> {
  if (!skus.length) return new Map()
  const rows = await db.select({
    productId: commerceProducts.id,
    title: commerceProductsVersions.title,
    sku: commerceProductsVersionsVariants.sku,
    label: commerceProductsVersionsVariants.label,
    priceCents: commerceProductsVersionsVariants.priceCents,
    trackStock: commerceProductsVersionsVariants.trackStock,
    weightGrams: commerceProductsVersionsVariants.weightGrams,
    vatRate: commerceProductsVersions.vatRate
  })
    .from(commerceProducts)
    .innerJoin(commerceProductsVersions, eq(commerceProducts.publishedVersionId, commerceProductsVersions.id))
    .innerJoin(commerceProductsVersionsVariants, eq(commerceProductsVersionsVariants.parentId, commerceProductsVersions.id))
    .where(and(isNotNull(commerceProducts.publishedVersionId), inArray(commerceProductsVersionsVariants.sku, [...skus])))
  return new Map(rows.filter(row => row.sku && row.priceCents !== null).map(row => [row.sku!, {
    productId: row.productId,
    sku: row.sku!,
    title: row.label ? `${row.title ?? ''} — ${row.label}` : row.title ?? '',
    priceCents: row.priceCents!,
    trackStock: row.trackStock,
    vatRate: toVatRate(row.vatRate),
    weightGrams: row.weightGrams ?? 0
  }]))
}

/**
 * Before a product is published: each SKU once in the product, and none that another published product sells
 * (stock is kept per SKU, so two products with one SKU would share it).
 */
export const uniqueSkus: PublishCheck = async (tx, entry) => {
  const variants = Array.isArray(entry.data.variants) ? entry.data.variants as { sku?: unknown }[] : []
  const skus = variants.map(variant => (typeof variant.sku === 'string' ? variant.sku.trim() : ''))
  const sold = await publishedVariants(tx, skus.filter(Boolean))
  return skus.flatMap((sku, index) => {
    if (!sku) return []
    if (skus.indexOf(sku) !== index) return [{ path: `data.variants.${index}.sku`, message: 'This SKU is used twice in this product' }]
    const other = sold.get(sku)
    return other && other.productId !== entry.id ? [{ path: `data.variants.${index}.sku`, message: `Another product already sells this SKU: ${other.title}` }] : []
  })
}

/** The shop's webhook events (`webhooks` in plugin.ts). */
type OrderEvent = 'order.created' | 'order.paid' | 'order.cancelled' | 'order.refunded'

/**
 * Tells the pages that show this order's status (the Order status starter) that it changed, so they ask again at once
 * (decision 0010 point 24): after the change committed, never inside its transaction.
 */
async function orderChanged(ctx: ServiceContext, id: string): Promise<void> {
  await sendLiveUpdate(ctx, `order:${id}`)
}

/**
 * Sends an order event (decision 0010 point 20), in the transaction `tx` of the change it is about, so it goes out
 * exactly when that change commits: who ordered, where it goes, what is in it and the money, for a bookkeeping or
 * warehouse system. Nothing while the shop's optional `webhooks` capability is skipped.
 */
async function sendOrderEvent(ctx: ServiceContext, tx: DbOrTx, event: OrderEvent, row: OrderRow, extra: Record<string, unknown> = {}): Promise<void> {
  const inTx = Object.create(ctx, { db: { value: tx } }) as ServiceContext
  if (!await hasCapability(inTx, 'webhooks')) return
  const lines = await tx.select().from(commerceOrderLines).where(eq(commerceOrderLines.orderId, row.id)).orderBy(asc(commerceOrderLines.position))
  await sendWebhookEvent(inTx, event, {
    id: row.id,
    number: row.number,
    status: row.status,
    email: row.email,
    name: row.name,
    shippingAddress: row.shippingAddress,
    company: row.company,
    vatNumber: row.vatNumber,
    currency: 'EUR',
    subtotalCents: row.subtotalCents,
    shippingCents: row.shippingCents,
    totalCents: row.totalCents,
    vatCents: row.vatCents,
    vat: row.vat,
    reverseCharge: row.reverseCharge,
    refundedCents: row.refundedCents,
    lines: lines.map(line => ({ sku: line.sku, productId: line.productId, title: line.title, unitCents: line.unitCents, quantity: line.quantity, totalCents: line.totalCents, vatRate: line.vatRate })),
    ...extra
  })
}

async function toOrder(db: DbOrTx, row: OrderRow): Promise<Order> {
  const lines = await db.select().from(commerceOrderLines).where(eq(commerceOrderLines.orderId, row.id)).orderBy(asc(commerceOrderLines.position))
  const payment = row.paymentId ? await getPaymentById({ db }, row.paymentId).catch(() => null) : null
  return {
    id: row.id,
    number: row.number,
    status: row.status,
    email: row.email,
    name: row.name,
    shippingAddress: row.shippingAddress,
    currency: 'EUR',
    subtotalCents: row.subtotalCents,
    shippingCents: row.shippingCents,
    totalCents: row.totalCents,
    vatCents: row.vatCents,
    vat: row.vat,
    vatCountry: row.vatCountry,
    reverseCharge: row.reverseCharge,
    company: row.company,
    vatNumber: row.vatNumber,
    terms: row.terms ?? null,
    refundedCents: row.refundedCents,
    oversold: row.oversold,
    lines: lines.map(line => ({ sku: line.sku, productId: line.productId, title: line.title, unitCents: line.unitCents, quantity: line.quantity, totalCents: line.totalCents, vatRate: line.vatRate })),
    invoices: await invoicesOf(db, row.id),
    paymentId: row.paymentId,
    providerPaymentId: payment?.providerPaymentId ?? null,
    createdAt: toIso(row.createdAt),
    paidAt: toIsoOrNull(row.paidAt)
  }
}

/** Gives back an order's open reservations (failed, expired, cancelled). Inside the caller's transaction. */
async function releaseReservations(tx: DbOrTx, orderId: string, now: Date): Promise<void> {
  const open = await tx.select().from(commerceReservations)
    .where(and(eq(commerceReservations.orderId, orderId), isNull(commerceReservations.consumedAt), isNull(commerceReservations.releasedAt)))
    .orderBy(asc(commerceReservations.sku))
  for (const reservation of open) {
    await tx.update(commerceStock).set({ reserved: sql`greatest(${commerceStock.reserved} - ${reservation.quantity}, 0)` }).where(eq(commerceStock.sku, reservation.sku))
    await tx.update(commerceReservations).set({ releasedAt: now }).where(eq(commerceReservations.id, reservation.id))
  }
}

// ─── visitors ────────────────────────────────────────────────────────────────────────────────────

/**
 * Turns a cart into an order and starts the payment. **Public**: no permission check; the route requires an
 * `Idempotency-Key` and rate-limits.
 * - A retry with the same key returns the same order and checkout.
 * - Lines are matched to published variants (VALIDATION names unknown lines); prices come from the products.
 * - With the shop's *Require terms* on, an order without accepted terms is refused (VALIDATION on `terms`).
 * - In one transaction: stock of tracked SKUs is locked in SKU order (no deadlocks), checked (CONFLICT lists
 *   what is short; nothing is reserved), reserved until `reservationMinutes`; the next order number is taken.
 * - Then the payments service starts Mollie's checkout. If that fails, the order is marked failed and the
 *   stock released.
 */
export async function checkout(ctx: ServiceContext, input: z.input<typeof CheckoutInput>, meta: { idempotencyKey: string }, now = new Date()): Promise<CheckoutResult> {
  const parsed = parseInput(CheckoutInput, input)
  const [existing] = await ctx.db.select().from(commerceOrders).where(eq(commerceOrders.idempotencyKey, meta.idempotencyKey))
  if (existing?.paymentId) {
    const payment = await getPaymentById(ctx, existing.paymentId)
    if (payment.checkoutUrl) return { orderId: existing.id, orderNumber: existing.number, checkoutUrl: payment.checkoutUrl }
  }
  if (existing) throw conflict('This checkout did not go through. Please start again.')

  const settings = await shopSettings(ctx)
  // The shop asks for the terms to be accepted (decision 11): the cart sends the text the customer ticked.
  if (settings.requireTerms && !parsed.terms) throw validation('Invalid input', [{ path: 'terms', message: 'Accept the terms to order' }])
  const quantities = new Map<string, number>()
  for (const line of parsed.lines) quantities.set(line.sku, (quantities.get(line.sku) ?? 0) + line.quantity)
  const variants = await publishedVariants(ctx.db, [...quantities.keys()])
  const unknown = parsed.lines.flatMap((line, index) => variants.has(line.sku) ? [] : [{ path: `lines.${index}.sku`, message: `"${line.sku}" is not for sale` }])
  if (unknown.length) throw validation('Invalid input', unknown)
  const tooMany = [...quantities].filter(([, quantity]) => quantity > 99)
  if (tooMany.length) throw validation('Invalid input', tooMany.map(([sku]) => ({ path: 'lines', message: `At most 99 of "${sku}"` })))

  const lines = [...quantities].map(([sku, quantity]) => ({ variant: variants.get(sku)!, quantity }))
  const country = parsed.shippingAddress.country
  const grossSubtotal = lines.reduce((sum, line) => sum + line.variant.priceCents * line.quantity, 0)
  // Decision 0018: the VAT of the delivery country with One-Stop-Shop, none for a business abroad (reverse charge).
  // A VAT number that does not fit the country is refused rather than charged silently with VAT.
  const vatNumber = parsed.business ? normalizeVatNumber(parsed.business.vatNumber) : undefined
  if (parsed.business && settings.businessCustomers && country !== HOME_COUNTRY && !isVatNumberOf(country, vatNumber!)) {
    throw validation('Invalid input', [{ path: 'business.vatNumber', message: 'This is not a VAT number of the delivery country' }])
  }
  const reverseCharge = isReverseCharge(settings, country, vatNumber)
  const charged = chargeOrder(
    lines.map(line => ({ unitCents: line.variant.priceCents, quantity: line.quantity, vatRate: line.variant.vatRate })),
    shippingFor(grossSubtotal, settings, country, lines.reduce((sum, line) => sum + line.variant.weightGrams * line.quantity, 0)),
    { country, oss: settings.oss, reverseCharge }
  )
  const { subtotalCents, shippingCents, vat } = charged
  const expiresAt = new Date(now.getTime() + settings.reservationMinutes * 60_000)

  const order = await ctx.db.transaction(async (tx) => {
    const tracked = lines.filter(line => line.variant.trackStock).sort((a, b) => a.variant.sku.localeCompare(b.variant.sku))
    if (tracked.length) {
      // Lock every tracked SKU's stock row in a stable order, creating missing rows (no stock yet) first.
      await tx.insert(commerceStock).values(tracked.map(line => ({ sku: line.variant.sku }))).onConflictDoNothing()
      const stock = await tx.select().from(commerceStock).where(inArray(commerceStock.sku, tracked.map(line => line.variant.sku))).orderBy(asc(commerceStock.sku)).for('update')
      const short = tracked.flatMap((line) => {
        const row = stock.find(entry => entry.sku === line.variant.sku)!
        const available = row.onHand - row.reserved
        return available < line.quantity ? [{ path: `lines.${line.variant.sku}`, message: available > 0 ? `Only ${available} of "${line.variant.title}" left` : `"${line.variant.title}" is sold out` }] : []
      })
      if (short.length) throw Object.assign(conflict('Some items are no longer available in that quantity'), { issues: short })
    }
    const year = now.getUTCFullYear()
    await tx.insert(commerceOrderNumbers).values({ year, last: 0 }).onConflictDoNothing()
    const [sequence] = await tx.update(commerceOrderNumbers).set({ last: sql`${commerceOrderNumbers.last} + 1` }).where(eq(commerceOrderNumbers.year, year)).returning()
    const [created] = await tx.insert(commerceOrders).values({
      number: `${year}-${String(sequence!.last).padStart(6, '0')}`,
      email: parsed.email,
      name: parsed.name,
      shippingAddress: parsed.shippingAddress,
      locale: parsed.locale ?? null,
      subtotalCents,
      shippingCents,
      totalCents: subtotalCents + shippingCents,
      vatCents: totalVat(vat),
      vat,
      vatCountry: settings.oss && !reverseCharge ? country : HOME_COUNTRY,
      reverseCharge,
      company: parsed.business?.company ?? null,
      vatNumber: vatNumber ?? null,
      // The terms the customer ticked, and when (known issue 2.8).
      terms: parsed.terms ? { text: parsed.terms, at: now.toISOString() } : null,
      idempotencyKey: meta.idempotencyKey,
      expiresAt
    }).returning()
    await tx.insert(commerceOrderLines).values(lines.map((line, position) => ({
      orderId: created!.id,
      position,
      sku: line.variant.sku,
      productId: line.variant.productId,
      title: line.variant.title,
      unitCents: charged.lines[position]!.unitCents,
      quantity: line.quantity,
      totalCents: charged.lines[position]!.totalCents,
      vatRate: charged.lines[position]!.vatRate
    })))
    for (const line of tracked) {
      await tx.update(commerceStock).set({ reserved: sql`${commerceStock.reserved} + ${line.quantity}` }).where(eq(commerceStock.sku, line.variant.sku))
      await tx.insert(commerceReservations).values({ orderId: created!.id, sku: line.variant.sku, quantity: line.quantity, expiresAt })
    }
    await recordAudit(tx, ctx, { action: 'commerce.checkout', targetType: 'commerce-order', targetId: created!.id, summary: `Order ${created!.number} placed`, meta: { totalCents: created!.totalCents } })
    await sendOrderEvent(ctx, tx, 'order.created', created!)
    return created!
  })

  try {
    const site = await readSiteSettings(ctx.db)
    const { paymentId, checkoutUrl } = await createCheckout(ctx, {
      source: 'commerce',
      reference: order.id,
      amountCents: order.totalCents,
      description: `${site.siteName} ${order.number}`.slice(0, 255),
      // Back to the order page in the language the customer ordered in (`/en/…` for another language than the default).
      redirectUrl: `${site.siteUrl.replace(/\/+$/, '')}${orderPagePrefix(site, parsed.locale)}/${settings.confirmationPath}?order=${order.id}`,
      ...(parsed.locale ? { locale: parsed.locale.slice(0, 2) } : {}),
      idempotencyKey: `order:${order.id}`
    })
    await ctx.db.update(commerceOrders).set({ paymentId }).where(eq(commerceOrders.id, order.id))
    return { orderId: order.id, orderNumber: order.number, checkoutUrl }
  } catch (error) {
    await ctx.db.transaction(async (tx) => {
      const [failed] = await tx.update(commerceOrders).set({ status: 'failed' }).where(eq(commerceOrders.id, order.id)).returning()
      await releaseReservations(tx, order.id, now)
      if (failed) await sendOrderEvent(ctx, tx, 'order.cancelled', failed)
    })
    await orderChanged(ctx, order.id)
    throw error
  }
}

/**
 * What is in a cart, as the shop sells it now: title and price per SKU (published variants only; others are
 * left out, so the cart can drop them). **Public.**
 */
export async function cartLines(ctx: ServiceContext, skus: readonly string[]): Promise<{ sku: string, title: string, priceCents: number, vatRate: VatRate, weightGrams: number }[]> {
  const variants = await publishedVariants(ctx.db, skus)
  return skus.flatMap((sku) => {
    const variant = variants.get(sku)
    return variant ? [{ sku, title: variant.title, priceCents: variant.priceCents, vatRate: variant.vatRate, weightGrams: variant.weightGrams }] : []
  })
}

/** The shop's shipping, from which amount it is free, and whether the terms must be accepted, for the cart. **Public.** */
export async function shippingCents(ctx: ServiceContext): Promise<{ shippingCents: number, freeShippingFromCents: number, shippingByCountry: Record<string, number>, shippingByWeight: WeightBand[], requireTerms: boolean, oss: boolean, businessCustomers: boolean }> {
  const settings = await shopSettings(ctx)
  return { shippingCents: settings.shippingCents, freeShippingFromCents: settings.freeShippingFromCents, shippingByCountry: settings.byCountry, shippingByWeight: settings.byWeight, requireTerms: settings.requireTerms, oss: settings.oss, businessCustomers: settings.businessCustomers }
}

/** Number and status of an order, for the confirmation page. **Public**: the order id is an unguessable uuid. */
export async function orderStatus(ctx: ServiceContext, id: string): Promise<{ number: string, status: OrderStatus }> {
  const key = normalizeUuid(id)
  const [row] = key ? await ctx.db.select({ number: commerceOrders.number, status: commerceOrders.status }).from(commerceOrders).where(eq(commerceOrders.id, key)) : []
  if (!row) throw notFound('Order not found')
  return row
}

/**
 * Stock signals for product pages. **Public**: never exact counts. Unknown or untracked SKUs are `untracked`;
 * nothing left is `out_of_stock`; three or fewer is `low`.
 */
export async function getStockLevels(ctx: ServiceContext, skus: readonly string[]): Promise<StockLevel[]> {
  const variants = await publishedVariants(ctx.db, skus)
  const tracked = [...variants.values()].filter(variant => variant.trackStock).map(variant => variant.sku)
  const stock = tracked.length ? await ctx.db.select().from(commerceStock).where(inArray(commerceStock.sku, tracked)) : []
  return skus.map((sku) => {
    if (!variants.get(sku)?.trackStock) return { sku, availability: 'untracked' as const }
    const row = stock.find(entry => entry.sku === sku)
    const available = row ? row.onHand - row.reserved : 0
    return { sku, availability: available <= 0 ? 'out_of_stock' as const : available <= 3 ? 'low' as const : 'in_stock' as const }
  })
}

// ─── payments ────────────────────────────────────────────────────────────────────────────────────

/**
 * The payments service tells the shop about its orders' payments (manifest `payments.onStatus`). Idempotent:
 * an order changes only from the states each status may follow.
 * - `paid`: the order is paid and its reserved stock taken. A reservation that had already lapsed takes the
 *   stock anyway when there is some; otherwise the order is marked oversold for someone to decide (never
 *   refunded silently). Then the confirmation email and the shop's notification. This includes an order the
 *   business cancelled while its payment was still open: the money is taken, so the order is paid again and the
 *   shop's email says it was paid after it was cancelled (ship it or refund it).
 * - `failed`, `canceled`, `expired`: a pending order fails or expires and its stock is released.
 */
export async function onPaymentStatus(ctx: ServiceContext, payment: Payment, now = new Date()): Promise<void> {
  const key = normalizeUuid(payment.reference)
  if (!key) return
  let paidOrder: OrderRow | null = null
  let paidAfterCancel = false
  let changed = false
  let invoice: IssuedInvoice | null = null
  const { seller } = await shopSettings(ctx)
  await ctx.db.transaction(async (tx) => {
    const [order] = await tx.select().from(commerceOrders).where(eq(commerceOrders.id, key)).for('update')
    if (!order) return
    if (payment.status === 'paid' && ['pending', 'expired', 'failed', 'cancelled'].includes(order.status)) {
      paidAfterCancel = order.status === 'cancelled'
      let oversold = false
      const reservations = await tx.select().from(commerceReservations).where(eq(commerceReservations.orderId, order.id)).orderBy(asc(commerceReservations.sku))
      for (const reservation of reservations) {
        if (reservation.consumedAt) continue
        const [stock] = await tx.select().from(commerceStock).where(eq(commerceStock.sku, reservation.sku)).for('update')
        if (!reservation.releasedAt) {
          await tx.update(commerceStock).set({ onHand: sql`${commerceStock.onHand} - ${reservation.quantity}`, reserved: sql`${commerceStock.reserved} - ${reservation.quantity}` }).where(eq(commerceStock.sku, reservation.sku))
        } else if (stock && stock.onHand - stock.reserved >= reservation.quantity) {
          await tx.update(commerceStock).set({ onHand: sql`${commerceStock.onHand} - ${reservation.quantity}` }).where(eq(commerceStock.sku, reservation.sku))
        } else {
          oversold = true
        }
        await tx.update(commerceReservations).set({ consumedAt: now }).where(eq(commerceReservations.id, reservation.id))
      }
      const [updated] = await tx.update(commerceOrders).set({ status: 'paid', paidAt: now, oversold }).where(eq(commerceOrders.id, order.id)).returning()
      paidOrder = updated ?? null
      changed = true
      // Its invoice, numbered now: an order never paid gets none, so the series has no gaps.
      if (updated) invoice = await issueInvoice(ctx, tx, updated, seller, now)
      await recordAudit(tx, ctx, { action: 'commerce.payment', targetType: 'commerce-order', targetId: order.id, summary: `Order ${order.number} paid${paidAfterCancel ? ' after it was cancelled' : ''}${oversold ? ' (oversold: check stock)' : ''}` })
      if (updated) await sendOrderEvent(ctx, tx, 'order.paid', updated, { paidAfterCancel, oversold })
    } else if (['failed', 'canceled', 'expired'].includes(payment.status) && order.status === 'pending') {
      const [ended] = await tx.update(commerceOrders).set({ status: payment.status === 'expired' ? 'expired' : 'failed' }).where(eq(commerceOrders.id, order.id)).returning()
      changed = true
      await releaseReservations(tx, order.id, now)
      await recordAudit(tx, ctx, { action: 'commerce.payment', targetType: 'commerce-order', targetId: order.id, summary: `Payment of order ${order.number} ${payment.status}` })
      if (ended) await sendOrderEvent(ctx, tx, 'order.cancelled', ended)
    }
  })
  if (changed) await orderChanged(ctx, key)
  if (paidOrder) await notifyPaid(ctx, await toOrder(ctx.db, paidOrder), { paidAfterCancel, invoice })
}

const money = (cents: number, locale: string) => new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(cents / 100)

/** Shipping, total and the VAT in it per rate (decision 0018), for the order emails. */
function totalsText(order: Order, dutch: boolean, locale: string): string[] {
  return [
    `${dutch ? 'Verzending' : 'Shipping'}: ${order.shippingCents ? money(order.shippingCents, locale) : (dutch ? 'gratis' : 'free')}`,
    `${dutch ? 'Totaal' : 'Total'}: ${money(order.totalCents, locale)}`,
    ...order.vat.map(line => `${dutch ? 'waarvan btw' : 'including VAT'} ${new Intl.NumberFormat(locale).format(line.rate)}%: ${money(line.vatCents, locale)}`),
    // Decision 0018: a business abroad pays without VAT; the bookkeeping needs the number and the reason.
    ...(order.reverseCharge
      ? [dutch
          ? `Btw verlegd (artikel 196 Btw-richtlijn): ${order.company ?? ''}, btw-nummer ${order.vatNumber ?? ''}`
          : `VAT reverse-charged (Article 196 VAT Directive): ${order.company ?? ''}, VAT number ${order.vatNumber ?? ''}`]
      : order.company ? [`${order.company}${order.vatNumber ? `, ${dutch ? 'btw-nummer' : 'VAT number'} ${order.vatNumber}` : ''}`] : [])
  ]
}

/**
 * The customer's confirmation and the shop's notification. Failures are logged; the order stays paid.
 * `paidAfterCancel`: the shop's email asks to ship or refund an order that was cancelled before it was paid.
 */
async function notifyPaid(ctx: ServiceContext, order: Order, options: { paidAfterCancel?: boolean, invoice?: IssuedInvoice | null } = {}): Promise<void> {
  try {
    const [site, settings, [row]] = await Promise.all([readSiteSettings(ctx.db), shopSettings(ctx), ctx.db.select({ locale: commerceOrders.locale }).from(commerceOrders).where(eq(commerceOrders.id, order.id))])
    const dutch = (row?.locale ?? site.languages.default).startsWith('nl')
    const locale = dutch ? 'nl-NL' : 'en-GB'
    const lines = order.lines.map(line => `${line.quantity} × ${line.title}  ${money(line.totalCents, locale)}`)
    const totals = totalsText(order, dutch, locale)
    await sendEmail(ctx, {
      to: [order.email],
      // Capped like every subject (a long site name would otherwise make the mail invalid).
      subject: (dutch ? `Je bestelling ${order.number} bij ${site.siteName}` : `Your order ${order.number} at ${site.siteName}`).slice(0, 200),
      text: [
        dutch ? `Beste ${order.name},` : `Dear ${order.name},`, '',
        dutch ? 'Bedankt voor je bestelling. We hebben je betaling ontvangen.' : 'Thank you for your order. We received your payment.', '',
        ...lines, '', ...totals,
        ...(options.invoice ? ['', dutch ? `Je factuur ${options.invoice.row.number} zit in de bijlage.` : `Your invoice ${options.invoice.row.number} is attached.`] : [])
      ].join('\n'),
      ...(settings.notify[0] ? { replyTo: settings.notify[0] } : {}),
      ...(options.invoice ? { attachments: [invoiceAttachment(options.invoice, dutch)] } : {})
    }, 'commerce')
    // The shop's notification, in each recipient's own language (decision 0018).
    for (const { language, to } of await languageGroups(ctx.db, settings.notify)) {
      const nl = language === 'nl'
      const shopLocale = nl ? 'nl-NL' : 'en-GB'
      const shopLines = order.lines.map(line => `${line.quantity} × ${line.title}  ${money(line.totalCents, shopLocale)}`)
      const shopTotals = totalsText(order, nl, shopLocale)
      await sendEmail(ctx, {
        to,
        subject: `${nl ? 'Nieuwe bestelling' : 'New order'} ${order.number}: ${money(order.totalCents, shopLocale)}`.slice(0, 200),
        text: [
          nl
            ? `${order.name} <${order.email}> heeft bestelling ${order.number} betaald${order.oversold ? ' — OVERVERKOCHT: controleer de voorraad voor je verzendt' : ''}.`
            : `${order.name} <${order.email}> paid order ${order.number}${order.oversold ? ' — OVERSOLD: check the stock before shipping' : ''}.`,
          ...(options.paidAfterCancel
            ? ['', nl
                ? 'BETAALD NA ANNULERING: de klant betaalde op de pagina van Mollie nadat de bestelling was geannuleerd. Verzend hem, of betaal terug onder Bestellingen.'
                : 'PAID AFTER IT WAS CANCELLED: the customer paid on Mollie\'s page after the order was cancelled. Ship it, or refund it under Orders.']
            : []),
          '', ...shopLines, '', ...shopTotals, '', nl ? 'Je vindt hem onder Bestellingen in je SHADE-beheer.' : 'It is under Orders in your SHADE admin.'].join('\n'),
        replyTo: order.email
      }, 'commerce')
    }
  } catch (error) {
    console.error(`[commerce] the emails for order ${order.number} could not be sent`, error)
  }
}

/** The customer's email with the credit invoice of a refund. Failures are logged: the refund itself went through. */
async function notifyRefunded(ctx: ServiceContext, order: Order, orderLocale: string | null, credit: IssuedInvoice): Promise<void> {
  try {
    const [site, settings] = await Promise.all([readSiteSettings(ctx.db), shopSettings(ctx)])
    const dutch = (orderLocale ?? site.languages.default).startsWith('nl')
    const amount = money(-credit.row.totalCents, dutch ? 'nl-NL' : 'en-GB')
    await sendEmail(ctx, {
      to: [order.email],
      subject: (dutch ? `Terugbetaling van bestelling ${order.number} bij ${site.siteName}` : `Refund of order ${order.number} at ${site.siteName}`).slice(0, 200),
      text: [
        dutch ? `Beste ${order.name},` : `Dear ${order.name},`, '',
        dutch ? `We betalen ${amount} terug van bestelling ${order.number}, op de rekening waarmee je betaalde.` : `We are refunding ${amount} of order ${order.number}, to the account you paid with.`, '',
        dutch ? `De creditfactuur ${credit.row.number} zit in de bijlage.` : `The credit invoice ${credit.row.number} is attached.`
      ].join('\n'),
      ...(settings.notify[0] ? { replyTo: settings.notify[0] } : {}),
      attachments: [invoiceAttachment(credit, dutch)]
    }, 'commerce')
  } catch (error) {
    console.error(`[commerce] the refund email for order ${order.number} could not be sent`, error)
  }
}

/** The customer's "on its way" email when the business marks the order shipped (decision 12). Failures are logged. */
async function notifyShipped(ctx: ServiceContext, order: Order, orderLocale: string | null): Promise<void> {
  try {
    const [site, settings] = await Promise.all([readSiteSettings(ctx.db), shopSettings(ctx)])
    const dutch = (orderLocale ?? site.languages.default).startsWith('nl')
    const locale = dutch ? 'nl-NL' : 'en-GB'
    await sendEmail(ctx, {
      to: [order.email],
      subject: (dutch ? `Je bestelling ${order.number} is onderweg` : `Your order ${order.number} is on its way`).slice(0, 200),
      text: [
        dutch ? `Beste ${order.name},` : `Dear ${order.name},`,
        '',
        dutch ? `We hebben je bestelling ${order.number} verzonden naar:` : `We have shipped your order ${order.number} to:`,
        '',
        order.shippingAddress.line1,
        ...(order.shippingAddress.line2 ? [order.shippingAddress.line2] : []),
        `${order.shippingAddress.postalCode} ${order.shippingAddress.city}`,
        '',
        ...order.lines.map(line => `${line.quantity} × ${line.title}  ${money(line.totalCents, locale)}`),
        '',
        dutch ? `Groet, ${site.siteName}` : `Kind regards, ${site.siteName}`
      ].join('\n'),
      ...(settings.notify[0] ? { replyTo: settings.notify[0] } : {})
    }, 'commerce')
  } catch (error) {
    console.error(`[commerce] the shipping email for order ${order.number} could not be sent`, error)
  }
}

/** Schedule: releases the stock of unpaid orders past their reservation and marks them expired. Idempotent. */
export async function releaseExpiredReservations(ctx: ServiceContext, now: Date = new Date()): Promise<{ released: number }> {
  const due = await ctx.db.select({ id: commerceOrders.id }).from(commerceOrders).where(and(eq(commerceOrders.status, 'pending'), lt(commerceOrders.expiresAt, now)))
  let released = 0
  for (const { id } of due) {
    const ended = await ctx.db.transaction(async (tx) => {
      const [order] = await tx.select().from(commerceOrders).where(eq(commerceOrders.id, id)).for('update')
      if (order?.status !== 'pending') return false
      await releaseReservations(tx, id, now)
      const [expired] = await tx.update(commerceOrders).set({ status: 'expired' }).where(eq(commerceOrders.id, id)).returning()
      await recordAudit(tx, ctx, { action: 'commerce.orders.expire', targetType: 'commerce-order', targetId: id, summary: `Order ${order.number} expired unpaid; its stock was released` })
      if (expired) await sendOrderEvent(ctx, tx, 'order.cancelled', expired)
      released++
      return true
    })
    if (ended) await orderChanged(ctx, id)
  }
  return { released }
}

// ─── the business ────────────────────────────────────────────────────────────────────────────────

/** Paid orders not marked shipped yet: the sidebar badge (decision 12). Permission `commerce.orders.read`. */
export async function toShipCount(ctx: ServiceContext): Promise<{ count: number }> {
  assertCan(ctx.actor, 'commerce.orders.read')
  const [row] = await ctx.db.select({ value: count() }).from(commerceOrders).where(eq(commerceOrders.status, 'paid'))
  return { count: row?.value ?? 0 }
}

/** Orders, newest first; search by number, name or email; by status. Permission `commerce.orders.read`. */
export async function listOrders(ctx: ServiceContext, query: z.input<typeof OrderListQuery>): Promise<Paginated<Order>> {
  assertCan(ctx.actor, 'commerce.orders.read')
  const parsed = parseInput(OrderListQuery, query)
  const conditions: (SQL | undefined)[] = []
  if (parsed.status) conditions.push(eq(commerceOrders.status, parsed.status))
  if (parsed.search) {
    const pattern = likePattern(parsed.search)
    conditions.push(or(ilike(commerceOrders.number, pattern), ilike(commerceOrders.name, pattern), ilike(commerceOrders.email, pattern)))
  }
  const where = and(...conditions)
  const { limit, offset } = pageOf(parsed)
  const [rows, [total]] = await Promise.all([
    ctx.db.select().from(commerceOrders).where(where).orderBy(desc(commerceOrders.createdAt), desc(commerceOrders.id)).limit(limit).offset(offset),
    ctx.db.select({ value: count() }).from(commerceOrders).where(where)
  ])
  return { items: await Promise.all(rows.map(row => toOrder(ctx.db, row))), total: total?.value ?? 0, page: parsed.page, perPage: parsed.perPage }
}

/** One order row, NOT_FOUND. `lock`: `for update`, held until the caller's transaction ends. */
async function orderRow(db: DbOrTx, id: string, options: { lock?: boolean } = {}): Promise<OrderRow> {
  const key = normalizeUuid(id)
  const query = db.select().from(commerceOrders).where(eq(commerceOrders.id, key ?? ''))
  const [row] = key ? await (options.lock ? query.for('update') : query) : []
  if (!row) throw notFound('Order not found')
  return row
}

/** One order with its lines. Permission `commerce.orders.read`. NOT_FOUND. */
export async function getOrder(ctx: ServiceContext, id: string): Promise<Order> {
  assertCan(ctx.actor, 'commerce.orders.read')
  return toOrder(ctx.db, await orderRow(ctx.db, id))
}

/**
 * Marks an order shipped (`fulfilled`) or cancels it. Permission `commerce.orders.manage`.
 * Allowed: paid → fulfilled; pending → cancelled (its stock is released, and its payment is cancelled at Mollie when
 * Mollie allows it). A paid order is cancelled by refunding it in full. Anything else: CONFLICT. Audited, with the
 * note. Marking it shipped emails the customer (decision 12).
 */
export async function updateOrderStatus(ctx: ServiceContext, id: string, input: z.input<typeof UpdateOrderStatusInput>, now = new Date()): Promise<Order> {
  assertCan(ctx.actor, 'commerce.orders.manage')
  const { status, note } = parseInput(UpdateOrderStatusInput, input)
  const updated = await ctx.db.transaction(async (tx) => {
    const [order] = await tx.select().from(commerceOrders).where(eq(commerceOrders.id, (await orderRow(tx, id)).id)).for('update')
    const allowed = (status === 'fulfilled' && order!.status === 'paid') || (status === 'cancelled' && order!.status === 'pending')
    if (!allowed) throw conflict(status === 'cancelled' && order!.status === 'paid' ? 'A paid order is cancelled by refunding it' : `An order that is ${order!.status} cannot become ${status}`)
    if (status === 'cancelled') await releaseReservations(tx, order!.id, now)
    const [row] = await tx.update(commerceOrders).set({ status, updatedBy: userIdOf(ctx) }).where(eq(commerceOrders.id, order!.id)).returning()
    await recordAudit(tx, ctx, { action: 'commerce.orders.manage', targetType: 'commerce-order', targetId: order!.id, summary: `Order ${order!.number} ${status}${note ? `: ${note}` : ''}` })
    if (status === 'cancelled') await sendOrderEvent(ctx, tx, 'order.cancelled', row!)
    return row!
  })
  await orderChanged(ctx, updated.id)
  // So the customer can no longer pay it (where Mollie allows it; otherwise a late payment makes it paid again).
  if (status === 'cancelled' && updated.paymentId) await cancelPayment(ctx, updated.paymentId)
  const order = await toOrder(ctx.db, updated)
  if (status === 'fulfilled') await notifyShipped(ctx, order, updated.locale)
  return order
}

/**
 * Refunds (part of) a paid or shipped order through Mollie. Permission `commerce.orders.manage`. Default: what is
 * left. Fully refunded orders become `refunded`. Stock is not put back (returns are counted with Set stock).
 * The order row stays locked from the check until the refund is recorded, so refunds of one order made at the same
 * moment wait for each other and each sees what the previous one refunded (the payment is locked the same way).
 */
export async function refundOrder(ctx: ServiceContext, id: string, input: z.input<typeof RefundInput>): Promise<Order> {
  assertCan(ctx.actor, 'commerce.orders.manage')
  const parsed = parseInput(RefundInput, input)
  const { seller } = await shopSettings(ctx)
  let credit: IssuedInvoice | null = null
  const [row] = await ctx.db.transaction(async (tx) => {
    const order = await orderRow(tx, id, { lock: true })
    if (!['paid', 'fulfilled'].includes(order.status) || !order.paymentId) throw conflict('Only paid orders can be refunded')
    const left = order.totalCents - order.refundedCents
    const amountCents = parsed.amountCents ?? left
    if (amountCents > left) throw conflict(`At most ${left} cents can still be refunded`)
    await refundPayment(ctx, order.paymentId, { amountCents, ...(parsed.reason ? { reason: parsed.reason } : {}) })
    const result = await tx.update(commerceOrders).set({
      refundedCents: sql`${commerceOrders.refundedCents} + ${amountCents}`,
      ...(amountCents === left ? { status: 'refunded' as const } : {}),
      updatedBy: userIdOf(ctx)
    }).where(eq(commerceOrders.id, order.id)).returning()
    await recordAudit(tx, ctx, { action: 'commerce.orders.manage', targetType: 'commerce-order', targetId: order.id, summary: `Refunded ${amountCents} cents of order ${order.number}`, ...(parsed.reason ? { meta: { reason: parsed.reason } } : {}) })
    await sendOrderEvent(ctx, tx, 'order.refunded', result[0]!, { amountCents })
    // Its credit invoice, naming the order's invoice (Dimitri, 31 October 2026).
    credit = await issueCredit(ctx, tx, result[0]!, amountCents, seller)
    return result
  })
  await orderChanged(ctx, row!.id)
  const order = await toOrder(ctx.db, row!)
  if (credit) await notifyRefunded(ctx, order, row!.locale, credit)
  return order
}

/** Every tracked SKU of the published products with its stock. Permission `commerce.orders.read`. */
export async function listStock(ctx: ServiceContext): Promise<{ sku: string, title: string, onHand: number, reserved: number }[]> {
  assertCan(ctx.actor, 'commerce.orders.read')
  const rows = await ctx.db.select({ sku: commerceProductsVersionsVariants.sku })
    .from(commerceProducts)
    .innerJoin(commerceProductsVersions, eq(commerceProducts.publishedVersionId, commerceProductsVersions.id))
    .innerJoin(commerceProductsVersionsVariants, eq(commerceProductsVersionsVariants.parentId, commerceProductsVersions.id))
    .where(eq(commerceProductsVersionsVariants.trackStock, true))
  const variants = await publishedVariants(ctx.db, rows.flatMap(row => row.sku ? [row.sku] : []))
  const stock = variants.size ? await ctx.db.select().from(commerceStock).where(inArray(commerceStock.sku, [...variants.keys()])) : []
  return [...variants.values()].sort((a, b) => a.title.localeCompare(b.title)).map((variant) => {
    const row = stock.find(entry => entry.sku === variant.sku)
    return { sku: variant.sku, title: variant.title, onHand: row?.onHand ?? 0, reserved: row?.reserved ?? 0 }
  })
}

/**
 * Sets how many of a SKU are in stock (a count, a delivery, a return). Permission `commerce.stock.manage`.
 * VALIDATION below what pending orders have reserved. Audited with before and after.
 */
export async function setStock(ctx: ServiceContext, sku: string, input: z.input<typeof SetStockInput>): Promise<{ sku: string, onHand: number, reserved: number }> {
  assertCan(ctx.actor, 'commerce.stock.manage')
  const { onHand } = parseInput(SetStockInput, input)
  if (!sku || sku.length > 64) throw validation('Invalid input', [{ path: 'sku', message: 'Not a SKU' }])
  return ctx.db.transaction(async (tx) => {
    await tx.insert(commerceStock).values({ sku }).onConflictDoNothing()
    const [current] = await tx.select().from(commerceStock).where(eq(commerceStock.sku, sku)).for('update')
    if (onHand < current!.reserved) throw validation('Invalid input', [{ path: 'onHand', message: `${current!.reserved} are reserved for orders being paid` }])
    const [row] = await tx.update(commerceStock).set({ onHand }).where(eq(commerceStock.sku, sku)).returning()
    await recordAudit(tx, ctx, { action: 'commerce.stock.manage', targetType: 'commerce-stock', targetId: sku, summary: `Stock of ${sku}: ${current!.onHand} → ${onHand}` })
    return { sku, onHand: row!.onHand, reserved: row!.reserved }
  })
}
