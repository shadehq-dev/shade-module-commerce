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
 * products with stock. Its shop blocks (the products, the cart, the order's state) were removed with SHADE's blocks
 * (editor plan C9) and come back as starter components.
 */
export async function seedSite(ctx: ServiceContext): Promise<void> {
  await updatePaymentSettings(ctx, { provider: 'mollie', mollieApiKey: `test_${'e2e'.repeat(10)}` })
  await ctx.db.update(tables.plugins).set({ settings: { shippingCents: 495, reservationMinutes: 30, confirmationPath: 'bestelling', notify: '', shippingWeights: [{ fromGrams: 5000, cents: 300 }] } }).where(eq(tables.plugins.name, 'commerce'))
  const mug = await createEntry(ctx, 'commerce-products', { data: { title: 'Mok', slug: 'mok', description: text('Een stevige mok.'), variants: [{ sku: 'MOK', label: '', priceCents: 1250, trackStock: true }] } })
  await publishEntry(ctx, 'commerce-products', mug.id, {})
  const poster = await createEntry(ctx, 'commerce-products', { data: { title: 'Poster', slug: 'poster', variants: [{ sku: 'POS-S', label: 'Klein', priceCents: 1500 }, { sku: 'POS-L', label: 'Groot', priceCents: 2500, weightGrams: 2000 }] } })
  await publishEntry(ctx, 'commerce-products', poster.id, {})
  await ctx.db.insert(commerceStock).values({ sku: 'MOK', onHand: 5, reserved: 0 })
}
