import { and, asc, count, desc, eq, gt, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm'
import {
  assertCan, conflict, inTransaction, normalizeUuid, notFound, parseInput, recordAudit, teamMemberIdOf, toIso, toIsoOrNull, validation,
  type DbOrTx, type PublishCheck, type ServiceContext
} from '@shadestack/plugin-sdk/server'
import { IssueCodesInput, PromotionInput, promotionState, type Promotion, type PromotionRule } from '../shared/promotions.ts'
import { commerceOrderDiscounts, commercePriceHistory, commercePromotions } from './commerce.sql.ts'
import { issuePromotionCodes, promotionOfCode } from './discount-codes.ts'
import { isPriceReduction, PRICE_WINDOW_MS, priceWithWas, type PricePeriod } from './pricing.ts'

/*
 * The shop's promotions (SH1) and each SKU's price history. The team (`commerce.promotions.manage`, the shop manager's)
 * makes them on the Promotions page:
 * - A scheduled promotion can be changed in full or deleted. Once it started only its end changes ("End now", or a
 *   new end): what it did to prices and orders stays as it was, so the lowest price of the last 30 days stays true.
 * - A code promotion gets its codes from "Issue codes", shown once.
 */

type PromotionRow = typeof commercePromotions.$inferSelect

export const toRule = (row: PromotionRow): PromotionRule => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  trigger: row.trigger,
  percent: row.percent,
  amountCents: row.amountCents,
  scope: row.scope,
  categoryIds: row.categoryIds,
  skus: row.skus,
  minimumCents: row.minimumCents,
  startsAt: row.startsAt,
  endsAt: row.endsAt,
  combines: row.combines
})

const running = (now: Date) => and(lte(commercePromotions.startsAt, now), or(isNull(commercePromotions.endsAt), gt(commercePromotions.endsAt, now)))

/** The automatic promotions running at `now`, oldest first (the first wins a tie). */
export async function runningAutomatic(db: DbOrTx, now: Date): Promise<PromotionRule[]> {
  const rows = await db.select().from(commercePromotions)
    .where(and(eq(commercePromotions.trigger, 'automatic'), running(now)))
    .orderBy(asc(commercePromotions.startsAt), asc(commercePromotions.createdAt))
  return rows.map(toRule)
}

/** The promotion of a code as typed, when the code works and its promotion runs at `now`; null otherwise (never why). */
export async function codePromotion(ctx: ServiceContext, code: string, now: Date): Promise<PromotionRule | null> {
  const id = await promotionOfCode(ctx, code, now)
  return id ? promotionRunning(ctx.db, id, now) : null
}

/** A code promotion that runs at `now`, by id. */
export async function promotionRunning(db: DbOrTx, id: string, now: Date): Promise<PromotionRule | null> {
  const [row] = await db.select().from(commercePromotions).where(and(eq(commercePromotions.id, id), eq(commercePromotions.trigger, 'code'), running(now)))
  return row ? toRule(row) : null
}

// ─── the price history ───────────────────────────────────────────────────────────────────────────

/**
 * When a product is published (a publish check, so in the publish's transaction, scheduled publishing too): each SKU
 * whose price changed gets a new period from now, and a SKU that left the product has its period closed. Refuses
 * nothing.
 */
export const recordPrices: PublishCheck = async (tx, entry) => {
  const now = new Date()
  const variants = Array.isArray(entry.data.variants) ? entry.data.variants as { sku?: unknown, priceCents?: unknown }[] : []
  const prices = new Map<string, number>()
  for (const variant of variants) {
    const sku = typeof variant.sku === 'string' ? variant.sku.trim() : ''
    if (sku && typeof variant.priceCents === 'number' && Number.isSafeInteger(variant.priceCents) && variant.priceCents >= 0) prices.set(sku, variant.priceCents)
  }
  const open = await tx.select().from(commercePriceHistory)
    .where(and(isNull(commercePriceHistory.to), or(eq(commercePriceHistory.productId, entry.id), prices.size ? inArray(commercePriceHistory.sku, [...prices.keys()]) : sql`false`)))
    .for('update')
  const toClose = open.filter(period => prices.get(period.sku) !== period.priceCents || period.productId !== entry.id).map(period => period.id)
  if (toClose.length) await tx.update(commercePriceHistory).set({ to: now }).where(inArray(commercePriceHistory.id, toClose))
  const kept = new Set(open.filter(period => !toClose.includes(period.id)).map(period => period.sku))
  const opened = [...prices].filter(([sku]) => !kept.has(sku)).map(([sku, priceCents]) => ({ sku, productId: entry.id, priceCents, from: now }))
  if (opened.length) await tx.insert(commercePriceHistory).values(opened)
  return []
}

