/*
 * VAT for a Dutch shop selling to consumers (decision 0018). Prices are entered including VAT, with a VAT category per
 * product (standard, reduced: food, books…, or zero) whose rate is in `eu-vat.ts`. Only server code uses it: the cart is rendered by the
 * server, with the same numbers the checkout stores.
 * - VAT per rate is worked out from the amount including VAT: vat = round(gross × rate / (100 + rate)), half-up and exact (the SDK's money type, `shared/money.ts`).
 * - Other EU countries (One-Stop-Shop) and businesses (reverse charge): `eu-vat.ts`, decision 0018. Shipping: `../shared/shipping.ts`.
 * - Shipping follows the goods: on an order with several rates, its VAT is split in proportion to the goods at each
 *   rate (the Dutch tax office's rule for mixed orders). Without goods, shipping counts at the standard rate.
 */

import { addMoney, allocateMoney, sumMoney, vatInGross } from '@shadestack/plugin-sdk/shared'
import { eur, SHOP_CURRENCY } from '../shared/money.ts'

export interface VatLine {
  /** The rate charged: a product rate, or the delivery country's with One-Stop-Shop (5.5, 25.5…; decision 0018). */
  rate: number
  /** Goods and shipping at this rate, including VAT. */
  grossCents: number
  vatCents: number
}

/**
 * The VAT in an order, per rate (highest rate first; rates without an amount left out).
 * `lines`: each line's total including VAT and its rate. `shippingCents`: shipping including VAT, at `standardRate` when there are no goods.
 */
export function vatBreakdown(lines: readonly { totalCents: number, vatRate: number }[], shippingCents: number, standardRate: number): VatLine[] {
  const gross = new Map<number, number>()
  for (const line of lines) gross.set(line.vatRate, addMoney(eur(gross.get(line.vatRate) ?? 0), eur(line.totalCents)).amount)
  const goods = sumMoney([...gross.values()].map(eur), SHOP_CURRENCY).amount

  if (shippingCents > 0) {
    if (goods === 0) {
      gross.set(standardRate, addMoney(eur(gross.get(standardRate) ?? 0), eur(shippingCents)).amount)
    } else {
      // Split shipping by each rate's share of the goods; every share rounds half-up and the rate with the largest
      // share (then the highest rate) takes what rounding left, so the parts add up to the shipping.
      const rates = [...gross.keys()].sort((a, b) => (gross.get(b)! - gross.get(a)!) || b - a)
      const shares = allocateMoney(eur(shippingCents), rates.map(rate => gross.get(rate)!), { remainder: 'largest-weight' })
      rates.forEach((rate, at) => gross.set(rate, addMoney(eur(gross.get(rate)!), shares[at]!).amount))
    }
  }

  return [...gross]
    .filter(([, cents]) => cents > 0)
    .sort(([a], [b]) => b - a)
    .map(([rate, grossCents]) => ({ rate, grossCents, vatCents: vatInGross(eur(grossCents), rate).amount }))
}

/** All VAT in the breakdown. */
export const totalVat = (lines: readonly VatLine[]): number => sumMoney(lines.map(line => eur(line.vatCents)), SHOP_CURRENCY).amount
