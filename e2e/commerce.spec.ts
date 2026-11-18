import { expect, test, type Page } from '@playwright/test'
import { setUpEmail } from '@shadestack/e2e/helpers'
import { expectAccessible } from '@shadestack/e2e/a11y'

test('switches the shop on and keeps stock', async ({ page }) => {
  // The shop needs payments and email; a made-up Mollie test key (nothing calls Mollie here).
  await setUpEmail(page.request)
  expect((await page.request.put('/api/payments/settings', { data: { provider: 'mollie', mollieApiKey: `test_${'x'.repeat(30)}` } })).ok()).toBe(true)
  expect((await page.request.put('/api/plugins/catalog/commerce/enabled', { data: { enabled: true } })).ok()).toBe(true)

  // A product with tracked stock, published.
  const sku = `MUG-${Date.now()}`
  const product = await (await page.request.post('/api/collections/commerce-products', { data: { data: {
    title: `Mok ${sku}`,
    slug: sku.toLowerCase(),
    variants: [{ sku, label: '', priceCents: 1250, trackStock: true }]
  } } })).json() as { id: string }
  expect((await page.request.post(`/api/collections/commerce-products/${product.id}/publish`, { data: {} })).ok()).toBe(true)

  // Prices include VAT; a product has a VAT category, standard, reduced or zero (decision 0018, K3); the editor offers the three.
  const reduced = await page.request.post('/api/collections/commerce-products', { data: { data: { title: `Boek ${sku}`, slug: `boek-${sku.toLowerCase()}`, vatCategory: 'reduced', variants: [{ sku: `B-${sku}`, priceCents: 1999 }] } } })
  expect(reduced.ok()).toBe(true)
  expect((await page.request.post('/api/collections/commerce-products', { data: { data: { title: 'Fout', slug: `fout-${sku.toLowerCase()}`, vatCategory: '9', variants: [{ sku: `F-${sku}`, priceCents: 1 }] } } })).status()).toBe(422)
  await page.goto(`/collections/commerce-products/${product.id}`)
  await expect(page.getByText('VAT category')).toBeVisible()

  // A SKU belongs to one product: a second product selling it is refused on publish.
  const copy = await (await page.request.post('/api/collections/commerce-products', { data: { data: { title: `Kopie ${sku}`, slug: `kopie-${sku.toLowerCase()}`, variants: [{ sku, priceCents: 999 }] } } })).json() as { id: string }
  const refused = await page.request.post(`/api/collections/commerce-products/${copy.id}/publish`, { data: {} })
  expect(refused.status()).toBe(422)
  expect(JSON.stringify(await refused.json())).toContain('Another product already sells this SKU')

  // The shop can require the terms (decision 11): a setting on the Plugins page.
  await page.goto('/plugins')
  await page.getByTestId('plugin-commerce').getByRole('link', { name: /Settings/ }).click()
  await expect(page.getByText('Require accepting the terms', { exact: true })).toBeVisible()
  // In three sections (UI review 5e), and amounts in euros, kept as cents.
  const dialog = page.getByTestId('plugin-settings-form')
  await expect(dialog.getByRole('heading', { level: 3 })).toHaveText(['Shipping', 'Orders and checkout', 'Invoices and seller details'])
  const shipping = dialog.getByRole('spinbutton', { name: 'Shipping', exact: true })
  await shipping.fill('4.95')
  await shipping.blur()
  await expect(shipping).toHaveValue('€4.95')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Settings saved').first()).toBeVisible()
  const catalog = await (await page.request.get('/api/plugins/catalog')).json() as { name: string, settings?: { values: Record<string, unknown> } }[]
  expect(catalog.find(plugin => plugin.name === 'commerce')?.settings?.values.shippingCents).toBe(495)
  // Shipping by weight (decision 0018): bands of a surcharge from a parcel weight.
  await expect(page.getByText('Shipping by weight', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add a weight band' })).toBeVisible()

  await page.goto('/plugins/commerce/orders')
  await expect(page.getByRole('table')).toBeVisible()
  await page.getByRole('tab', { name: 'Stock' }).click()
  const amount = page.getByTestId('commerce-stock').getByLabel(`In stock: ${sku}`)
  await amount.fill('5')
  await amount.press('Enter')
  await page.getByRole('button', { name: `Save stock of ${sku}` }).click()
  await expect(page.getByText('Stock saved').first()).toBeVisible()
  const levels = await (await page.request.get('/api/plugins/commerce/stock-levels')).json() as { sku: string, onHand: number }[]
  expect(levels.find(level => level.sku === sku)?.onHand).toBe(5)

  // Changed meanwhile (an order paid, another tab saving): the number typed here is refused, and the screen offers to
  // reload (concurrency pass C1).
  await amount.fill('9')
  await amount.press('Enter')
  expect((await page.request.put(`/api/plugins/commerce/stock/${sku}`, { data: { onHand: 7, expectedOnHand: 5 } })).ok()).toBe(true)
  await page.getByRole('button', { name: `Save stock of ${sku}` }).click()
  const conflict = page.getByTestId('commerce-stock-conflict')
  await expect(conflict).toContainText(`The stock of ${sku} changed meanwhile`)
  expect((await (await page.request.get('/api/plugins/commerce/stock-levels')).json() as { sku: string, onHand: number }[]).find(level => level.sku === sku)?.onHand).toBe(7)
  await conflict.getByRole('button', { name: 'Reload the stock' }).click()
  await expect(conflict).toHaveCount(0)
  await expect(amount).toHaveValue('7')
})

test('switching the shop off can send its product pages elsewhere', async ({ page }) => {
  // Product pages and redirects are the website plugin's (decision 0013).
  expect((await page.request.put('/api/plugins/catalog/website/enabled', { data: { enabled: true } })).ok()).toBe(true)
  await setUpEmail(page.request)
  expect((await page.request.put('/api/payments/settings', { data: { provider: 'mollie', mollieApiKey: `test_${'x'.repeat(30)}` } })).ok()).toBe(true)
  expect((await page.request.put('/api/plugins/catalog/commerce/enabled', { data: { enabled: true } })).ok()).toBe(true)

  // A published product and the products' template, so the product has a page.
  const slug = `poster-${Date.now()}`
  const product = await (await page.request.post('/api/collections/commerce-products', { data: { data: { title: 'Poster', slug, variants: [{ sku: slug.toUpperCase(), priceCents: 1500 }] } } })).json() as { id: string }
  await page.request.post(`/api/collections/commerce-products/${product.id}/publish`, { data: {} })
  const pages = await (await page.request.get('/api/collections/website-pages?perPage=100')).json() as { items: { id: string, data: { templateFor: string | null } }[] }
  if (!pages.items.some(item => item.data.templateFor === 'commerce-products')) {
    const template = (await (await page.request.post('/api/collections/website-pages', { data: { data: { title: 'Product', slug: `product-${Date.now()}`, templateFor: 'commerce-products', itemPath: 'shop', content: { version: 2, nodes: [] } } } })).json() as { id: string }).id
    expect((await page.request.post(`/api/collections/website-pages/${template}/publish`, { data: {} })).ok()).toBe(true)
  }

  await page.goto('/plugins')
  await page.getByTestId('plugin-commerce').getByRole('switch').click()
  const dialog = page.getByRole('dialog')
  const redirect = dialog.getByLabel(/Send visitors of its/)
  await expect(redirect).toHaveValue('/')
  await dialog.getByRole('button', { name: 'Switch off' }).click()
  await expect(page.getByTestId('plugin-commerce').getByText('Off, data kept', { exact: true })).toBeVisible()
  // The website plugin hears the switch on SHADE's worker, just after it (SHADE decision 0051).
  const redirects = async () => (await (await page.request.get('/api/plugins/website/redirects?perPage=100')).json() as { items: { from: string, to: string, status: number, source: string }[] }).items
  await expect.poll(async () => (await redirects()).find(item => item.from.endsWith(`/${slug}`))).toMatchObject({ to: '/', status: 302, source: 'plugin' })

  // On again: the product page is back, the redirects are gone.
  expect((await page.request.put('/api/plugins/catalog/commerce/enabled', { data: { enabled: true } })).ok()).toBe(true)
  await expect.poll(async () => (await redirects()).some(item => item.from.endsWith(`/${slug}`))).toBe(false)
})

test('its retention kinds are on the Settings screen, with their default periods', async ({ page }) => {
  await page.goto('/settings')
  await expect(page.getByText('Data retention', { exact: true })).toBeVisible()
  await expect(page.getByRole('spinbutton', { name: 'Orders', exact: true })).toHaveValue('2557')
  await expect(page.getByRole('spinbutton', { name: 'Orders never paid' })).toHaveValue('90')
})

/** An order as the list answers it, to show the order screen's buttons without placing a real one. */
const order = (status: 'pending' | 'paid' | 'fulfilled', oversold: boolean, tracking: { carrier: string, trackingNumber: string } | null = null) => ({
  id: '3f1c2b9e-5a4d-4e6f-8a7b-1c2d3e4f5a6b',
  number: '2026-000001',
  status,
  email: 'ann@example.org',
  name: 'Ann de Vries',
  shippingAddress: { line1: 'Voorbeeldstraat 1', postalCode: '1011 AB', city: 'Amsterdam', country: 'NL' },
  currency: 'EUR',
  subtotalCents: 1500,
  shippingCents: 495,
  totalCents: 1995,
  vatCents: 165,
  vat: [{ rate: 9, grossCents: 1995, vatCents: 165 }],
  vatCountry: 'NL',
  reverseCharge: false,
  company: null,
  vatNumber: null,
  refundedCents: 0,
  terms: null,
  oversold,
  carrier: tracking?.carrier ?? null,
  trackingNumber: tracking?.trackingNumber ?? null,
  lines: [],
  invoices: [],
  paymentId: null,
  providerPaymentId: null,
  createdAt: '2026-11-01T10:00:00.000Z',
  paidAt: status === 'pending' ? null : '2026-11-01T10:05:00.000Z'
})

/** The shop needs payments and email before it can be switched on (a made-up Mollie test key: nothing calls Mollie). */
async function switchShopOn(page: Page) {
  await setUpEmail(page.request)
  expect((await page.request.put('/api/payments/settings', { data: { provider: 'mollie', mollieApiKey: `test_${'x'.repeat(30)}` } })).ok()).toBe(true)
  expect((await page.request.put('/api/plugins/catalog/commerce/enabled', { data: { enabled: true } })).ok()).toBe(true)
}

test('a Stock tab that could not be loaded says so, and loads again on retry', async ({ page }) => {
  await switchShopOn(page)
  let fail = true
  await page.route('**/api/plugins/commerce/stock-levels', route => (fail ? route.fulfill({ status: 500, json: { error: { code: 'INTERNAL', message: 'Something went wrong' } } }) : route.fallback()))
  await page.goto('/plugins/commerce/orders')
  await page.getByRole('tab', { name: 'Stock' }).click()
  await expect(page.getByTestId('commerce-stock').getByRole('alert').filter({ hasText: 'This could not be loaded.' })).toBeVisible()
  await expect(page.getByText('No products track their stock.')).toHaveCount(0)
  fail = false
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByTestId('commerce-stock').getByRole('alert')).toHaveCount(0)
})

test('cancelling an order, and shipping one paid after its stock ran out, ask first', async ({ page }) => {
  await switchShopOn(page)
  let shown = order('pending', false)
  const changes: string[] = []
  await page.route('**/api/plugins/commerce/orders?*', route => route.fulfill({ json: { items: [shown], total: 1, page: 1, perPage: 25 } }))
  await page.route('**/api/plugins/commerce/orders/*/status', async (route) => {
    changes.push((route.request().postDataJSON() as { status: string }).status)
    await route.fulfill({ json: shown })
  })
  await page.goto('/plugins/commerce/orders')
  await page.getByRole('cell', { name: '2026-000001' }).click()
  await page.getByRole('button', { name: 'Cancel order' }).click()
  // Backing out sends nothing; confirming does.
  const dialog = page.getByRole('dialog', { name: 'Cancel order 2026-000001?' })
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(changes).toEqual([])
  await page.getByRole('button', { name: 'Cancel order' }).click()
  await page.getByRole('dialog', { name: 'Cancel order 2026-000001?' }).getByRole('button', { name: 'Cancel order' }).click()
  await expect.poll(() => changes).toEqual(['cancelled'])

  shown = order('paid', true)
  await page.reload()
  await page.getByRole('cell', { name: '2026-000001' }).click()
  await page.getByRole('button', { name: 'Mark shipped' }).click()
  await page.getByRole('dialog', { name: 'Mark order 2026-000001 shipped?' }).getByRole('button', { name: 'Mark shipped' }).click()
  await expect.poll(() => changes).toEqual(['cancelled', 'fulfilled'])
})

test('an order is shipped with its carrier and tracking number, linked to the carrier\'s page, and corrected after (SH3)', async ({ page }) => {
  await switchShopOn(page)
  let shown = order('paid', false)
  const sent: { url: string, method: string, body: unknown }[] = []
  await page.route('**/api/plugins/commerce/orders?*', route => route.fulfill({ json: { items: [shown], total: 1, page: 1, perPage: 25 } }))
  await page.route(/\/api\/plugins\/commerce\/orders\/[^/]+\/(status|tracking)$/, async (route) => {
    sent.push({ url: route.request().url().replace(/.*\/orders\/[^/]+/, ''), method: route.request().method(), body: route.request().postDataJSON() })
    await route.fulfill({ json: shown })
  })
  await page.goto('/plugins/commerce/orders')
  await page.getByRole('cell', { name: '2026-000001' }).click()
  const shipment = page.getByTestId('commerce-shipment')
  await shipment.getByLabel('Carrier').fill('PostNL')
  await shipment.getByLabel('Tracking number').fill('3SABCD1234567')
  await page.getByRole('button', { name: 'Mark shipped' }).click()
  await expect.poll(() => sent).toEqual([{ url: '/status', method: 'PATCH', body: { status: 'fulfilled', carrier: 'PostNL', trackingNumber: '3SABCD1234567' } }])

  shown = order('fulfilled', false, { carrier: 'PostNL', trackingNumber: '3SABCD1234567' })
  await page.reload()
  await page.getByRole('cell', { name: '2026-000001' }).click()
  await expect(page.getByTestId('commerce-tracking').getByRole('link', { name: '3SABCD1234567' })).toHaveAttribute('href', 'https://jouw.postnl.nl/track-and-trace/3SABCD1234567-NL-1011AB')
  await expect(page.getByRole('button', { name: 'Mark shipped' })).toHaveCount(0)
  await page.getByTestId('commerce-shipment').getByLabel('Tracking number').fill('3SABCD7654321')
  await page.getByRole('button', { name: 'Save tracking' }).click()
  await expect.poll(() => sent.at(-1)).toEqual({ url: '/tracking', method: 'PUT', body: { carrier: 'PostNL', trackingNumber: '3SABCD7654321' } })
})

test('an order opens beside the list with its state in words and its history, and a phone opens it as a sheet', async ({ page }) => {
  await switchShopOn(page)
  const shown = {
    ...order('fulfilled', false, { carrier: 'PostNL', trackingNumber: '3SABCD1234567' }),
    status: 'refunded',
    refundedCents: 500,
    invoices: [
      { id: '6a7b8c9d-0e1f-4a2b-8c3d-4e5f6a7b8c9d', number: '2026-0001', kind: 'invoice', totalCents: 1995, createdAt: '2026-11-01T10:05:01.000Z' },
      { id: '7b8c9d0e-1f2a-4b3c-9d4e-5f6a7b8c9d0e', number: '2026-0002', kind: 'credit', totalCents: -500, createdAt: '2026-11-03T09:00:00.000Z' }
    ]
  }
  await page.route('**/api/plugins/commerce/orders?*', route => route.fulfill({ json: { items: [shown], total: 1, page: 1, perPage: 25 } }))
  await page.goto('/plugins/commerce/orders')
  // The state is a word beside its dot, in the list and in the order.
  await expect(page.getByRole('row', { name: /2026-000001/ })).toContainText('Refunded')
  const number = page.getByRole('button', { name: '2026-000001' })
  await number.click()

  // Beside the list on a wide screen, with the focus; facts it has, and what happened oldest first.
  const detail = page.getByRole('complementary', { name: 'Order 2026-000001' })
  await expect(detail).toBeFocused()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByTestId('commerce-order-facts').locator('dt')).toHaveText(['Status', 'Placed', 'Paid', 'Tracking'])
  const history = page.getByTestId('commerce-history')
  await expect(history.locator('li p.font-medium')).toHaveText(['Order placed', 'Payment received', 'Invoice 2026-0001', 'Credit invoice 2026-0002'])
  await expect(history.locator('time').first()).toHaveAttribute('datetime', '2026-11-01T10:00:00.000Z')
  await expect(history.getByRole('link', { name: 'Download' }).last()).toHaveAttribute('href', `/api/plugins/commerce/orders/${shown.id}/invoices/7b8c9d0e-1f2a-4b3c-9d4e-5f6a7b8c9d0e`)
  await expectAccessible(page)
  // Escape closes it, and the focus is back on the order's number.
  await page.keyboard.press('Escape')
  await expect(detail).toHaveCount(0)
  await expect(number).toBeFocused()

  // A shipped order ends its history with the shipment.
  shown.status = 'fulfilled'
  shown.invoices = []
  await page.reload()
  await page.getByRole('button', { name: '2026-000001' }).click()
  await expect(page.getByTestId('commerce-history').locator('li').last()).toContainText('Marked shippedPostNL · 3SABCD1234567')

  // A phone: the order is a sheet over the list.
  await page.setViewportSize({ width: 375, height: 812 })
  const sheet = page.getByRole('dialog', { name: 'Order 2026-000001' })
  await expect(sheet).toBeVisible()
  await expect(sheet.getByTestId('commerce-history')).toContainText('Order placed')
  await expectAccessible(page)
})

