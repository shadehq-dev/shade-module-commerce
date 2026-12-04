import { randomUUID } from 'node:crypto'
import { and, asc, count, desc, eq, ilike, inArray, lt, or, sql, type SQL } from 'drizzle-orm'
import * as z from 'zod'
import {
  assertCan,
  acceptTerms,
  checkVatNumber,
  confirmHold,
  conflict,
  contactEmail,
  emit,
  extendGroup,
  findOrAddContact,
  forbidden,
  groupHolds,
  heldCount,
  hold,
  inTransaction,
  isShadeError,
  likePattern,
  nextNumber,
  normalizeUuid,
  notFound,
  ownedByContact,
  pageOf,
  parseInput,
  readSiteSettings,
  recordAudit,
  releaseHold,
  sendRealtimeUpdate,
  siteUrl,
  teamMemberIdOf,
  toIso,
  toIsoOrNull,
  unauthorized,
  validation,
  vatRatesAt,
  visitorKey,
  withDb,
  type DbOrTx,
  type Paginated,
  type ModuleAccount,
  type ModuleInboxItems,
  type ModuleSearchItems,
  type PublishCheck,
  type ServiceContext,
  type ShadeEvent
} from '@shadestack/module-sdk/server'
import { acceptedText, addMoney, multiplyMoney } from '@shadestack/module-sdk/shared'
import { CheckoutInput, MyOrdersQuery, OrderListQuery, OrderSearchQuery, RefundInput, RejectOrderInput, TrackingInput, UpdateOrderStatusInput, type CheckoutResult, type Order, type OrderStatus } from '../shared/schema.ts'
import { trackingOf, type Tracking } from '../shared/tracking.ts'
import { commerceOrderDiscounts, commerceOrderLines, commerceOrders, commerceStock } from './commerce.sql.ts'
import { releaseOrderCode, retakeOrderCode, useCode } from './discount-codes.ts'
import { applyPromotions, type CodeRefusal, type Discounted } from './pricing.ts'
import { codePromotion, runningAutomatic } from './promotions.ts'
import { invoicesOf, issueCredit, issueInvoice, type Seller } from './invoices.ts'
import { assertTransition, canMove, ORDER_LIFECYCLE } from './order-transitions.ts'
import { shippingFor } from '../shared/shipping.ts'
import { formatMoney } from '@shadestack/module-sdk/shared'
import { eur } from '../shared/money.ts'
import { cancelPayment, euros, getPayment, getPayments, refundPayment, startPayment, type Payment } from './payments.ts'
import { totalVat } from './vat.ts'
import { queueOrderEmail } from './order-emails.ts'
import { pageLocale, shopSettings, termsTextsOf } from './settings.ts'
import { orderGroup, publishedVariants, releaseReservations, reservedOf, skuResource, type Variant } from './stock.ts'
import { chargeOrder, HOME_COUNTRY, isReverseCharge, isVatNumberOf, normalizeVatNumber } from './eu-vat.ts'
import { isEuCountry } from '../shared/countries.ts'

/*
 * The shop (decision 0013): checkout with stock reservations, payment through the payments service,
 * orders and stock for the business. Prices and stock come from the server, never from the browser.
 */

type OrderRow = typeof commerceOrders.$inferSelect

/**
 * Before a product is published: each SKU once in the product, and none that another published product sells
 * (stock is kept per SKU, so two products with one SKU would share it). Two publishes with one SKU at the same moment
 * take turns on that SKU's stock row (created when missing, locked in SKU order as checkout locks them), so the second
 * sees the first (concurrency pass C2).
 */
export const uniqueSkus: PublishCheck = async (tx, entry) => {
  const variants = Array.isArray(entry.data.variants) ? entry.data.variants as { sku?: unknown }[] : []
  const skus = variants.map(variant => (typeof variant.sku === 'string' ? variant.sku.trim() : ''))
  const locked = [...new Set(skus.filter(Boolean))].sort((a, b) => a.localeCompare(b))
  if (locked.length) {
    await tx.insert(commerceStock).values(locked.map(sku => ({ sku }))).onConflictDoNothing()
    await tx.select({ sku: commerceStock.sku }).from(commerceStock).where(inArray(commerceStock.sku, locked)).orderBy(asc(commerceStock.sku)).for('update')
  }
  const sold = await publishedVariants(tx, skus.filter(Boolean))
  return skus.flatMap((sku, index) => {
    if (!sku) return []
    if (skus.indexOf(sku) !== index) return [{ path: `data.variants.${index}.sku`, message: 'This SKU is used twice in this product' }]
    const other = sold.get(sku)
    return other && other.productId !== entry.id ? [{ path: `data.variants.${index}.sku`, message: `Another product already sells this SKU: ${other.title}` }] : []
  })
}

/** The shop's order events (`emits` in module.ts). */
type OrderEvent = 'order.created' | 'order.paid' | 'order.cancelled' | 'order.refunded'

/**
 * Tells the pages that show this order's status (the Order status starter) that it changed, so they ask again at once
 * (decision 0014 point 11).
 */
async function orderChanged(ctx: ServiceContext, id: string): Promise<void> {
  await sendRealtimeUpdate(ctx, `order:${id}`)
}

/**
 * Emits an order event (SHADE decisions 0013 point 16, 0014), in the transaction `tx` of the change it is about
 * (`inTransaction`), so it exists exactly when that change commits; the addresses that take it get it as a webhook: who ordered, where it goes, what is in it and the money, for a bookkeeping or
 * warehouse system. Nothing while the shop's optional `webhooks` capability is skipped (SHADE sends none then).
 */
async function sendOrderEvent(ctx: ServiceContext, tx: DbOrTx, event: OrderEvent, row: OrderRow, extra: Record<string, unknown> = {}): Promise<void> {
  const { name, subject, data } = await orderEvent(tx, event, row, extra)
  await emit(withDb(ctx, tx), name, subject, data)
}

/** An order event's name, subject and data: what `sendOrderEvent` emits, and what an order's lifecycle move emits with it. */
async function orderEvent(tx: DbOrTx, event: OrderEvent, row: OrderRow, extra: Record<string, unknown> = {}) {
  const lines = await tx.select().from(commerceOrderLines).where(eq(commerceOrderLines.orderId, row.id)).orderBy(asc(commerceOrderLines.position))
  const email = (await emailsOf(tx, [row.id])).get(row.id) ?? null
  return { name: event, subject: { type: 'order', id: row.id }, data: {
    id: row.id,
    number: row.number,
    status: row.status,
    email,
    name: row.name,
    shippingAddress: row.shippingAddress,
    company: row.company,
    vatNumber: row.vatNumber,
    kvkNumber: row.kvkNumber,
    subtotal: eur(row.subtotalCents),
    shipping: eur(row.shippingCents),
    total: eur(row.totalCents),
    vatTotal: eur(row.vatCents),
    vat: row.vat.map(line => ({ rate: line.rate, gross: eur(line.grossCents), vat: eur(line.vatCents) })),
    reverseCharge: row.reverseCharge,
    refunded: eur(row.refundedCents),
    carrier: row.carrier,
    trackingNumber: row.trackingNumber,
    lines: lines.map(line => ({ sku: line.sku, productId: line.productId, title: line.title, unit: eur(line.unitCents), quantity: line.quantity, total: eur(line.totalCents), discount: eur(line.discountCents), vatRate: line.vatRate })),
    ...extra
  } }
}

/** One order as the admin shows it, with its lines, invoices and payment. */
/** The address each order was placed with: its contact's (SHADE decision 0002 point 24), by order id. */
async function emailsOf(db: DbOrTx, ids: readonly string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map()
  const rows = await db.select({ id: commerceOrders.id, email: contactEmail(commerceOrders.contactId) }).from(commerceOrders).where(inArray(commerceOrders.id, [...ids]))
  return new Map(rows.map(row => [row.id, row.email]))
}

