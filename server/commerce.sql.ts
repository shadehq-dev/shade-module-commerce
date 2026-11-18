import { contactReference, teamMemberReference, userReference, type GivenConsent } from '@shadestack/plugin-sdk/server'
import { sql } from 'drizzle-orm'
import { boolean, check, date, index, integer, jsonb, numeric, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'
import type { Address } from '../shared/schema.ts'
import type { VatLine } from './vat.ts'

/*
 * Transactional records: hand-written plugin tables (prefixed `commerce_`), not collections — they are
 * never edited as content, never versioned, never published.
 */

export const orderStatusEnum = pgEnum('commerce_order_status', ['pending', 'paid', 'failed', 'expired', 'fulfilled', 'cancelled', 'refunded'])

export const commerceOrders = pgTable('commerce_orders', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Human-facing number, `<year>-<sequence>`, assigned from `commerce_order_numbers` inside the checkout transaction. */
  number: text('number').notNull().unique(),
  status: orderStatusEnum('status').notNull().default('pending'),
  /**
   * Who ordered: core's contact of the address given at checkout (SHADE decision 0053 point 6), never a bare address.
   * Kept with the order while the law keeps it (on delete restrict).
   */
  contactId: contactReference('contact_id').notNull(),
  name: text('name').notNull(),
  shippingAddress: jsonb('shipping_address').$type<Address>().notNull(),
  locale: text('locale'),
  currency: text('currency').notNull().default('EUR'),
  subtotalCents: integer('subtotal_cents').notNull(),
  shippingCents: integer('shipping_cents').notNull().default(0),
  totalCents: integer('total_cents').notNull(),
  /** VAT included in the total (decision 0018), and per rate; worked out at checkout and kept as charged. */
  vatCents: integer('vat_cents').notNull().default(0),
  vat: jsonb('vat').$type<VatLine[]>().notNull().default([]),
  /** Whose VAT applies (decision 0018): NL, or the delivery country with One-Stop-Shop. */
  vatCountry: text('vat_country').notNull().default('NL'),
  /** An EU business outside the Netherlands with a VAT number: no VAT charged (reverse charge). */
  reverseCharge: boolean('reverse_charge').notNull().default(false),
  company: text('company'),
  vatNumber: text('vat_number'),
  /** The terms the customer accepted at checkout (the checkbox's text and when), if the cart asked (known issue 2.8). */
  terms: jsonb('terms').$type<GivenConsent>(),
  refundedCents: integer('refunded_cents').notNull().default(0),
  /** The payment in the payments service (decision 0010); null until the checkout reached the provider. */
  paymentId: uuid('payment_id').unique(),
  /** Paid after the reservation had lapsed and stock ran out: someone must decide (never refunded silently). */
  oversold: boolean('oversold').notNull().default(false),
  /** What it was shipped with (SH3), set by the team or a carrier plugin: a carrier's name and its tracking number, both or neither. */
  carrier: text('carrier'),
  trackingNumber: text('tracking_number'),
  /**
   * Keyed hash of the IP the checkout came from (never the IP itself): at most three unpaid orders per IP (security review
   * S2). Only while the order is pending: every status write that ends it sets it to null.
   */
  ipHash: text('ip_hash'),
  /** The checkout's Idempotency-Key, so a retried checkout finds its order. */
  idempotencyKey: text('idempotency_key').unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  paidAt: timestamp('paid_at', { withTimezone: true }),
  /** When the stock reservation lapses if unpaid. */
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
  updatedBy: teamMemberReference('updated_by')
}, t => [
  index('commerce_orders_status_idx').on(t.status),
  index('commerce_orders_created_at_idx').on(t.createdAt),
  // Orders are found by contact: the unpaid cap, a signed-in visitor's own orders, privacy and the People screen.
  index('commerce_orders_contact_id_idx').on(t.contactId),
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
  /** The VAT rate charged (21, 9, 0, or another country's with One-Stop-Shop such as 5.5); prices include it. */
  vatRate: numeric('vat_rate', { precision: 4, scale: 1, mode: 'number' }).notNull().default(21)
}, t => [
  index('commerce_order_lines_order_idx').on(t.orderId, t.position),
  check('commerce_order_lines_check', sql`${t.quantity} > 0 and ${t.totalCents} = ${t.unitCents} * ${t.quantity}`)
])

/** Stock per SKU. `reserved` = units held by pending orders. Available = on_hand − reserved. */
export const commerceStock = pgTable('commerce_stock', {
  sku: text('sku').primaryKey(),
  onHand: integer('on_hand').notNull().default(0),
  reserved: integer('reserved').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date())
}, t => [
  check('commerce_stock_check', sql`${t.onHand} >= 0 and ${t.reserved} >= 0 and ${t.reserved} <= ${t.onHand}`)
])

