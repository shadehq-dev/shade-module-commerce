import { describe, expect, it } from 'vitest'
import { chargeOrder, EU_VAT_RATES } from '../../server/eu-vat.ts'
import { applyPromotions, priceWithWas, type PricedLine, type PricePeriod } from '../../server/pricing.ts'
import type { PromotionRule } from '../../shared/promotions.ts'

/*
 * SH1's rules (Dimitri's answers of 25 November 2026): automatic promotions never stack, one code, a code that
 * combines adds to them and one that does not gives the larger; and the lowest price of the 30 days before a reduction.
 */

const DAY = 24 * 3_600_000
const NOW = new Date('2026-11-25T12:00:00Z')
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY)

let next = 0
function rule(partial: Partial<PromotionRule>): PromotionRule {
  next += 1
  return {
    id: `p${next}`,
    name: `Promotion ${next}`,
    kind: 'percent',
    trigger: 'automatic',
    percent: null,
    amountCents: null,
    scope: 'all',
    categoryIds: [],
    skus: [],
    minimumCents: null,
    startsAt: daysAgo(1),
    endsAt: null,
    combines: false,
    ...partial
  }
}

// The Voorbeeld parts catalogue: a brake pad set at 21% and a manual at 9%, both in the parts category.
const PARTS = '11111111-1111-4111-8111-111111111111'
const LINES: PricedLine[] = [
  { sku: 'REM-01', categoryId: PARTS, grossCents: 4_840 },
  { sku: 'BOEK-01', categoryId: null, grossCents: 1_090 }
]
const flatShipping = (cents: number) => () => cents