test('the VAT rates section sets a rate of the shop\'s own, from now or from a date, and back to the default', async ({ page }) => {
  await switchShopOn(page)
  await page.goto('/plugin-settings/commerce')
  const section = page.getByTestId('commerce-vat-rates')
  await expect(section).toContainText('The defaults are as of')
  const germany = section.getByTestId('commerce-vat-DE-standard')
  await expect(germany.getByRole('button')).toHaveText('19%')
  // All 27 EU countries, whichever the shop ships to (K3): Czechia is not among its default shipping countries.
  await expect(section.getByTestId('commerce-vat-CZ-reduced').getByRole('button')).toHaveText('12%')

  // A rate of its own from now: the default shows beside it.
  await germany.getByRole('button', { name: 'Standard rate of Germany' }).click()
  const form = page.getByTestId('commerce-vat-form')
  await form.getByRole('spinbutton').fill('20')
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('VAT rate saved').first()).toBeVisible()
  await expect(germany.getByRole('button')).toHaveText('20%')
  await expect(germany).toContainText('Default 19%')

  // A rate from a later date waits, shown with its date.
  await germany.getByRole('button').click()
  await form.getByRole('spinbutton').fill('21.5')
  await form.getByText('From a date').click()
  await form.getByLabel('Start date').fill('2099-07-01')
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(germany).toContainText('21.5% from 1 Jul 2099')
  await expect(germany.getByRole('button')).toHaveText('20%')

  // Back to the default, and the pending rate taken away.
  await germany.getByRole('button').click()
  await form.getByRole('button', { name: 'Back to the default (19%)' }).click()
  await expect(page.getByText('Back to the default rate').first()).toBeVisible()
  await germany.getByRole('button').click()
  await form.getByRole('button', { name: 'Remove the pending rate' }).click()
  await expect(germany.getByRole('button')).toHaveText('19%')
  await expect(germany).not.toContainText('Default')
  await expect(germany).not.toContainText('2099')
})
