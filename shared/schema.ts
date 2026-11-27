import { checkPostcode, ConsentText, VAT_NUMBER_CHECKS, GivenConsent, Id, ListQuery, Timestamp } from '@shadestack/plugin-sdk/shared'
import * as z from 'zod'
import { EU_COUNTRIES, SHIPPING_COUNTRY_CHOICES, type EuCountry } from './countries.ts'
import { PROMOTION_KINDS } from './promotions.ts'

export const Currency = z.enum(['EUR'])

export const OrderStatus = z.enum([
  /**
   * Ordered for an organisation above its approval amount (SHADE decision 0009, M4d): waits for one of its approvers,
   * stock held, no payment yet. Approved it becomes `pending`; rejected `cancelled`; unanswered in time `expired`.
   */
  'awaiting-approval',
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

/** A country a shop may ship to; checkout and the cart also check that this shop does (its *Shipping countries*). */
/** A discount code as a customer types it (SH1). */
export const DiscountCode = z.string().trim().max(40)

const ShipTo = z.enum(SHIPPING_COUNTRY_CHOICES, { message: 'The shop does not ship to this country' })

export const Address = z.object({
  line1: z.string().trim().min(1).max(200),
  line2: z.string().trim().max(200).optional(),
  postalCode: z.string().trim().min(1).max(20),
  city: z.string().trim().min(1).max(100),
  /** One of the countries the shop ships to. */
  country: ShipTo
// The postcode is one of the country's (SHADE's locations, decision 0002 point 21.3).
}).superRefine(checkPostcode)
export type Address = z.infer<typeof Address>

/** What `checkout` takes: lines, the customer and the delivery address. */
export const CheckoutInput = z.object({
  lines: z.array(CartLine).min(1).max(50),
  email: z.email().max(254),
  name: z.string().trim().min(1).max(120),
  shippingAddress: Address,
  /** The page's language (`nl`, `en`), for the payment page and the emails. */
  locale: z.string().regex(/^[a-z]{2}$/).optional(),
  /** The terms checkbox's text, when the customer ticked it (kept with the order). */
  terms: ConsentText.optional(),
  /** Ordering for a business (decision 0017): its name and VAT number. Reverse charge when the shop allows it. */
  business: z.object({
    company: z.string().trim().min(1).max(200),
    vatNumber: z.string().trim().min(4).max(20),
    /** The company's number in the Dutch trade register (KvK), when the buyer looked it up: eight digits. */
    kvkNumber: z.string().regex(/^\d{8}$/).optional()
  }).optional(),
  /** A discount code (SH1): refused (VALIDATION on `code`) when it does not work or does not apply to these lines. */
  code: DiscountCode.optional()
})

export interface CheckoutResult {
  orderId: string
  /** Order number shown to the customer, e.g. `2026-000123`. */
  orderNumber: string
  /** Redirect the browser here (the provider's hosted checkout); null while an order for an organisation waits for approval, and for a retry of an order that is already paid. */
  checkoutUrl: string | null
}

export const OrderLine = z.object({
  sku: z.string(),
  productId: Id.nullable(),
  /** Title and variant label as they were at checkout (products change later). */
  title: z.string(),
  unitCents: z.number().int(),
  quantity: z.number().int(),
  totalCents: z.number().int(),
  /** What the order's promotions took off the line, as charged (SH1): the line is charged `totalCents − discountCents`. */
  discountCents: z.number().int(),
  /** The VAT rate charged on the line (the product's category at the rate in force); prices include it. */
  vatRate: z.number()
})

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
  /** VAT included in the total, and per rate (decision 0017). Orders from before VAT was recorded have none. */
  vatCents: z.number().int(),
  vat: z.array(z.object({ rate: z.number(), grossCents: z.number().int(), vatCents: z.number().int() })),
  /** The country whose VAT applies (the delivery country with One-Stop-Shop, or outside the EU an export at 0%; else NL), decision 0017. */
  vatCountry: z.string(),
  /** No VAT charged: an EU business outside the Netherlands with a VAT number (reverse charge). */
  reverseCharge: z.boolean(),
  /** What decided the reverse-charged VAT number: VIES, its format (VIES off), or its format because VIES did not answer. */
  vatNumberCheck: z.enum(VAT_NUMBER_CHECKS).nullable(),
  /** The business ordered for, when one was given. */
  company: z.string().nullable(),
  /** The organisation a buyer ordered for (SHADE decision 0009), as it was named then; null for a person's own order. */
  organisationName: z.string().nullable(),
  /** That organisation, while it exists. */
  organisationId: Id.nullable(),
  /** When an approver (or the team) approved it, for an order that waited for approval. */
  approvedAt: Timestamp.nullable(),
  /** Why it was rejected, when an approver (or the team) did. */
  rejectionReason: z.string().nullable(),
  vatNumber: z.string().nullable(),
  /** The business's KvK number, when the buyer gave one. */
  kvkNumber: z.string().nullable(),
  refundedCents: z.number().int(),
  /** The terms the customer accepted at checkout, if the cart asked. */
  terms: GivenConsent.nullable(),
  /** Paid after its reservation lapsed while stock ran out: check before shipping. */
  oversold: z.boolean(),
  /** What it was shipped with (SH3): both or neither; a known carrier's tracking page is `trackingOf` (shared/tracking.ts). */
  carrier: z.string().nullable(),
  trackingNumber: z.string().nullable(),
  lines: z.array(OrderLine),
  /** The promotions it got (SH1), with the code typed for one: what each took off goods and shipping, including VAT. */
  discounts: z.array(z.object({ name: z.string(), kind: z.enum(PROMOTION_KINDS), code: z.string().nullable(), goodsCents: z.number().int(), shippingCents: z.number().int() })),
  /** Its invoice once paid, and a credit invoice for each refund, oldest first (`GET /orders/:id/invoices/:invoice`). */
  invoices: z.array(z.object({ id: Id, number: z.string(), kind: z.enum(['invoice', 'credit']), totalCents: z.number().int(), createdAt: Timestamp })),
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

/** SHADE's search palette: what was typed, two characters or more. */
export const OrderSearchQuery = z.object({ q: z.string().trim().min(2).max(200) })

/**
 * A carrier's name (SH3): PostNL, DHL, DPD, UPS and GLS get a tracking link (`KNOWN_CARRIERS`), any other is shown by
 * name: letters, digits, spaces, dots, dashes, ampersands and apostrophes.
 */
export const Carrier = z.string().trim().min(2).max(40).regex(/^[\p{L}\p{N}][\p{L}\p{N} .&'-]*$/u, { message: 'Letters, digits, spaces, dots, dashes, ampersands and apostrophes only' })

/** A tracking number (SH3), loosely: carriers' formats differ. Spaces are dropped; 4 to 40 letters, digits and dashes. */
export const TrackingNumber = z.string().transform(value => value.replace(/\s+/g, '')).pipe(z.string().min(4).max(40).regex(/^[A-Za-z0-9-]+$/, { message: 'Letters, digits and dashes only' }))

/** An order's carrier and tracking number (SH3), set together. */
export const TrackingInput = z.object({ carrier: Carrier, trackingNumber: TrackingNumber })

export const UpdateOrderStatusInput = z.object({
  /** Manual transitions only: paid → fulfilled, pending|paid → cancelled. Payment states come from the provider. */
  status: z.enum(['fulfilled', 'cancelled']),
  note: z.string().trim().max(500).optional(),
  /** What it is shipped with (SH3), when marking it shipped: both or neither. */
  carrier: Carrier.optional(),
  trackingNumber: TrackingNumber.optional()
}).refine(input => (input.carrier === undefined) === (input.trackingNumber === undefined), { message: 'Give the carrier and the tracking number together', path: ['trackingNumber'] })
  .refine(input => input.status === 'fulfilled' || input.carrier === undefined, { message: 'Only a shipped order has a tracking number', path: ['carrier'] })

export const RefundInput = z.object({
  /** Partial refunds allowed; default the remaining amount. */
  amountCents: z.number().int().min(1).optional(),
  /** Passed on to the payments service, which keeps at most 255 characters. */
  reason: z.string().trim().max(255).optional()
})

export const SetStockInput = z.object({
  onHand: z.number().int().min(0).max(1_000_000),
  /** The count this one replaces, as the screen read it: CONFLICT when it changed meanwhile (an order was paid). */
  expectedOnHand: z.number().int().min(0)
})

/** Public stock signal for product pages — never exact counts beyond "low". */
export interface StockLevel {
  sku: string
  availability: 'in_stock' | 'low' | 'out_of_stock' | 'untracked'
}

// ─── the cart on the server, for the shop's starter components (Dimitri, 29 October 2026) ───────────────────────

/** A cart's id as the browser keeps it; empty when it has none yet. */
const CartId = z.union([z.literal(''), Id])

/** Adding to a cart (a new one when `cart` is empty, unknown or ordered), or setting a line's quantity (0 removes it). */
export const CartChangeInput = z.object({
  cart: CartId.default(''),
  sku: z.string().trim().min(1).max(64),
  quantity: z.coerce.number().int().min(0).max(99).default(1)
})

/** What a cart is shown with: the page's language, and the delivery country and VAT number its totals depend on. */
export const CartViewQuery = z.object({
  cart: CartId.default(''),
  locale: z.string().max(10).optional(),
  country: ShipTo.default('NL'),
  vatNumber: z.string().trim().max(20).optional()
})

/**
 * The cart's form at checkout, as a page sends it (`callRoute` with a form, SHADE decision 0015): flat fields, the
 * name as `fullName` (a form's control can't be called `name`), a ticked `consent` box as the terms, the honeypot.
 */
export const CartCheckoutInput = z.object({
  cart: Id,
  fullName: z.string().trim().min(1).max(120),
  email: z.email().max(254),
  line1: z.string().trim().min(1).max(200),
  /** The house number, when the form asks for it apart: the order's address line starts with the street and ends with it. */
  houseNumber: z.string().trim().max(10).optional(),
  line2: z.string().trim().max(200).optional(),
  postalCode: z.string().trim().min(1).max(20),
  city: z.string().trim().min(1).max(100),
  country: ShipTo,
  isBusiness: z.boolean().optional(),
  company: z.string().trim().max(200).optional(),
  vatNumber: z.string().trim().max(20).optional(),
  /** The business's KvK number, or nothing: eight digits. */
  kvkNumber: z.string().trim().regex(/^(\d{8})?$/).optional(),
  consent: ConsentText.optional(),
  locale: z.string().regex(/^[a-z]{2}$/).optional(),
  website: z.string().max(500).optional()
})

/** A discount code entered in a cart (SH1); an empty one takes it out. */
export const CartCodeInput = z.object({
  cart: Id,
  code: DiscountCode,
  locale: z.string().max(10).optional()
})

/** What entering a code answers: whether it works, and the message in the page's language ('' when it applies). */
export const CartCodeAnswer = z.object({ applied: z.boolean(), message: z.string() })

/** What a cart change answers: the cart's id (new or the same) and how many items it holds. */
export const CartChangeAnswer = z.object({ id: z.string(), count: z.number() })

/** What a page shows of a cart: its lines and totals written in the page's language, and what its form needs. */
export const CartAnswer = z.object({
  id: z.string(),
  count: z.number(),
  lines: z.array(z.object({ sku: z.string(), title: z.string(), quantity: z.number(), amount: z.string() })),
  /** Each promotion that applies (SH1), with what it takes off, as a page shows it. */
  discounts: z.array(z.object({ name: z.string(), amount: z.string() })),
  /** The code the cart holds ('' for none), and why it does not apply ('' when it does): the message in the page's language. */
  code: z.string(),
  codeMessage: z.string(),
  subtotal: z.string(),
  shipping: z.string(),
  total: z.string(),
  vat: z.array(z.object({ rate: z.string(), amount: z.string() })),
  reverseCharge: z.boolean(),
  countries: z.array(z.object({ code: z.string(), name: z.string() })),
  businessCustomers: z.boolean(),
  requireTerms: z.boolean(),
  /** The shop's terms text in the page's language (security review S9): what the terms box shows, and what checkout keeps. */
  termsText: z.string()
})

/**
 * A product for its Add to cart: its variants, each with its price written out and whether it can be bought now;
 * whether there is a choice to make, and else its one SKU and price.
 */
export const ProductAnswer = z.object({
  title: z.string(),
  choose: z.boolean(),
  sku: z.string(),
  price: z.string(),
  /** The lowest price of the 30 days before today's reduction (SH1); '' when today's price is no reduction. */
  was: z.string(),
  variants: z.array(z.object({ sku: z.string(), label: z.string(), price: z.string(), was: z.string(), available: z.boolean(), low: z.boolean() }))
})

/** What checking out a cart answers: the order and where to pay. */
export const CartCheckoutAnswer = z.object({ order: z.string(), number: z.string(), pay: z.url() })

/** An order's number and status, for the order page, and once shipped with a tracking number its carrier, number and tracking page. */
export const OrderStatusAnswer = z.object({
  number: z.string(),
  status: z.string(),
  tracking: z.object({ carrier: z.string(), number: z.string(), url: z.url({ protocol: /^https$/ }).nullable() }).nullable()
})

/** What a signed-in visitor's `GET /my/orders` asks: the page's language, for the amounts. */
export const MyOrdersQuery = z.object({ locale: z.string().max(10).optional() })

/**
 * What `GET /my/orders` answers a page: the signed-in visitor's own orders, newest first, each with its number, when it
 * was placed, its status and its total in the page's language.
 */
export const MyOrdersAnswer = z.object({
  orders: z.array(z.object({
    id: z.string(),
    number: z.string(),
    placed: z.iso.datetime({ offset: true }),
    status: z.string(),
    total: z.string()
  }))
})

/** What a signed-in visitor's `PUT /my/profile` takes: the name and address their checkouts are filled in with. */
export const MyProfileInput = z.object({
  name: z.string().trim().min(1).max(120),
  shippingAddress: Address
})

/** What `/my/profile` answers: the signed-in visitor's saved delivery details, or null when they saved none. */
export const MyProfileAnswer = z.object({
  profile: z.object({ name: z.string(), shippingAddress: Address }).nullable()
})
export type MyProfileAnswer = z.infer<typeof MyProfileAnswer>

/*
 * Ordering for an organisation (SHADE decision 0009): its buyers order for it and keep its delivery addresses, its
 * viewers read its orders. Roles per organisation, given there by its owners and managers.
 */

/** One of an organisation's delivery addresses. */
export const OrganisationAddress = z.object({ id: Id, label: z.string(), name: z.string(), address: Address })
export type OrganisationAddress = z.infer<typeof OrganisationAddress>

/** Saving an organisation's address: what the organisation calls it, who receives it and where. */
export const OrganisationAddressInput = z.strictObject({
  label: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(120),
  address: Address
})

export const OrganisationAddressesAnswer = z.object({ addresses: z.array(OrganisationAddress) })

/**
 * A buyer checks out a cart for their organisation: to one of its addresses, with the organisation's VAT number when it
 * has one (reverse charge as for any business). The buyer's own confirmed address is who ordered.
 */
export const OrganisationCheckoutInput = z.strictObject({
  cart: Id,
  address: Id,
  vatNumber: z.string().trim().max(20).optional(),
  consent: ConsentText.optional(),
  locale: z.string().regex(/^[a-z]{2}$/).optional()
})

/** An organisation's own settings in the shop (M4d): orders above this amount (with VAT, in cents) wait for an approver; null: none wait. */
export const OrganisationShopSettings = z.strictObject({
  approvalAboveCents: z.number().int().min(0).max(100_000_000).nullable()
})

/** Rejecting an order that waits for approval: why, told to the buyer. */
export const RejectOrderInput = z.strictObject({ reason: z.string().trim().min(1).max(500) })

/** What ordering for an organisation answers: the address to pay at, or none while the order waits for approval. */
export const OrganisationCheckoutAnswer = z.object({ order: z.string(), number: z.string(), pay: z.string().nullable(), awaitingApproval: z.boolean() })

/** What approving answers: the address to pay at (the approver may pay at once; the buyer gets it by email too). */
export const ApproveOrderAnswer = z.object({ order: z.string(), pay: z.string() })
