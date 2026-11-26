/*
 * What shipping costs (decision 0017): the amounts are the shop's settings, so this is plain arithmetic over them.
 * Browser-safe, though only the server's cart and checkout call it today.
 */

import { addMoney } from '@shadestack/plugin-sdk/shared'
import { eur } from './money.ts'

/** A weight band (the shop's *Shipping by weight*): from this parcel weight, this much on top of the shipping. */
export interface WeightBand {
  fromGrams: number
  cents: number
}

/**
 * Shipping for an order (decision 0017): free from `freeShippingFromCents` (0 = never free); otherwise the country's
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
  return addMoney(eur(base), eur(band?.cents ?? 0)).amount
}