async function toOrder(ctx: ServiceContext, row: OrderRow): Promise<Order> {
  return (await toOrders(ctx, [row]))[0]!
}

/** Orders as the admin shows them: the lines, invoices and payments of all of them in one query each (a list's page). */
async function toOrders(ctx: ServiceContext, rows: readonly OrderRow[]): Promise<Order[]> {
  if (!rows.length) return []
  const ids = rows.map(row => row.id)
  const paymentIds = rows.flatMap(row => (row.paymentId ? [row.paymentId] : []))
  const [lineRows, discountRows, invoices, payments, emails] = await Promise.all([
    ctx.db.select().from(commerceOrderLines).where(inArray(commerceOrderLines.orderId, ids)).orderBy(asc(commerceOrderLines.position)),
    ctx.db.select().from(commerceOrderDiscounts).where(inArray(commerceOrderDiscounts.orderId, ids)).orderBy(asc(commerceOrderDiscounts.position)),
    invoicesOf(ctx.db, ids),
    paymentIds.length ? getPayments(ctx, paymentIds) : Promise.resolve([]),
    emailsOf(ctx.db, ids)
  ])
  const providerIds = new Map(payments.map(payment => [payment.id, payment.providerPaymentId]))
  return rows.map(row => ({
    id: row.id,
    number: row.number,
    status: row.status,
    email: emails.get(row.id) ?? '',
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
    vatNumberCheck: row.vatNumberCheck ?? null,
    company: row.company,
    vatNumber: row.vatNumber,
    kvkNumber: row.kvkNumber,
    organisationName: row.organisationName,
    organisationId: row.organisationId,
    approvedAt: toIsoOrNull(row.approvedAt),
    rejectionReason: row.rejectionReason,
    terms: row.terms ?? null,
    refundedCents: row.refundedCents,
    oversold: row.oversold,
    carrier: row.carrier,
    trackingNumber: row.trackingNumber,
    lines: lineRows.filter(line => line.orderId === row.id).map(line => ({ sku: line.sku, productId: line.productId, title: line.title, unitCents: line.unitCents, quantity: line.quantity, totalCents: line.totalCents, discountCents: line.discountCents, vatRate: line.vatRate })),
    discounts: discountRows.filter(discount => discount.orderId === row.id).map(discount => ({ name: discount.name, kind: discount.kind, code: discount.code, goodsCents: discount.goodsCents, shippingCents: discount.shippingCents })),
    invoices: invoices.get(row.id) ?? [],
    paymentId: row.paymentId,
    providerPaymentId: (row.paymentId ? providerIds.get(row.paymentId) : null) ?? null,
    createdAt: toIso(row.createdAt),
    paidAt: toIsoOrNull(row.paidAt)
  }))
}

/** What a checkout says of a code that does not work (never why), or that does not apply to these lines. */
const CODE_REFUSALS = {
  refused: { path: 'code', message: 'This code does not work' },
  minimum: { path: 'code', message: 'This code applies from a higher amount' },
  scope: { path: 'code', message: 'This code is not for these products' }
} satisfies Record<Exclude<CodeRefusal, 'better'> | 'refused', { path: string, message: string }>

/** A code as the order keeps it: capitals, without spaces. */
export const codeAsTyped = (code: string): string => code.replace(/\s/g, '').toUpperCase()

/**
 * The discounts on these lines (SH1): the automatic promotions running at `now`, and the code's promotion. A code that
 * does not work, or is below its minimum or for other products, is refused (VALIDATION on `code`); one the automatic
 * promotions beat is left out.
 */
async function discountsFor(ctx: ServiceContext, lines: readonly { variant: Variant, quantity: number }[], code: string | undefined, now: Date, shipping: (goodsCents: number) => number): Promise<Discounted> {
  const [automatic, codeRule] = await Promise.all([runningAutomatic(ctx.db, now), code ? codePromotion(ctx, code, now) : null])
  if (code && !codeRule) throw validation('Invalid input', [CODE_REFUSALS.refused])
  const discounted = applyPromotions(
    lines.map(line => ({ sku: line.variant.sku, categoryId: line.variant.categoryId, grossCents: multiplyMoney(eur(line.variant.priceCents), line.quantity).amount })),
    automatic,
    codeRule && code ? { rule: codeRule, code } : null,
    shipping
  )
  const refusal = discounted.codeRefusal
  if (refusal && refusal !== 'better') throw validation('Invalid input', [CODE_REFUSALS[refusal]])
  return discounted
}

// ─── visitors ────────────────────────────────────────────────────────────────────────────────────

/**
 * Turns a cart into an order and starts the payment. **Public**: no permission check; the route requires an
 * `Idempotency-Key` and rate-limits.
 * - A retry with the same key returns the same order and checkout.
 * - Lines are matched to published variants (VALIDATION names unknown lines); prices come from the products.
 * - With the shop's *Require terms* on, an order without accepted terms, or with a text that is not the shop's *Terms
 *   text* in one of its languages, is refused (VALIDATION on `terms`).
 * - At most three unpaid orders at a time per email address and per IP (CONFLICT, `holdUnpaid`; security review S2):
 *   a hold on `orders` per unpaid order, held by the contact and the IP's visitor key (never the IP itself).
 * - In one transaction: stock of tracked SKUs is locked in SKU order (no deadlocks), checked (CONFLICT lists
 *   what is short; nothing is reserved) and held until `reservationMinutes` (SHADE's holds, in the order's group);
 *   the next order number is taken.
 * - Then the payments module starts Mollie's checkout. If that fails, the order is marked failed and the
 *   stock released.
 * - `organisation`: the organisation a buyer orders for (SHADE decision 0009), checked by the caller; never from a
 *   public request's body. Above its `approvalAboveCents` (with VAT) the order waits for one of its approvers
 *   (`awaiting-approval`, M4d): its stock held for the shop's *approval hours*, no payment yet, its approvers told.
 */
export async function checkout(ctx: ServiceContext, input: z.input<typeof CheckoutInput>, meta: { idempotencyKey: string, ip?: string | null, organisation?: { id: string, name: string, approvalAboveCents: number | null } }, now = new Date()): Promise<CheckoutResult> {
  const parsed = parseInput(CheckoutInput, input)
  const retried = await retryOf(ctx, meta.idempotencyKey)
  if (retried) return retried

  const settings = await shopSettings(ctx)
  const { offered, terms } = await termsOf(ctx, settings, parsed)
  const lines = await orderedLines(ctx, parsed)
  const country = parsed.shippingAddress.country
  const tax = await deliveryTaxOf(ctx, settings, parsed, country)
  // The promotions running now and the code's (SH1): what comes off each line and the shipping, before the VAT.
  const discounted = await discountsFor(ctx, lines, parsed.code, now, goods => shippingFor(goods, settings, country, lines.reduce((sum, line) => sum + line.variant.weightGrams * line.quantity, 0)))
  const charged = await chargeFor(ctx, settings, lines, discounted, { country, reverseCharge: tax.reverseCharge }, now)
  const totalCents = addMoney(eur(charged.subtotalCents), eur(charged.shippingCents)).amount
  const { awaitingApproval, expiresAt } = holdUntil(settings, meta, totalCents, now)
  // The address's key for this cap alone (SHADE's visitor keys): it matches no other module's or purpose's key.
  const ipHash = visitorKey(ctx, 'commerce.unpaid', meta.ip)

  const placement: Placement = { parsed, meta, settings, lines, charged, discounted, tax, terms, offered, totalCents, awaitingApproval, expiresAt, ipHash }
  const order = await inTransaction(ctx, inTx => placeOrder(ctx, inTx, placement, now))

  if (awaitingApproval) return { orderId: order.id, orderNumber: order.number, checkoutUrl: null }
  return { orderId: order.id, orderNumber: order.number, checkoutUrl: await startOrderPayment(ctx, order, now) }
}

