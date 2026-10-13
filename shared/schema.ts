import { Id, ListQuery, Timestamp } from '../../../platform/common'
import * as z from 'zod'
import { ConsentText, GivenConsent } from '../../../features/consent/shared/consent'

export const Currency = z.enum(['EUR'])
export type Currency = z.infer<typeof Currency>

export const OrderStatus = z.enum([
  /** Created at checkout, payment not completed. Stock is reserved. */
  'pending',
  'paid',
  /** Payment failed or was cancelled; reservation released. */
  'failed',
  /** Reservation timed out before payment. */
  'expired',
  'fulfilled',
  'cancelled',
  'refunded'
])
export type OrderStatus = z.infer<typeof OrderStatus>

/** One cart line as sent by the browser. Prices are never accepted from the client. */
export const CartLine = z.object({
  sku: z.string().trim().min(1).max(64),
  quantity: z.number().int().min(1).max(99)
})
export type CartLine = z.infer<typeof CartLine>

/** The countries the shop ships to (ISO 3166-1 alpha-2): the cart offers these, and checkout accepts only these. */
export const SHIPPING_COUNTRIES = ['NL', 'BE', 'DE', 'FR', 'LU', 'AT', 'ES', 'IT', 'DK', 'SE', 'FI', 'IE', 'PT', 'PL'] as const

export const Address = z.object({
  line1: z.string().trim().min(1).max(200),
  line2: z.string().trim().max(200).optional(),
  postalCode: z.string().trim().min(1).max(20),
  city: z.string().trim().min(1).max(100),
  /** One of the countries the shop ships to. */
  country: z.enum(SHIPPING_COUNTRIES, { message: 'The shop does not ship to this country' })
})
export type Address = z.infer<typeof Address>

/** Body of `POST /api/visitor/commerce/checkout` (with an `Idempotency-Key` header). */
export const CheckoutInput = z.object({
  lines: z.array(CartLine).min(1).max(50),
  email: z.email().max(254),
  name: z.string().trim().min(1).max(120),
  shippingAddress: Address,
  /** The page's language (`nl`, `en`), for the payment page and the emails. */
  locale: z.string().regex(/^[a-z]{2}$/).optional(),
  /** The terms checkbox's text, when the customer ticked it (kept with the order). */
  terms: ConsentText.optional(),
  /** Ordering for a business (decision 0029): its name and VAT number. Reverse charge when the shop allows it. */
  business: z.object({
    company: z.string().trim().min(1).max(200),
    vatNumber: z.string().trim().min(4).max(20)
  }).optional()
})
export type CheckoutInput = z.infer<typeof CheckoutInput>

export interface CheckoutResult {
  orderId: string
  /** Order number shown to the customer, e.g. `2026-000123`. */
  orderNumber: string
  /** Redirect the browser here (the provider's hosted checkout). */
  checkoutUrl: string
}

export const OrderLine = z.object({
  sku: z.string(),
  productId: Id.nullable(),
  /** Title and variant label as they were at checkout (products change later). */
  title: z.string(),
  unitCents: z.number().int(),
  quantity: z.number().int(),
  totalCents: z.number().int(),
  /** VAT rate of the line (21, 9 or 0); prices include it. */
  vatRate: z.number()
})
export type OrderLine = z.infer<typeof OrderLine>

export const Order = z.object({
  id: Id,
  number: z.string(),
  status: OrderStatus,
  email: z.string(),
  name: z.string(),
  shippingAddress: Address,
  currency: Currency,
  subtotalCents: z.number().int(),
  shippingCents: z.number().int(),
  totalCents: z.number().int(),
  /** VAT included in the total, and per rate (decision 0028). Orders from before VAT was recorded have none. */
  vatCents: z.number().int(),
  vat: z.array(z.object({ rate: z.number(), grossCents: z.number().int(), vatCents: z.number().int() })),
  /** The country whose VAT applies (the delivery country with One-Stop-Shop; else NL), decision 0029. */
  vatCountry: z.string(),
  /** No VAT charged: an EU business outside the Netherlands with a VAT number (reverse charge). */
  reverseCharge: z.boolean(),
  /** The business ordered for, when one was given. */
  company: z.string().nullable(),
  vatNumber: z.string().nullable(),
  refundedCents: z.number().int(),
  /** The terms the customer accepted at checkout, if the cart asked. */
  terms: GivenConsent.nullable(),
  /** Paid after its reservation lapsed while stock ran out: check before shipping. */
  oversold: z.boolean(),
  lines: z.array(OrderLine),
  /** The payment in the payments service. */
  paymentId: Id.nullable(),
  /** Mollie's id of the payment (`tr_…`), to look it up in the Mollie dashboard. */
  providerPaymentId: z.string().nullable(),
  createdAt: Timestamp,
  paidAt: Timestamp.nullable()
})
export type Order = z.infer<typeof Order>

export const OrderListQuery = ListQuery.extend({
  status: OrderStatus.optional()
})
export type OrderListQuery = z.infer<typeof OrderListQuery>

export const UpdateOrderStatusInput = z.object({
  /** Manual transitions only: paid → fulfilled, pending|paid → cancelled. Payment states come from the provider. */
  status: z.enum(['fulfilled', 'cancelled']),
  note: z.string().trim().max(500).optional()
})
export type UpdateOrderStatusInput = z.infer<typeof UpdateOrderStatusInput>

export const RefundInput = z.object({
  /** Partial refunds allowed; default the remaining amount. */
  amountCents: z.number().int().min(1).optional(),
  /** Passed on to the payments service, which keeps at most 255 characters. */
  reason: z.string().trim().max(255).optional()
})
export type RefundInput = z.infer<typeof RefundInput>

export const SetStockInput = z.object({
  onHand: z.number().int().min(0).max(1_000_000)
})
export type SetStockInput = z.infer<typeof SetStockInput>

export const StockQuery = z.object({
  skus: z.string().transform(value => value.split(',').map(sku => sku.trim()).filter(Boolean)).pipe(z.array(z.string().max(64)).min(1).max(100))
})
export type StockQuery = z.infer<typeof StockQuery>

/** Public stock signal for product pages — never exact counts beyond "low". */
export interface StockLevel {
  sku: string
  availability: 'in_stock' | 'low' | 'out_of_stock' | 'untracked'
}
