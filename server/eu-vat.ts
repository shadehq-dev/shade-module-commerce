import type { SHIPPING_COUNTRIES } from '../shared/schema.ts'
import { STANDARD_VAT_RATE, vatBreakdown, type VatLine } from './vat.ts'

/*
 * EU VAT for a Dutch shop (decision 0018). Only server code uses it: the cart is rendered by the server, with what the
 * checkout stores.
 * - Prices are entered including Dutch VAT, with a rate per product (21, 9 or 0: its category), and a consumer pays
 *   the same price in every country.
 * - **One-Stop-Shop** (the shop's *Charge the customer's country VAT* setting, for shops above the EU's €10,000 a
 *   year in sales to consumers in other EU countries): the VAT in that price follows the delivery country's rate for
 *   the product's category.
 * - **Reverse charge** (the shop's *Sell to businesses* setting): an EU business outside the Netherlands with a VAT
 *   number of its country pays the price without Dutch VAT, and no VAT is charged; the order and the emails say so.
 *   The number's format is checked here; checking it in VIES is the business's own step (no outside services).
 * The rates below are the defaults, as of `EU_VAT_RATES_AS_OF`; a shop may set its own per country and kind, now or
 * from a date (`vat-rates.ts`), and its bookkeeper checks them. Rates are never fetched (decision 0001).
 */

export type ShippingCountry = (typeof SHIPPING_COUNTRIES)[number]
export const HOME_COUNTRY: ShippingCountry = 'NL'

/** A product's Dutch rate as a category: the same kind of goods has its own rate in each country. */
export type VatCategory = 'standard' | 'reduced' | 'zero'
export const categoryOf = (dutchRate: number): VatCategory => (dutchRate === 0 ? 'zero' : dutchRate === 9 ? 'reduced' : 'standard')

/** The two rates a country's goods are charged at by category: standard and the main reduced rate. */
export type VatKind = 'standard' | 'reduced'
export const VAT_KINDS: readonly VatKind[] = ['standard', 'reduced']
/** A rate per country the shop ships to and kind: the defaults, or the rates in force for a shop (`vat-rates.ts`). */
export type VatRateTable = Readonly<Record<ShippingCountry, Readonly<Record<VatKind, number>>>>

/**
 * When the default rates were last compared with the European Commission's published list ("VAT rates in the EU").
 * The release routine warns when it is older than 12 months (commerce README, "Before a release").
 */
export const EU_VAT_RATES_AS_OF = '2026-01-01'

/** The default standard and (main) reduced rate per country the shop ships to, as of `EU_VAT_RATES_AS_OF`. */
export const EU_VAT_RATES: VatRateTable = {
  NL: { standard: 21, reduced: 9 },
  BE: { standard: 21, reduced: 6 },
  DE: { standard: 19, reduced: 7 },
  FR: { standard: 20, reduced: 5.5 },
  LU: { standard: 17, reduced: 8 },
  AT: { standard: 20, reduced: 10 },
  ES: { standard: 21, reduced: 10 },
  IT: { standard: 22, reduced: 10 },
  DK: { standard: 25, reduced: 25 },
  SE: { standard: 25, reduced: 12 },
  FI: { standard: 25.5, reduced: 14 },
  IE: { standard: 23, reduced: 13.5 },
  PT: { standard: 23, reduced: 6 },
  PL: { standard: 23, reduced: 8 }
}

/**
 * The rate charged for a product with this Dutch rate (its category), from the rates in force: the Netherlands' for
 * its category, or with One-Stop-Shop the delivery country's.
 */
export function chargedRate(dutchRate: number, country: string, oss: boolean, rates: VatRateTable): number {
  const category = categoryOf(dutchRate)
  if (category === 'zero') return 0
  const countryRates = oss ? rates[country as ShippingCountry] : undefined
  return (countryRates ?? rates[HOME_COUNTRY])[category]
}

