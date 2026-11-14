import { eq } from 'drizzle-orm'
import { type ServiceContext } from '@shadestack/plugin-sdk/server'
import {
  createEntry,
  publishEntry,
  tables,
  updatePaymentSettings
} from '@shadestack/plugin-sdk/testing'
import { commerceStock } from '../server/commerce.sql.ts'

const text = (value: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }] })

/**
 * The site tests' content (SHADE's site-server.ts runs it once the API has loaded this package, so its tables exist;
 * the plugin is on): its settings (the terms asked, the order page where the payment provider sends customers back),
 * payments with a test key (SHADE's tests run a local stand-in for Mollie), two products with stock, and the products'
 * page template at /winkel/<slug> with the Add to cart starter bound to the product. The website plugin's site seed,
 * run first, added this plugin's starters and put each on a page of its own (/commerce-product-grid, /commerce-cart,
 * /commerce-order-status).
 */
export async function seedSite(ctx: ServiceContext): Promise<void> {
  await updatePaymentSettings(ctx, { provider: 'mollie', mollieApiKey: `test_${'e2e'.repeat(10)}` })
  await ctx.db.update(tables.plugins).set({ settings: { shippingCents: 495, reservationMinutes: 30, confirmationPath: 'commerce-order-status', notify: [], requireTerms: true, shippingWeights: [{ fromGrams: 5000, cents: 300 }] } }).where(eq(tables.plugins.name, 'commerce'))
  const mug = await createEntry(ctx, 'commerce-products', { data: { title: 'Mok', slug: 'mok', description: text('Een stevige mok.'), variants: [{ sku: 'MOK', label: '', priceCents: 1250, trackStock: true }] } })
  await publishEntry(ctx, 'commerce-products', mug.id, {})
  const poster = await createEntry(ctx, 'commerce-products', { data: { title: 'Poster', slug: 'poster', variants: [{ sku: 'POS-S', label: 'Klein', priceCents: 1500 }, { sku: 'POS-L', label: 'Groot', priceCents: 2500, weightGrams: 2000 }] } })
  await publishEntry(ctx, 'commerce-products', poster.id, {})
  // Publishing the mug made its stock row (tracked SKUs get one); set what is on hand.
  await ctx.db.insert(commerceStock).values({ sku: 'MOK', onHand: 5, reserved: 0 }).onConflictDoUpdate({ target: commerceStock.sku, set: { onHand: 5, reserved: 0 } })

  // Each product's page: its title, and Add to cart for it (its `product` bound to the product's slug).
  const template = await createEntry(ctx, 'website-pages', { data: {
    title: 'Product',
    slug: 'sjabloon-product',
    templateFor: 'commerce-products',
    itemPath: 'winkel',
    content: { version: 2, nodes: [
      { id: 'product-title', type: 'element', tag: 'h1', children: [{ id: 'product-title-text', type: 'text', value: { kind: 'binding', expression: { type: 'path', root: 'entry', keys: ['title'] } } }] },
      { id: 'product-add', type: 'component', component: 'commerce-add-to-cart', props: {
        product: { kind: 'binding', expression: { type: 'path', root: 'entry', keys: ['slug'] } },
        buttonLabel: { kind: 'literal', value: { nl: 'In winkelwagen', en: 'Add to cart' } },
        addedText: { kind: 'literal', value: { nl: 'Toegevoegd.', en: 'Added.' } },
        cartPage: { kind: 'literal', value: { kind: 'url', url: '/commerce-cart' } }
      } }
    ] }
  } })
  await publishEntry(ctx, 'website-pages', template.id, {})
}
