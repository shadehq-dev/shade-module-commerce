import { describe, expect, it } from 'vitest'
import { formatVatRate } from '../../shared/format.ts'
import { formatMoney } from '@shadestack/plugin-sdk/shared'
import { eur } from '../../shared/money.ts'

describe('formatVatRate', () => {
  it('writes the rates in use the same way everywhere, with the decimal sign of the language', () => {
    expect([21, 9, 5.5, 0].map(rate => formatVatRate(rate, 'nl-NL'))).toEqual(['21%', '9%', '5,5%', '0%'])
    expect([21, 9, 5.5, 0].map(rate => formatVatRate(rate, 'en-GB'))).toEqual(['21%', '9%', '5.5%', '0%'])
  })

  it('rounds to one decimal, as the invoice does', () => {
    expect(formatVatRate(25.5, 'nl-NL')).toBe('25,5%')
    expect(formatVatRate(5.25, 'en-GB')).toBe('5.3%')
  })
})

describe('formatMoney', () => {
  it('writes euro cents in the locale\'s way', () => {
    expect(formatMoney(eur(1250), 'nl-NL').replace(/\s/g, ' ')).toBe('€ 12,50')
    expect(formatMoney(eur(1250), 'en-GB')).toBe('€12.50')
    expect(formatMoney(eur(-495), 'en-GB')).toBe('-€4.95')
  })
})
