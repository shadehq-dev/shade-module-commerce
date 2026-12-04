/*
 * Track-and-trace (SH3): the carrier and tracking number an order was shipped with. The carriers below are the ones the
 * shop links to; any other carrier is shown by name with its number, without a link. A link is only ever built here
 * from a fixed https address and the (validated, encoded) number: never from an address someone typed. Browser-safe.
 */

/** A carrier the shop links to: its name as shown, and its tracking page for a parcel. */
interface KnownCarrier {
  name: string
  url: (number: string, address: { postalCode: string, country: string }) => string
}

/** The carriers with a tracking page, by the names the team and carrier modules use (matched case-blind). */
export const KNOWN_CARRIERS: readonly KnownCarrier[] = [
  // PostNL's page asks for the destination's country and postcode with the barcode.
  { name: 'PostNL', url: (number, address) => `https://jouw.postnl.nl/track-and-trace/${encodeURIComponent(`${number}-${address.country}-${address.postalCode.replace(/\s+/g, '').toUpperCase()}`)}` },
  { name: 'DHL', url: number => `https://www.dhl.com/nl-en/home/tracking.html?tracking-id=${encodeURIComponent(number)}&submit=1` },
  { name: 'DPD', url: number => `https://tracking.dpd.de/status/nl_NL/parcel/${encodeURIComponent(number)}` },
  { name: 'UPS', url: number => `https://www.ups.com/track?tracknum=${encodeURIComponent(number)}` },
  { name: 'GLS', url: number => `https://gls-group.com/NL/nl/pakket-volgen?match=${encodeURIComponent(number)}` }
]

/** The known carrier by this name, case-blind; undefined for any other. */
export function knownCarrier(name: string): KnownCarrier | undefined {
  const key = name.trim().toLowerCase()
  return KNOWN_CARRIERS.find(carrier => carrier.name.toLowerCase() === key)
}

/** An order's shipment as its customer sees it: the carrier, the number, and the carrier's tracking page when known. */
export interface Tracking {
  carrier: string
  number: string
  url: string | null
}

/** The shipment of an order with a tracking number, or null without one. */
export function trackingOf(order: { carrier: string | null, trackingNumber: string | null, shippingAddress: { postalCode: string, country: string } }): Tracking | null {
  if (!order.carrier || !order.trackingNumber) return null
  const known = knownCarrier(order.carrier)
  return { carrier: known?.name ?? order.carrier, number: order.trackingNumber, url: known ? known.url(order.trackingNumber, order.shippingAddress) : null }
}
