import { addMoney, chargedRate as chargedRateIn, isReverseCharge as reverseChargeOf, isExport, multiplyMoney, netOfGross, scaleMoney, sumMoney, type EuCountry, type Money, type VatCategory, type VatRateTable } from '@shadestack/plugin-sdk/shared'
import { eur, SHOP_CURRENCY } from '../shared/money.ts'
import { vatBreakdown, type VatLine } from './vat.ts'

/*
 * EU VAT for a Dutch shop (decision 0017), on SHADE's tax part (decision 0002 point 21.6: the categories, the dated
 * rates of the EU's 27, VAT numbers, reverse charge and exports). What stays here is the shop's own: its home country,
 * its settings and how an order is priced. Only server code uses it: the cart is rendered by the server, with what the
 * checkout stores.
 * - Prices are entered including Dutch VAT, with a VAT category per product (standard, reduced or zero), and a
 *   consumer pays the same price in every EU country.
 * - **One-Stop-Shop** (the shop's *Charge the customer's country VAT* setting): the VAT in that price follows the
 *   delivery country's rate for the product's category.
 * - **Reverse charge** (the shop's *Sell to businesses* setting): an EU business outside the Netherlands with a VAT
 *   number of its country pays the price without Dutch VAT, and no VAT is charged; the order and the emails say so.
 * - **Export**: a delivery outside the EU pays the price without Dutch VAT, at 0%.
 * The rates in force are the defaults or the shop's own (`vat-rates.ts`).
 */

export const HOME_COUNTRY: EuCountry = 'NL'

export { EU_VAT_RATES, EU_VAT_RATES_AS_OF, isVatNumberOf, normalizeVatNumber, toVatCategory, VAT_CATEGORIES, VAT_KINDS, type VatCategory, type VatKind, type VatRateTable } from '@shadestack/plugin-sdk/shared'

/** The rate charged for a product of this category: the Dutch one, or with One-Stop-Shop an EU delivery country's. */
export const chargedRate = (category: VatCategory, country: string, oss: boolean, rates: VatRateTable): number =>
  chargedRateIn(category, { home: HOME_COUNTRY, country, oss, rates })

/** Reverse charge applies: the shop sells to businesses, the business is in another EU country, its number fits. */
export function isReverseCharge(settings: { businessCustomers: boolean }, country: string, vatNumber: string | undefined): boolean {
  return settings.businessCustomers && reverseChargeOf({ home: HOME_COUNTRY, country, vatNumber })
}

/** Without Dutch VAT: `gross − round(gross × rate / (100 + rate))`. */
export const withoutVat = (grossCents: number, rate: number): number => netOfGross(eur(grossCents), rate).amount

/** What the goods cost including VAT: each line's unit price (including Dutch VAT) times its quantity. */
export const goodsGross = (lines: readonly { unitCents: number, quantity: number }[]): number =>
  sumMoney(lines.map(line => multiplyMoney(eur(line.unitCents), line.quantity)), SHOP_CURRENCY).amount

const total = (list: readonly Money[]): number => sumMoney(list, SHOP_CURRENCY).amount

export interface ChargedOrder {
  /**
   * Each line as charged: the unit price (without VAT when reverse-charged or exported), what its discounts take off
   * (the same way) and the rate charged. The line is charged `totalCents − discountCents`.
   */
  lines: { unitCents: number, totalCents: number, discountCents: number, vatRate: number }[]
  subtotalCents: number
  shippingCents: number
  totalCents: number
  vat: VatLine[]
  reverseCharge: boolean
  /** Delivered outside the EU: charged without Dutch VAT, at 0%. */
  export: boolean
}

/**
 * What an order charges, from its lines (unit price including Dutch VAT, quantity, the product's VAT category, what its
 * discounts take off the price including VAT) and shipping including VAT: in the delivery country's VAT with
 * One-Stop-Shop; without VAT when reverse-charged (no VAT lines) or exported outside the EU (one line at 0%). Shipping
 * without VAT goes in the same proportion as the goods (the standard rate when there are none). VAT is worked out on
 * what is charged, after the discounts (SH1; VAT Directive article 79).
 */
export function chargeOrder(
  lines: readonly { unitCents: number, quantity: number, vatCategory: VatCategory, discountCents?: number }[],
  shippingCents: number,
  options: { country: string, oss: boolean, reverseCharge: boolean, rates: VatRateTable }
): ChargedOrder {
  const { rates } = options
  const exported = isExport(options.country)
  if (options.reverseCharge || exported) {
    // The Dutch VAT in force is what is inside the price, and what comes off it.
    const charged = lines.map((line) => {
      const rate = chargedRate(line.vatCategory, HOME_COUNTRY, false, rates)
      const unit = withoutVat(line.unitCents, rate)
      const totalCents = multiplyMoney(eur(unit), line.quantity).amount
      // The discount without VAT is what it takes off the line without VAT: the line's price less the discount, without VAT.
      const off = line.discountCents ?? 0
      const discountCents = off ? Math.min(totalCents, Math.max(0, totalCents - withoutVat(multiplyMoney(eur(line.unitCents), line.quantity).amount - off, rate))) : 0
      return { unitCents: unit, totalCents, discountCents, vatRate: 0 }
    })
    const gross = goodsGross(lines) - lines.reduce((sum, line) => sum + (line.discountCents ?? 0), 0)
    const subtotal = total(charged.map(line => eur(line.totalCents - line.discountCents)))
    const shipping = shippingCents === 0 ? 0 : gross ? scaleMoney(eur(shippingCents), subtotal, gross).amount : withoutVat(shippingCents, rates[HOME_COUNTRY].standard)
    return {
      lines: charged,
      subtotalCents: subtotal,
      shippingCents: shipping,
      totalCents: addMoney(eur(subtotal), eur(shipping)).amount,
      // An export is a supply at 0% (article 146 of the VAT Directive); reverse charge charges no VAT at all.
      vat: exported ? vatBreakdown(charged.map(line => ({ totalCents: line.totalCents - line.discountCents, vatRate: 0 })), shipping, 0) : [],
      reverseCharge: !exported,
      export: exported
    }
  }
  const charged = lines.map(line => ({ unitCents: line.unitCents, totalCents: multiplyMoney(eur(line.unitCents), line.quantity).amount, discountCents: line.discountCents ?? 0, vatRate: chargedRate(line.vatCategory, options.country, options.oss, rates) }))
  const subtotal = total(charged.map(line => eur(line.totalCents - line.discountCents)))
  const standard = chargedRate('standard', options.country, options.oss, rates)
  return {
    lines: charged,
    subtotalCents: subtotal,
    shippingCents,
    totalCents: addMoney(eur(subtotal), eur(shippingCents)).amount,
    vat: vatBreakdown(charged.map(line => ({ totalCents: line.totalCents - line.discountCents, vatRate: line.vatRate })), shippingCents, standard),
    reverseCharge: false,
    export: false
  }
}
