import { contactReference, fiscalRecordReference, organisationReference, teamMemberReference, accountReference, type GivenConsent, type VatNumberCheckedBy } from '@shadestack/plugin-sdk/server'
import { sql } from 'drizzle-orm'
import { boolean, check, date, index, integer, jsonb, numeric, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import type { PromotionKind, PromotionScope, PromotionTrigger } from '../shared/promotions.ts'
import type { Address } from '../shared/schema.ts'
import type { VatLine } from './vat.ts'

/*
 * Transactional records: hand-written plugin tables (prefixed `commerce_`), not collections — they are
 * never edited as content, never versioned, never published.
 */

export const orderStatusEnum = pgEnum('commerce_order_status', ['awaiting-approval', 'pending', 'paid', 'failed', 'expired', 'fulfilled', 'cancelled', 'refunded'])

export const commerceOrders = pgTable('commerce_orders', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Human-facing number, `<year>-<sequence>` (`2026-000123`), from SHADE's numbering inside the checkout transaction (decision 0002 point 21.7). */
  number: text('number').notNull().unique(),
  status: orderStatusEnum('status').notNull().default('pending'),
  /**
   * Who ordered: core's contact of the address given at checkout (SHADE decision 0002 point 24), never a bare address.
   * Kept with the order while the law keeps it (on delete restrict).
   */
  contactId: contactReference('contact_id').notNull(),
  /**
   * The organisation it was ordered for (SHADE decision 0009), by one of its buyers; null for a person's own order. Kept
   * while the law keeps the order: when the organisation is deleted the column becomes null and `organisationName`
   * still says whose it was.
   */
  organisationId: organisationReference('organisation_id', { keep: true }),
  /** The organisation's name when it was ordered, as the order keeps its address. */
  organisationName: text('organisation_name'),
  /** When it was approved, for an order that waited for an approver (M4d). */
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  /** Why an approver or the team rejected it (M4d). */
  rejectionReason: text('rejection_reason'),
  name: text('name').notNull(),
  shippingAddress: jsonb('shipping_address').$type<Address>().notNull(),
  locale: text('locale'),
  currency: text('currency').notNull().default('EUR'),
  subtotalCents: integer('subtotal_cents').notNull(),
  shippingCents: integer('shipping_cents').notNull().default(0),
  totalCents: integer('total_cents').notNull(),
  /** VAT included in the total (decision 0017), and per rate; worked out at checkout and kept as charged. */
  vatCents: integer('vat_cents').notNull().default(0),
  vat: jsonb('vat').$type<VatLine[]>().notNull().default([]),
  /** Whose VAT applies (decision 0017): NL, or the delivery country with One-Stop-Shop. */
  vatCountry: text('vat_country').notNull().default('NL'),
  /** An EU business outside the Netherlands with a VAT number: no VAT charged (reverse charge). */
  reverseCharge: boolean('reverse_charge').notNull().default(false),
  /**
   * What decided the reverse-charged VAT number (SHADE's tax, decision 0002 point 21.6): `vies`, `format` (VIES is off) or
   * `format-vies-unanswered` (VIES did not answer); null without reverse charge.
   */
  vatNumberCheck: text('vat_number_check').$type<VatNumberCheckedBy>(),
  company: text('company'),
  vatNumber: text('vat_number'),
  kvkNumber: text('kvk_number'),
  /** The terms the customer accepted at checkout (the checkbox's text and when), if the cart asked (known issue 2.8). */
  terms: jsonb('terms').$type<GivenConsent>(),
  refundedCents: integer('refunded_cents').notNull().default(0),
  /** The payment in the payments service (decision 0013); null until the checkout reached the provider. */
  paymentId: uuid('payment_id').unique(),
  /** Paid after the reservation had lapsed and stock ran out: someone must decide (never refunded silently). */
  oversold: boolean('oversold').notNull().default(false),
  /** What it was shipped with (SH3), set by the team or a carrier plugin: a carrier's name and its tracking number, both or neither. */
  carrier: text('carrier'),
  trackingNumber: text('tracking_number'),
  /** The checkout's Idempotency-Key, so a retried checkout finds its order. */
  idempotencyKey: text('idempotency_key').unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  paidAt: timestamp('paid_at', { withTimezone: true }),
  /** When the order's holds (its stock and its place among the unpaid orders) lapse if unpaid. */
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
  updatedBy: teamMemberReference('updated_by')
}, t => [
  index('commerce_orders_status_idx').on(t.status),
  index('commerce_orders_created_at_idx').on(t.createdAt),
  // Orders are found by contact: a signed-in visitor's own orders, privacy and the People screen.
  index('commerce_orders_contact_id_idx').on(t.contactId),
  // An organisation's orders: its viewers' list on the site and its panel on SHADE's Organisations screen.
  index('commerce_orders_organisation_id_idx').on(t.organisationId),
  check('commerce_orders_organisation_check', sql`(${t.organisationId} is null) or (${t.organisationName} is not null)`),
  check('commerce_orders_amounts_check', sql`${t.totalCents} = ${t.subtotalCents} + ${t.shippingCents} and ${t.refundedCents} <= ${t.totalCents}`),
  // A paid order says when it was paid, whichever status it came from (the state machines audit, S2).
  check('commerce_orders_paid_check', sql`${t.status} <> 'paid' or ${t.paidAt} is not null`),
  check('commerce_orders_tracking_check', sql`(${t.carrier} is null) = (${t.trackingNumber} is null)`)
])

