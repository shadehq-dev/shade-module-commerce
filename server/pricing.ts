import { allocateMoney, scaleMoney, subtractMoney } from '@shadestack/module-sdk/shared'
import { eur } from '../shared/money.ts'
import type { PromotionRule } from '../shared/promotions.ts'

/*
 * How promotions apply (SH1, Dimitri's answers of 25 November 2026). Pure: the caller reads the promotions running now,
 * the code's promotion and the lines; nothing here reads the database.
 * - Amounts are the prices including VAT. A discount comes off them before VAT is worked out, so the VAT is that of
 *   what is charged (VAT Directive article 79); `chargeOrder` does that with each line's discount.
 * - Automatic promotions never stack: each line gets the one that takes most off it. An amount off is split over the
 *   lines in scope in proportion to their price (`allocateMoney`), so each VAT rate carries its share.
 * - At most one code. Its promotion adds to the automatic ones when it `combines` (worked out on what they left);
 *   otherwise the customer gets whichever of the two takes more off, shipping included.
 * - A minimum counts the products in the promotion's scope; free shipping counts the shipping charged for the goods
 *   after their discounts. Nothing goes below zero.
 */

export interface PricedLine {
  sku: string
  /** The product's category, for a promotion on categories. */
  categoryId: string | null
  /** Unit price times quantity, including VAT. */
  grossCents: number
}

/** A discount as applied: its promotion, the code typed for it, and what it took off goods and shipping. */
export interface AppliedDiscount {
  rule: PromotionRule
  code: string | null
  goodsCents: number
  shippingCents: number
}

/** Why a code did not apply although it works: below its minimum, nothing in its scope, or the automatic promotions take more off. */
export type CodeRefusal = 'minimum' | 'scope' | 'better'

export interface Discounted {
  /** Off each line (including VAT), in the lines' order; never more than the line. */
  lineDiscounts: number[]
  /** Shipping for the goods after their discounts, before free shipping (including VAT). */
  shippingCents: number
  /** Off the shipping: all of it, or nothing. */
  shippingDiscountCents: number
  applied: AppliedDiscount[]
  /** Null when there is no code or it applied. */
  codeRefusal: CodeRefusal | null
}

const inScope = (rule: PromotionRule, line: PricedLine): boolean =>
  rule.scope === 'all' || (rule.scope === 'skus' ? rule.skus.includes(line.sku) : line.categoryId !== null && rule.categoryIds.includes(line.categoryId))

const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0)

/** What the lines in the promotion's scope cost, at `bases`. */
const scopedTotal = (rule: PromotionRule, lines: readonly PricedLine[], bases: readonly number[]): number =>
  sum(lines.map((line, at) => (inScope(rule, line) ? bases[at]! : 0)))

const meetsMinimum = (rule: PromotionRule, lines: readonly PricedLine[], bases: readonly number[]): boolean =>
  scopedTotal(rule, lines, bases) >= (rule.minimumCents ?? 0)

/** What a promotion takes off each line at `bases` (zero outside its scope, and for free shipping). */
export function lineDiscountsOf(rule: PromotionRule, lines: readonly PricedLine[], bases: readonly number[]): number[] {
  const zero = lines.map(() => 0)
  if (rule.kind === 'percent') return lines.map((line, at) => (inScope(rule, line) ? scaleMoney(eur(bases[at]!), rule.percent ?? 0, 100).amount : 0))
  if (rule.kind !== 'amount') return zero
  const weights = lines.map((line, at) => (inScope(rule, line) ? bases[at]! : 0))
  const scoped = sum(weights)
  if (!scoped) return zero
  return allocateMoney(eur(Math.min(rule.amountCents ?? 0, scoped)), weights).map(part => part.amount)
}

interface Option {
  lineDiscounts: number[]
  applied: AppliedDiscount[]
  freeShipping: AppliedDiscount | null
}

/** The automatic promotions: per line the one that takes most off (the first given on a tie); free shipping when one gives it. */
function automaticOption(lines: readonly PricedLine[], automatic: readonly PromotionRule[]): Option {
  const bases = lines.map(line => line.grossCents)
  const eligible = automatic.filter(rule => meetsMinimum(rule, lines, bases))
  const best = lines.map(() => ({ cents: 0, rule: null as PromotionRule | null }))
  for (const rule of eligible) {
    lineDiscountsOf(rule, lines, bases).forEach((cents, at) => {
      if (cents > best[at]!.cents) best[at] = { cents, rule }
    })
  }
  const applied = eligible.flatMap((rule) => {
    const goodsCents = sum(best.map(entry => (entry.rule === rule ? entry.cents : 0)))
    return goodsCents ? [{ rule, code: null, goodsCents, shippingCents: 0 }] : []
  })
  const shipping = eligible.find(rule => rule.kind === 'free-shipping')
  return { lineDiscounts: best.map(entry => entry.cents), applied, freeShipping: shipping ? { rule: shipping, code: null, goodsCents: 0, shippingCents: 0 } : null }
}

/**
 * The discounts on an order: its lines, the automatic promotions running now, the code's promotion (with the code as
 * typed) and the shop's shipping for a goods total (`shippingFor`, including VAT).
 */
