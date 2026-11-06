import { eq } from 'drizzle-orm'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import commerce from '../../plugin'
// Item pages and redirects are the website plugin's (decision 0013): loaded beside this one.
import website from 'shade-plugin-website'
import { PAGES, websiteCollections } from 'shade-plugin-website/collections'
import { websiteRedirects } from 'shade-plugin-website/tables'
import {
  createEntry,
  getPluginBackup,
  getPluginImpact,
  publishEntry,
  readPluginModel,
  refreshPluginSwitch,
  setPluginEnabled,
  tables,
  turnOffPlugin,
  uninstallPlugin,
  updateEmailSettings,
  updatePaymentSettings
} from '@shadestack/plugin-sdk/testing'
import { SYSTEM_ACTOR_ID, type ServiceContext } from '@shadestack/plugin-sdk/server'
import {
  TEST_DATABASE_URL,
  builtinCollections,
  clearCollections,
  createTestDatabase,
  createVault,
  loadPlugins,
  noopHooks,
  pluginContext,
  registerCollectionActions,
  registerCollections,
  resetPermissions,
  setPluginSwitch,
  type TestDatabase
} from '@shadestack/plugin-sdk/testing'
import { categories, products } from '../../shared/collections'
import { commerceProducts } from '../../server/collections.generated.sql'

const pluginsDir = fileURLToPath(new URL('../../..', import.meta.url))

