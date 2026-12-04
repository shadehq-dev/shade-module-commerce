import { eq } from 'drizzle-orm'
import { findOrAddContact, type ServiceContext } from '@shadestack/module-sdk/server'
import {
  createEntry,
  publishEntry,
  tables,
  setModuleSettings,
  grantCapability
} from '@shadestack/module-sdk/testing'
import { commerceOrders, commerceStock } from '../server/commerce.sql.ts'

/** Ann's (SHADE's site visitor's) shipped order, placed as a guest (site/my-orders.spec.ts). */
export const ANNS_ORDER = { id: '5b2e8c1a-7d3f-4a6b-9c0e-2f4a6b8c0d1e', number: '2026-900001', email: 'ann@voorbeeld.test' }

const text = (value: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: value }] }] })

/**
 * The site tests' content (SHADE's site-server.ts runs it once the API has loaded this package, so its tables exist;
 * the module is on): its settings (the terms asked, the order page where the payment provider sends customers back),
 * the payments module's test key, two products with stock, and the products'
 * page template at /winkel/<slug> with the Add to cart starter bound to the product. The website module's site seed,
 * run first, added this module's starters and put each on a page of its own (/commerce-product-grid, /commerce-cart,
 * /commerce-order-status, /commerce-my-orders, and My orders on /account too). Ann, SHADE's site visitor, has a shipped
 * order, and the optional accounts capability is on, as an admin switches it on the Modules page.
 */
export async function seedSite(ctx: ServiceContext): Promise<void> {
  // The payments module's key (its secret setting, sealed with the API's vault as the Modules page seals it) and its network.
  await ctx.db.update(tables.modules).set({ secrets: { mollieApiKey: ctx.vault!.seal(`test_${'e2e'.repeat(10)}`) } } as never).where(eq(tables.modules.name, 'payments'))
  await grantCapability(ctx.db, 'payments', 'network', { hosts: ['api.mollie.com'] })
  await setModuleSettings(ctx.db, 'commerce', { shippingCents: 495, reservationMinutes: 30, confirmationPath: 'commerce-order-status', notify: [], requireTerms: true, shippingWeights: [{ fromGrams: 5000, cents: 300 }] })
  const mug = await createEntry(ctx, 'commerce-products', { data: { title: 'Mok', slug: 'mok', description: text('Een stevige mok.'), variants: [{ sku: 'MOK', label: '', priceCents: 1250, trackStock: true }] } })
  await publishEntry(ctx, 'commerce-products', mug.id, {})
  const poster = await createEntry(ctx, 'commerce-products', { data: { title: 'Poster', slug: 'poster', variants: [{ sku: 'POS-S', label: 'Klein', priceCents: 1500 }, { sku: 'POS-L', label: 'Groot', priceCents: 2500, weightGrams: 2000 }] } })
  await publishEntry(ctx, 'commerce-products', poster.id, {})
  // Publishing the mug made its stock row (tracked SKUs get one); set what is on hand.
  await ctx.db.insert(commerceStock).values({ sku: 'MOK', onHand: 5 }).onConflictDoUpdate({ target: commerceStock.sku, set: { onHand: 5 } })

  // A visitor's own orders answer only while the accounts capability is on.
  await grantCapability(ctx.db, 'commerce', 'accounts')
  const placed = new Date(Date.now() - 7 * 86_400_000)
  const { email, ...annsOrder } = ANNS_ORDER
  await ctx.db.insert(commerceOrders).values({ ...annsOrder, contactId: await findOrAddContact(ctx, { email }), status: 'fulfilled', carrier: 'PostNL', trackingNumber: '3SVBLD0000042', name: 'Ann de Vries', shippingAddress: { line1: 'Kade 1', postalCode: '1011 AA', city: 'Amsterdam', country: 'NL' }, locale: 'nl', subtotalCents: 1250, shippingCents: 495, totalCents: 1745, createdAt: placed, paidAt: placed, expiresAt: placed })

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
