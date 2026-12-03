import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { textsIn } from '@shadestack/plugin-sdk/server'
import { createEntry, grantCapability, publishEntry, setPluginLocales, testInstance, updateEmailSettings, type EmailDriver, type TestInstance } from '@shadestack/plugin-sdk/testing'
import payments from '@shadestack/plugin-payments'
import { fakeMollie, storeMollieKey, type FakeMollie } from '@shadestack/plugin-payments/testing'
import commerce from '../../plugin.ts'
import { changeCart, viewCart } from '../../server/cart.ts'
import { notifyShipped } from '../../server/notify.ts'
import { checkout, orderForEmail } from '../../server/service.ts'

const pluginsDir = fileURLToPath(new URL('../../..', import.meta.url))
const pluginDir = fileURLToPath(new URL('../..', import.meta.url))
const address = { line1: 'Voorbeeldstraat 1', postalCode: '1011 AB', city: 'Amsterdam', country: 'NL' as const }

// A third site language needs no code: one more locales/<language>.json (decision 0008 point 7, batch ES2).
describe('a third language for the shop', () => {
  let test: TestInstance
  let mollie: FakeMollie
  let sent: Parameters<EmailDriver['send']>[0][]
  const ctx = (role: 'admin' | null = 'admin') => test.ctx(role)

  beforeAll(async () => {
    test = await testInstance([commerce, payments], {
      pluginsDir,
      settings: { commerce: { shippingCents: 0, reservationMinutes: 30, notify: [] } },
      context: () => ({ mail: { send: async message => void sent.push(message) } })
    })
    await grantCapability(test.db, 'payments', 'network', { hosts: ['api.mollie.com'] })
    await storeMollieKey({ ...test, db: test.owner })
    await updateEmailSettings(ctx(), { driver: 'smtp', fromName: 'Voorbeeld', fromAddress: 'winkel@voorbeeld.test', smtp: { host: 'smtp.voorbeeld.test', port: 587, secure: false, username: '' } })
    const mug = await createEntry(ctx(), 'commerce-products', { data: { title: 'Mok', slug: 'mok', variants: [{ sku: 'MOK', label: '', priceCents: 1250, trackStock: false }] } })
    await publishEntry(ctx(), 'commerce-products', mug.id, {})
    // The folder: copies of the plugin's own files, and a German one with a few keys.
    const dir = mkdtempSync(join(tmpdir(), 'commerce-locales-'))
    for (const language of ['en', 'nl']) writeFileSync(join(dir, `${language}.json`), readFileSync(join(pluginDir, 'locales', `${language}.json`)))
    writeFileSync(join(dir, 'de.json'), `${JSON.stringify({
      cart: { free: 'kostenlos' },
      notify: { greeting: 'Hallo {name},', shipped: { subject: 'Deine Bestellung {number} ist unterwegs' } },
      starters: { cart: { label: 'Warenkorb und Kasse' } }
    }, null, 2)}\n`)
    setPluginLocales('commerce', dir)
  }, 60_000)
  afterAll(async () => {
    setPluginLocales('commerce', join(pluginDir, 'locales'))
    await test.close()
  })
  beforeEach(() => {
    sent = []
    mollie = fakeMollie()
  })
  afterEach(() => mollie.restore())

  it('shows the cart in German from the one file, and English for what the file lacks', async () => {
    const cart = await changeCart(ctx(null), { cart: '', sku: 'MOK', quantity: 1 }, true)
    expect(await viewCart(ctx(null), { cart: cart.id, locale: 'de' })).toMatchObject({ shipping: 'kostenlos', total: expect.stringContaining('12,50') })
    // No German terms text in the file: the English one (the site's default is Dutch, but English is the last resort only after it).
    expect((await viewCart(ctx(null), { cart: cart.id, locale: 'nl' })).shipping).toBe('gratis')
  })

  it('sends the shipped email in German, with the words the file lacks in the site\'s language', async () => {
    const placed = await checkout(ctx(null), { lines: [{ sku: 'MOK', quantity: 1 }], email: 'ann@example.de', name: 'Ann', shippingAddress: address, locale: 'de' }, { idempotencyKey: 'de-1' })
    const found = (await orderForEmail(ctx(), placed.orderId))!
    await notifyShipped(ctx(), found.order, 'de')
    expect(sent[0]!.subject).toBe(`Deine Bestellung ${found.order.number} ist unterwegs`)
    expect(sent[0]!.text.split('\n')[0]).toBe('Hallo Ann,')
    // Not in the German file: the site's default language (Dutch), not English.
    expect(sent[0]!.text).toContain(`We hebben je bestelling ${found.order.number} verzonden naar:`)
  })

  it('gives a starter\'s words in the site\'s languages from the same file', async () => {
    const texts = await textsIn(ctx(), 'starters.cart.label', { languages: ['de', 'en', 'nl'] })
    expect(texts).toEqual({ de: 'Warenkorb und Kasse', en: 'Cart and checkout', nl: 'Winkelwagen en afrekenen' })
  })
})