describe.skipIf(!TEST_DATABASE_URL)('switching off and uninstalling a plugin with item pages', () => {
  let test: TestDatabase
  let hooks: ServiceContext['hooks'] = noopHooks

  beforeAll(async () => {
    registerCollections([...builtinCollections, ...websiteCollections, categories, products])
    registerCollectionActions([...builtinCollections, ...websiteCollections, categories, products])
    test = await createTestDatabase()
    // The plugins' hooks, as the API runs them: the website plugin hears the switch (onPluginSwitch).
    hooks = (await loadPlugins([website, commerce], { db: test.db, migrate: true, pluginsDir })).hooks
    await test.db.insert(tables.plugins).values({ name: 'website', enabled: true, settings: {} })
    await refreshPluginSwitch(test.db)
    await test.db.insert(tables.settings).values({
      id: 1,
      values: { siteName: 'Voorbeeld', siteUrl: 'https://example.org', languages: { default: 'nl', others: [{ code: 'en', visible: true }] }, defaultSeo: { titleTemplate: '%s' } } as never
    })
    await updateEmailSettings(admin(), { driver: 'smtp', fromName: 'Voorbeeld', fromAddress: 'winkel@voorbeeld.test', smtp: { host: 'smtp.voorbeeld.test', port: 587, secure: false, username: '' } })
    await updatePaymentSettings(admin(), { provider: 'mollie', mollieApiKey: `test_${'a'.repeat(30)}` })
    await setPluginEnabled(admin(), 'commerce', { enabled: true })
    const mug = await createEntry(admin(), 'commerce-products', { data: { title: 'Mok', slug: 'mok', variants: [{ sku: 'MOK', priceCents: 1250 }] } })
    await publishEntry(admin(), 'commerce-products', mug.id, {})
    const template = await createEntry(admin(), PAGES, { data: { title: 'Product', slug: 'sjabloon', templateFor: 'commerce-products', itemPath: 'winkel', content: { version: 2, nodes: [] } } })
    await publishEntry(admin(), PAGES, template.id, {})
  })
  afterAll(async () => {
    setPluginSwitch([], [])
    clearCollections()
    resetPermissions()
    await test.drop()
  })

  function admin(): ServiceContext {
    return {
      db: test.db,
      actor: { id: SYSTEM_ACTOR_ID, role: 'admin', name: 'CLI' },
      via: 'admin',
      get files(): never {
        throw new Error('unused')
      },
      rebuild: { request: () => {}, flush: async () => {} },
      hooks,
      vault: createVault('a-test-secret-that-is-long-enough-to-use')
    }
  }

  const deleteRedirectsFrom = (from: string) => test.db.delete(websiteRedirects).where(eq(websiteRedirects.fromPath, from))
  // The site's pages and redirects as the read API serves them, under the website plugin's prefix (decision 0013).
  const paths = async () => (await readPluginModel(admin(), '/website/pages') as { path: string }[]).map(page => page.path)
  const redirects = async () => (await readPluginModel(admin(), '/website/redirects') as { from: string, to: string, status: number }[]).map(redirect => `${redirect.from} → ${redirect.to} (${redirect.status})`).sort()

  it('redirects its item pages while it is off, and takes the redirects away when it is back', async () => {
    expect(await paths()).toEqual(expect.arrayContaining(['/winkel/mok', '/en/winkel/mok']))
    expect((await getPluginImpact(admin(), 'commerce')).itemPages).toBe(2)

    // It holds data (a product), so its name must be typed.
    await expect(turnOffPlugin(admin(), 'commerce', { redirectItemsTo: '/' })).rejects.toMatchObject({ code: 'VALIDATION' })
    await turnOffPlugin(admin(), 'commerce', { confirm: 'commerce', redirectItemsTo: '/' })
    // The product page is gone from the site (and the site still builds), its addresses lead home for now.
    expect(await paths()).not.toContain('/winkel/mok')
    expect(await redirects()).toEqual(['/en/winkel/mok → / (302)', '/winkel/mok → / (302)'])

    await refreshPluginSwitch(test.db)
    await setPluginEnabled(admin(), 'commerce', { enabled: true })
    expect(await paths()).toContain('/winkel/mok')
    expect(await redirects()).toEqual([])
    // Removed when the website plugin hears the switch, and audited.
    const audit = await test.db.select().from(tables.auditLog)
    expect(audit.map(entry => entry.summary)).toContain('Removed 2 redirect(s) of the commerce plugin\'s item pages')
  })

  it('points a redirect at the item page again when the plugin is back', async () => {
    // An old address of the shop leads to the product page.
    // As the editor adds one: through the website plugin's own route.
    const add = website.server!.routes.find(route => route.method === 'POST' && route.path === '/redirects')!
    await add.handler(pluginContext(admin(), 'website'), { params: {}, query: {}, body: { from: '/oude-mok', to: '/winkel/mok', status: 301 }, headers: {}, ip: null })
    await turnOffPlugin(admin(), 'commerce', { confirm: 'commerce', redirectItemsTo: '/' })
    // While it is off, the old address leads home (no chain through the product page).
    expect(await redirects()).toContain('/oude-mok → / (301)')

    await refreshPluginSwitch(test.db)
    await setPluginEnabled(admin(), 'commerce', { enabled: true })
    expect(await redirects()).toEqual(['/oude-mok → /winkel/mok (301)'])
    await deleteRedirectsFrom('/oude-mok')
  })

  it('refuses a turn-off target that is not a redirect target, and normalises it', async () => {
    for (const target of ['/a?b', '/a/../b', 'winkel', 'ftp://x.nl']) {
      await expect(turnOffPlugin(admin(), 'commerce', { confirm: 'commerce', redirectItemsTo: target })).rejects.toMatchObject({ code: 'VALIDATION' })
    }
    await turnOffPlugin(admin(), 'commerce', { confirm: 'commerce', redirectItemsTo: '/aanbod/' })
    expect(await redirects()).toEqual(['/en/winkel/mok → /aanbod (302)', '/winkel/mok → /aanbod (302)'])
    await refreshPluginSwitch(test.db)
    await setPluginEnabled(admin(), 'commerce', { enabled: true })
    expect(await redirects()).toEqual([])
  })

  it('uninstalls it with its collections: backed up first, then gone', async () => {
    await turnOffPlugin(admin(), 'commerce', { confirm: 'commerce' })
    expect(await redirects()).toEqual([])
    const backup = await uninstallPlugin(admin(), 'commerce', { confirm: 'commerce' })
    expect(await test.db.select().from(commerceProducts)).toEqual([])
    const data = await getPluginBackup(admin(), backup.id) as { collections: Record<string, { data: { title: string } }[]> }
    expect(data.collections['commerce-products']!.map(entry => entry.data.title)).toEqual(['Mok'])
  })
})