type Settings = Awaited<ReturnType<typeof shopSettings>>
type CheckoutMeta = Parameters<typeof checkout>[2]
type CheckoutCart = z.output<typeof CheckoutInput>
type Terms = ReturnType<typeof acceptedText>
type Charged = ReturnType<typeof chargeOrder>

/** The cart's lines as published variants with their quantities, each SKU once. */
interface OrderedLine {
  variant: Variant
  quantity: number
}

/** The VAT of the delivery: the VAT number as given, whether the business reverse-charges it, and which check decided. */
interface DeliveryTax {
  vatNumber: string | undefined
  reverseCharge: boolean
  vatNumberCheck: Awaited<ReturnType<typeof checkVatNumber>> | null
}

/** Everything a checkout worked out before its transaction, which the order is made from. */
interface Placement {
  parsed: CheckoutCart
  meta: CheckoutMeta
  settings: Settings
  lines: OrderedLine[]
  charged: Charged
  discounted: Discounted
  tax: DeliveryTax
  terms: Terms | CheckoutCart['terms']
  offered: Terms
  totalCents: number
  awaitingApproval: boolean
  expiresAt: Date
  ipHash: string | null
}

/** What a retry with an order's idempotency key answers: its checkout again while it waits for payment, nothing to pay for an order that waits for approval or is already paid, or the refusal; null when the key is new. */
async function retryOf(ctx: ServiceContext, idempotencyKey: string): Promise<CheckoutResult | null> {
  const [existing] = await ctx.db.select().from(commerceOrders).where(eq(commerceOrders.idempotencyKey, idempotencyKey))
  // An order past payment has nothing left to pay: its customer is not sent to the provider's checkout again.
  if (existing && ['paid', 'fulfilled', 'refunded'].includes(existing.status)) return { orderId: existing.id, orderNumber: existing.number, checkoutUrl: null }
  // An order whose payment ended unpaid keeps its payment's checkout address, which no longer works: only the refusal fits.
  if (existing?.paymentId && !['failed', 'expired', 'cancelled'].includes(existing.status)) {
    const payment = await getPayment(ctx, existing.paymentId)
    if (payment.checkoutUrl) return { orderId: existing.id, orderNumber: existing.number, checkoutUrl: payment.checkoutUrl }
  }
  if (existing?.status === 'awaiting-approval') return { orderId: existing.id, orderNumber: existing.number, checkoutUrl: null }
  if (existing) throw conflict('This checkout did not go through. Please start again.')
  return null
}

/** The terms the order keeps, and the shop's own text the customer ticked (the proof). */
async function termsOf(ctx: ServiceContext, settings: Settings, parsed: CheckoutCart): Promise<{ offered: Terms, terms: Terms | CheckoutCart['terms'] }> {
  // The shop asks for the terms to be accepted (decision 11): the cart sends the text the customer ticked, which must
  // be the shop's own in one of its languages (security review S9), and that text is what is kept.
  // One of the shop's own texts (SHADE's `acceptedText`, decision 0002 point 21.11): only that is accepted, and kept as proof.
  const offered = acceptedText(await termsTextsOf(ctx, settings), parsed.terms)
  const terms = settings.requireTerms ? offered : parsed.terms
  if (settings.requireTerms && !terms) throw validation('Invalid input', [{ path: 'terms', message: 'Accept the terms to order' }])
  return { offered, terms }
}

/** The cart's lines matched to published variants, a SKU's lines added up; VALIDATION names unknown SKUs and more than 99 of one. */
async function orderedLines(ctx: ServiceContext, parsed: CheckoutCart): Promise<OrderedLine[]> {
  const quantities = new Map<string, number>()
  for (const line of parsed.lines) quantities.set(line.sku, (quantities.get(line.sku) ?? 0) + line.quantity)
  const variants = await publishedVariants(ctx.db, [...quantities.keys()])
  const unknown = parsed.lines.flatMap((line, index) => variants.has(line.sku) ? [] : [{ path: `lines.${index}.sku`, message: `"${line.sku}" is not for sale` }])
  if (unknown.length) throw validation('Invalid input', unknown)
  const tooMany = [...quantities].filter(([, quantity]) => quantity > 99)
  if (tooMany.length) throw validation('Invalid input', tooMany.map(([sku]) => ({ path: 'lines', message: `At most 99 of "${sku}"` })))
  return [...quantities].map(([sku, quantity]) => ({ variant: variants.get(sku)!, quantity }))
}

/**
 * Whether the shop delivers to the country, and the VAT of the delivery. Decision 0017: the VAT of the delivery country
 * with One-Stop-Shop, none for a business abroad (reverse charge), 0% outside the EU (export). A VAT number that does
 * not fit an EU country is refused rather than charged silently with VAT; outside the EU the number is kept as given,
 * unchecked.
 */
async function deliveryTaxOf(ctx: ServiceContext, settings: Settings, parsed: CheckoutCart, country: CheckoutCart['shippingAddress']['country']): Promise<DeliveryTax> {
  if (!settings.shipsTo.includes(country)) throw validation('Invalid input', [{ path: 'shippingAddress.country', message: 'The shop does not ship to this country' }])
  const vatNumber = parsed.business ? normalizeVatNumber(parsed.business.vatNumber) : undefined
  if (parsed.business && settings.businessCustomers && country !== HOME_COUNTRY && isEuCountry(country) && !isVatNumberOf(country, vatNumber!)) {
    throw validation('Invalid input', [{ path: 'business.vatNumber', message: 'This is not a VAT number of the delivery country' }])
  }
  const reverseCharge = isReverseCharge(settings, country, vatNumber)
  // A number of the right format is checked in VIES when the business switched that on (SHADE's tax, decision 0002
  // point 21.6), before the order's transaction: an outside call never holds the stock's locks. VIES saying no refuses
  // it; VIES not answering leaves it to the format, and the order keeps which check decided.
  const vatNumberCheck = reverseCharge ? await checkVatNumber(ctx, country, vatNumber!) : null
  if (vatNumberCheck && !vatNumberCheck.valid) {
    throw validation('Invalid input', [{ path: 'business.vatNumber', message: 'This VAT number is not valid in VIES' }])
  }
  return { vatNumber, reverseCharge, vatNumberCheck }
}

/** What the order costs: the lines after their discounts, the shipping, and the VAT per rate. */
async function chargeFor(ctx: ServiceContext, settings: Settings, lines: readonly OrderedLine[], discounted: Discounted, delivery: { country: string, reverseCharge: boolean }, now: Date): Promise<Charged> {
  return chargeOrder(
    lines.map((line, at) => ({ unitCents: line.variant.priceCents, quantity: line.quantity, vatCategory: line.variant.vatCategory, discountCents: discounted.lineDiscounts[at]! })),
    discounted.shippingCents - discounted.shippingDiscountCents,
    // The rates in force now (the shop's own over the defaults): an order just after a rate's start gets the new one.
    { country: delivery.country, oss: settings.oss, reverseCharge: delivery.reverseCharge, rates: await vatRatesAt(ctx, now) }
  )
}

/** Whether the order waits for its organisation's approvers (above their limit), and when its stock hold lapses. */
function holdUntil(settings: Settings, meta: CheckoutMeta, totalCents: number, now: Date): { awaitingApproval: boolean, expiresAt: Date } {
  const above = meta.organisation?.approvalAboveCents
  const awaitingApproval = above !== null && above !== undefined && totalCents > above
  return { awaitingApproval, expiresAt: new Date(now.getTime() + (awaitingApproval ? settings.approvalHours * 3_600_000 : settings.reservationMinutes * 60_000)) }
}

