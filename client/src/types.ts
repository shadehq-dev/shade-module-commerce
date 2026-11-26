/*
 * What the shop's visitor routes take and answer, as JSON (dates as strings). The plugin's schemas (`shared/schema.ts`)
 * are the source: the plugin's own type check holds these to `z.input` and `z.output` of the schemas each route
 * declares (`test/contract/client-types.test.ts`), so a route that changes fails there before a frontend sees it.
 */

/** The countries a shop may ship to: the EU's 27 and the exports. Which of them a shop ships to is its setting. */
export type ShippingCountry =
  | 'AT' | 'BE' | 'BG' | 'CY' | 'CZ' | 'DE' | 'DK' | 'EE' | 'ES' | 'FI' | 'FR' | 'GR' | 'HR' | 'HU' | 'IE' | 'IT' | 'LT'
  | 'LU' | 'LV' | 'MT' | 'NL' | 'PL' | 'PT' | 'RO' | 'SE' | 'SI' | 'SK'
  | 'GB' | 'CH' | 'NO' | 'IS' | 'LI' | 'US' | 'CA' | 'AU'

/** `GET /cart/view`: a cart (`''` or none for an empty one) in the page's language, for a delivery country and VAT number. */
export interface CartViewQuery {
  cart?: string
  locale?: string
  /** `NL` when none is given; a country the shop doesn't ship to is shown for its first shipping country. */
  country?: ShippingCountry
  vatNumber?: string
}

/** What a page shows of a cart: its lines and totals written in the page's language, and what its form needs. */
export interface CartView {
  id: string
  count: number
  lines: { sku: string, title: string, quantity: number, amount: string }[]
  /** Each promotion that applies, with what it takes off. */
  discounts: { name: string, amount: string }[]
  /** The code the cart holds (`''` for none), and why it doesn't apply (`''` when it does). */
  code: string
  codeMessage: string
  subtotal: string
  shipping: string
  total: string
  vat: { rate: string, amount: string }[]
  reverseCharge: boolean
  /** The countries the shop ships to, named in the page's language. */
  countries: { code: string, name: string }[]
  businessCustomers: boolean
  requireTerms: boolean
  /** The shop's terms in the page's language: what the terms box shows, and what checkout keeps. */
  termsText: string
}

/** `POST /cart/add` and `/cart/set`: a SKU and how many (added to the line, or set; 0 removes it). */
export interface CartChangeInput {
  /** The cart's id; `''` or none starts a new cart. */
  cart?: string
  sku: string
  /** 1 by default, at most 99. */
  quantity?: number
}

/** What a cart change answers: the cart's id (new or the same) and how many items it holds. */
export interface CartChangeAnswer {
  id: string
  count: number
}

/** `POST /cart/code`: a discount code for a cart; an empty one takes it out. */
export interface CartCodeInput {
  cart: string
  code: string
  locale?: string
}

/** Whether the code works, and the message in the page's language (`''` when it applies). */
export interface CartCodeAnswer {
  applied: boolean
  message: string
}

/** `POST /cart/checkout`: the cart and the checkout form's fields, flat. */
export interface CartCheckoutInput {
  cart: string
  fullName: string
  email: string
  line1: string
  /** The house number, when the form asks for it apart: the order's address line ends with it. */
  houseNumber?: string
  line2?: string
  postalCode: string
  city: string
  country: ShippingCountry
  isBusiness?: boolean
  company?: string
  vatNumber?: string
  /** The business's KvK number: eight digits, or `''`. */
  kvkNumber?: string
  /** The terms box's text when the customer ticked it (`CartView.termsText`). */
  consent?: string
  /** Two letters: `nl`, `en`. */
  locale?: string
  /** The honeypot: the form's hidden field, empty for a person. */
  website?: string
}

/** What checking out answers: the order's id and number, and the address to pay at. */
export interface CartCheckoutAnswer {
  order: string
  number: string
  pay: string
}

/** `GET /order-status`: an order by its id, which only its customer's browser holds. */
export interface OrderStatusQuery {
  order: string
}

/**
 * An order's number and status for its order page. The status is one of `awaiting-approval`, `pending` (the payment
 * is being processed), `paid`, `failed`, `expired`, `fulfilled` (sent), `cancelled` and `refunded`.
 */
export interface OrderStatus {
  number: string
  status: string
  /** Once sent with a tracking number: the carrier, the number, and a known carrier's https tracking page (else null). */
  tracking: { carrier: string, number: string, url: string | null } | null
}

/** `GET /my/orders`: the page's language, for the amounts. */
export interface MyOrdersQuery {
  locale?: string
}

/** One of a signed-in visitor's orders, with its total in the page's language. */
export interface MyOrder {
  id: string
  number: string
  /** When it was placed: an ISO date and time. */
  placed: string
  /** As `OrderStatus.status`. */
  status: string
  total: string
}

/** A signed-in visitor's own orders, newest first (the newest 50). */
export interface MyOrders {
  orders: MyOrder[]
}

/** `GET /product`: a published product by its slug. */
export interface ProductQuery {
  slug: string
  locale?: string
}

/**
 * A product for its Add to cart: its variants, each with its price written out and whether it can be bought now;
 * whether there is a choice to make, and else its one SKU and price.
 */
export interface Product {
  title: string
  choose: boolean
  sku: string
  price: string
  /** The lowest price of the 30 days before today's reduction; `''` when today's price is no reduction. */
  was: string
  variants: { sku: string, label: string, price: string, was: string, available: boolean, low: boolean }[]
}
