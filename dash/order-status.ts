import type { OrderStatus } from '../shared/schema.ts'

/** Each order state's tone, for `StatusBadge` (admin patterns): one map for the orders screen and the contact panel. */
export const ORDER_STATUS_TONES: Record<OrderStatus, 'neutral' | 'success' | 'error' | 'warning' | 'info'> = {
  'awaiting-approval': 'info',
  pending: 'warning',
  paid: 'success',
  failed: 'error',
  expired: 'neutral',
  fulfilled: 'info',
  cancelled: 'neutral',
  refunded: 'neutral'
}
