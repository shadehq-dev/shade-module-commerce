import { eq } from 'drizzle-orm'
import { type ServiceContext } from '@shadestack/plugin-sdk/server'
import {
  createEntry,
  publishEntry,
  tables,
  updatePaymentSettings
} from '@shadestack/plugin-sdk/testing'
import { commerceStock } from '../server/commerce.sql'

const text = (value: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }] })

/**
 * The site tests' content (SHADE's site-server.ts runs it once the API has loaded this package, so its tables exist;
 * the plugin is on): its settings, payments with a test key (SHADE's tests run a local stand-in for Mollie), two
 * products with stock, product pages at /winkel/<slug>, the shop page, the cart and the order page.
 */
export async function seedSite(ctx: ServiceContext): Promise<void> {
  await updatePaymentSettings(ctx, { provider: 'mollie', mollieApiKey: `test_${'e2e'.repeat(10)}` })
  await ctx.db.update(tables.plugins).set({ settings: { shippingCents: 495, reservationMinutes: 30, confirmationPath: 'bestelling', notify: '', shippingWeights: [{ fromGrams: 5000, cents: 300 }] } }).where(eq(tables.plugins.name, 'commerce'))
  const mug = await createEntry(ctx, 'commerce-products', { data: { title: 'Mok', slug: 'mok', description: text('Een stevige mok.'), variants: [{ sku: 'MOK', label: '', priceCents: 1250, trackStock: true }] } })
  await publishEntry(ctx, 'commerce-products', mug.id, {})
  const poster = await createEntry(ctx, 'commerce-products', { data: { title: 'Poster', slug: 'poster', variants: [{ sku: 'POS-S', label: 'Klein', priceCents: 1500 }, { sku: 'POS-L', label: 'Groot', priceCents: 2500, weightGrams: 2000 }] } })
  await publishEntry(ctx, 'commerce-products', poster.id, {})
  const productTemplate = await createEntry(ctx, 'website-pages', { data: { title: 'Product', slug: 'sjabloon-product', templateFor: 'commerce-products', itemPath: 'winkel', content: [
    { id: 'product-title', type: 'hero', variant: 'centered', props: { eyebrow: '', headline: { bind: 'title' }, subheadline: '', image: null, primaryLabel: '', primaryLink: null, secondaryLabel: '', secondaryLink: null } },
    { id: 'product-buy', type: 'commerce.add-to-cart', variant: 'default', props: { variants: { bind: 'variants' }, buttonLabel: 'In winkelwagen', addedText: 'Toegevoegd.' } }
  ] } })
  await publishEntry(ctx, 'website-pages', productTemplate.id, {})
  const shopPages = [
    { title: 'Winkel', slug: 'winkel', noindex: false, block: { id: 'products', type: 'commerce.product-grid', variant: 'cards', props: { source: 'commerce.products', parameters: { sort: 'price', limit: 12, category: null }, show: [{ field: 'title', label: '' }, { field: 'price', label: '' }], columns: '3', buttonLabel: 'In winkelwagen', viewLabel: 'Bekijken', empty: '' } } },
    { title: 'Winkelwagen', slug: 'winkelwagen', noindex: true, block: { id: 'cart', type: 'commerce.cart', variant: 'default', props: { headline: 'Je winkelwagen', emptyText: 'Je winkelwagen is leeg.', checkoutLabel: 'Afrekenen', termsLabel: 'Ik ga akkoord met de algemene voorwaarden.' } } },
    { title: 'Bestelling', slug: 'bestelling', noindex: true, block: { id: 'status', type: 'commerce.order-status', variant: 'default', props: { paidText: 'Bedankt, je bestelling is betaald.', pendingText: 'We wachten op je betaling…', failedText: 'De betaling is niet gelukt.' } } }
  ]
  for (const shopPage of shopPages) {
    const created = await createEntry(ctx, 'website-pages', { data: { title: shopPage.title, slug: shopPage.slug, seo: { noindex: shopPage.noindex }, content: [shopPage.block] } })
    await publishEntry(ctx, 'website-pages', created.id, {})
  }
  await ctx.db.insert(commerceStock).values({ sku: 'MOK', onHand: 5, reserved: 0 })
}
