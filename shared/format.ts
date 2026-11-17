/*
 * How the shop writes VAT rates, and the locale a page's language writes money in (an amount itself is the SDK's
 * `formatMoney` of the shop's money, `eur`), in the cart, the emails, the invoice and the admin. Browser-safe: plain
 * `Intl`, no server imports.
 */

/** The locale a page's language writes money in: Dutch by default. */
export const languageOf = (locale: string | undefined): string => (!locale || locale.startsWith('nl') ? 'nl-NL' : locale.startsWith('en') ? 'en-GB' : locale)

/** A VAT rate with its percent sign, to one decimal at most (the invoice's way): `21%`, `5,5%` in `nl-NL`. */
export const formatVatRate = (rate: number, locale: string): string =>
  `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(rate)}%`
