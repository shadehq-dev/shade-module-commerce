import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { expectAccessible } from '@shadestack/e2e/a11y'
import { PREVIEW_FILE } from '@shadestack/e2e/site-paths'

/*
 * The shop on SHADE's built site, with this plugin installed as a package and e2e/site-seed.ts's content (SHADE's
 * e2e/plugin-config.ts). Payments go to SHADE's local stand-in for Mollie. Run with `pnpm test:site` after building
 * SHADE.
 */

// SHADE's site tests switch a consent banner on; this visitor has chosen already.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('shade-consent', JSON.stringify({ asked: ['test-consent.embed'], granted: [], at: new Date().toISOString() })))
})

// The plugin's blocks were removed with SHADE's blocks (editor plan C9, 29 October 2026); the step after C9 brings
// them back as starter components the plugin gives the website editor. Kept, skipped, for then.
test.skip(true, 'The plugin blocks come back as starter components after editor plan C9')

test('a customer buys from the shop and pays', async ({ page }) => {
  const { api, admin } = JSON.parse(readFileSync(PREVIEW_FILE, 'utf8')) as { api: string, admin: { email: string, password: string } }
  // The product grid: prices from the products, a button for the single-variant mug.
  await page.goto('/winkel')
  const mug = page.locator('.product-grid__item').filter({ hasText: 'Mok' })
  await expect(mug).toContainText('€ 12,50')
  await expect(page.locator('.product-grid__item').filter({ hasText: 'Poster' })).toContainText('vanaf € 15,00')
  await mug.getByRole('button', { name: 'In winkelwagen' }).click()

  // The poster's own page (the products' template) lets you choose a size.
  await page.locator('.product-grid__item').filter({ hasText: 'Poster' }).getByRole('link', { name: 'Bekijken' }).click()
  await expect(page).toHaveURL(/\/winkel\/poster$/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Poster')
  await page.getByLabel('Kies').selectOption('POS-L')
  await expect(page.locator('.add-to-cart__price')).toHaveText('€ 25,00 incl. btw')
  await page.getByRole('button', { name: 'In winkelwagen' }).click()
  await expect(page.getByText('Toegevoegd.')).toBeVisible()

  // The cart, at today's prices with shipping, then the delivery details and on to "Mollie".
  await page.goto('/winkelwagen')
  const cart = page.locator('[data-cart]')
  await expect(cart.locator('tr[data-sku]')).toHaveCount(2)
  await expect(cart).toContainText('€ 42,45')
  // Prices include VAT: everything here is at 21%, shipping too (decision 0018): 4245 × 21 / 121 = 737.
  await expect(cart.getByRole('row', { name: /Waarvan btw 21%/ })).toContainText('€ 7,37')
  // The filled cart meets WCAG 2.1 AA (decision 0016), like SHADE's own pages.
  await expectAccessible(page)
  await cart.getByLabel('Naam', { exact: true }).fill('Ann de Vries')
  await cart.getByLabel('E-mail').fill('ann@example.test')
  await cart.getByLabel('Straat en huisnummer').fill('Voorbeeldstraat 1')
  await cart.getByLabel('Postcode').fill('1011 AB')
  await cart.getByLabel('Plaats').fill('Amsterdam')
  await cart.getByLabel('Ik ga akkoord met de algemene voorwaarden.').check()
  await cart.getByRole('button', { name: 'Afrekenen' }).click()
  await expect(page.getByText('Te betalen: € 42.45')).toBeVisible()
  await page.getByRole('button', { name: 'Betalen' }).click()

  // Back on the order page: paid, and the cart is empty.
  await expect(page).toHaveURL(/\/bestelling\?order=/)
  await expect(page.locator('[data-order-status]')).toContainText('Bedankt, je bestelling is betaald.')
  expect(await page.evaluate(() => localStorage.getItem('shade-cart'))).toBeNull()

  // In the admin: one paid order, and the mug's stock went down.
  await page.goto(`${api}/login`)
  await page.getByLabel('Email').fill(admin.email)
  await page.getByLabel('Password').fill(admin.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).not.toHaveURL(/\/login/)
  const orders = await (await page.request.get(`${api}/api/plugins/commerce/orders`)).json() as { items: { status: string, totalCents: number }[] }
  expect(orders.items).toMatchObject([{ status: 'paid', totalCents: 4245, terms: { text: 'Ik ga akkoord met de algemene voorwaarden.' } }])
  const stock = await (await page.request.get(`${api}/api/plugins/commerce/stock-levels`)).json() as { sku: string, onHand: number }[]
  expect(stock.find(row => row.sku === 'MOK')?.onHand).toBe(4)
})

test('the cart adds the weight surcharge once the parcel is heavy enough (decision 0018)', async ({ page }) => {
  // A large poster weighs 2 kg; from 5 kg the shop adds € 3,00 to the € 4,95 shipping.
  await page.goto('/winkelwagen')
  await page.evaluate(() => localStorage.setItem('shade-cart', JSON.stringify([{ sku: 'POS-L', quantity: 2 }])))
  await page.reload()
  const shipping = page.locator('[data-cart]').getByRole('row', { name: /Verzending/ })
  await expect(shipping).toContainText('€ 4,95')
  await page.locator('[data-cart]').getByLabel('Aantal van Poster — Groot').fill('3')
  await page.locator('[data-cart]').getByLabel('Aantal van Poster — Groot').press('Tab')
  await expect(shipping).toContainText('€ 7,95')
  await page.evaluate(() => localStorage.removeItem('shade-cart'))
})
