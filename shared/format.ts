/*
 * How the shop writes VAT rates (an amount itself is the SDK's `formatMoney` of the shop's money, `eur`; the locale a
 * page's language writes it in is the SDK's `formattingLocale`), in the cart, the emails, the invoice and the admin. Browser-safe: plain
 * `Intl`, no server imports.
 */

/** A VAT rate with its percent sign, to one decimal at most (SHADE's tax part): `21%`, `5,5%` in `nl-NL`. */
export { formatVatRate } from '@shadestack/module-sdk/shared'