describe('applyPromotions', () => {
  it('takes nothing off without promotions', () => {
    const result = applyPromotions(LINES, [], null, flatShipping(695))
    expect(result).toEqual({ lineDiscounts: [0, 0], shippingCents: 695, shippingDiscountCents: 0, applied: [], codeRefusal: null })
  })

  it('gives each line only the automatic promotion that takes most off it', () => {
    const ten = rule({ percent: 10 })
    const partsTwenty = rule({ percent: 20, scope: 'categories', categoryIds: [PARTS] })
    const result = applyPromotions(LINES, [ten, partsTwenty], null, flatShipping(0))
    expect(result.lineDiscounts).toEqual([968, 109])
    expect(result.applied.map(entry => [entry.rule.id, entry.goodsCents])).toEqual([[ten.id, 109], [partsTwenty.id, 968]])
  })

  it('splits an amount off over the lines in proportion, losing no cent', () => {
    const fiver = rule({ kind: 'amount', amountCents: 500 })
    const result = applyPromotions(LINES, [fiver], null, flatShipping(0))
    expect(result.lineDiscounts).toEqual([408, 92])
    expect(result.lineDiscounts[0]! + result.lineDiscounts[1]!).toBe(500)
  })

  it('never takes more off than the products in scope cost', () => {
    const huge = rule({ kind: 'amount', amountCents: 10_000, scope: 'skus', skus: ['BOEK-01'] })
    expect(applyPromotions(LINES, [huge], null, flatShipping(0)).lineDiscounts).toEqual([0, 1_090])
  })

  it('takes nothing off for a promotion whose scope holds none of the lines, or that has no number to take off', () => {
    const cases: Partial<PromotionRule>[] = [
      { kind: 'amount', amountCents: 500, scope: 'skus', skus: ['NOPE'] },
      { kind: 'amount', amountCents: null },
      { kind: 'percent', percent: null }
    ]
    for (const partial of cases) {
      expect(applyPromotions(LINES, [rule(partial)], null, flatShipping(0))).toMatchObject({ lineDiscounts: [0, 0], applied: [] })
    }
  })

  it('adds nothing of a combining code that takes nothing off the goods, but still gives its free shipping', () => {
    const free = rule({ kind: 'free-shipping', trigger: 'code', combines: true })
    const result = applyPromotions(LINES, [], { rule: free, code: 'FREE' }, flatShipping(695))
    expect(result).toEqual({ lineDiscounts: [0, 0], shippingCents: 695, shippingDiscountCents: 695, applied: [{ rule: free, code: 'FREE', goodsCents: 0, shippingCents: 695 }], codeRefusal: null })
  })

  it('applies a promotion only from its minimum, counting the products in its scope', () => {
    const bookMinimum = rule({ percent: 50, scope: 'skus', skus: ['BOEK-01'], minimumCents: 2_000 })
    expect(applyPromotions(LINES, [bookMinimum], null, flatShipping(0)).lineDiscounts).toEqual([0, 0])
    const orderMinimum = rule({ percent: 50, minimumCents: 5_930 })
    expect(applyPromotions(LINES, [orderMinimum], null, flatShipping(0)).lineDiscounts).toEqual([2_420, 545])
  })

  it('makes the shipping free, counting the goods after their discounts', () => {
    const free = rule({ kind: 'free-shipping' })
    const result = applyPromotions(LINES, [free], null, goods => (goods >= 10_000 ? 0 : 695))
    expect(result).toMatchObject({ shippingCents: 695, shippingDiscountCents: 695 })
    expect(result.applied).toEqual([{ rule: free, code: null, goodsCents: 0, shippingCents: 695 }])
    const alreadyFree = applyPromotions(LINES, [free], null, flatShipping(0))
    expect(alreadyFree.applied).toEqual([])
  })

  it('adds a code that combines to the automatic promotions, on what they left', () => {
    const auto = rule({ percent: 10 })
    const code = rule({ trigger: 'code', percent: 10, combines: true })
    const result = applyPromotions(LINES, [auto], { rule: code, code: 'K7Q2M9XP4T' }, flatShipping(0))
    expect(result.lineDiscounts).toEqual([484 + 436, 109 + 98])
    expect(result.codeRefusal).toBeNull()
    expect(result.applied.map(entry => entry.code)).toEqual([null, 'K7Q2M9XP4T'])
  })

  it('gives the larger of a code that does not combine and the automatic promotions', () => {
    const auto = rule({ percent: 10 })
    const bigger = rule({ trigger: 'code', percent: 25 })
    const won = applyPromotions(LINES, [auto], { rule: bigger, code: 'BIG' }, flatShipping(0))
    expect(won.lineDiscounts).toEqual([1_210, 273])
    expect(won.applied.map(entry => entry.rule.id)).toEqual([bigger.id])
    const smaller = rule({ trigger: 'code', percent: 5 })
    const lost = applyPromotions(LINES, [auto], { rule: smaller, code: 'SMALL' }, flatShipping(0))
    expect(lost.lineDiscounts).toEqual([484, 109])
    expect(lost.codeRefusal).toBe('better')
  })

  it('counts free shipping when it weighs a code against the automatic promotions', () => {
    const auto = rule({ kind: 'amount', amountCents: 500 })
    const freeShipping = rule({ trigger: 'code', kind: 'free-shipping' })
    const result = applyPromotions(LINES, [auto], { rule: freeShipping, code: 'SHIP' }, flatShipping(695))
    expect(result).toMatchObject({ lineDiscounts: [0, 0], shippingDiscountCents: 695, codeRefusal: null })
  })

  it('says why a working code did not apply', () => {
    const minimum = rule({ trigger: 'code', percent: 10, minimumCents: 10_000 })
    expect(applyPromotions(LINES, [], { rule: minimum, code: 'MIN' }, flatShipping(0)).codeRefusal).toBe('minimum')
    const elsewhere = rule({ trigger: 'code', percent: 10, scope: 'skus', skus: ['OTHER'] })
    expect(applyPromotions(LINES, [], { rule: elsewhere, code: 'ELSE' }, flatShipping(0)).codeRefusal).toBe('scope')
  })
})