/**
 * The order's transaction: the code's use, the contact, the unpaid-orders cap, the stock check, the order with its
 * lines, discounts, terms proof and stock holds, then the audit entry and events.
 */
async function placeOrder(ctx: ServiceContext, inTx: ServiceContext, placement: Placement, now: Date): Promise<OrderRow> {
  const tx = inTx.db
  const { parsed, discounted, expiresAt } = placement
  // The code's use, taken in this transaction (SH1): when it was used up meanwhile, nothing is ordered.
  const used = discounted.applied.find(entry => entry.code)
  if (used && await useCode(inTx, used.code!, now) !== used.rule.id) throw validation('Invalid input', [CODE_REFUSALS.refused])
  const orderId = randomUUID()
  const group = orderGroup(orderId)
  // Who orders: core's contact of the address (SHADE decision 0002 point 24), added if new, in the order's language.
  const contactId = await findOrAddContact(inTx, { email: parsed.email, language: parsed.locale ?? null })
  await holdUnpaid(inTx, { contactId, ipHash: placement.ipHash, group, expiresAt }, now)
  const { tracked, onHand } = await checkStock(inTx, placement.lines, now)
  // The order's number from SHADE's numbering (decision 0002 point 21.7): this year's series, taken in this transaction.
  const { number } = await nextNumber(inTx, 'orders', { at: now, digits: 6 })
  const created = await insertOrder(tx, placement, { id: orderId, number, contactId }, now)
  // The proof of the accepted terms (SHADE's terms acceptance): the text, its version, the contact and when; goods,
  // so 14 days of withdrawal from receipt.
  if (placement.offered) await acceptTerms(inTx, { terms: 'checkout', text: placement.offered, contactId, subject: { type: 'order', id: created.id }, withdrawal: 'goods', at: now })
  await insertOrderLines(tx, created.id, placement)
  await insertOrderDiscounts(tx, created.id, discounted)
  // The stock, held for the order until its reservation lapses (SHADE's holds, decision 0002 point 21.5): checked
  // again under the holds' own lock, against what is on hand.
  for (const line of tracked) {
    await hold(inTx, { resource: skuResource(line.variant.sku), quantity: line.quantity, capacity: onHand.get(line.variant.sku)!, expiresAt, group }, now)
  }
  await recordAudit(tx, ctx, { action: 'commerce.checkout', targetType: 'commerce-order', targetId: created.id, summary: `Order ${created.number} placed`, meta: { totalCents: created.totalCents } })
  await sendOrderEvent(ctx, tx, 'order.created', created)
  // Its approvers are told it waits, once this commits (M4d).
  if (placement.awaitingApproval) await queueOrderEmail(ctx, tx, { kind: 'awaiting-approval', orderId: created.id })
  return created
}

/**
 * Locks the stock rows of the tracked SKUs in SKU order and checks what is available (on hand less what orders being
 * paid hold): CONFLICT lists what is short, nothing is reserved. Returns the tracked lines and what is on hand.
 */
async function checkStock(inTx: ServiceContext, lines: readonly OrderedLine[], now: Date): Promise<{ tracked: OrderedLine[], onHand: Map<string, number> }> {
  const tx = inTx.db
  const tracked = lines.filter(line => line.variant.trackStock).sort((a, b) => a.variant.sku.localeCompare(b.variant.sku))
  const onHand = new Map<string, number>()
  if (!tracked.length) return { tracked, onHand }
  // Lock every tracked SKU's stock row in a stable order, creating missing rows (no stock yet) first.
  await tx.insert(commerceStock).values(tracked.map(line => ({ sku: line.variant.sku }))).onConflictDoNothing()
  const stock = await tx.select().from(commerceStock).where(inArray(commerceStock.sku, tracked.map(line => line.variant.sku))).orderBy(asc(commerceStock.sku)).for('update')
  for (const row of stock) onHand.set(row.sku, row.onHand)
  const reserved = await reservedOf(inTx, tracked.map(line => line.variant.sku), now)
  const short = tracked.flatMap((line) => {
    const available = onHand.get(line.variant.sku)! - (reserved.get(line.variant.sku) ?? 0)
    return available < line.quantity ? [{ path: `lines.${line.variant.sku}`, message: available > 0 ? `Only ${available} of "${line.variant.title}" left` : `"${line.variant.title}" is sold out` }] : []
  })
  if (short.length) throw Object.assign(conflict('Some items are no longer available in that quantity'), { issues: short })
  return { tracked, onHand }
}

/** The order's row: its money, VAT, the delivery and business details, and the terms the customer ticked. */
async function insertOrder(tx: DbOrTx, placement: Placement, made: { id: string, number: string, contactId: string }, now: Date): Promise<OrderRow> {
  const { parsed, meta, settings, charged, tax, terms } = placement
  const country = parsed.shippingAddress.country
  const [created] = await tx.insert(commerceOrders).values({
    id: made.id,
    number: made.number,
    contactId: made.contactId,
    organisationId: meta.organisation?.id ?? null,
    organisationName: meta.organisation?.name ?? null,
    status: placement.awaitingApproval ? 'awaiting-approval' as const : 'pending' as const,
    name: parsed.name,
    shippingAddress: parsed.shippingAddress,
    locale: parsed.locale ?? null,
    subtotalCents: charged.subtotalCents,
    shippingCents: charged.shippingCents,
    totalCents: placement.totalCents,
    vatCents: totalVat(charged.vat),
    vat: charged.vat,
    vatCountry: charged.export || (settings.oss && !tax.reverseCharge) ? country : HOME_COUNTRY,
    reverseCharge: tax.reverseCharge,
    vatNumberCheck: tax.vatNumberCheck?.checkedBy ?? null,
    company: parsed.business?.company ?? null,
    vatNumber: tax.vatNumber ?? null,
    kvkNumber: parsed.business?.kvkNumber ?? null,
    // The terms the customer ticked, and when (known issue 2.8).
    terms: terms ? { text: terms, at: now.toISOString() } : null,
    idempotencyKey: meta.idempotencyKey,
    expiresAt: placement.expiresAt
  }).returning()
  return created!
}

/** The order's lines, as charged. */
async function insertOrderLines(tx: DbOrTx, orderId: string, placement: Placement): Promise<void> {
  const { lines, charged } = placement
  await tx.insert(commerceOrderLines).values(lines.map((line, position) => ({
    orderId,
    position,
    sku: line.variant.sku,
    productId: line.variant.productId,
    title: line.variant.title,
    unitCents: charged.lines[position]!.unitCents,
    quantity: line.quantity,
    totalCents: charged.lines[position]!.totalCents,
    discountCents: charged.lines[position]!.discountCents,
    vatRate: charged.lines[position]!.vatRate
  })))
}

/** The promotions and code that took something off the order. */
async function insertOrderDiscounts(tx: DbOrTx, orderId: string, discounted: Discounted): Promise<void> {
  if (!discounted.applied.length) return
  await tx.insert(commerceOrderDiscounts).values(discounted.applied.map((entry, position) => ({
    orderId,
    position,
    promotionId: entry.rule.id,
    name: entry.rule.name,
    kind: entry.rule.kind,
    code: entry.code ? codeAsTyped(entry.code) : null,
    goodsCents: entry.goodsCents,
    shippingCents: entry.shippingCents
  })))
}

/**
 * Starts an order's payment at the payments module (Mollie's hosted checkout) and keeps its id on the order: at checkout,
 * or when an order that waited is approved. If that fails, the order is marked failed and its stock released, and the
 * error is thrown.
 */
