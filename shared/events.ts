import * as z from 'zod'

/** A money amount (SHADE's `Money`, decision 0002 point 21.2): whole cents and the currency, always EUR in the shop. */
const Money = z.object({ amount: z.number().int(), currency: z.string() })

/**
 * What an order event carries (SHADE decisions 0013 point 16 and 0014): who ordered, where it goes, what is in it and
 * the money, for a bookkeeping or warehouse system. The same data goes to the webhooks that take the event.
 */
export const OrderEventData = z.looseObject({
  id: z.string(),
  number: z.string(),
  status: z.string(),
  email: z.string(),
  name: z.string(),
  shippingAddress: z.looseObject({}),
  company: z.string().nullable(),
  vatNumber: z.string().nullable(),
  /** The goods as charged: after their discounts (SH1). */
  subtotal: Money,
  shipping: Money,
  total: Money,
  /** The VAT in the total. */
  vatTotal: Money,
  /** The VAT per rate: the rate in percent, what was charged at it and the VAT in that. */
  vat: z.array(z.object({ rate: z.number(), gross: Money, vat: Money })),
  reverseCharge: z.boolean(),
  refunded: Money,
  carrier: z.string().nullable(),
  trackingNumber: z.string().nullable(),
  lines: z.array(z.object({
    sku: z.string(),
    productId: z.string().nullable(),
    title: z.string(),
    unit: Money,
    quantity: z.number().int(),
    total: Money,
    /** What the order's promotions took off the line (SH1): it was charged `total − discount`. */
    discount: Money,
    vatRate: z.number()
  })),
  /** `order.paid`: the payment came after the order was cancelled. */
  paidAfterCancel: z.boolean().optional(),
  /** `order.paid`: the stock could not cover it. */
  oversold: z.boolean().optional(),
  /** `order.refunded`: what this refund gave back. */
  amount: Money.optional()
})
