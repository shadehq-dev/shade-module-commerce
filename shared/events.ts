import * as z from 'zod'

/**
 * What an order event carries (SHADE decisions 0010 point 20 and 0051): who ordered, where it goes, what is in it and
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
  currency: z.literal('EUR'),
  subtotalCents: z.number().int(),
  shippingCents: z.number().int(),
  totalCents: z.number().int(),
  vatCents: z.number().int(),
  vat: z.array(z.looseObject({})),
  reverseCharge: z.boolean(),
  refundedCents: z.number().int(),
  carrier: z.string().nullable(),
  trackingNumber: z.string().nullable(),
  lines: z.array(z.object({
    sku: z.string(),
    productId: z.string().nullable(),
    title: z.string(),
    unitCents: z.number().int(),
    quantity: z.number().int(),
    totalCents: z.number().int(),
    vatRate: z.number()
  })),
  /** `order.paid`: the payment came after the order was cancelled. */
  paidAfterCancel: z.boolean().optional(),
  /** `order.paid`: the stock could not cover it. */
  oversold: z.boolean().optional(),
  /** `order.refunded`: what this refund gave back. */
  amountCents: z.number().int().optional()
})
export type OrderEventData = z.infer<typeof OrderEventData>
