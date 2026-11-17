import { describe, expect, it } from 'vitest'
import { EU_COUNTRIES } from '../../shared/countries.ts'
import { chargedRate, chargeOrder, EU_VAT_RATES, isReverseCharge, isVatNumberOf, normalizeVatNumber, toVatCategory, withoutVat } from '../../server/eu-vat.ts'

const rates = EU_VAT_RATES

describe('EU VAT (decision 0018)', () => {
  it('knows all 27 EU countries, a rate for each kind and a VAT number format', () => {
    expect(EU_COUNTRIES).toHaveLength(27)
    expect(Object.keys(EU_VAT_RATES).sort()).toEqual([...EU_COUNTRIES].sort())
    expect(isVatNumberOf('CZ', 'CZ12345678')).toBe(true)
    // Greece's numbers start with EL, not its country code.
    expect(isVatNumberOf('GR', 'EL123456789')).toBe(true)
    expect(isVatNumberOf('GR', 'GR123456789')).toBe(false)
    expect(isVatNumberOf('LT', 'LT123456789012')).toBe(true)
    // Outside the EU there are no EU VAT numbers.
    expect(isVatNumberOf('GB', 'GB123456789')).toBe(false)
    expect(isReverseCharge({ businessCustomers: true }, 'CH', 'CHE123456789')).toBe(false)
  })

  it("reads a product's VAT category, and refuses one it does not know", () => {
    expect(['standard', 'reduced', 'zero'].map(toVatCategory)).toEqual(['standard', 'reduced', 'zero'])
    expect(() => toVatCategory('21')).toThrow('Unknown VAT category "21"')
    expect(() => toVatCategory(null)).toThrow()
  })

  it('charges the Dutch rate, or with One-Stop-Shop the delivery country rate for the same kind of goods', () => {
    expect(chargedRate('standard', 'BE', false, rates)).toBe(21)
    expect(chargedRate('standard', 'DE', true, rates)).toBe(19)
    expect(chargedRate('reduced', 'FR', true, rates)).toBe(5.5)
    expect(chargedRate('zero', 'DE', true, rates)).toBe(0)
    expect(chargedRate('reduced', 'NL', true, rates)).toBe(9)
    // A country the shop did not ship to before K3, and one with no reduced rate (its standard rate).
    expect(chargedRate('reduced', 'CZ', true, rates)).toBe(12)
    expect(chargedRate('reduced', 'DK', true, rates)).toBe(25)
    // The changes of 2026: Finland's 13.5, Lithuania's 12 for its abolished 9, Sweden's temporary 6 for food.
    expect(['FI', 'LT', 'SE'].map(country => chargedRate('reduced', country, true, rates))).toEqual([13.5, 12, 6])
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
    const order = chargeOrder([{ unitCents: 1210, quantity: 2, vatCategory: 'standard' }, { unitCents: 1090, quantity: 1, vatCategory: 'reduced' }], 495, { country: 'DE', oss: true, reverseCharge: false, rates })
    expect(order.totalCents).toBe(1210 * 2 + 1090 + 495)
    expect(order.lines.map(line => line.vatRate)).toEqual([19, 7])
    expect(order.vat.map(line => line.rate)).toEqual([19, 7])
  })

  it('charges a business abroad the price without VAT, and no VAT', () => {
    const order = chargeOrder([{ unitCents: 1210, quantity: 2, vatCategory: 'standard' }], 605, { country: 'DE', oss: true, reverseCharge: true, rates })
    expect(order.lines).toEqual([{ unitCents: 1000, totalCents: 2000, vatRate: 0 }])
    expect(order.shippingCents).toBe(500)
    expect(order.totalCents).toBe(2500)
    expect(order.vat).toEqual([])
    expect(order.reverseCharge).toBe(true)
    expect(order.export).toBe(false)
    expect(withoutVat(1090, 9)).toBe(1000)
  })

  it('charges a delivery outside the EU the price without Dutch VAT, at 0%, with or without One-Stop-Shop', () => {
    for (const oss of [false, true]) {
      const order = chargeOrder([{ unitCents: 1210, quantity: 2, vatCategory: 'standard' }, { unitCents: 1090, quantity: 1, vatCategory: 'reduced' }, { unitCents: 500, quantity: 1, vatCategory: 'zero' }], 605, { country: 'US', oss, reverseCharge: false, rates })
      expect(order.lines).toEqual([{ unitCents: 1000, totalCents: 2000, vatRate: 0 }, { unitCents: 1000, totalCents: 1000, vatRate: 0 }, { unitCents: 500, totalCents: 500, vatRate: 0 }])
      // Shipping without VAT in the goods' proportion: 605 × 3500 / 4010.
      expect(order.shippingCents).toBe(528)
      expect(order.totalCents).toBe(3500 + 528)
      expect(order.vat).toEqual([{ rate: 0, grossCents: 4028, vatCents: 0 }])
      expect(order).toMatchObject({ reverseCharge: false, export: true })
    }
    // Shipping alone goes without the Dutch standard rate.
    expect(chargeOrder([], 605, { country: 'CH', oss: false, reverseCharge: false, rates })).toMatchObject({ shippingCents: 500, vat: [{ rate: 0, grossCents: 500, vatCents: 0 }] })
  })

  it('charges from the rates in force: the Dutch rate for a category, or the delivery country rate with One-Stop-Shop', () => {
    const own = { ...EU_VAT_RATES, NL: { standard: 22, reduced: 10 }, DE: { standard: 19.5, reduced: 7 } }
    expect(chargedRate('standard', 'NL', true, own)).toBe(22)
    expect(chargedRate('reduced', 'BE', false, own)).toBe(10)
    expect(chargedRate('standard', 'DE', true, own)).toBe(19.5)
    expect(chargedRate('zero', 'DE', true, own)).toBe(0)
    // Reverse charge takes the Dutch VAT in force out of the price.
    expect(chargeOrder([{ unitCents: 1220, quantity: 1, vatCategory: 'standard' }], 0, { country: 'DE', oss: true, reverseCharge: true, rates: own }).lines[0]!.unitCents).toBe(1000)
  })
})
