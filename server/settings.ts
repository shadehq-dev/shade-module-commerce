import { getPluginSettings, readSiteSettings, textsIn, type ServiceContext } from '@shadestack/plugin-sdk/server'
import { formattingLocale } from '@shadestack/plugin-sdk/shared'
import type { ShopSettingValues } from '../shared/settings.ts'
import type { Seller } from './invoices.ts'

/**
 * The text for a page in `locale` (`nl`, `en-GB`…): its language's, else the site's default language's, else the
 * first. Language codes are compared without case and region.
 */
export function textFor(texts: readonly { language: string, text: string }[], locale: string | undefined, defaultLanguage: string): string {
  const code = (value: string | undefined) => value?.split('-')[0]?.trim().toLowerCase()
  return (texts.find(entry => code(entry.language) === code(locale)) ?? texts.find(entry => code(entry.language) === code(defaultLanguage)) ?? texts[0])?.text ?? ''
}

/** The language a page is in as `Intl` writes it (money, countries, dates): the page's `locale`, else the site's default language. */
export async function pageLocale(ctx: ServiceContext, locale: string | null | undefined): Promise<string> {
  return formattingLocale(locale?.trim() || (await readSiteSettings(ctx.db)).languages.default)
}

/** The terms text per language: the shop's own (*Terms text*), else the plugin's `cart.terms` in each of the site's languages. */
export async function termsTextsOf(ctx: ServiceContext, settings: { termsTexts: readonly { language: string, text: string }[] }): Promise<{ language: string, text: string }[]> {
  if (settings.termsTexts.length) return [...settings.termsTexts]
  return Object.entries(await textsIn(ctx, 'cart.terms')).map(([language, text]) => ({ language, text }))
}

/** The plugin's settings, typed and with their defaults (SHADE's `getPluginSettings`), in the shapes the shop uses. */
export async function shopSettings(ctx: ServiceContext) {
  const values = await getPluginSettings<ShopSettingValues>(ctx, 'commerce')
  return {
    shippingCents: values.shippingCents,
    /** The countries the shop ships to, in the setting's order (*Shipping countries*; the first is the cart's default). */
    shipsTo: [...new Set(values.shippingCountries.map(row => row.country))],
    /** Shipping to a country of its own, in cents, by country code (*Shipping countries* with an amount). */
    byCountry: Object.fromEntries(values.shippingCountries.flatMap(row => (row.cents === null || row.cents === undefined ? [] : [[row.country, row.cents]]))) as Record<string, number>,
    /** Surcharges from a parcel weight (*Shipping by weight*, decision 0017). */
    byWeight: values.shippingWeights.map(row => ({ fromGrams: row.fromGrams, cents: row.cents })).sort((a, b) => a.fromGrams - b.fromGrams),
    freeShippingFromCents: values.freeShippingFromCents,
    reservationMinutes: values.reservationMinutes,
    /** How long an order for an organisation waits for an approver before it lapses (M4d). */
    approvalHours: values.approvalHours,
    /** Slug of the page that shows the order's status, where Mollie sends the customer back. */
    confirmationPath: values.confirmationPath?.trim() || 'bestelling',
    notify: values.notify,
    /** Checkout needs the customer to accept the terms (decision 11). */
    requireTerms: values.requireTerms,
    /** The terms text per language the shop set (*Terms text*; none: `termsTextsOf` gives the plugin's own): the only texts checkout keeps. */
    termsTexts: values.termsTexts,
    /** One-Stop-Shop: VAT at the delivery country's rate for consumers in other EU countries (decision 0017). */
    oss: values.oss,
    /** Businesses in other EU countries with a VAT number buy without VAT (reverse charge, decision 0017). */
    businessCustomers: values.businessCustomers,
    /** Who sells, on the invoices: the KvK and VAT numbers (the name and address are the main location's). */
    seller: {
      kvkNumber: (values.kvkNumber ?? '').trim(),
      vatNumber: (values.sellerVatNumber ?? '').trim()
    } satisfies Seller
  }
}
