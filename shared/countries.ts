/*
 * The countries commerce knows (ISO 3166-1 alpha-2), apart from the ones a shop ships to (K3, 17 November 2026):
 * - VAT knows the 27 EU member states (`EU_COUNTRIES`), whichever of them the shop ships to: their rates and VAT number
 *   formats are in `server/eu-vat.ts`, and the *VAT rates* settings list them all.
 * - A shop ships to the countries in its *Shipping countries* setting, chosen from `SHIPPING_COUNTRY_CHOICES`: the 27
 *   and a few countries outside the EU, which are exports at 0% VAT (decision 0018).
 * Browser-safe: the settings form, the order screen and the schemas use it.
 */

export const EU_COUNTRIES = [
  'AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT',
  'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK'
] as const
export type EuCountry = (typeof EU_COUNTRIES)[number]

/** Countries outside the EU a shop may ship to: exports, charged without VAT. */
export const EXPORT_COUNTRIES = ['GB', 'CH', 'NO', 'IS', 'LI', 'US', 'CA', 'AU'] as const

/** The countries a shop may choose to ship to. */
export const SHIPPING_COUNTRY_CHOICES = [...EU_COUNTRIES, ...EXPORT_COUNTRIES] as const
export type ShippingCountry = (typeof SHIPPING_COUNTRY_CHOICES)[number]

/** The *Shipping countries* setting until the shop changes it: the 14 the shop shipped to before it was a setting. */
export const DEFAULT_SHIPPING_COUNTRIES: readonly ShippingCountry[] = ['NL', 'BE', 'DE', 'FR', 'LU', 'AT', 'ES', 'IT', 'DK', 'SE', 'FI', 'IE', 'PT', 'PL']

export const isEuCountry = (country: string): country is EuCountry => (EU_COUNTRIES as readonly string[]).includes(country)