/** The automatic promotions that can change a product's price within the window of `now` (the ones that are kept). */
async function priceReductions(db: DbOrTx): Promise<PromotionRule[]> {
  const rows = await db.select().from(commercePromotions).where(and(eq(commercePromotions.trigger, 'automatic'), eq(commercePromotions.kind, 'percent'), isNull(commercePromotions.minimumCents)))
  return rows.map(toRule).filter(isPriceReduction)
}

/**
 * Each SKU's price now and its lowest price of the 30 days before its reduction (null when it is no reduction), for the
 * pages that show prices. A SKU with no history yet (published before SH1) shows its price with no was price.
 */
export async function pricesNow(db: DbOrTx, items: readonly { sku: string, categoryId: string | null, priceCents: number }[], now = new Date()): Promise<Map<string, { priceCents: number, wasCents: number | null }>> {
  if (!items.length) return new Map()
  const [history, rules] = await Promise.all([
    db.select().from(commercePriceHistory).where(inArray(commercePriceHistory.sku, items.map(item => item.sku))).orderBy(asc(commercePriceHistory.from)),
    priceReductions(db)
  ])
  const bySku = new Map<string, PricePeriod[]>()
  for (const period of history) bySku.set(period.sku, [...(bySku.get(period.sku) ?? []), { priceCents: period.priceCents, from: period.from, to: period.to }])
  return new Map(items.map((item) => {
    const periods = bySku.get(item.sku) ?? []
    // Its price now is the published one: a SKU with no open period (or another price) counts that from now.
    const current = periods.find(period => !period.to)
    const usable = current?.priceCents === item.priceCents ? periods : [...periods.filter(period => period.to), { priceCents: item.priceCents, from: current?.from ?? now, to: null }]
    return [item.sku, priceWithWas(usable, rules, item, now) ?? { priceCents: item.priceCents, wasCents: null }]
  }))
}

/** A product's category as its data holds it: the id, or the related entry with its id. */
export const categoryIdOf = (category: unknown): string | null =>
  typeof category === 'string' ? category : typeof (category as { id?: unknown } | null)?.id === 'string' ? (category as { id: string }).id : null

// ─── the team's promotions ───────────────────────────────────────────────────────────────────────

async function promotionRow(db: DbOrTx, id: string, lock = false): Promise<PromotionRow> {
  const key = normalizeUuid(id)
  if (!key) throw notFound('Promotion not found')
  const query = db.select().from(commercePromotions).where(eq(commercePromotions.id, key))
  const [row] = await (lock ? query.for('update') : query)
  if (!row) throw notFound('Promotion not found')
  return row
}

async function toPromotions(db: DbOrTx, rows: readonly PromotionRow[], now: Date): Promise<Promotion[]> {
  const ids = rows.map(row => row.id)
  const used = ids.length
    ? await db.select({ id: commerceOrderDiscounts.promotionId, orders: count() }).from(commerceOrderDiscounts).where(inArray(commerceOrderDiscounts.promotionId, ids)).groupBy(commerceOrderDiscounts.promotionId)
    : []
  const orders = new Map(used.map(row => [row.id, row.orders]))
  return rows.map(row => ({
    ...toRule(row),
    startsAt: toIso(row.startsAt),
    endsAt: toIsoOrNull(row.endsAt),
    state: promotionState(row, now),
    orders: orders.get(row.id) ?? 0,
    codesIssued: row.codesIssued,
    createdAt: toIso(row.createdAt)
  }))
}

