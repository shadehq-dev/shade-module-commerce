import { issueCode, peekCode, redeemCode, releaseCode, type ServiceContext } from '@shadestack/module-sdk/server'
import { and, eq, isNotNull } from 'drizzle-orm'
import { commerceOrderDiscounts } from './commerce.sql.ts'

/*
 * A promotion's codes (SH1): SHADE's codes (decision 0002 point 21.8) of purpose `commerce-discount`, with the promotion's
 * id as their subject. SHADE keeps only a keyed hash, so a code is shown once, when it is issued; the code's limit is
 * SHADE's atomic redeem. Everything the shop does with a code goes through this file.
 * - A code is random, in SHADE's readable alphabet (10 characters), or a text the team chose (`SUMMER25`).
 * - Its use is taken in the checkout's transaction. When the order then ends unpaid (failed, expired, cancelled or
 *   rejected) the use is given back; when such an order is paid after all, it is taken again if it is still there.
 * - It works until its promotion ends, at most a year and a day (SHADE's longest).
 */

export const CODE_PURPOSE = 'commerce-discount'

const DAY_MS = 24 * 3_600_000
const LONGEST_MS = 366 * DAY_MS

/**
 * New codes for a promotion, shown once: `count` random codes that each work `uses` times, or the one code `text` (in
 * capitals). A text another running promotion has is CONFLICT (SHADE's).
 */
export async function issuePromotionCodes(ctx: ServiceContext, promotion: { id: string, endsAt: Date | null }, input: { count: number, uses: number, text?: string | undefined }, now = new Date()): Promise<string[]> {
  const until = promotion.endsAt ? promotion.endsAt.getTime() - now.getTime() : LONGEST_MS
  const expiresInMs = Math.max(60_000, Math.min(LONGEST_MS, until))
  const issue = { purpose: CODE_PURPOSE, subject: promotion.id, expiresInMs, maxUses: input.uses }
  if (input.text !== undefined) return [await issueCode(ctx, { ...issue, text: input.text }, now)]
  const codes: string[] = []
  for (let i = 0; i < input.count; i++) codes.push(await issueCode(ctx, issue, now))
  return codes
}

/** The promotion a code is for, while it has a use left; null when it does not work (never why). Uses nothing. */
export async function promotionOfCode(ctx: ServiceContext, code: string, now = new Date()): Promise<string | null> {
  const found = await peekCode(ctx, { purpose: CODE_PURPOSE, secret: code.slice(0, 200) }, now)
  return found && found.left > 0 ? found.subject : null
}

/** Uses a code once, atomically under its limit, in `ctx`'s transaction: its promotion, or null when it no longer works. */
export async function useCode(ctx: ServiceContext, code: string, now = new Date()): Promise<string | null> {
  return (await redeemCode(ctx, { purpose: CODE_PURPOSE, secret: code.slice(0, 200) }, now))?.subject ?? null
}

/** The code an order used, with its promotion: none when it used none, or its promotion is gone. */
async function codeOfOrder(ctx: ServiceContext, orderId: string): Promise<{ code: string, promotionId: string } | null> {
  const [row] = await ctx.db.select({ code: commerceOrderDiscounts.code, promotionId: commerceOrderDiscounts.promotionId }).from(commerceOrderDiscounts)
    .where(and(eq(commerceOrderDiscounts.orderId, orderId), isNotNull(commerceOrderDiscounts.code), isNotNull(commerceOrderDiscounts.promotionId)))
  return row?.code && row.promotionId ? { code: row.code, promotionId: row.promotionId } : null
}

/** Gives back the code use of an order that ended unpaid, in `ctx`'s transaction. Called once, as the order ends. */
export async function releaseOrderCode(ctx: ServiceContext, orderId: string): Promise<void> {
  const used = await codeOfOrder(ctx, orderId)
  if (used) await releaseCode(ctx, { purpose: CODE_PURPOSE, secret: used.code, subject: used.promotionId })
}

/**
 * Takes the code use again of an order paid after it ended unpaid. The customer paid the discounted price, so the
 * order keeps its discount also when the code has no use left or expired meanwhile.
 */
export async function retakeOrderCode(ctx: ServiceContext, orderId: string, now = new Date()): Promise<void> {
  const used = await codeOfOrder(ctx, orderId)
  if (used) await useCode(ctx, used.code, now)
}
