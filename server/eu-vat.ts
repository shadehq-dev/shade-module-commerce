import { addMoney, multiplyMoney, netOfGross, scaleMoney, sumMoney, type Money } from '@shadestack/plugin-sdk/shared'
import { isEuCountry, type EuCountry } from '../shared/countries.ts'
import { eur, SHOP_CURRENCY } from '../shared/money.ts'
import { vatBreakdown, type VatLine } from './vat.ts'

/*
 * EU VAT for a Dutch shop (decision 0018). Only server code uses it: the cart is rendered by the server, with what the
 * checkout stores.
 * - Prices are entered including Dutch VAT, with a VAT category per product (standard, reduced or zero), and a
 *   consumer pays the same price in every EU country.
 * - **One-Stop-Shop** (the shop's *Charge the customer's country VAT* setting, for shops above the EU's €10,000 a
 *   year in sales to consumers in other EU countries): the VAT in that price follows the delivery country's rate for
 *   the product's category.
 * - **Reverse charge** (the shop's *Sell to businesses* setting): an EU business outside the Netherlands with a VAT
 *   number of its country pays the price without Dutch VAT, and no VAT is charged; the order and the emails say so.
 *   The number's format is checked here; checking it in VIES is the business's own step (no outside services).
 * - **Export** (K3): a delivery outside the EU pays the price without Dutch VAT, at 0%.
 * VAT knows all 27 EU countries, whichever the shop ships to (`../shared/countries.ts`).
 * The rates below are the defaults, as of `EU_VAT_RATES_AS_OF`; a shop may set its own per country and kind, now or
 * from a date (`vat-rates.ts`), and its bookkeeper checks them. Rates are never fetched (decision 0001).
 */

export const HOME_COUNTRY: EuCountry = 'NL'

/** A product's VAT category (its *VAT category* field): the same kind of goods has its own rate in each country. */
export const VAT_CATEGORIES = ['standard', 'reduced', 'zero'] as const
export type VatCategory = (typeof VAT_CATEGORIES)[number]

/** A stored category as a known one; anything else is a broken product, refused rather than charged at a guess. */
export function toVatCategory(value: unknown): VatCategory {
  if ((VAT_CATEGORIES as readonly unknown[]).includes(value)) return value as VatCategory
  throw new Error(`Unknown VAT category ${JSON.stringify(value)}`)
}

/** The two rates a country's goods are charged at by category: standard and the main reduced rate. */
export type VatKind = 'standard' | 'reduced'
export const VAT_KINDS: readonly VatKind[] = ['standard', 'reduced']
/** A rate per EU country and kind: the defaults, or the rates in force for a shop (`vat-rates.ts`). */
export type VatRateTable = Readonly<Record<EuCountry, Readonly<Record<VatKind, number>>>>

/**
 * When the default rates were last compared with the published rates (on 1 November 2026, against an aggregator's
 * list, not the European Commission's TEDB): they are defaults a shop's owner checks and can change.
 * The release routine warns when it is older than 12 months (commerce README, "Before a release").
 */
export const EU_VAT_RATES_AS_OF = '2026-11-01'

/**
 * The default standard and (main) reduced rate per EU country, as of `EU_VAT_RATES_AS_OF`. A country without a
 * reduced rate (Denmark) charges its standard rate for the reduced category.
 */
export const EU_VAT_RATES: VatRateTable = {
  AT: { standard: 20, reduced: 10 },
  BE: { standard: 21, reduced: 6 },
  BG: { standard: 20, reduced: 9 },
  CY: { standard: 19, reduced: 9 },
  CZ: { standard: 21, reduced: 12 },
  DE: { standard: 19, reduced: 7 },
  DK: { standard: 25, reduced: 25 },
  EE: { standard: 24, reduced: 9 },
  ES: { standard: 21, reduced: 10 },
  // Reduced 13.5 from 1 January 2026.
  FI: { standard: 25.5, reduced: 13.5 },
  FR: { standard: 20, reduced: 5.5 },
  GR: { standard: 24, reduced: 13 },
  HR: { standard: 25, reduced: 13 },
  HU: { standard: 27, reduced: 18 },
  IE: { standard: 23, reduced: 13.5 },
  IT: { standard: 22, reduced: 10 },
  // The 9% rate ended on 1 January 2026: services 12%, books and some food 5%.
  LT: { standard: 21, reduced: 12 },
  LU: { standard: 17, reduced: 8 },
  LV: { standard: 21, reduced: 12 },
  MT: { standard: 18, reduced: 7 },
  NL: { standard: 21, reduced: 9 },
  PL: { standard: 23, reduced: 8 },
  PT: { standard: 23, reduced: 6 },
  RO: { standard: 21, reduced: 11 },
  // Food at 6% from 1 April 2026 until 31 December 2027 (temporary; then 12 again); hotels and restaurants stay 12%.
  SE: { standard: 25, reduced: 6 },
  SI: { standard: 22, reduced: 9.5 },
  SK: { standard: 23, reduced: 5 }
}

/**
 * The rate charged for a product of this category, from the rates in force: the Netherlands' for its category, or
 * with One-Stop-Shop an EU delivery country's.
 */
export function chargedRate(category: VatCategory, country: string, oss: boolean, rates: VatRateTable): number {
  if (category === 'zero') return 0
  const countryRates = oss && isEuCountry(country) ? rates[country] : undefined
  return (countryRates ?? rates[HOME_COUNTRY])[category]
}

