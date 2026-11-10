import { getPluginSettings, type ServiceContext } from '@shadestack/plugin-sdk/server'
import type { ShopSettingValues } from '../shared/settings.ts'
import type { Seller } from './invoices.ts'

/** The plugin's settings, typed and with their defaults (SHADE's `getPluginSettings`), in the shapes the shop uses. */
export async function shopSettings(ctx: ServiceContext) {
  const values = await getPluginSettings<ShopSettingValues>(ctx, 'commerce')
  return {
    shippingCents: values.shippingCents,
    /** Shipping to a country of its own, in cents, by country code (*Shipping per country*). */
    byCountry: Object.fromEntries(values.shippingCountries.map(row => [row.country, row.cents])) as Record<string, number>,
    /** Surcharges from a parcel weight (*Shipping by weight*, decision 0018). */
    byWeight: values.shippingWeights.map(row => ({ fromGrams: row.fromGrams, cents: row.cents })).sort((a, b) => a.fromGrams - b.fromGrams),
    freeShippingFromCents: values.freeShippingFromCents,
    reservationMinutes: values.reservationMinutes,
    /** Slug of the page that shows the order's status, where Mollie sends the customer back. */
    confirmationPath: values.confirmationPath?.trim() || 'bestelling',
    notify: values.notify,
    /** Checkout needs the customer to accept the terms (decision 11). */
    requireTerms: values.requireTerms,
    /** One-Stop-Shop: VAT at the delivery country's rate for consumers in other EU countries (decision 0018). */
    oss: values.oss,
    /** Businesses in other EU countries with a VAT number buy without VAT (reverse charge, decision 0018). */
    businessCustomers: values.businessCustomers,
    /** Who sells, on the invoices: name and address lines, KvK and VAT numbers. */
    seller: {
      lines: (values.invoiceSeller ?? '').split('\n').map(line => line.trim()).filter(Boolean),
      kvkNumber: (values.kvkNumber ?? '').trim(),
      vatNumber: (values.sellerVatNumber ?? '').trim()
    } satisfies Seller
  }
}
