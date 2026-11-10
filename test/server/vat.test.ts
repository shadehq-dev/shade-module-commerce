import { describe, expect, it } from 'vitest'
import { toVatRate, totalVat, vatBreakdown } from '../../server/vat.ts'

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

  it('reads stored rates safely', () => {
    expect(toVatRate('9')).toBe(9)
    expect(toVatRate(0)).toBe(0)
    expect(toVatRate(null)).toBe(21)
    expect(toVatRate('6')).toBe(21)
  })
})
