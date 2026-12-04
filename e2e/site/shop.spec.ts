import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { expectAccessible } from '@shadestack/e2e/a11y'
import { PREVIEW_FILE } from '@shadestack/e2e/site-paths'
import { signIn } from '@shadestack/e2e/helpers'
import { ANNS_ORDER } from '../site-seed.ts'

/*
 * The shop's starter components on SHADE's built site, with this module installed as a package and e2e/site-seed.ts's
 * content (SHADE's e2e/module-config.ts): the website module's site seed put each starter on a page of its own
 * (/commerce-product-grid, /commerce-cart, /commerce-order-status), and this module's seed the products' pages at
 * /winkel/<slug> with Add to cart. The cart is on the server, its id kept in the browser. Payments go to SHADE's local
 * stand-in for Mollie. Run with `pnpm test:site` after building SHADE.
 */

// SHADE's site tests switch a consent banner on; this visitor has chosen already.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('shade-consent', JSON.stringify({ asked: ['test-consent.embed'], granted: [], at: new Date().toISOString() })))
})

test('a customer buys from the shop and pays', async ({ page }) => {
  const { api, admin } = JSON.parse(readFileSync(PREVIEW_FILE, 'utf8')) as { api: string, admin: { email: string, password: string } }
  // The product grid: prices from the products, each linking to its own page.
  await page.goto('/commerce-product-grid')
  const mug = page.getByRole('listitem').filter({ hasText: 'Mok' })
  await expect(mug).toContainText('€ 12,50')
  await expect(page.getByRole('listitem').filter({ hasText: 'Poster' })).toContainText('vanaf € 15,00')
  await expectAccessible(page)
  await mug.getByRole('link', { name: 'Mok' }).click()

  // The mug's own page: one variant, its price, and into the cart.
  await expect(page).toHaveURL(/\/winkel\/mok$/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Mok')
  await expect(page.getByText('€ 12,50')).toBeVisible()
  await page.getByRole('button', { name: 'In winkelwagen' }).click()
  await expect(page.getByRole('status')).toContainText('Toegevoegd.')

  // The poster's page lets you choose a size; the same cart, kept by its id in the browser.
  await page.goto('/winkel/poster')
  await page.getByLabel('Kies').selectOption('POS-L')
  await page.getByRole('button', { name: 'In winkelwagen' }).click()
  await expect(page.getByRole('status')).toContainText('Toegevoegd.')
  const cartId = await page.evaluate(() => localStorage.getItem('shade.kept.cart'))
  expect(cartId).toMatch(/^"[0-9a-f-]{36}"$/)

  // The cart, at today's prices with shipping, then the delivery details and on to "Mollie".
  await page.goto('/commerce-cart')
  const table = page.getByRole('table', { name: 'Je winkelwagen' })
  await expect(table.locator('tbody tr')).toHaveCount(2)
  await expect(table).toContainText('€ 42,45')
  // Prices include VAT: everything here is at 21%, shipping too (decision 0017): 4245 × 21 / 121 = 737.
  await expect(table.getByRole('row', { name: /Waarvan btw 21%/ })).toContainText('€ 7,37')
  // The filled cart meets WCAG 2.1 AA (decision 0015), like SHADE's own pages.
  await expectAccessible(page)
  await page.getByLabel('Naam', { exact: true }).fill('Ann de Vries')
  await page.getByLabel('E-mail').fill('ann@example.test')
  await page.getByLabel('Straat', { exact: true }).fill('Voorbeeldstraat')
  await page.getByLabel('Huisnummer').fill('1')
  await page.getByLabel('Postcode').fill('1011 AB')
  await page.getByLabel('Plaats').fill('Amsterdam')
  await page.getByLabel('Ik ga akkoord met de algemene voorwaarden.').check()
  await page.getByRole('button', { name: 'Afrekenen' }).click()
  await expect(page.getByText('Te betalen: € 42.45')).toBeVisible()
  await page.getByRole('button', { name: 'Betalen', exact: true }).click()

  // Back on the order page: paid (it checks again while the payment is processed), and the cart is gone.
  await expect(page).toHaveURL(/\/commerce-order-status\?order=/)
  await expect(page.getByRole('status')).toContainText('Bedankt, je bestelling is betaald.', { timeout: 15_000 })
  expect(await page.evaluate(() => localStorage.getItem('shade.kept.cart'))).toBe('""')
  // The order page, paid, meets WCAG 2.1 AA (decision 0015).
  await expectAccessible(page)

  // In the admin: one paid order beside the seed's (Ann's, my-orders.spec.ts), and the mug's stock went down.
  await signIn(page, admin.email, admin.password, { at: api })
  const { items } = await (await page.request.get(`${api}/api/packages/commerce/orders`)).json() as { items: { id: string, number: string, status: string, totalCents: number, invoices: { id: string, number: string }[] }[] }
  const orders = { items: items.filter(item => item.number !== ANNS_ORDER.number) }
  expect(orders.items).toMatchObject([{ status: 'paid', totalCents: 4245, terms: { text: 'Ik ga akkoord met de algemene voorwaarden.' }, invoices: [{ kind: 'invoice', totalCents: 4245 }] }])
  // Its invoice, made when it was paid, is a PDF the team downloads (the shop's private files).
  const invoice = await page.request.get(`${api}/api/packages/commerce/orders/${orders.items[0]!.id}/invoices/${orders.items[0]!.invoices[0]!.id}`)
  expect(invoice.headers()['content-type']).toBe('application/pdf')
  expect(invoice.headers()['content-disposition']).toBe(`attachment; filename="${orders.items[0]!.invoices[0]!.number}.pdf"`)
  expect((await invoice.body()).subarray(0, 8).toString()).toBe('%PDF-1.4')
  const stock = await (await page.request.get(`${api}/api/packages/commerce/stock-levels`)).json() as { sku: string, onHand: number }[]
  expect(stock.find(row => row.sku === 'MOK')?.onHand).toBe(4)
})

test('the order page shows the payment as soon as it comes in, after the customer is back (realtime updates, decision 0014 point 11)', async ({ page }) => {
  await page.goto('/winkel/poster')
  await page.getByLabel('Kies').selectOption('POS-L')
  await page.getByRole('button', { name: 'In winkelwagen' }).click()
  await expect(page.getByRole('status')).toContainText('Toegevoegd.')
  await page.goto('/commerce-cart')
  await page.getByLabel('Naam', { exact: true }).fill('Bo de Wit')
  await page.getByLabel('E-mail').fill('bo@example.test')
  await page.getByLabel('Straat', { exact: true }).fill('Voorbeeldstraat')
  await page.getByLabel('Huisnummer').fill('2')
  await page.getByLabel('Postcode').fill('1011 AB')
  await page.getByLabel('Plaats').fill('Amsterdam')
  await page.getByLabel('Ik ga akkoord met de algemene voorwaarden.').check()
  await page.getByRole('button', { name: 'Afrekenen' }).click()
  // The bank confirms two seconds after the customer is back (the fake Mollie's second button).
  const stream = page.waitForRequest(request => request.url().includes('/order-status') && (request.headers().accept ?? '').includes('text/event-stream'))
  await page.getByRole('button', { name: 'Betalen, later bevestigd' }).click()
  await expect(page).toHaveURL(/\/commerce-order-status\?order=/)
  await expect(page.getByRole('status')).toContainText('Je betaling wordt verwerkt…')
  await stream
  // Well before the page's own check every 30 seconds: the shop said the order changed.
  await expect(page.getByRole('status')).toContainText('Bedankt, je bestelling is betaald.', { timeout: 10_000 })
})

test('the cart adds the weight surcharge once the parcel is heavy enough (decision 0017)', async ({ page }) => {
  // A large poster weighs 2 kg; from 5 kg the shop adds € 3,00 to the € 4,95 shipping.
  await page.goto('/winkel/poster')
  await page.getByLabel('Kies').selectOption('POS-L')
  await page.getByLabel('Aantal').fill('2')
  await page.getByRole('button', { name: 'In winkelwagen' }).click()
  await expect(page.getByRole('status')).toContainText('Toegevoegd.')
  await page.goto('/commerce-cart')
  const shipping = page.getByRole('row', { name: /Verzending/ })
  await expect(shipping).toContainText('€ 4,95')
  await page.getByLabel('Aantal').fill('3')
  await page.getByLabel('Aantal').press('Tab')
  await expect(shipping).toContainText('€ 7,95')
  // Removed, the cart is empty.
  await page.getByRole('button', { name: 'Weghalen' }).click()
  await expect(page.getByText('Je winkelwagen is leeg.')).toBeVisible()
  // The empty cart meets WCAG 2.1 AA too.
  await expectAccessible(page)
})