export async function startOrderPayment(ctx: ServiceContext, order: OrderRow, now: Date): Promise<string> {
  const settings = await shopSettings(ctx)
  try {
    const site = await readSiteSettings(ctx.db)
    const { paymentId, checkoutUrl } = await startPayment(ctx, {
      reference: order.id,
      amount: euros(order.totalCents),
      description: `${site.siteName} ${order.number}`.slice(0, 255),
      // Back to the order page in the language the customer ordered in (`/en/…` for another language than the default).
      redirectUrl: `${await siteUrl(ctx, settings.confirmationPath, order.locale ?? undefined)}?order=${order.id}`,
      ...(order.locale ? { locale: order.locale.slice(0, 2) } : {}),
      idempotencyKey: `order:${order.id}`
    })
    await ctx.db.update(commerceOrders).set({ paymentId }).where(eq(commerceOrders.id, order.id))
    return checkoutUrl
  } catch (error) {
    await inTransaction(ctx, async (inTx) => {
      const tx = inTx.db
      // Only while the order is still waiting: a payment reported meanwhile is not undone.
      const failed = await ORDER_LIFECYCLE.move(inTx, eq(commerceOrders.id, order.id), 'failed', { event: row => orderEvent(tx, 'order.cancelled', row) })
      if (!failed) return
      await endUnpaid(inTx, order.id, now)
    })
    await orderChanged(ctx, order.id)
    throw error
  }
}

/**
 * At most this many unpaid orders at a time per email address and per IP (security review S2): pending, with their
 * hold still running. A script can't make a drop look sold out, nor start payment after payment.
 */
export const MAX_UNPAID_ORDERS = 3

/** The hold resource of the unpaid orders: one hold per order until it is paid or ends. */
const UNPAID_ORDERS = 'orders'

/**
 * Holds the order's place among the unpaid orders (SHADE's holds, a quota per holder): held by the address's contact
 * (`contactId`) and by the IP's visitor key (`ipHash`), so a fourth while three are open, from either, is refused
 * (CONFLICT `commerce.errors.tooManyUnpaid`). The holds take a lock per holder, so two checkouts at once take turns and
 * the second sees the first. Released with the order's other holds, or when it is paid.
 */
async function holdUnpaid(ctx: ServiceContext, order: { contactId: string, ipHash: string | null, group: string, expiresAt: Date }, now: Date): Promise<void> {
  const holders = [`contact:${order.contactId}`, ...(order.ipHash ? [`ip:${order.ipHash}`] : [])]
  try {
    await hold(ctx, { resource: UNPAID_ORDERS, holders, quota: MAX_UNPAID_ORDERS, expiresAt: order.expiresAt, group: order.group }, now)
  } catch (error) {
    if (isShadeError(error) && error.key === 'holds.errors.quota') {
      throw conflict({ key: 'commerce.errors.tooManyUnpaid', params: { max: MAX_UNPAID_ORDERS } }, `You have ${MAX_UNPAID_ORDERS} orders waiting for payment. Pay one of them, or wait until they lapse, before ordering again.`)
    }
    throw error
  }
}

/** Number and status of an order, for the confirmation page. **Public**: the order id is an unguessable uuid. */
export async function orderStatus(ctx: ServiceContext, id: string): Promise<{ number: string, status: OrderStatus, tracking: Tracking | null }> {
  const key = normalizeUuid(id)
  const [row] = key
    ? await ctx.db.select({ number: commerceOrders.number, status: commerceOrders.status, carrier: commerceOrders.carrier, trackingNumber: commerceOrders.trackingNumber, shippingAddress: commerceOrders.shippingAddress }).from(commerceOrders).where(eq(commerceOrders.id, key))
    : []
  if (!row) throw notFound('Order not found')
  return { number: row.number, status: row.status, tracking: trackingOf(row) }
}

/** The most orders a visitor's own list shows: the newest. */
const MY_ORDERS = 50

/**
 * The orders placed with the signed-in account's address or by a contact linked to their account (SHADE decision 0002
 * point 24), newest first (the newest 50): an account's address is verified, so they are the account's, whether ordered
 * signed in or as a guest. Each with its number, when it was placed, its status
 * and its total in the page's language. Without an account it throws UNAUTHORIZED instead of matching every order.
 */
export async function myOrders(ctx: ServiceContext, account: ModuleAccount | undefined, raw: unknown): Promise<{ orders: { id: string, number: string, placed: string, status: OrderStatus, total: string }[] }> {
  if (!account?.email) throw unauthorized('Sign in first')
  const language = await pageLocale(ctx, parseInput(MyOrdersQuery, raw).locale)
  const rows = await ctx.db.select({ id: commerceOrders.id, number: commerceOrders.number, status: commerceOrders.status, totalCents: commerceOrders.totalCents, createdAt: commerceOrders.createdAt })
    .from(commerceOrders).where(ownedByContact(commerceOrders.contactId, account))
    .orderBy(desc(commerceOrders.createdAt)).limit(MY_ORDERS)
  return { orders: rows.map(row => ({ id: row.id, number: row.number, placed: toIso(row.createdAt), status: row.status, total: formatMoney(eur(row.totalCents), language) })) }
}

// ─── payments ────────────────────────────────────────────────────────────────────────────────────

/**
 * The payments module tells the shop about its orders' payments (its events `payments.payment.<status>`, heard in
 * `on`; `paymentEvent`). Idempotent:
 * an order changes only from the states each status may follow.
 * - `paid`: the order is paid and its reserved stock taken: each stock hold confirmed as taken, as the units leave
 *   what is on hand, and its unpaid-order hold released. A hold that had already lapsed takes the stock anyway when
 *   there is some; otherwise the order is marked oversold for someone to decide (never refunded silently). Then the confirmation email and the shop's notification. This includes an order the
 *   business cancelled while its payment was still open: the money is taken, so the order is paid again and the
 *   shop's email says it was paid after it was cancelled (ship it or refund it).
 * - `failed`, `canceled`, `expired`: a pending order fails or expires, and its stock and its discount code's use are
 *   given back. Paid after all, the order takes the code's use again (and keeps its discount without one).
 * - A refund the payment holds that the order does not (made in Mollie's dashboard: the payments module states
 *   `payments.payment.refunded` when its refunded amount grows) is recorded on the order, with its credit invoice and email. Only the
 *   difference counts, so a repeated webhook, or the refund later asked through SHADE, never counts twice.
 * The emails are jobs queued in the same transaction (`server/order-emails.ts`).
 */
/** What an order that ends unpaid (failed, expired, cancelled, rejected) gives back, in `ctx`'s transaction: its holds and its code's use. */
async function endUnpaid(ctx: ServiceContext, orderId: string, now: Date): Promise<void> {
  await releaseReservations(ctx, orderId, now)
  await releaseOrderCode(ctx, orderId)
}