/** Units held for a pending order; released on payment failure or expiry, consumed on payment. */
export const commerceReservations = pgTable('commerce_reservations', {
  id: uuid('id').primaryKey().defaultRandom(),
  orderId: uuid('order_id').notNull().references(() => commerceOrders.id, { onDelete: 'cascade' }),
  sku: text('sku').notNull(),
  quantity: integer('quantity').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  /**
   * Set when consumed (paid) or released (failed/expired); open reservations have both null. Both set means released,
   * then paid late: the units were taken again from free stock, or the order was marked oversold (`onPaymentStatus`).
   */
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  releasedAt: timestamp('released_at', { withTimezone: true })
}, t => [
  index('commerce_reservations_open_idx').on(t.expiresAt).where(sql`${t.consumedAt} is null and ${t.releasedAt} is null`)
])

/** Per-year order number sequence (gapless enough for invoices; locked row per year). */
export const commerceOrderNumbers = pgTable('commerce_order_numbers', {
  year: integer('year').primaryKey(),
  last: integer('last').notNull().default(0)
})

/**
 * Visitors' carts (the shop's starter components, Dimitri, 29 October 2026: on the server, its id in the browser): what
 * is in each, by SKU, never prices (those are read when shown and at checkout). Anonymous: no visitor's details. Removed
 * when its order is placed, and by retention 30 days after its last change.
 */
export const commerceCarts = pgTable('commerce_carts', {
  id: uuid('id').primaryKey().defaultRandom(),
  lines: jsonb('lines').$type<{ sku: string, quantity: number }[]>().notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
}, t => [index('commerce_carts_updated_idx').on(t.updatedAt)])

export const invoiceKindEnum = pgEnum('commerce_invoice_kind', ['invoice', 'credit'])

/**
 * The shop's invoices (Dimitri, 31 October 2026): one when an order is paid, and a credit invoice for each refund, in
 * one unbroken series per year (`commerce_invoice_numbers`), so orders never paid leave no gaps. Each is a PDF in the
 * shop's private files (`fileKey`, SHADE decision 0010 point 21), sent to the customer and downloaded by the team. A
 * bookkeeping record like its order: it goes with the order (seven years), never on a person's request.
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
  /** Its PDF in the shop's private files. */
  fileKey: text('file_key').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, t => [
  index('commerce_invoices_order_idx').on(t.orderId, t.createdAt),
  // One invoice per order; its credit invoices are as many as its refunds (the state machines audit, S2).
  uniqueIndex('commerce_invoices_one_invoice_idx').on(t.orderId).where(sql`${t.kind} = 'invoice'`),
  check('commerce_invoices_credits_check', sql`(${t.kind} = 'credit') = (${t.credits} is not null)`)
])

/** The last invoice number of each year: invoices are numbered `2026-0001`, `2026-0002`… without gaps. */
export const commerceInvoiceNumbers = pgTable('commerce_invoice_numbers', {
  year: integer('year').primaryKey(),
  last: integer('last').notNull().default(0)
})

export const vatKindEnum = pgEnum('commerce_vat_kind', ['standard', 'reduced'])

/**
 * The shop's own VAT rates over the dated defaults (`EU_VAT_RATES`, V1a, 16 November 2026): per country the shop ships
 * to and kind (standard, main reduced), the rate in force instead of the default (null: the default), and one pending
 * rate with the date it starts, applied from 00:00 that day in the site's time zone. No row: the default.
 */
export const commerceVatRates = pgTable('commerce_vat_rates', {
  country: text('country').notNull(),
  kind: vatKindEnum('kind').notNull(),
  rate: numeric('rate', { precision: 4, scale: 1, mode: 'number' }),
  pendingRate: numeric('pending_rate', { precision: 4, scale: 1, mode: 'number' }),
  pendingFrom: date('pending_from', { mode: 'string' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  updatedBy: teamMemberReference('updated_by')
}, t => [
  primaryKey({ columns: [t.country, t.kind] }),
  check('commerce_vat_rates_range_check', sql`(${t.rate} is null or ${t.rate} between 0 and 30) and (${t.pendingRate} is null or ${t.pendingRate} between 0 and 30)`),
  check('commerce_vat_rates_pending_check', sql`(${t.pendingRate} is null) = (${t.pendingFrom} is null)`)
])

/**
 * A signed-in customer's delivery details, one row per account (SHADE decision 0011 point 6, the plugin's profile
 * table): the name and address a checkout fills in for them. SHADE finds, exports and erases the row with the account,
 * so no personal data source lists it.
 */
export const commerceProfiles = pgTable('commerce_profiles', {
  userId: userReference('user_id').primaryKey(),
  name: text('name').notNull(),
  shippingAddress: jsonb('shipping_address').$type<Address>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
})