/** All promotions, running and scheduled first, then those that ended, newest first. */
export async function listPromotions(ctx: ServiceContext, now = new Date()): Promise<{ items: Promotion[] }> {
  assertCan(ctx.actor, 'commerce.promotions.manage')
  const rows = await ctx.db.select().from(commercePromotions)
    .orderBy(sql`case when ${commercePromotions.endsAt} is not null and ${commercePromotions.endsAt} <= ${now} then 1 else 0 end`, desc(commercePromotions.startsAt))
  return { items: await toPromotions(ctx.db, rows, now) }
}

function valuesOf(input: ReturnType<typeof PromotionInput.parse>) {
  return {
    name: input.name,
    kind: input.kind,
    trigger: input.trigger,
    percent: input.kind === 'percent' ? input.percent ?? null : null,
    amountCents: input.kind === 'amount' ? input.amountCents ?? null : null,
    scope: input.scope,
    categoryIds: input.scope === 'categories' ? [...new Set(input.categoryIds)] : [],
    skus: input.scope === 'skus' ? [...new Set(input.skus)] : [],
    minimumCents: input.minimumCents || null,
    startsAt: new Date(input.startsAt),
    endsAt: input.endsAt ? new Date(input.endsAt) : null,
    // Only a code promotion combines: automatic ones never stack.
    combines: input.trigger === 'code' && input.combines
  }
}

export async function createPromotion(ctx: ServiceContext, raw: unknown, now = new Date()): Promise<Promotion> {
  assertCan(ctx.actor, 'commerce.promotions.manage')
  const input = parseInput(PromotionInput, raw)
  return inTransaction(ctx, async (inTx) => {
    const [row] = await inTx.db.insert(commercePromotions).values({ ...valuesOf(input), updatedBy: teamMemberIdOf(ctx) }).returning()
    await recordAudit(inTx.db, ctx, { action: 'commerce.promotions.manage', targetType: 'commerce-promotion', targetId: row!.id, summary: `Promotion "${row!.name}" made` })
    return (await toPromotions(inTx.db, [row!], now))[0]!
  })
}

/**
 * Changes a promotion. One that has started changes only its end, to a moment from now on (CONFLICT for anything else):
 * what ran stays as it ran.
 */
export async function updatePromotion(ctx: ServiceContext, id: string, raw: unknown, now = new Date()): Promise<Promotion> {
  assertCan(ctx.actor, 'commerce.promotions.manage')
  const input = parseInput(PromotionInput, raw)
  return inTransaction(ctx, async (inTx) => {
    const row = await promotionRow(inTx.db, id, true)
    const values = valuesOf(input)
    let set: Partial<typeof values> = values
    if (row.startsAt <= now) {
      if (row.endsAt && row.endsAt <= now) throw conflict('This promotion has ended: make a new one')
      const { endsAt, ...rest } = values
      const changed = (Object.keys(rest) as (keyof typeof rest)[]).filter(key => JSON.stringify(rest[key]) !== JSON.stringify(row[key]))
      if (changed.length) throw conflict('A promotion that has started can only change its end')
      if (endsAt && endsAt < now) throw validation('Invalid input', [{ path: 'endsAt', message: 'It cannot end in the past' }])
      set = { endsAt }
    } else if (values.startsAt < now) {
      throw validation('Invalid input', [{ path: 'startsAt', message: 'It cannot start in the past' }])
    }
    const [updated] = await inTx.db.update(commercePromotions).set({ ...set, updatedBy: teamMemberIdOf(ctx) }).where(eq(commercePromotions.id, row.id)).returning()
    await recordAudit(inTx.db, ctx, { action: 'commerce.promotions.manage', targetType: 'commerce-promotion', targetId: row.id, summary: `Promotion "${updated!.name}" changed` })
    return (await toPromotions(inTx.db, [updated!], now))[0]!
  })
}

