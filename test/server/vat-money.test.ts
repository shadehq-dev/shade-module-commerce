import { describe, expect, it } from 'vitest'
import { chargeOrder, EU_VAT_RATES, withoutVat } from '../../server/eu-vat.ts'
import { shareOf } from '../../server/invoices.ts'
import { totalVat, vatBreakdown } from '../../server/vat.ts'

/*
 * The shop's amounts moved onto the SDK's money type; these hold them to the float formulas they replaced (decision
 * 0002 point 25), on random orders, so no cent changes, and to the rule that parts add up to their whole.
 */

function random(seed: number) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const RATES = [0, 5, 5.5, 6, 7, 9, 13.5, 19, 21, 25.5]

/** The VAT breakdown as it was written before the money type: floats and `Math.round`. */
function oldBreakdown(lines: readonly { totalCents: number, vatRate: number }[], shippingCents: number, standardRate: number) {
  const gross = new Map<number, number>()
  for (const line of lines) gross.set(line.vatRate, (gross.get(line.vatRate) ?? 0) + line.totalCents)
  const goods = [...gross.values()].reduce((sum, value) => sum + value, 0)
  if (shippingCents > 0) {
    if (goods === 0) gross.set(standardRate, (gross.get(standardRate) ?? 0) + shippingCents)
    else {
      const rates = [...gross.keys()].sort((a, b) => (gross.get(b)! - gross.get(a)!) || b - a)
      let left = shippingCents
      for (const rate of rates.slice(1)) {
        const share = Math.round(shippingCents * gross.get(rate)! / goods)
        gross.set(rate, gross.get(rate)! + share)
        left -= share
      }
      gross.set(rates[0]!, gross.get(rates[0]!)! + left)
    }
  }
  return [...gross].filter(([, cents]) => cents > 0).sort(([a], [b]) => b - a).map(([rate, grossCents]) => ({ rate, grossCents, vatCents: Math.round(grossCents * rate / (100 + rate)) }))
}

describe('the shop on the money type', () => {
  it('gives the same VAT lines and shipping split as the formulas it replaced (property)', () => {
    const next = random(21)
    for (let i = 0; i < 4000; i++) {
      const lines = Array.from({ length: 1 + Math.floor(next() * 5) }, () => ({ totalCents: Math.floor(next() * 500_000), vatRate: RATES[Math.floor(next() * RATES.length)]! }))
      const shipping = next() < 0.2 ? 0 : Math.floor(next() * 5000)
      const standard = RATES[Math.floor(next() * RATES.length)]!
      expect(vatBreakdown(lines, shipping, standard), JSON.stringify({ lines, shipping })).toEqual(oldBreakdown(lines, shipping, standard))
    }
  })

  it('keeps goods plus shipping whole when shipping is split over rates (property)', () => {
    const next = random(22)
    for (let i = 0; i < 3000; i++) {
      const lines = Array.from({ length: 1 + Math.floor(next() * 4) }, () => ({ totalCents: 1 + Math.floor(next() * 100_000), vatRate: RATES[Math.floor(next() * RATES.length)]! }))
      const shipping = 1 + Math.floor(next() * 5000)
      const split = vatBreakdown(lines, shipping, 21)
      expect(split.reduce((sum, line) => sum + line.grossCents, 0)).toBe(lines.reduce((sum, line) => sum + line.totalCents, 0) + shipping)
    }
  })

  it('takes VAT out at the half-cent edges as before', () => {
    // 21%: 121 cents holds exactly 21; 1 cent holds 0.17 and 6 cents 1.04; 5.5%: 211 cents holds 11 exactly.
    expect([withoutVat(121, 21), withoutVat(1, 21), withoutVat(6, 21), withoutVat(211, 5.5)]).toEqual([100, 1, 5, 200])
    const next = random(23)
    for (let i = 0; i < 4000; i++) {
      const gross = Math.floor(next() * 1_000_000)
      const rate = RATES[Math.floor(next() * RATES.length)]!
      expect(withoutVat(gross, rate)).toBe(gross - Math.round(gross * rate / (100 + rate)))
    }
  })

  it('charges an order with totals that add up, for every EU country and mode (property)', () => {
    const next = random(24)
    const countries = [...Object.keys(EU_VAT_RATES), 'CH', 'GB']
    for (let i = 0; i < 1500; i++) {
      const lines = Array.from({ length: 1 + Math.floor(next() * 4) }, () => ({ unitCents: 1 + Math.floor(next() * 50_000), quantity: 1 + Math.floor(next() * 5), vatCategory: (['standard', 'reduced', 'zero'] as const)[Math.floor(next() * 3)]! }))
      const shipping = next() < 0.2 ? 0 : Math.floor(next() * 3000)
      const charged = chargeOrder(lines, shipping, { country: countries[Math.floor(next() * countries.length)]!, oss: next() < 0.5, reverseCharge: next() < 0.2, rates: EU_VAT_RATES })
      expect(charged.totalCents).toBe(charged.subtotalCents + charged.shippingCents)
      expect(charged.subtotalCents).toBe(charged.lines.reduce((sum, line) => sum + line.totalCents, 0))
      charged.lines.forEach((line, at) => expect(line.totalCents).toBe(line.unitCents * lines[at]!.quantity))
      if (!charged.reverseCharge && !charged.export) expect(charged.vat.reduce((sum, line) => sum + line.grossCents, 0)).toBe(charged.totalCents)
      expect(totalVat(charged.vat)).toBeLessThanOrEqual(charged.totalCents)
    }
  })

  it('shares a refund over the VAT lines without losing a cent (property)', () => {
    const next = random(25)
    for (let i = 0; i < 3000; i++) {
      const vat = Array.from({ length: 1 + Math.floor(next() * 3) }, () => {
        const grossCents = 1 + Math.floor(next() * 200_000)
        const rate = RATES[1 + Math.floor(next() * (RATES.length - 1))]!
        return { rate, grossCents, vatCents: Math.round(grossCents * rate / (100 + rate)) }
      })
      const total = vat.reduce((sum, line) => sum + line.grossCents, 0)
      const amount = 1 + Math.floor(next() * total)
      const shared = shareOf(vat, amount, total)
      expect(shared.reduce((sum, line) => sum + line.grossCents, 0)).toBe(amount)
      expect(shared.reduce((sum, line) => sum + line.vatCents, 0)).toBe(Math.round(totalVat(vat) * amount / total))
    }
  })
})
