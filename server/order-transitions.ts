import { conflict, defineLifecycle } from '@shadestack/plugin-sdk/server'
import type { OrderStatus } from '../shared/schema.ts'
import { commerceOrders } from './commerce.sql.ts'

/**
 * Where an order's status may go, from each status: the one table every write of `orders.status` follows, on SHADE's
 * lifecycle guard (decision 0055 point 7.10), whose `move` writes a status only where the order is still in one it may
 * come from, with the audit entry and the event in the same transaction.
 * - `awaiting-approval` (an order for an organisation above its approval amount, SHADE decision 0054) is approved
 *   (`pending`, its payment starts), rejected (`cancelled`) or left unanswered until it lapses (`expired`).
 * - `pending` ends by payment (`paid`), by the payment failing (`failed`), the reservation lapsing (`expired`) or the
 *   business cancelling it (`cancelled`).
 * - A late payment makes an ended order `paid` again (`expired`, `failed`, `cancelled`): the money is taken.
 * - `paid` is shipped (`fulfilled`) or fully refunded (`refunded`); `fulfilled` can still be refunded.
 * - `refunded` is final.
 */
export const ORDER_TRANSITIONS = {
  'awaiting-approval': ['pending', 'cancelled', 'expired'],
  pending: ['paid', 'failed', 'expired', 'cancelled'],
  paid: ['fulfilled', 'refunded'],
  failed: ['paid'],
  expired: ['paid'],
  fulfilled: ['refunded'],
  cancelled: ['paid'],
  refunded: []
} as const satisfies Record<OrderStatus, readonly OrderStatus[]>

export const ORDER_LIFECYCLE = defineLifecycle<OrderStatus, typeof commerceOrders>(commerceOrders, ORDER_TRANSITIONS)

/** Whether an order that is `from` may become `to`. */
export const canMove = (from: OrderStatus, to: OrderStatus): boolean => ORDER_LIFECYCLE.canMove(from, to)

/** Throws CONFLICT when an order that is `from` may not become `to`, in the shop's words. */
export function assertTransition(from: OrderStatus, to: OrderStatus): void {
  if (!canMove(from, to)) throw conflict(`An order that is ${from} cannot become ${to}`)
}

/** The statuses an order may move to `to` from: for `where status in (…)`, so a write never overwrites a status that moved on. */
export const sourcesOf = (to: OrderStatus): OrderStatus[] => ORDER_LIFECYCLE.sourcesOf(to)