export const commerceOrderLines = pgTable('commerce_order_lines', {
  id: uuid('id').primaryKey().defaultRandom(),
  orderId: uuid('order_id').notNull().references(() => commerceOrders.id, { onDelete: 'cascade' }),
  position: integer('position').notNull(),
  sku: text('sku').notNull(),
  /** Product entry at checkout time; kept even if the product is later deleted (no FK on purpose). */
  productId: uuid('product_id'),
  title: text('title').notNull(),
  unitCents: integer('unit_cents').notNull(),
  quantity: integer('quantity').notNull(),
  totalCents: integer('total_cents').notNull(),
  /**
   * What the order's promotions took off this line (SH1), as charged like `unitCents`: the line is charged
   * `totalCents − discountCents`, and its VAT is worked out on that.
   */
  discountCents: integer('discount_cents').notNull().default(0),
  /** The VAT rate charged (21, 9, 0, or another country's with One-Stop-Shop such as 5.5); prices include it. */
  vatRate: numeric('vat_rate', { precision: 4, scale: 1, mode: 'number' }).notNull().default(21)
}, t => [
  index('commerce_order_lines_order_idx').on(t.orderId, t.position),
  check('commerce_order_lines_check', sql`${t.quantity} > 0 and ${t.totalCents} = ${t.unitCents} * ${t.quantity}`),
  check('commerce_order_lines_discount_check', sql`${t.discountCents} >= 0 and ${t.discountCents} <= ${t.totalCents}`)
])

/**
 * Stock per SKU: how many are on hand. What pending orders reserved is held in SHADE's holds (`server/stock.ts`);
 * available = on hand − held.
 */
export const commerceStock = pgTable('commerce_stock', {
  sku: text('sku').primaryKey(),
  onHand: integer('on_hand').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date())
}, t => [
  check('commerce_stock_check', sql`${t.onHand} >= 0`)
])

/**
 * Visitors' carts (the shop's starter components, Dimitri, 29 October 2026: on the server, its id in the browser): what
 * is in each, by SKU, never prices (those are read when shown and at checkout). Anonymous: no visitor's details. Removed
 * when its order is placed, and by retention 30 days after its last change.
 */
