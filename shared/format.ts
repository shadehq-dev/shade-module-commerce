/*
 * How the shop writes money and VAT rates, in the cart, the emails, the invoice and the admin. Browser-safe: plain
 * `Intl`, no server imports.
 */

/** The locale a page's language writes money in: Dutch by default. */
export const languageOf = (locale: string | undefined): string => (!locale || locale.startsWith('nl') ? 'nl-NL' : locale.startsWith('en') ? 'en-GB' : locale)

/** An amount in euro cents in the locale's way: `1250` is `€ 12,50` in `nl-NL`. */
export const formatMoney = (cents: number, locale: string): string =>
  new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(cents / 100)

/** A VAT rate with its percent sign, to one decimal at most (the invoice's way): `21%`, `5,5%` in `nl-NL`. */
export const formatVatRate = (rate: number, locale: string): string =>
  `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(rate)}%`
