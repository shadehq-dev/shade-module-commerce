import { expect, test } from '@playwright/test'
import { setUpEmail } from '@shadestack/e2e/helpers'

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

  // Prices include VAT at the product's rate: 21, 9 or 0 (decision 0018); the editor offers the three.
  const reduced = await page.request.post('/api/collections/commerce-products', { data: { data: { title: `Boek ${sku}`, slug: `boek-${sku.toLowerCase()}`, vatRate: '9', variants: [{ sku: `B-${sku}`, priceCents: 1999 }] } } })
  expect(reduced.ok()).toBe(true)
  expect((await page.request.post('/api/collections/commerce-products', { data: { data: { title: 'Fout', slug: `fout-${sku.toLowerCase()}`, vatRate: '6', variants: [{ sku: `F-${sku}`, priceCents: 1 }] } } })).status()).toBe(422)
  await page.goto(`/collections/commerce-products/${product.id}`)
  await expect(page.getByText('VAT rate')).toBeVisible()

  // A SKU belongs to one product: a second product selling it is refused on publish.
  const copy = await (await page.request.post('/api/collections/commerce-products', { data: { data: { title: `Kopie ${sku}`, slug: `kopie-${sku.toLowerCase()}`, variants: [{ sku, priceCents: 999 }] } } })).json() as { id: string }
  const refused = await page.request.post(`/api/collections/commerce-products/${copy.id}/publish`, { data: {} })
  expect(refused.status()).toBe(422)
  expect(JSON.stringify(await refused.json())).toContain('Another product already sells this SKU')

  // The shop can require the terms (decision 11): a setting on the Plugins page.
  await page.goto('/plugins')
  await page.getByTestId('plugin-commerce').getByRole('button', { name: /Settings/ }).click()
  await expect(page.getByText('Require accepting the terms', { exact: true })).toBeVisible()
  // In three sections (UI review 5e), and amounts in euros, kept as cents.
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { level: 3 })).toHaveText(['Shipping', 'Orders and checkout', 'Invoices and seller details'])
  const shipping = dialog.getByRole('spinbutton', { name: 'Shipping', exact: true })
  await shipping.fill('4.95')
  await shipping.blur()
  await expect(shipping).toHaveValue('€4.95')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Settings saved').first()).toBeVisible()
  const catalog = await (await page.request.get('/api/plugins/catalog')).json() as { name: string, settings?: { values: Record<string, unknown> } }[]
  expect(catalog.find(plugin => plugin.name === 'commerce')?.settings?.values.shippingCents).toBe(495)
  await page.getByTestId('plugin-commerce').getByRole('button', { name: /Settings/ }).click()
  // Shipping by weight (decision 0018): bands of a surcharge from a parcel weight.
  await expect(page.getByText('Shipping by weight', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Add a weight band' })).toBeVisible()
  await page.keyboard.press('Escape')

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
  const redirects = await (await page.request.get('/api/plugins/website/redirects?perPage=100')).json() as { items: { from: string, to: string, status: number, source: string }[] }
  expect(redirects.items.find(item => item.from.endsWith(`/${slug}`))).toMatchObject({ to: '/', status: 302, source: 'plugin' })

  // On again: the product page is back, the redirects are gone.
  expect((await page.request.put('/api/plugins/catalog/commerce/enabled', { data: { enabled: true } })).ok()).toBe(true)
  const after = await (await page.request.get('/api/plugins/website/redirects?perPage=100')).json() as { items: { from: string }[] }
  expect(after.items.some(item => item.from.endsWith(`/${slug}`))).toBe(false)
})

test('its retention kinds are on the Settings screen, with their default periods', async ({ page }) => {
  await page.goto('/settings')
  await expect(page.getByText('Data retention', { exact: true })).toBeVisible()
  await expect(page.getByRole('spinbutton', { name: 'Orders', exact: true })).toHaveValue('2557')
  await expect(page.getByRole('spinbutton', { name: 'Orders never paid' })).toHaveValue('90')
})