export const commerceCarts = pgTable('commerce_carts', {
  id: uuid('id').primaryKey().defaultRandom(),
  lines: jsonb('lines').$type<{ sku: string, quantity: number }[]>().notNull().default([]),
  /** A discount code the visitor entered (SH1), checked when entered and again when the cart is shown and checked out. */
  code: text('code'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
}, t => [index('commerce_carts_updated_idx').on(t.updatedAt)])

export const invoiceKindEnum = pgEnum('commerce_invoice_kind', ['invoice', 'credit'])

/**
 * The shop's invoices (Dimitri, 31 October 2026): one when an order is paid, and a credit invoice for each refund, in
 * one unbroken series per year (SHADE's numbering, series `invoices`), so orders never paid leave no gaps. Each is one of
 * SHADE's fiscal records (decision 0002 point 21.9): its number and its PDF, as issued, kept by law until the end of seven
 * whole years, also when its order or the shop goes; sent to the customer and downloaded by the team.
 */
export const commerceInvoices = pgTable('commerce_invoices', {
  id: uuid('id').primaryKey().defaultRandom(),
  number: text('number').notNull().unique(),
  kind: invoiceKindEnum('kind').notNull(),
  orderId: uuid('order_id').notNull().references(() => commerceOrders.id, { onDelete: 'cascade' }),
  /** A credit invoice's original invoice number (a refunded order was paid, so it has one); null for an invoice. */
  credits: text('credits'),
  /** Including VAT; negative for a credit invoice. */
  totalCents: integer('total_cents').notNull(),
  vatCents: integer('vat_cents').notNull(),
  /** SHADE's fiscal record with its PDF; null once the law no longer keeps it and retention deleted it. */
  fiscalRecordId: fiscalRecordReference('fiscal_record_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, t => [
  index('commerce_invoices_order_idx').on(t.orderId, t.createdAt),
  // One invoice per order; its credit invoices are as many as its refunds (the state machines audit, S2).
  uniqueIndex('commerce_invoices_one_invoice_idx').on(t.orderId).where(sql`${t.kind} = 'invoice'`),
  check('commerce_invoices_credits_check', sql`(${t.kind} = 'credit') = (${t.credits} is not null)`)
])

/**
 * A signed-in customer's delivery details, one row per account (SHADE decision 0009 point 16, the plugin's profile
 * table): the name and address a checkout fills in for them. SHADE finds, exports and erases the row with the account,
 * so no personal data source lists it.
 */
export const commerceProfiles = pgTable('commerce_profiles', {
  accountId: accountReference('account_id').primaryKey(),
  name: text('name').notNull(),
  shippingAddress: jsonb('shipping_address').$type<Address>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
})

/**
 * An organisation's delivery addresses (SHADE decision 0009): its buyers choose one when they order for it, and keep
 * them. They belong to the organisation and go with it (on delete cascade), never with one person.
 */
export const commerceOrganisationAddresses = pgTable('commerce_organisation_addresses', {
  id: uuid('id').primaryKey().defaultRandom(),
  organisationId: organisationReference('organisation_id').notNull(),
  /** How the organisation calls it ("Warehouse Utrecht"). */
  label: text('label').notNull(),
  /** Who receives it there. */
  name: text('name').notNull(),
  address: jsonb('address').$type<Address>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date())
}, t => [
  index('commerce_organisation_addresses_organisation_id_idx').on(t.organisationId)
])

/**
 * An organisation's own settings in the shop (SHADE decision 0009, M4d): above `approval_above_cents` (with VAT) an order
 * for it waits for one of its approvers. Set by its owners and managers on the site, or by the team. It goes with the
 * organisation.
 */
export const commerceOrganisationSettings = pgTable('commerce_organisation_settings', {
  organisationId: organisationReference('organisation_id').primaryKey(),
  approvalAboveCents: integer('approval_above_cents'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date())
}, t => [
  check('commerce_organisation_settings_amount_check', sql`${t.approvalAboveCents} is null or ${t.approvalAboveCents} >= 0`)
])

export const promotionKindEnum = pgEnum('commerce_promotion_kind', ['percent', 'amount', 'free-shipping'])
export const promotionTriggerEnum = pgEnum('commerce_promotion_trigger', ['automatic', 'code'])
export const promotionScopeEnum = pgEnum('commerce_promotion_scope', ['all', 'categories', 'skus'])

/**
 * The shop's promotions (SH1): automatic ones, and those that need a code (its codes are SHADE's codes, decision 0002
 * point 21.8, with the promotion as their subject). Settings of the shop, not content: never versioned or published.
 * One that started is ended, not deleted, so the lowest price of the last 30 days can still count it; retention removes
 * those that ended long ago.
 */
export const commercePromotions = pgTable('commerce_promotions', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  kind: promotionKindEnum('kind').$type<PromotionKind>().notNull(),
  trigger: promotionTriggerEnum('trigger').$type<PromotionTrigger>().notNull(),
  percent: integer('percent'),
  amountCents: integer('amount_cents'),
  scope: promotionScopeEnum('scope').$type<PromotionScope>().notNull().default('all'),
  categoryIds: jsonb('category_ids').$type<string[]>().notNull().default([]),
  skus: jsonb('skus').$type<string[]>().notNull().default([]),
  minimumCents: integer('minimum_cents'),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }),
  combines: boolean('combines').notNull().default(false),
  /** How many codes were issued for it (they are kept only as hashes, in SHADE's codes). */
  codesIssued: integer('codes_issued').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
  updatedBy: teamMemberReference('updated_by')
}, t => [
  index('commerce_promotions_running_idx').on(t.trigger, t.startsAt, t.endsAt),
  check('commerce_promotions_kind_check', sql`(${t.kind} <> 'percent' or ${t.percent} between 1 and 100) and (${t.kind} <> 'amount' or ${t.amountCents} > 0)`),
  check('commerce_promotions_dates_check', sql`${t.endsAt} is null or ${t.endsAt} > ${t.startsAt}`)
])

