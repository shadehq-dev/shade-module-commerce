import type { Order } from '../shared/schema.ts'

/**
 * What happened to an order, for the orders screen's `Timeline` (admin patterns, AP2): placed, paid, each invoice and
 * credit invoice, and where it ended. The order keeps a time for being placed, paid and invoiced only, so its end
 * (shipped, cancelled, expired, failed) comes last, without a time. Oldest first; the screen gives each kind its words.
 */
export type OrderEvent =
  | { key: string, kind: 'placed', at: string }
  | { key: string, kind: 'paid', at: string }
  | { key: string, kind: 'invoice' | 'credit', at: string, id: string, number: string, totalCents: number }
  | { key: string, kind: 'fulfilled' | 'cancelled' | 'expired' | 'failed' }

const ENDS = ['fulfilled', 'cancelled', 'expired', 'failed'] as const

export function orderHistory(order: Pick<Order, 'status' | 'createdAt' | 'paidAt' | 'invoices'>): OrderEvent[] {
  const timed: Extract<OrderEvent, { at: string }>[] = [{ key: 'placed', kind: 'placed', at: order.createdAt }]
  if (order.paidAt) timed.push({ key: 'paid', kind: 'paid', at: order.paidAt })
  for (const invoice of order.invoices) {
    timed.push({ key: `invoice-${invoice.id}`, kind: invoice.kind, at: invoice.createdAt, id: invoice.id, number: invoice.number, totalCents: invoice.totalCents })
  }
  // Stable: an invoice made in the same second as its payment stays after it.
  timed.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  const end = ENDS.find(status => status === order.status)
  return end ? [...timed, { key: end, kind: end }] : timed
}