export async function onPaymentStatus(ctx: ServiceContext, payment: Payment, now = new Date()): Promise<void> {
  const key = normalizeUuid(payment.reference)
  if (!key) return
  let paidAfterCancel = false
  let changed = false
  const { seller } = await shopSettings(ctx)
  await inTransaction(ctx, async (inTx) => {
    const tx = inTx.db
    const [order] = await tx.select().from(commerceOrders).where(eq(commerceOrders.id, key)).for('update')
    if (!order) return
    if (payment.status === 'paid' && canMove(order.status, 'paid')) {
      paidAfterCancel = order.status === 'cancelled'
      if (order.status !== 'pending') await retakeOrderCode(inTx, order.id, now)
      let oversold = false
      for (const held of await groupHolds(inTx, orderGroup(order.id))) {
        if (held.resource === UNPAID_ORDERS) {
          await releaseHold(inTx, held.id, now)
          continue
        }
        if (held.status === 'taken') continue
        const sku = held.resource.slice('sku:'.length)
        const [stock] = await tx.select().from(commerceStock).where(eq(commerceStock.sku, sku)).for('update')
        if (await confirmHold(inTx, held.id, { taken: true }, now)) {
          await tx.update(commerceStock).set({ onHand: sql`${commerceStock.onHand} - ${held.quantity}` }).where(eq(commerceStock.sku, sku))
        } else if (stock && stock.onHand - await heldCount(inTx, held.resource, { at: now }) >= held.quantity) {
          await tx.update(commerceStock).set({ onHand: sql`${commerceStock.onHand} - ${held.quantity}` }).where(eq(commerceStock.sku, sku))
        } else {
          oversold = true
        }
      }
      const updated = await ORDER_LIFECYCLE.move(inTx, eq(commerceOrders.id, order.id), 'paid', { set: { paidAt: now, oversold }, event: row => orderEvent(tx, 'order.paid', row, { paidAfterCancel, oversold }) })
      changed = true
      // Its invoice, numbered now: an order never paid gets none, so the series has no gaps.
      const invoice = updated ? await issueInvoice(ctx, tx, updated, seller, now) : null
      await recordAudit(tx, ctx, { action: 'commerce.payment', targetType: 'commerce-order', targetId: order.id, summary: `Order ${order.number} paid${paidAfterCancel ? ' after it was cancelled' : ''}${oversold ? ' (oversold: check stock)' : ''}` })
      if (updated) {
        // The customer's confirmation and the shop's notification, sent once this commits.
        await queueOrderEmail(ctx, tx, { kind: 'paid', orderId: updated.id, invoiceId: invoice?.row.id ?? null })
        await queueOrderEmail(ctx, tx, { kind: 'paid-shop', orderId: updated.id, paidAfterCancel })
      }
    } else if (['failed', 'canceled', 'expired'].includes(payment.status) && canMove(order.status, payment.status === 'expired' ? 'expired' : 'failed')) {
      await ORDER_LIFECYCLE.move(inTx, eq(commerceOrders.id, order.id), payment.status === 'expired' ? 'expired' : 'failed', { event: row => orderEvent(tx, 'order.cancelled', row) })
      changed = true
      await endUnpaid(inTx, order.id, now)
      await recordAudit(tx, ctx, { action: 'commerce.payment', targetType: 'commerce-order', targetId: order.id, summary: `Payment of order ${order.number} ${payment.status}` })
    }
    // A refund the payment holds and the order does not: made outside SHADE (Mollie's dashboard).
    const current = await orderRow(tx, order.id)
    const outside = Math.min(payment.refunded.amount, current.totalCents) - current.refundedCents
    if (outside > 0 && canMove(current.status, 'refunded')) {
      await recordRefund(ctx, tx, current, outside, seller, { action: 'commerce.payment', summary: `Recorded a refund of ${outside} cents of order ${current.number} made at the payment provider` })
      changed = true
    }
  })
  if (changed) await orderChanged(ctx, key)
}

/**
 * Hears the payments module's events (`on` in module.ts, delivered durably: retried when this throws, kept while the shop
 * is off). Only the shop's own payments; the payment is read again, so its latest state counts whatever order the
 * events arrive in.
 */
export async function paymentEvent(ctx: ServiceContext, event: ShadeEvent<Payment>): Promise<void> {
  if (event.data.source !== 'commerce') return
  await onPaymentStatus(ctx, await getPayment(ctx, event.data.id))
}

/**
 * Records a refund of `amountCents` on a locked order row, in the refund's transaction `tx`: the amount, `refunded`
 * once nothing is left, the audit entry, the `order.refunded` event, its credit invoice (naming the order's invoice,
 * Dimitri, 31 October 2026) and the customer's email with it, queued. The money itself moved already.
 */
async function recordRefund(ctx: ServiceContext, tx: DbOrTx, order: OrderRow, amountCents: number, seller: Seller, audit: { action: string, summary: string, reason?: string }): Promise<OrderRow> {
  const left = order.totalCents - order.refundedCents
  const [row] = await tx.update(commerceOrders).set({
    refundedCents: sql`${commerceOrders.refundedCents} + ${amountCents}`,
    ...(amountCents === left ? { status: 'refunded' as const } : {}),
    updatedBy: teamMemberIdOf(ctx)
  }).where(eq(commerceOrders.id, order.id)).returning()
  await recordAudit(tx, ctx, { action: audit.action, targetType: 'commerce-order', targetId: order.id, summary: audit.summary, ...(audit.reason ? { meta: { reason: audit.reason } } : {}) })
  await sendOrderEvent(ctx, tx, 'order.refunded', row!, { amount: eur(amountCents) })
  const credit = await issueCredit(ctx, tx, row!, amountCents, seller)
  await queueOrderEmail(ctx, tx, { kind: 'refunded', orderId: row!.id, creditId: credit.row.id })
  return row!
}

/** How many due orders one run of the reservations schedule ends, the longest due first; the rest wait for the next run (every minute). */
const RESERVATIONS_PER_RUN = 100

/**
 * Schedule: releases the stock of unpaid orders past their reservation and marks them expired, at most `limit` per run
 * (each a transaction of its own), so a backlog is worked off run by run. Idempotent.
 */
