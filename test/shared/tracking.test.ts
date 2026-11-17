import { describe, expect, it } from 'vitest'
import { TrackingInput, UpdateOrderStatusInput } from '../../shared/schema.ts'
import { KNOWN_CARRIERS, knownCarrier, trackingOf } from '../../shared/tracking.ts'

const address = { postalCode: '1011 ab', country: 'NL' }

describe('tracking (SH3)', () => {
  it('links a known carrier, whatever its case, to its https tracking page', () => {
    expect(trackingOf({ carrier: 'postnl', trackingNumber: '3SABCD1234567', shippingAddress: address })).toEqual({
      carrier: 'PostNL',
      number: '3SABCD1234567',
      url: 'https://jouw.postnl.nl/track-and-trace/3SABCD1234567-NL-1011AB'
    })
    expect(trackingOf({ carrier: 'UPS', trackingNumber: '1Z999AA10123456784', shippingAddress: address })?.url).toBe('https://www.ups.com/track?tracknum=1Z999AA10123456784')
    for (const carrier of KNOWN_CARRIERS) expect(carrier.url('ABC123', address)).toMatch(/^https:\/\/[a-z.-]+\//)
  })

  it('shows another carrier by name without a link, and nothing without a number', () => {
    expect(trackingOf({ carrier: 'Fietskoerier Amsterdam', trackingNumber: 'FK-0042', shippingAddress: address })).toEqual({ carrier: 'Fietskoerier Amsterdam', number: 'FK-0042', url: null })
    expect(knownCarrier('Fietskoerier')).toBeUndefined()
    expect(trackingOf({ carrier: null, trackingNumber: null, shippingAddress: address })).toBeNull()
  })

  it('accepts a tracking number loosely, without spaces, and refuses anything that is not one', () => {
    expect(TrackingInput.parse({ carrier: ' DHL ', trackingNumber: ' JVGL 0612 3456 ' })).toEqual({ carrier: 'DHL', trackingNumber: 'JVGL06123456' })
    for (const trackingNumber of ['abc', 'x'.repeat(41), '<script>', 'javascript:alert(1)', 'https://evil.example/', '12/34']) {
      expect(TrackingInput.safeParse({ carrier: 'DHL', trackingNumber }).success).toBe(false)
    }
    for (const carrier of ['<b>DHL</b>', 'D', 'https://evil.example', 'x'.repeat(41)]) {
      expect(TrackingInput.safeParse({ carrier, trackingNumber: 'ABC123' }).success).toBe(false)
    }
  })

  it('takes the carrier and the number together, and only when marking an order shipped', () => {
    expect(UpdateOrderStatusInput.safeParse({ status: 'fulfilled' }).success).toBe(true)
    expect(UpdateOrderStatusInput.safeParse({ status: 'fulfilled', carrier: 'GLS', trackingNumber: 'ABC123' }).success).toBe(true)
    expect(UpdateOrderStatusInput.safeParse({ status: 'fulfilled', carrier: 'GLS' }).success).toBe(false)
    expect(UpdateOrderStatusInput.safeParse({ status: 'fulfilled', trackingNumber: 'ABC123' }).success).toBe(false)
    expect(UpdateOrderStatusInput.safeParse({ status: 'cancelled', carrier: 'GLS', trackingNumber: 'ABC123' }).success).toBe(false)
  })
})
