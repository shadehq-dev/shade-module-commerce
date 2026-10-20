/*
 * VAT for a Dutch shop selling to consumers (decision 0018). Prices are entered including VAT, with a rate per
 * product: 21% (standard), 9% (reduced: food, books…) or 0%. Browser-safe: the cart shows the same numbers the
 * checkout stores.
 * - VAT per rate is worked out from the amount including VAT: vat = round(gross × rate / (100 + rate)).
 * - Other EU countries (One-Stop-Shop) and businesses (reverse charge): `eu-vat.ts`, decision 0018.
 * - Shipping follows the goods: on an order with several rates, its VAT is split in proportion to the goods at each
 *   rate (the Dutch tax office's rule for mixed orders). Without goods, shipping counts at the standard rate.
 */

export const VAT_RATES = [21, 9, 0] as const
export type VatRate = (typeof VAT_RATES)[number]
export const STANDARD_VAT_RATE: VatRate = 21

/** A stored or entered rate as a known VAT rate; anything else counts as the standard rate. */
export function toVatRate(value: unknown): VatRate {
  if (value === null || value === undefined || value === '') return STANDARD_VAT_RATE
  const rate = Number(value)
  return (VAT_RATES as readonly number[]).includes(rate) ? rate as VatRate : STANDARD_VAT_RATE
}

export interface VatLine {
  /** The rate charged: a product rate, or the delivery country's with One-Stop-Shop (5.5, 25.5…; decision 0018). */
  rate: number
  /** Goods and shipping at this rate, including VAT. */
  grossCents: number
  vatCents: number
}

/** A weight band (the shop's *Shipping by weight*): from this parcel weight, this much on top of the shipping. */
export interface WeightBand {
  fromGrams: number
  cents: number
}

/**
 * Shipping for an order (decision 0018): free from `freeShippingFromCents` (0 = never free); otherwise the country's
 * own amount (*Shipping per country*) or the shop's one amount, plus the surcharge of the heaviest weight band the
 * parcel reaches (*Shipping by weight*; none below the lightest band).
 */
export function shippingFor(
  subtotalCents: number,
  settings: { shippingCents: number, freeShippingFromCents: number, byCountry?: Record<string, number>, byWeight?: readonly WeightBand[] },
  country?: string,
  weightGrams = 0
): number {
  if (settings.freeShippingFromCents > 0 && subtotalCents >= settings.freeShippingFromCents) return 0
  const base = (country ? settings.byCountry?.[country] : undefined) ?? settings.shippingCents
  const band = (settings.byWeight ?? []).filter(entry => weightGrams >= entry.fromGrams).sort((a, b) => b.fromGrams - a.fromGrams)[0]
  return base + (band?.cents ?? 0)
}

/**
 * The VAT in an order, per rate (highest rate first; rates without an amount left out).
 * `lines`: each line's total including VAT and its rate. `shippingCents`: shipping including VAT.
 */
export function vatBreakdown(lines: readonly { totalCents: number, vatRate: number }[], shippingCents: number, standardRate: number = STANDARD_VAT_RATE): VatLine[] {
  const gross = new Map<number, number>()
  for (const line of lines) gross.set(line.vatRate, (gross.get(line.vatRate) ?? 0) + line.totalCents)
  const goods = [...gross.values()].reduce((sum, value) => sum + value, 0)

  if (shippingCents > 0) {
    if (goods === 0) {
      gross.set(standardRate, (gross.get(standardRate) ?? 0) + shippingCents)
    } else {
      // Split shipping by each rate's share of the goods; the rounding remainder goes to the largest share.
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

  return [...gross]
    .filter(([, cents]) => cents > 0)
    .sort(([a], [b]) => b - a)
    .map(([rate, grossCents]) => ({ rate, grossCents, vatCents: Math.round(grossCents * rate / (100 + rate)) }))
}

/** All VAT in the breakdown. */
export const totalVat = (lines: readonly VatLine[]): number => lines.reduce((sum, line) => sum + line.vatCents, 0)
