import { describe, expect, it } from 'vitest'
import { shippingFor } from '../../shared/shipping.ts'

describe('shipping', () => {
  it('gives free shipping from the threshold, never when it is 0', () => {
    expect(shippingFor(4999, { shippingCents: 495, freeShippingFromCents: 5000 })).toBe(495)
    expect(shippingFor(5000, { shippingCents: 495, freeShippingFromCents: 5000 })).toBe(0)
    // A country of its own pays its own amount, others the shop's; free shipping applies everywhere.
    const byCountry = { shippingCents: 495, freeShippingFromCents: 5000, byCountry: { BE: 995 } }
    expect(shippingFor(1000, byCountry, 'BE')).toBe(995)
    expect(shippingFor(1000, byCountry, 'NL')).toBe(495)
    expect(shippingFor(6000, byCountry, 'BE')).toBe(0)
    expect(shippingFor(99999, { shippingCents: 495, freeShippingFromCents: 0 })).toBe(495)
  })

  it('adds the surcharge of the heaviest weight band the parcel reaches (decision 0017)', () => {
    const shop = { shippingCents: 495, freeShippingFromCents: 10000, byCountry: { BE: 995 }, byWeight: [{ fromGrams: 10000, cents: 1000 }, { fromGrams: 2000, cents: 300 }] }
    expect(shippingFor(1000, shop, 'NL', 1999)).toBe(495)
    expect(shippingFor(1000, shop, 'NL', 2000)).toBe(795)
    expect(shippingFor(1000, shop, 'BE', 12000)).toBe(1995)
    // Free shipping still wins; no weight (or no bands) changes nothing.
    expect(shippingFor(10000, shop, 'BE', 12000)).toBe(0)
    expect(shippingFor(1000, shop, 'NL')).toBe(495)
    expect(shippingFor(1000, { shippingCents: 495, freeShippingFromCents: 0 }, 'NL', 50000)).toBe(495)
  })
})