/** VAT numbers per country, without spaces or dots, after the country prefix (Greece would use `EL`). */
const VAT_NUMBER_FORMATS: Readonly<Record<ShippingCountry, RegExp>> = {
  NL: /^NL\d{9}B\d{2}$/,
  BE: /^BE[01]\d{9}$/,
  DE: /^DE\d{9}$/,
  FR: /^FR[0-9A-HJ-NP-Z]{2}\d{9}$/,
  LU: /^LU\d{8}$/,
  AT: /^ATU\d{8}$/,
  ES: /^ES[0-9A-Z]\d{7}[0-9A-Z]$/,
  IT: /^IT\d{11}$/,
  DK: /^DK\d{8}$/,
  SE: /^SE\d{12}$/,
  FI: /^FI\d{8}$/,
  IE: /^IE\d[0-9A-Z+*]\d{5}[A-Z]{1,2}$/,
  PT: /^PT\d{9}$/,
  PL: /^PL\d{10}$/
}

/** `nl 0012.34.567 b01` → `NL001234567B01`. */
export const normalizeVatNumber = (value: string): string => value.toUpperCase().replace(/[\s.-]/g, '')

/** Whether a VAT number has the format of the delivery country's numbers (format only; VIES is not asked). */
export function isVatNumberOf(country: string, vatNumber: string): boolean {
  const format = VAT_NUMBER_FORMATS[country as ShippingCountry]
  return !!format && format.test(normalizeVatNumber(vatNumber))
}

/** Reverse charge applies: the shop sells to businesses, the business is in another EU country, its number fits. */
export function isReverseCharge(settings: { businessCustomers: boolean }, country: string, vatNumber: string | undefined): boolean {
  return settings.businessCustomers && country !== HOME_COUNTRY && !!vatNumber && isVatNumberOf(country, vatNumber)
}

/** Without Dutch VAT: `gross − round(gross × rate / (100 + rate))`. */
export const withoutVat = (grossCents: number, rate: number): number => grossCents - Math.round(grossCents * rate / (100 + rate))

export interface ChargedOrder {
  /** Each line as charged: the unit price (without VAT when reverse-charged) and the rate charged. */
  lines: { unitCents: number, totalCents: number, vatRate: number }[]
  subtotalCents: number
  shippingCents: number
  totalCents: number
  vat: VatLine[]
  reverseCharge: boolean
}

/**
 * What an order charges, from its lines (unit price including Dutch VAT, quantity, the product's rate) and shipping
 * including VAT: in the delivery country's VAT with One-Stop-Shop, or without VAT when reverse-charged. Shipping
 * without VAT goes in the same proportion as the goods (the standard rate when there are none).
 */
export function chargeOrder(
  lines: readonly { unitCents: number, quantity: number, vatRate: number }[],
  shippingCents: number,
  options: { country: string, oss: boolean, reverseCharge: boolean, rates: VatRateTable }
): ChargedOrder {
  const { rates } = options
  if (options.reverseCharge) {
    // The Dutch VAT in force is what is inside the price, and what comes off it.
    const charged = lines.map((line) => {
      const unit = withoutVat(line.unitCents, chargedRate(line.vatRate, HOME_COUNTRY, false, rates))
      return { unitCents: unit, totalCents: unit * line.quantity, vatRate: 0 }
    })
    const goodsGross = lines.reduce((sum, line) => sum + line.unitCents * line.quantity, 0)
    const subtotal = charged.reduce((sum, line) => sum + line.totalCents, 0)
    const shipping = shippingCents === 0 ? 0 : goodsGross ? Math.round(shippingCents * subtotal / goodsGross) : withoutVat(shippingCents, rates[HOME_COUNTRY].standard)
    return { lines: charged, subtotalCents: subtotal, shippingCents: shipping, totalCents: subtotal + shipping, vat: [], reverseCharge: true }
  }
  const charged = lines.map(line => ({ unitCents: line.unitCents, totalCents: line.unitCents * line.quantity, vatRate: chargedRate(line.vatRate, options.country, options.oss, rates) }))
  const subtotal = charged.reduce((sum, line) => sum + line.totalCents, 0)
  const standard = chargedRate(STANDARD_VAT_RATE, options.country, options.oss, rates)
  return {
    lines: charged,
    subtotalCents: subtotal,
    shippingCents,
    totalCents: subtotal + shippingCents,
    vat: vatBreakdown(charged, shippingCents, standard),
    reverseCharge: false
  }
}