/**
 * Each SKU's published price over time (SH1), for the EU's rule on announcing a reduction: the lowest price of the 30
 * days before it. A period opens when a product is published with a new price for the SKU, and closes when the next
 * one opens or the SKU leaves the product. Prices include VAT.
 */
export const commercePriceHistory = pgTable('commerce_price_history', {
  id: uuid('id').primaryKey().defaultRandom(),
  sku: text('sku').notNull(),
  /** The product that sold it then (no foreign key: the history outlives a deleted product). */
  productId: uuid('product_id').notNull(),
  priceCents: integer('price_cents').notNull(),
  from: timestamp('from', { withTimezone: true }).notNull(),
  to: timestamp('to', { withTimezone: true })
}, t => [
  index('commerce_price_history_sku_idx').on(t.sku, t.from),
  index('commerce_price_history_product_idx').on(t.productId).where(sql`${t.to} is null`),
  // One open period per SKU: its price now.
  uniqueIndex('commerce_price_history_open_idx').on(t.sku).where(sql`${t.to} is null`),
  check('commerce_price_history_check', sql`${t.priceCents} >= 0 and (${t.to} is null or ${t.to} >= ${t.from})`)
])

/**
 * The discounts an order got (SH1): one row per promotion that took something off, with the code typed for it. A
 * code's use is kept here, per order (never per person), as long as the order. Amounts are off the prices including
 * VAT; the order's lines carry them as charged.
 */
export const commerceOrderDiscounts = pgTable('commerce_order_discounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  orderId: uuid('order_id').notNull().references(() => commerceOrders.id, { onDelete: 'cascade' }),
  position: integer('position').notNull(),
  /** The promotion; null once retention removed it (the name stays). */
  promotionId: uuid('promotion_id').references(() => commercePromotions.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  kind: promotionKindEnum('kind').$type<PromotionKind>().notNull(),
  code: text('code'),
  goodsCents: integer('goods_cents').notNull().default(0),
  shippingCents: integer('shipping_cents').notNull().default(0)
}, t => [
  index('commerce_order_discounts_order_idx').on(t.orderId, t.position),
  index('commerce_order_discounts_promotion_idx').on(t.promotionId),
  check('commerce_order_discounts_check', sql`${t.goodsCents} >= 0 and ${t.shippingCents} >= 0`)
])