export async function releaseExpiredReservations(ctx: ServiceContext, now: Date = new Date(), limit = RESERVATIONS_PER_RUN): Promise<{ released: number }> {
  // Waiting for payment, or for an approver past the shop's approval hours (M4d).
  const due = await ctx.db.select({ id: commerceOrders.id }).from(commerceOrders).where(and(inArray(commerceOrders.status, ['pending', 'awaiting-approval']), lt(commerceOrders.expiresAt, now)))
    .orderBy(asc(commerceOrders.expiresAt), asc(commerceOrders.id)).limit(limit)
  let released = 0
  for (const { id } of due) {
    const ended = await inTransaction(ctx, async (inTx) => {
      const tx = inTx.db
      const [order] = await tx.select().from(commerceOrders).where(eq(commerceOrders.id, id)).for('update')
      if (!order || !canMove(order.status, 'expired')) return false
      await endUnpaid(inTx, id, now)
      await ORDER_LIFECYCLE.move(inTx, eq(commerceOrders.id, id), 'expired', {
        audit: { action: 'commerce.orders.expire', targetType: 'commerce-order', targetId: id, summary: order.status === 'awaiting-approval' ? `Order ${order.number} expired waiting for approval; its stock was released` : `Order ${order.number} expired unpaid; its stock was released` },
        event: row => orderEvent(tx, 'order.cancelled', row)
      })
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

/** One of the orders to ship, as the dashboard lists it. */
export interface OrderToShip { id: string, number: string, name: string, totalCents: number, createdAt: string }

/**
 * The dashboard's Orders to ship (dashboard polish, 2026-11-14): the same count as `toShipCount`, and the `limit` oldest
 * of them, the first to ship. Permission `commerce.orders.read`.
 */
export async function ordersToShip(ctx: ServiceContext, limit = 5): Promise<{ count: number, items: OrderToShip[] }> {
  assertCan(ctx.actor, 'commerce.orders.read')
  const paid = eq(commerceOrders.status, 'paid')
  const [rows, [total]] = await Promise.all([
    ctx.db.select({ id: commerceOrders.id, number: commerceOrders.number, name: commerceOrders.name, totalCents: commerceOrders.totalCents, createdAt: commerceOrders.createdAt })
      .from(commerceOrders).where(paid).orderBy(asc(commerceOrders.createdAt), asc(commerceOrders.id)).limit(limit),
    ctx.db.select({ value: count() }).from(commerceOrders).where(paid)
  ])
  return { count: total?.value ?? 0, items: rows.map(row => ({ ...row, createdAt: row.createdAt.toISOString() })) }
}

/**
 * The newest 20 orders to ship, for SHADE's Inbox (the `admin.inbox` source): the order's number and customer, each
 * opening the orders. Permission `commerce.orders.read`.
 */
export async function ordersToShipInbox(ctx: ServiceContext): Promise<ModuleInboxItems> {
  assertCan(ctx.actor, 'commerce.orders.read')
  const rows = await ctx.db.select({ id: commerceOrders.id, number: commerceOrders.number, name: commerceOrders.name, createdAt: commerceOrders.createdAt })
    .from(commerceOrders).where(eq(commerceOrders.status, 'paid')).orderBy(desc(commerceOrders.createdAt), desc(commerceOrders.id)).limit(20)
  return { items: rows.map(row => ({ id: row.id, title: row.number, ...(row.name ? { detail: row.name } : {}), at: row.createdAt.toISOString(), to: `/plugins/commerce/orders?status=paid&order=${row.id}` })) }
}

/** The most orders SHADE's search palette shows (its limit for one source). */
const SEARCH_ORDERS = 5

/**
 * Orders for SHADE's search palette (the manifest's `admin.search`): by number, name or email, newest first, at most
 * five, each opening on the orders screen with the list searched for its number. Permission `commerce.orders.read`.
 */
export async function searchOrders(ctx: ServiceContext, input: unknown): Promise<ModuleSearchItems> {
  assertCan(ctx.actor, 'commerce.orders.read')
  const { q } = parseInput(OrderSearchQuery, input)
  const pattern = likePattern(q)
  const rows = await ctx.db.select({ id: commerceOrders.id, number: commerceOrders.number, name: commerceOrders.name, email: contactEmail(commerceOrders.contactId) })
    .from(commerceOrders)
    .where(or(ilike(commerceOrders.number, pattern), ilike(commerceOrders.name, pattern), ilike(contactEmail(commerceOrders.contactId), pattern)))
    .orderBy(desc(commerceOrders.createdAt), desc(commerceOrders.id))
    .limit(SEARCH_ORDERS)
  return {
    items: rows.map((row) => {
      const detail = row.name ?? row.email
      return { id: row.id, title: row.number, ...(detail ? { detail } : {}), to: `/plugins/commerce/orders?search=${encodeURIComponent(row.number)}&order=${row.id}` }
    })
  }
}

/** The most orders a contact's panel on the People screen shows: the newest. */
const CONTACT_ORDERS = 20

/**
 * A contact's orders for its panel on the People screen (SHADE decision 0002 point 24.5), newest first (the newest 20):
 * number, status, total and when it was placed, with how many there are. Permission `commerce.orders.read`; an id
 * that is no contact's has none.
 */
export async function contactOrders(ctx: ServiceContext, contactId: string): Promise<{ count: number, items: { id: string, number: string, status: OrderStatus, totalCents: number, createdAt: string }[] }> {
  assertCan(ctx.actor, 'commerce.orders.read')
  const id = normalizeUuid(contactId)
  if (!id) return { count: 0, items: [] }
  const theirs = eq(commerceOrders.contactId, id)
  const [rows, [total]] = await Promise.all([
    ctx.db.select({ id: commerceOrders.id, number: commerceOrders.number, status: commerceOrders.status, totalCents: commerceOrders.totalCents, createdAt: commerceOrders.createdAt })
      .from(commerceOrders).where(theirs).orderBy(desc(commerceOrders.createdAt), desc(commerceOrders.id)).limit(CONTACT_ORDERS),
    ctx.db.select({ value: count() }).from(commerceOrders).where(theirs)
  ])
  return { count: total?.value ?? 0, items: rows.map(row => ({ ...row, createdAt: row.createdAt.toISOString() })) }
}

/** Orders, newest first; search by number, name or email; by status. Permission `commerce.orders.read`. */
export async function listOrders(ctx: ServiceContext, query: z.input<typeof OrderListQuery>): Promise<Paginated<Order>> {
  assertCan(ctx.actor, 'commerce.orders.read')
  const parsed = parseInput(OrderListQuery, query)
  const conditions: (SQL | undefined)[] = []
  if (parsed.status) conditions.push(eq(commerceOrders.status, parsed.status))
  if (parsed.search) {
    const pattern = likePattern(parsed.search)
    conditions.push(or(ilike(commerceOrders.number, pattern), ilike(commerceOrders.name, pattern), ilike(contactEmail(commerceOrders.contactId), pattern)))
  }
  const where = and(...conditions)
  const { limit, offset } = pageOf(parsed)
  const [rows, [total]] = await Promise.all([
    ctx.db.select().from(commerceOrders).where(where).orderBy(desc(commerceOrders.createdAt), desc(commerceOrders.id)).limit(limit).offset(offset),
    ctx.db.select({ value: count() }).from(commerceOrders).where(where)
  ])
  return { items: await toOrders(ctx, rows), total: total?.value ?? 0, page: parsed.page, perPage: parsed.perPage }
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
  return toOrder(ctx, await orderRow(ctx.db, id))
}

/**
 * Marks an order shipped (`fulfilled`) or cancels it. Permission `commerce.orders.manage`.
 * Allowed: paid → fulfilled; pending → cancelled (its stock is released, and its payment is cancelled at Mollie when
 * Mollie allows it). A paid order is cancelled by refunding it in full. Anything else: CONFLICT. Audited, with the
 * note. Marking it shipped emails the customer (decision 12), with the carrier and tracking number when given (SH3).
 */
export async function updateOrderStatus(ctx: ServiceContext, id: string, input: z.input<typeof UpdateOrderStatusInput>, now = new Date()): Promise<Order> {
  assertCan(ctx.actor, 'commerce.orders.manage')
  const { status, note, carrier, trackingNumber } = parseInput(UpdateOrderStatusInput, input)
  const updated = await inTransaction(ctx, async (inTx) => {
    const tx = inTx.db
    const [order] = await tx.select().from(commerceOrders).where(eq(commerceOrders.id, (await orderRow(tx, id)).id)).for('update')
    if (status === 'cancelled' && order!.status === 'paid') throw conflict('A paid order is cancelled by refunding it')
    assertTransition(order!.status, status)
    if (status === 'cancelled') await endUnpaid(inTx, order!.id, now)
    const row = await ORDER_LIFECYCLE.move(inTx, eq(commerceOrders.id, order!.id), status, {
      set: { ...(carrier ? { carrier, trackingNumber } : {}), updatedBy: teamMemberIdOf(ctx) },
      audit: { action: 'commerce.orders.manage', targetType: 'commerce-order', targetId: order!.id, summary: `Order ${order!.number} ${status}${carrier ? ` with ${carrier} ${trackingNumber}` : ''}${note ? `: ${note}` : ''}` },
      ...(status === 'cancelled' ? { event: (moved: OrderRow) => orderEvent(tx, 'order.cancelled', moved) } : {})
    })
    // The customer's "on its way" email, sent once this commits.
    if (status === 'fulfilled') await queueOrderEmail(ctx, tx, { kind: 'shipped', orderId: row!.id })
    return row!
  })
  await orderChanged(ctx, updated.id)
  // So the customer can no longer pay it (where Mollie allows it; otherwise a late payment makes it paid again).
  if (status === 'cancelled' && updated.paymentId) await cancelPayment(ctx, updated.paymentId)
  return toOrder(ctx, updated)
}

/**
 * Sets or corrects what an order is shipped with (SH3): a carrier and its tracking number, for a paid order about to go
 * out or a shipped one. Permission `commerce.orders.manage`; a carrier module calls it as its service (SH5). Audited.
 * The customer's order page shows it; no email is sent (the shipped email carries it when it is set by then).
 * Any other status: CONFLICT.
 */
export async function setOrderTracking(ctx: ServiceContext, id: string, input: z.input<typeof TrackingInput>): Promise<Order> {
  assertCan(ctx.actor, 'commerce.orders.manage')
  const { carrier, trackingNumber } = parseInput(TrackingInput, input)
  const updated = await inTransaction(ctx, async ({ db: tx }) => {
    const order = await orderRow(tx, id, { lock: true })
    if (order.status !== 'paid' && order.status !== 'fulfilled') throw conflict('Only a paid or shipped order has a tracking number')
    const [row] = await tx.update(commerceOrders).set({ carrier, trackingNumber, updatedBy: teamMemberIdOf(ctx) }).where(eq(commerceOrders.id, order.id)).returning()
    await recordAudit(tx, ctx, { action: 'commerce.orders.manage', targetType: 'commerce-order', targetId: order.id, summary: `Order ${order.number} tracking: ${carrier} ${trackingNumber}` })
    return row!
  })
  await orderChanged(ctx, updated.id)
  return toOrder(ctx, updated)
}

/**
 * Refunds (part of) a paid or shipped order through Mollie. Permission `commerce.orders.refund`, which
 * the editor defaults don't hold: the shop manager role does (module roles). Default: what is
 * left. Fully refunded orders become `refunded`. Stock is not put back (returns are counted with Set stock).
 * The order row stays locked from the check until the refund is recorded, so refunds of one order made at the same
 * moment wait for each other and each sees what the previous one refunded (the payment is locked the same way).
 */
export async function refundOrder(ctx: ServiceContext, id: string, input: z.input<typeof RefundInput>): Promise<Order> {
  assertCan(ctx.actor, 'commerce.orders.refund')
  const parsed = parseInput(RefundInput, input)
  const { seller } = await shopSettings(ctx)
  const row = await inTransaction(ctx, async ({ db: tx }) => {
    const order = await orderRow(tx, id, { lock: true })
    if (!canMove(order.status, 'refunded') || !order.paymentId) throw conflict('Only paid orders can be refunded')
    const left = order.totalCents - order.refundedCents
    const asked = parsed.amountCents ?? left
    if (asked > left) throw conflict(`At most ${left} cents can still be refunded`)
    // The payment can hold refunds the order lost (a failure after the refund at Mollie rolled the order back). They
    // count toward what is asked, so a retry records them instead of being refused for refunding twice.
    const recorded = Math.max(0, (await getPayment(ctx, order.paymentId)).refunded.amount - order.refundedCents)
    const toRefund = Math.max(0, asked - recorded)
    const amountCents = recorded + toRefund
    if (toRefund > 0) await refundPayment(ctx, { id: order.paymentId, amount: euros(toRefund), ...(parsed.reason ? { reason: parsed.reason } : {}) })
    return recordRefund(ctx, tx, order, amountCents, seller, { action: 'commerce.orders.manage', summary: `Refunded ${amountCents} cents of order ${order.number}`, ...(parsed.reason ? { reason: parsed.reason } : {}) })
  })
  await orderChanged(ctx, row.id)
  return toOrder(ctx, row)
}

/** An order and its language for an email sent later (a queued job), as the module's own actor; null once it is gone. */
export async function orderForEmail(ctx: ServiceContext, id: string): Promise<{ order: Order, locale: string | null } | null> {
  const [row] = await ctx.db.select().from(commerceOrders).where(eq(commerceOrders.id, id))
  return row ? { order: await toOrder(ctx, row), locale: row.locale } : null
}

// ─── approvals (SHADE decision 0009, M4d) ───────────────────────────────────────────────────────

/**
 * Who decides on an order that waits for approval: an approver of its organisation, whose role there the caller checked
 * (`server/organisations.ts`), never on their own order; or the team (`commerce.orders.manage`), also when the buyer is
 * the organisation's only approver.
 */
export type ApprovalBy = { account: string, email: string, organisationId: string } | { team: true }

/** The waiting order, locked: NOT_FOUND for none or another organisation's, CONFLICT once it no longer waits, FORBIDDEN for one's own. */
async function waitingOrder(tx: DbOrTx, id: string, by: ApprovalBy): Promise<OrderRow> {
  const order = await orderRow(tx, id, { lock: true })
  if ('account' in by) {
    if (order.organisationId !== by.organisationId) throw notFound('Order not found')
    const [buyer] = await tx.select({ email: contactEmail(commerceOrders.contactId) }).from(commerceOrders).where(eq(commerceOrders.id, order.id))
    if (buyer?.email === by.email.trim().toLowerCase()) throw forbidden('An approver never decides on their own order')
  }
  if (order.status !== 'awaiting-approval') throw conflict('This order does not wait for approval')
  return order
}

const approverOf = (by: ApprovalBy) => ('account' in by ? { account: by.account } : { team: true })

/**
 * Approves an order that waits (M4d): it becomes `pending`, its stock held for the shop's reservation from now
 * (`extendGroup`), its payment starts, and the buyer gets the link by email. Answers the link, so the approver may pay
 * at once. Audited.
 */
export async function approveOrder(ctx: ServiceContext, id: string, by: ApprovalBy, now = new Date()): Promise<{ order: string, pay: string }> {
  if ('team' in by) assertCan(ctx.actor, 'commerce.orders.manage')
  const settings = await shopSettings(ctx)
  const approved = await inTransaction(ctx, async (inTx) => {
    const order = await waitingOrder(inTx.db, id, by)
    const expiresAt = new Date(now.getTime() + settings.reservationMinutes * 60_000)
    await extendGroup(inTx, orderGroup(order.id), expiresAt, now)
    const row = await ORDER_LIFECYCLE.move(inTx, eq(commerceOrders.id, order.id), 'pending', {
      set: { approvedAt: now, expiresAt },
      audit: { action: 'commerce.orders.approve', targetType: 'commerce-order', targetId: order.id, summary: `Order ${order.number} approved${'team' in by ? ' by the team' : ''}`, meta: approverOf(by) }
    })
    if (!row) throw conflict('This order does not wait for approval')
    return row
  })
  await orderChanged(ctx, approved.id)
  const pay = await startOrderPayment(ctx, approved, now)
  await inTransaction(ctx, inTx => queueOrderEmail(inTx, inTx.db, { kind: 'approved', orderId: approved.id }))
  return { order: approved.id, pay }
}

/** Rejects an order that waits (M4d), saying why: it is cancelled, its stock released, and the buyer told. Audited. */
export async function rejectOrder(ctx: ServiceContext, id: string, by: ApprovalBy, input: unknown, now = new Date()): Promise<Order> {
  if ('team' in by) assertCan(ctx.actor, 'commerce.orders.manage')
  const { reason } = parseInput(RejectOrderInput, input)
  const rejected = await inTransaction(ctx, async (inTx) => {
    const tx = inTx.db
    const order = await waitingOrder(tx, id, by)
    const row = await ORDER_LIFECYCLE.move(inTx, eq(commerceOrders.id, order.id), 'cancelled', {
      set: { rejectionReason: reason },
      audit: { action: 'commerce.orders.reject', targetType: 'commerce-order', targetId: order.id, summary: `Order ${order.number} rejected${'team' in by ? ' by the team' : ''}`, meta: approverOf(by) },
      event: row => orderEvent(tx, 'order.cancelled', row)
    })
    if (!row) throw conflict('This order does not wait for approval')
    await endUnpaid(inTx, order.id, now)
    await queueOrderEmail(inTx, tx, { kind: 'rejected', orderId: order.id })
    return row
  })
  await orderChanged(ctx, rejected.id)
  return toOrder(ctx, rejected)
}
