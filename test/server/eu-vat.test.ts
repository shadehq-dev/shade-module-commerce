import { describe, expect, it } from 'vitest'
import { chargedRate, chargeOrder, EU_VAT_RATES, isReverseCharge, isVatNumberOf, normalizeVatNumber, withoutVat } from '../../server/eu-vat.ts'

const rates = EU_VAT_RATES

describe('EU VAT (decision 0018)', () => {
  it('charges the Dutch rate, or with One-Stop-Shop the delivery country rate for the same kind of goods', () => {
    expect(chargedRate(21, 'BE', false, rates)).toBe(21)
    expect(chargedRate(21, 'DE', true, rates)).toBe(19)
    expect(chargedRate(9, 'FR', true, rates)).toBe(5.5)
    expect(chargedRate(0, 'DE', true, rates)).toBe(0)
    expect(chargedRate(9, 'NL', true, rates)).toBe(9)
  })

  it('checks VAT numbers by the format of their country', () => {
    expect(normalizeVatNumber('de 123.456 789')).toBe('DE123456789')
    expect(isVatNumberOf('DE', 'de 123 456 789')).toBe(true)
    expect(isVatNumberOf('DE', 'BE0123456789')).toBe(false)
    expect(isVatNumberOf('BE', 'BE0123456789')).toBe(true)
    expect(isVatNumberOf('NL', 'NL001234567B01')).toBe(true)
    expect(isReverseCharge({ businessCustomers: true }, 'DE', 'DE123456789')).toBe(true)
    // A Dutch business pays Dutch VAT; without the setting nobody gets reverse charge.
    expect(isReverseCharge({ businessCustomers: true }, 'NL', 'NL001234567B01')).toBe(false)
    expect(isReverseCharge({ businessCustomers: false }, 'DE', 'DE123456789')).toBe(false)
    expect(isReverseCharge({ businessCustomers: true }, 'DE', 'DE12')).toBe(false)
  })

  it('keeps the price for a consumer abroad, with the VAT of their country inside it', () => {
    const order = chargeOrder([{ unitCents: 1210, quantity: 2, vatRate: 21 }, { unitCents: 1090, quantity: 1, vatRate: 9 }], 495, { country: 'DE', oss: true, reverseCharge: false, rates })
    expect(order.totalCents).toBe(1210 * 2 + 1090 + 495)
    expect(order.lines.map(line => line.vatRate)).toEqual([19, 7])
    expect(order.vat.map(line => line.rate)).toEqual([19, 7])
  })

  it('charges a business abroad the price without VAT, and no VAT', () => {
    const order = chargeOrder([{ unitCents: 1210, quantity: 2, vatRate: 21 }], 605, { country: 'DE', oss: true, reverseCharge: true, rates })
    expect(order.lines).toEqual([{ unitCents: 1000, totalCents: 2000, vatRate: 0 }])
    expect(order.shippingCents).toBe(500)
    expect(order.totalCents).toBe(2500)
    expect(order.vat).toEqual([])
    expect(order.reverseCharge).toBe(true)
    expect(withoutVat(1090, 9)).toBe(1000)
  })

  it('charges from the rates in force: the Dutch rate for a category, or the delivery country rate with One-Stop-Shop', () => {
    const own = { ...EU_VAT_RATES, NL: { standard: 22, reduced: 10 }, DE: { standard: 19.5, reduced: 7 } }
    expect(chargedRate(21, 'NL', true, own)).toBe(22)
    expect(chargedRate(9, 'BE', false, own)).toBe(10)
    expect(chargedRate(21, 'DE', true, own)).toBe(19.5)
    expect(chargedRate(0, 'DE', true, own)).toBe(0)
    // Reverse charge takes the Dutch VAT in force out of the price.
    expect(chargeOrder([{ unitCents: 1220, quantity: 1, vatRate: 21 }], 0, { country: 'DE', oss: true, reverseCharge: true, rates: own }).lines[0]!.unitCents).toBe(1000)
  })
})