/** VAT numbers per EU country, without spaces or dots, after the country prefix (Greece's is `EL`). */
const VAT_NUMBER_FORMATS: Readonly<Record<EuCountry, RegExp>> = {
  AT: /^ATU\d{8}$/,
  BE: /^BE[01]\d{9}$/,
  BG: /^BG\d{9,10}$/,
  CY: /^CY\d{8}[A-Z]$/,
  CZ: /^CZ\d{8,10}$/,
  DE: /^DE\d{9}$/,
  DK: /^DK\d{8}$/,
  EE: /^EE\d{9}$/,
  ES: /^ES[0-9A-Z]\d{7}[0-9A-Z]$/,
  FI: /^FI\d{8}$/,
  FR: /^FR[0-9A-HJ-NP-Z]{2}\d{9}$/,
  GR: /^EL\d{9}$/,
  HR: /^HR\d{11}$/,
  HU: /^HU\d{8}$/,
  IE: /^IE\d[0-9A-Z+*]\d{5}[A-Z]{1,2}$/,
  IT: /^IT\d{11}$/,
  LT: /^LT(\d{9}|\d{12})$/,
  LU: /^LU\d{8}$/,
  LV: /^LV\d{11}$/,
  MT: /^MT\d{8}$/,
  NL: /^NL\d{9}B\d{2}$/,
  PL: /^PL\d{10}$/,
  PT: /^PT\d{9}$/,
  RO: /^RO\d{2,10}$/,
  SE: /^SE\d{12}$/,
  SI: /^SI\d{8}$/,
  SK: /^SK\d{10}$/
}

/** `nl 0012.34.567 b01` → `NL001234567B01`. */
export const normalizeVatNumber = (value: string): string => value.toUpperCase().replace(/[\s.-]/g, '')

/** Whether a VAT number has the format of the delivery country's numbers (format only; VIES is not asked). */
export function isVatNumberOf(country: string, vatNumber: string): boolean {
  return isEuCountry(country) && VAT_NUMBER_FORMATS[country].test(normalizeVatNumber(vatNumber))
}

/** Reverse charge applies: the shop sells to businesses, the business is in another EU country, its number fits. */
export function isReverseCharge(settings: { businessCustomers: boolean }, country: string, vatNumber: string | undefined): boolean {
  return settings.businessCustomers && country !== HOME_COUNTRY && !!vatNumber && isVatNumberOf(country, vatNumber)
}

/** Without Dutch VAT: `gross − round(gross × rate / (100 + rate))`. */
export const withoutVat = (grossCents: number, rate: number): number => netOfGross(eur(grossCents), rate).amount

/** What the goods cost including VAT: each line's unit price (including Dutch VAT) times its quantity. */
export const goodsGross = (lines: readonly { unitCents: number, quantity: number }[]): number =>
  sumMoney(lines.map(line => multiplyMoney(eur(line.unitCents), line.quantity)), SHOP_CURRENCY).amount

const total = (list: readonly Money[]): number => sumMoney(list, SHOP_CURRENCY).amount

export interface ChargedOrder {
  /** Each line as charged: the unit price (without VAT when reverse-charged or exported) and the rate charged. */
  lines: { unitCents: number, totalCents: number, vatRate: number }[]
  subtotalCents: number
  shippingCents: number
  totalCents: number
  vat: VatLine[]
  reverseCharge: boolean
  /** Delivered outside the EU: charged without Dutch VAT, at 0%. */
  export: boolean
}

/**
 * What an order charges, from its lines (unit price including Dutch VAT, quantity, the product's VAT category) and
 * shipping including VAT: in the delivery country's VAT with One-Stop-Shop; without VAT when reverse-charged (no VAT
 * lines) or exported outside the EU (one line at 0%). Shipping without VAT goes in the same proportion as the goods
 * (the standard rate when there are none).
 */
export function chargeOrder(
  lines: readonly { unitCents: number, quantity: number, vatCategory: VatCategory }[],
  shippingCents: number,
  options: { country: string, oss: boolean, reverseCharge: boolean, rates: VatRateTable }
): ChargedOrder {
  const { rates } = options
  const exported = !isEuCountry(options.country)
  if (options.reverseCharge || exported) {
    // The Dutch VAT in force is what is inside the price, and what comes off it.
    const charged = lines.map((line) => {
      const unit = withoutVat(line.unitCents, chargedRate(line.vatCategory, HOME_COUNTRY, false, rates))
      return { unitCents: unit, totalCents: multiplyMoney(eur(unit), line.quantity).amount, vatRate: 0 }
    })
    const gross = goodsGross(lines)
    const subtotal = total(charged.map(line => eur(line.totalCents)))
    const shipping = shippingCents === 0 ? 0 : gross ? scaleMoney(eur(shippingCents), subtotal, gross).amount : withoutVat(shippingCents, rates[HOME_COUNTRY].standard)
    return {
      lines: charged,
      subtotalCents: subtotal,
      shippingCents: shipping,
      totalCents: addMoney(eur(subtotal), eur(shipping)).amount,
      // An export is a supply at 0% (article 146 of the VAT Directive); reverse charge charges no VAT at all.
      vat: exported ? vatBreakdown(charged, shipping, 0) : [],
      reverseCharge: !exported,
      export: exported
    }
  }
  const charged = lines.map(line => ({ unitCents: line.unitCents, totalCents: multiplyMoney(eur(line.unitCents), line.quantity).amount, vatRate: chargedRate(line.vatCategory, options.country, options.oss, rates) }))
  const subtotal = total(charged.map(line => eur(line.totalCents)))
  const standard = chargedRate('standard', options.country, options.oss, rates)
  return {
    lines: charged,
    subtotalCents: subtotal,
    shippingCents,
    totalCents: addMoney(eur(subtotal), eur(shippingCents)).amount,
    vat: vatBreakdown(charged, shippingCents, standard),
    reverseCharge: false,
    export: false
  }
}
