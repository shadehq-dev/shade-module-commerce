import { enqueueJob, withDb, type DbOrTx, type ServiceContext } from '@shadestack/plugin-sdk/server'

/*
 * The order emails as jobs (codebase review, 13 November 2026): each is queued in the transaction of the order's change
 * (core's outbox), so it exists exactly when the change commits, and the worker sends it, tried again until it goes. A
 * crash between the commit and the send loses none. The job carries ids only, no personal data: it reads the order
 * when it runs. `server/notify.ts` writes and sends them (`orderEmailJob`).
 */

/** The job's name, with its parameters in the manifest's `capabilities.queue.queues`. */
export const ORDER_EMAIL_JOB = 'emails'

/** One order email: whom it goes to and what it says follow from its kind. */
export type OrderEmail =
  /** The customer's confirmation, with the invoice when this payment issued it. */
  | { kind: 'paid', orderId: string, invoiceId: string | null }
  /** The shop's notification of a paid order; `paidAfterCancel` asks to ship or refund it. */
  | { kind: 'paid-shop', orderId: string, paidAfterCancel: boolean }
  /** The customer's email with the credit invoice of a refund. */
  | { kind: 'refunded', orderId: string, creditId: string }
  /** The customer's "on its way" email. */
  | { kind: 'shipped', orderId: string }
  /** An order for an organisation waits: its approvers are told, or the shop when nobody else can approve (M4d). */
  | { kind: 'awaiting-approval', orderId: string }
  /** The buyer's email that their order was approved, with the link to pay. */
  | { kind: 'approved', orderId: string }
  /** The buyer's email that their order was rejected, and why. */
  | { kind: 'rejected', orderId: string }

/** Queues one order email in the change's transaction `tx`. */
export async function queueOrderEmail(ctx: ServiceContext, tx: DbOrTx, email: OrderEmail): Promise<void> {
  await enqueueJob(withDb(ctx, tx), ORDER_EMAIL_JOB, email)
}
