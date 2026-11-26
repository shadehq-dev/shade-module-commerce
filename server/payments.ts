import { callPlugin, type ServiceContext } from '@shadestack/plugin-sdk/server'
import { PAYMENTS_CALLS, type Payment, type RefundPaymentInput, type StartPaymentInput } from '@shadestack/plugin-payments/shared'

/*
 * The shop's payments go through the payments plugin, which it requires (SHADE decision 0012 point 25, D8): each call
 * reaches only the shop's own payments. A call runs with the context it is given, so one made outside the order's
 * transaction keeps what Mollie did even when the order's change rolls back (a refund is never made twice).
 */

export type { Payment }

export const startPayment = (ctx: ServiceContext, input: StartPaymentInput) => callPlugin(ctx, 'payments', PAYMENTS_CALLS, 'start', input)
export const getPayment = (ctx: ServiceContext, id: string) => callPlugin(ctx, 'payments', PAYMENTS_CALLS, 'get', { id })
export const getPayments = (ctx: ServiceContext, ids: readonly string[]) => callPlugin(ctx, 'payments', PAYMENTS_CALLS, 'getMany', { ids: [...ids] })
export const cancelPayment = async (ctx: ServiceContext, id: string) => (await callPlugin(ctx, 'payments', PAYMENTS_CALLS, 'cancel', { id })).cancelled
export const refundPayment = (ctx: ServiceContext, input: RefundPaymentInput) => callPlugin(ctx, 'payments', PAYMENTS_CALLS, 'refund', input)

/** Cents as the amount a payment takes: the shop sells in euros only, as the payments plugin takes them. */
export const euros = (cents: number) => ({ amount: cents, currency: 'EUR' as const })