describe('priceWithWas', () => {
  const item = { sku: 'REM-01', categoryId: PARTS }

  it('shows no was price without a reduction', () => {
    const history: PricePeriod[] = [{ priceCents: 4_840, from: daysAgo(90), to: null }]
    expect(priceWithWas(history, [], item, NOW)).toEqual({ priceCents: 4_840, wasCents: null })
  })

  it('shows the lowest price of the 30 days before a promotion began', () => {
    const history: PricePeriod[] = [{ priceCents: 5_000, from: daysAgo(90), to: daysAgo(20) }, { priceCents: 4_840, from: daysAgo(20), to: null }]
    const sale = rule({ percent: 20, startsAt: daysAgo(2) })
    expect(priceWithWas(history, [sale], item, NOW)).toEqual({ priceCents: 3_872, wasCents: 4_840 })
  })

  it('counts an earlier promotion in those 30 days, so a reduction after a reduction shows no higher was price', () => {
    const history: PricePeriod[] = [{ priceCents: 5_000, from: daysAgo(90), to: null }]
    const earlier = rule({ percent: 30, startsAt: daysAgo(20), endsAt: daysAgo(10) })
    const now = rule({ percent: 10, startsAt: daysAgo(2) })
    expect(priceWithWas(history, [earlier, now], item, NOW)).toEqual({ priceCents: 4_500, wasCents: null })
  })

  it('shows the old base price when the base price itself was lowered', () => {
    const history: PricePeriod[] = [{ priceCents: 6_000, from: daysAgo(60), to: daysAgo(3) }, { priceCents: 4_840, from: daysAgo(3), to: null }]
    expect(priceWithWas(history, [], item, NOW)).toEqual({ priceCents: 4_840, wasCents: 6_000 })
  })

  it('ignores a promotion with a minimum and one that ran before the 30 days', () => {
    const history: PricePeriod[] = [{ priceCents: 5_000, from: daysAgo(90), to: null }]
    const minimum = rule({ percent: 50, minimumCents: 1_000, startsAt: daysAgo(20) })
    const old = rule({ percent: 40, startsAt: daysAgo(60), endsAt: daysAgo(40) })
    const sale = rule({ percent: 10, startsAt: daysAgo(2) })
    expect(priceWithWas(history, [minimum, old, sale], item, NOW)).toEqual({ priceCents: 4_500, wasCents: 5_000 })
  })

  it('shows no was price for a product new within the window', () => {
    const history: PricePeriod[] = [{ priceCents: 4_840, from: daysAgo(1), to: null }]
    expect(priceWithWas(history, [], item, NOW)).toEqual({ priceCents: 4_840, wasCents: null })
  })
})

describe('VAT after the discount (article 79)', () => {
  const lines = [
    { unitCents: 4_840, quantity: 1, vatCategory: 'standard' as const, discountCents: 408 },
    { unitCents: 1_090, quantity: 1, vatCategory: 'reduced' as const, discountCents: 92 }
  ]

  it('works the VAT out per rate on what each line is charged', () => {
    const order = chargeOrder(lines, 0, { country: 'NL', oss: false, reverseCharge: false, rates: EU_VAT_RATES })
    expect(order.lines.map(line => [line.totalCents, line.discountCents])).toEqual([[4_840, 408], [1_090, 92]])
    expect(order.subtotalCents).toBe(4_432 + 998)
    // 4432 × 21/121 and 998 × 9/109.
    expect(order.vat).toEqual([{ rate: 21, grossCents: 4_432, vatCents: 769 }, { rate: 9, grossCents: 998, vatCents: 82 }])
  })

  it('takes the discount off without VAT for a reverse-charge sale', () => {
    const order = chargeOrder(lines, 0, { country: 'BE', oss: false, reverseCharge: true, rates: EU_VAT_RATES })
    // 4840 is 4000 without VAT; 4432 is 3663: the discount is 337 without VAT.
    expect(order.lines[0]).toEqual({ unitCents: 4_000, totalCents: 4_000, discountCents: 337, vatRate: 0 })
    expect(order.subtotalCents).toBe(order.lines.reduce((sum, line) => sum + line.totalCents - line.discountCents, 0))
    expect(order.vat).toEqual([])
  })
})