export function applyPromotions(
  lines: readonly PricedLine[],
  automatic: readonly PromotionRule[],
  code: { rule: PromotionRule, code: string } | null,
  shippingFor: (goodsCents: number) => number
): Discounted {
  const finish = (option: Option, codeRefusal: CodeRefusal | null): Discounted => {
    const goods = sum(lines.map(line => line.grossCents)) - sum(option.lineDiscounts)
    const shippingCents = shippingFor(goods)
    const free = option.freeShipping && shippingCents > 0 ? { ...option.freeShipping, shippingCents } : null
    return {
      lineDiscounts: option.lineDiscounts,
      shippingCents,
      shippingDiscountCents: free ? shippingCents : 0,
      applied: [...option.applied, ...(free ? [free] : [])],
      codeRefusal
    }
  }
  const auto = automaticOption(lines, automatic)
  if (!code) return finish(auto, null)
  const { rule } = code
  const original = lines.map(line => line.grossCents)
  if (!lines.some(line => inScope(rule, line))) return finish(auto, 'scope')
  const bases = rule.combines ? original.map((cents, at) => cents - auto.lineDiscounts[at]!) : original
  if (!meetsMinimum(rule, lines, bases)) return finish(auto, 'minimum')
  const codeLines = lineDiscountsOf(rule, lines, bases)
  const codeApplied: AppliedDiscount = { rule, code: code.code, goodsCents: sum(codeLines), shippingCents: 0 }
  const codeShipping = rule.kind === 'free-shipping' ? { ...codeApplied } : null
  if (rule.combines) {
    return finish({
      lineDiscounts: auto.lineDiscounts.map((cents, at) => cents + codeLines[at]!),
      applied: [...auto.applied, ...(codeApplied.goodsCents ? [codeApplied] : [])],
      freeShipping: auto.freeShipping ?? codeShipping
    }, null)
  }
  const alone: Option = { lineDiscounts: codeLines, applied: codeApplied.goodsCents ? [codeApplied] : [], freeShipping: codeShipping }
  const off = (option: Option) => {
    const goods = sum(option.lineDiscounts)
    return goods + (option.freeShipping ? shippingFor(sum(original) - goods) : 0)
  }
  return off(alone) > off(auto) ? finish(alone, null) : finish(auto, 'better')
}

// ─── the lowest price of the last 30 days ─────────────────────────────────────────────────────────

/** A SKU's base price over a time: from `from` until `to` (null: still). */
export interface PricePeriod {
  priceCents: number
  from: Date
  to: Date | null
}

export const PRICE_WINDOW_MS = 30 * 24 * 3_600_000

/**
 * The automatic promotions that change a product's own price: a percentage off with no minimum. An amount off the
 * order or a promotion with a minimum depends on the cart, so it is no price of the product.
 */
export const isPriceReduction = (rule: PromotionRule): boolean => rule.trigger === 'automatic' && rule.kind === 'percent' && !rule.minimumCents

const runningAt = (rule: Pick<PromotionRule, 'startsAt' | 'endsAt'>, at: Date): boolean =>
  rule.startsAt <= at && (!rule.endsAt || rule.endsAt > at)

const baseAt = (history: readonly PricePeriod[], at: Date): PricePeriod | undefined =>
  history.find(period => period.from <= at && (!period.to || period.to > at))

/** The best price reduction for this SKU running at `at`, of `rules`. */
function reductionAt(rules: readonly PromotionRule[], line: PricedLine, at: Date): PromotionRule | null {
  let best: PromotionRule | null = null
  for (const rule of rules) {
    if (isPriceReduction(rule) && runningAt(rule, at) && inScope(rule, line) && (!best || (rule.percent ?? 0) > (best.percent ?? 0))) best = rule
  }
  return best
}

/** A SKU's price at `at`: its base price less the best price reduction running then; null when it had no price. */
export function priceAt(history: readonly PricePeriod[], rules: readonly PromotionRule[], item: { sku: string, categoryId: string | null }, at: Date): number | null {
  const base = baseAt(history, at)
  if (!base) return null
  const reduction = reductionAt(rules, { ...item, grossCents: base.priceCents }, at)
  return reduction ? subtractMoney(eur(base.priceCents), scaleMoney(eur(base.priceCents), reduction.percent ?? 0, 100)).amount : base.priceCents
}

/**
 * What a product's page shows (the EU's rule on announcing a price reduction, Price Indication Directive article 6a):
 * the price now and, when that is a reduction, the lowest price of the 30 days before the reduction began. The
 * reduction began when the price now did: the later of its base price's start and its price reduction's start. Null
 * for `was` when the price now is not below that lowest price, or the SKU had no price in those 30 days.
 */
export function priceWithWas(history: readonly PricePeriod[], rules: readonly PromotionRule[], item: { sku: string, categoryId: string | null }, now: Date): { priceCents: number, wasCents: number | null } | null {
  const priceCents = priceAt(history, rules, item, now)
  const base = baseAt(history, now)
  if (priceCents === null || !base) return null
  const reduction = reductionAt(rules, { ...item, grossCents: base.priceCents }, now)
  const began = reduction && reduction.startsAt > base.from ? reduction.startsAt : base.from
  const windowStart = new Date(began.getTime() - PRICE_WINDOW_MS)
  // The price changes only where a period or a reduction starts or ends: the lowest is at one of those moments.
  const moments = [windowStart, ...history.flatMap(period => [period.from, period.to]), ...rules.flatMap(rule => [rule.startsAt, rule.endsAt])]
    .filter((at): at is Date => at !== null && at >= windowStart && at < began)
  const prices = moments.flatMap((at) => {
    const price = priceAt(history, rules, item, at)
    return price === null ? [] : [price]
  })
  const lowest = prices.length ? Math.min(...prices) : null
  return { priceCents, wasCents: lowest !== null && lowest > priceCents ? lowest : null }
}
