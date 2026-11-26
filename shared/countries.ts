import { EU_COUNTRIES } from '@shadestack/plugin-sdk/shared'

/*
 * The countries a shop ships to (K3, 17 November 2026). SHADE's locations know every country and the EU's 27 member
 * states (decision 0002 point 21.3); VAT knows their rates and VAT number formats (`server/eu-vat.ts`), and the *VAT
 * rates* settings list them all.
 * - A shop ships to the countries in its *Shipping countries* setting, chosen from `SHIPPING_COUNTRY_CHOICES`: the 27
 *   and a few countries outside the EU, which are exports at 0% VAT (decision 0017).
 * Browser-safe: the settings form, the order screen and the schemas use it.
 */

export { EU_COUNTRIES, isEuCountry, type EuCountry } from '@shadestack/plugin-sdk/shared'

/** Countries outside the EU a shop may ship to: exports, charged without VAT. */
export const EXPORT_COUNTRIES = ['GB', 'CH', 'NO', 'IS', 'LI', 'US', 'CA', 'AU'] as const

/** The countries a shop may choose to ship to. */
export const SHIPPING_COUNTRY_CHOICES = [...EU_COUNTRIES, ...EXPORT_COUNTRIES] as const
export type ShippingCountry = (typeof SHIPPING_COUNTRY_CHOICES)[number]

/** The *Shipping countries* setting until the shop changes it: the 14 the shop shipped to before it was a setting. */
export const DEFAULT_SHIPPING_COUNTRIES: readonly ShippingCountry[] = ['NL', 'BE', 'DE', 'FR', 'LU', 'AT', 'ES', 'IT', 'DK', 'SE', 'FI', 'IE', 'PT', 'PL']