/** Ends a running or scheduled promotion now (a scheduled one then never runs). */
export async function endPromotion(ctx: ServiceContext, id: string, now = new Date()): Promise<Promotion> {
  assertCan(ctx.actor, 'commerce.promotions.manage')
  return inTransaction(ctx, async (inTx) => {
    const row = await promotionRow(inTx.db, id, true)
    if (row.endsAt && row.endsAt <= now) throw conflict('This promotion has ended already')
    // A scheduled one ends as it starts: the dates' check wants the end after the start, so it starts now too.
    const startsAt = row.startsAt > now ? new Date(now.getTime() - 1) : row.startsAt
    const [updated] = await inTx.db.update(commercePromotions).set({ startsAt, endsAt: now, updatedBy: teamMemberIdOf(ctx) }).where(eq(commercePromotions.id, row.id)).returning()
    await recordAudit(inTx.db, ctx, { action: 'commerce.promotions.manage', targetType: 'commerce-promotion', targetId: row.id, summary: `Promotion "${row.name}" ended` })
    return (await toPromotions(inTx.db, [updated!], now))[0]!
  })
}

/** Deletes a promotion that has not started (CONFLICT otherwise: end it instead). */
export async function deletePromotion(ctx: ServiceContext, id: string, now = new Date()): Promise<{ ok: true }> {
  assertCan(ctx.actor, 'commerce.promotions.manage')
  return inTransaction(ctx, async (inTx) => {
    const row = await promotionRow(inTx.db, id, true)
    if (row.startsAt <= now) throw conflict('A promotion that has started is ended, not deleted')
    await inTx.db.delete(commercePromotions).where(eq(commercePromotions.id, row.id))
    await recordAudit(inTx.db, ctx, { action: 'commerce.promotions.manage', targetType: 'commerce-promotion', targetId: row.id, summary: `Promotion "${row.name}" deleted` })
    return { ok: true as const }
  })
}

/** New codes for a code promotion that has not ended, shown this once (CONFLICT for an automatic or ended one). */
export async function issueCodes(ctx: ServiceContext, id: string, raw: unknown, now = new Date()): Promise<{ codes: string[], uses: number }> {
  assertCan(ctx.actor, 'commerce.promotions.manage')
  const input = parseInput(IssueCodesInput, raw)
  return inTransaction(ctx, async (inTx) => {
    const row = await promotionRow(inTx.db, id, true)
    if (row.trigger !== 'code') throw conflict('An automatic promotion has no codes')
    if (row.endsAt && row.endsAt <= now) throw conflict('This promotion has ended')
    const codes = await issuePromotionCodes(inTx, row, input, now)
    await inTx.db.update(commercePromotions).set({ codesIssued: sql`${commercePromotions.codesIssued} + ${codes.length}` }).where(eq(commercePromotions.id, row.id))
    await recordAudit(inTx.db, ctx, { action: 'commerce.promotions.manage', targetType: 'commerce-promotion', targetId: row.id, summary: `${codes.length} code(s) issued for promotion "${row.name}", ${input.uses} use(s) each` })
    return { codes, uses: input.uses }
  })
}

// ─── retention ───────────────────────────────────────────────────────────────────────────────────

/** Promotions that ended before `before`; their orders keep the name and amounts. */
export const purgeEndedPromotions = async (db: DbOrTx, before: Date): Promise<number> =>
  (await db.delete(commercePromotions).where(lt(commercePromotions.endsAt, before)).returning({ id: commercePromotions.id })).length

/** Price periods that closed before `before`. */
export const purgeOldPrices = async (db: DbOrTx, before: Date): Promise<number> =>
  (await db.delete(commercePriceHistory).where(lt(commercePriceHistory.to, before)).returning({ id: commercePriceHistory.id })).length

/** The fewest days either is kept: the 30 days before a reduction, and a day's margin. */
export const KEEP_PRICES_DAYS = PRICE_WINDOW_MS / (24 * 3_600_000) + 1
