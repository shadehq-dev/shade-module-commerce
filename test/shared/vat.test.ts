import { describe, expect, it } from 'vitest'
import { shippingFor, toVatRate, totalVat, vatBreakdown } from '../../shared/vat'

describe('VAT', () => {
  it('works out the VAT in prices that include it', () => {
    // €121 at 21% holds €21 VAT; €109 at 9% holds €9.
    expect(vatBreakdown([{ totalCents: 12100, vatRate: 21 }, { totalCents: 10900, vatRate: 9 }], 0)).toEqual([
      { rate: 21, grossCents: 12100, vatCents: 2100 },
      { rate: 9, grossCents: 10900, vatCents: 900 }
    ])
    expect(vatBreakdown([{ totalCents: 1250, vatRate: 21 }], 0)).toEqual([{ rate: 21, grossCents: 1250, vatCents: 217 }])
  })

  it('splits shipping over the rates by their share of the goods', () => {
    const lines = vatBreakdown([{ totalCents: 3000, vatRate: 21 }, { totalCents: 1000, vatRate: 9 }], 400)
    expect(lines).toEqual([
      { rate: 21, grossCents: 3300, vatCents: 573 },
      { rate: 9, grossCents: 1100, vatCents: 91 }
    ])
    // Every cent of goods and shipping is in exactly one rate.
    expect(lines.reduce((sum, line) => sum + line.grossCents, 0)).toBe(4400)
    expect(totalVat(lines)).toBe(664)
  })

  it('keeps 0% lines, and counts shipping alone at the standard rate', () => {
    expect(vatBreakdown([{ totalCents: 500, vatRate: 0 }], 0)).toEqual([{ rate: 0, grossCents: 500, vatCents: 0 }])
    expect(vatBreakdown([], 495)).toEqual([{ rate: 21, grossCents: 495, vatCents: 86 }])
  })

  it('gives free shipping from the threshold, never when it is 0', () => {
    expect(shippingFor(4999, { shippingCents: 495, freeShippingFromCents: 5000 })).toBe(495)
    expect(shippingFor(5000, { shippingCents: 495, freeShippingFromCents: 5000 })).toBe(0)
    // A country of its own pays its own amount, others the shop's; free shipping applies everywhere.
    const byCountry = { shippingCents: 495, freeShippingFromCents: 5000, byCountry: { BE: 995 } }
    expect(shippingFor(1000, byCountry, 'BE')).toBe(995)
    expect(shippingFor(1000, byCountry, 'NL')).toBe(495)
    expect(shippingFor(6000, byCountry, 'BE')).toBe(0)
    expect(shippingFor(99999, { shippingCents: 495, freeShippingFromCents: 0 })).toBe(495)
  })

  it('adds the surcharge of the heaviest weight band the parcel reaches (decision 0018)', () => {
    const shop = { shippingCents: 495, freeShippingFromCents: 10000, byCountry: { BE: 995 }, byWeight: [{ fromGrams: 10000, cents: 1000 }, { fromGrams: 2000, cents: 300 }] }
    expect(shippingFor(1000, shop, 'NL', 1999)).toBe(495)
    expect(shippingFor(1000, shop, 'NL', 2000)).toBe(795)
    expect(shippingFor(1000, shop, 'BE', 12000)).toBe(1995)
    // Free shipping still wins; no weight (or no bands) changes nothing.
    expect(shippingFor(10000, shop, 'BE', 12000)).toBe(0)
    expect(shippingFor(1000, shop, 'NL')).toBe(495)
    expect(shippingFor(1000, { shippingCents: 495, freeShippingFromCents: 0 }, 'NL', 50000)).toBe(495)
  })

  it('reads stored rates safely', () => {
    expect(toVatRate('9')).toBe(9)
    expect(toVatRate(0)).toBe(0)
    expect(toVatRate(null)).toBe(21)
    expect(toVatRate('6')).toBe(21)
  })
})
