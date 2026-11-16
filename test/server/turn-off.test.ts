import { eq } from 'drizzle-orm'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import commerce from '../../plugin.ts'
// Item pages and redirects are the website plugin's (decision 0013): loaded beside this one.
import website from '@shadestack/plugin-website'
import { PAGES, websiteCollections } from '@shadestack/plugin-website/collections'
import { websiteRedirects } from '@shadestack/plugin-website/tables'
import {
  createEntry,
  getPluginBackup,
  getPluginImpact,
  loadPlugins,
  noopHooks,
  pluginContext,
  publishEntry,
  readPluginModel,
  refreshPluginSwitch,
  runQueuedJobs,
  setPluginEnabled as switchNow,
  TEST_DATABASE_URL,
  tables,
  testInstance,
  type TestInstance,
  turnOffPlugin as turnOffNow,
  uninstallPlugin,
  updateEmailSettings,
  updatePaymentSettings
} from '@shadestack/plugin-sdk/testing'
import type { ServiceContext } from '@shadestack/plugin-sdk/server'
import { commerceProducts } from '../../server/collections.generated.sql.ts'

// The website plugin hears a switch on SHADE's worker, after it (SHADE decision 0051): these run its deliveries as the
// worker would, so its redirects follow at once.
const deliver = async (ctx: ServiceContext) => {
  for (let round = 0; round < 5 && (await runQueuedJobs(ctx)).length; round++);
}
const setPluginEnabled: typeof switchNow = async (...args) => {
  const info = await switchNow(...args)
  await deliver(args[0])
  return info
}
const turnOffPlugin: typeof turnOffNow = async (...args) => {
  const impact = await turnOffNow(...args)
  await deliver(args[0])
  return impact
}

const pluginsDir = fileURLToPath(new URL('../../..', import.meta.url))

describe.skipIf(!TEST_DATABASE_URL)('switching off and uninstalling a plugin with item pages', () => {
  let test: TestInstance
  let hooks: ServiceContext['hooks'] = noopHooks

  beforeAll(async () => {
    test = await testInstance([website, commerce], {
      pluginsDir,
      site: { languages: { default: 'nl', others: [{ code: 'en', visible: true }] } },
      context: () => ({ hooks })
    })
    // The plugins' hooks, as the API runs them: the website plugin hears the switch (onPluginSwitch).
    hooks = (await loadPlugins([website, commerce], { db: test.db, migrate: false, pluginsDir })).hooks
    await refreshPluginSwitch(test.db)
    await updateEmailSettings(admin(), { driver: 'smtp', fromName: 'Voorbeeld', fromAddress: 'winkel@voorbeeld.test', smtp: { host: 'smtp.voorbeeld.test', port: 587, secure: false, username: '' } })
    await updatePaymentSettings(admin(), { provider: 'mollie', mollieApiKey: `test_${'a'.repeat(30)}` })
    await setPluginEnabled(admin(), 'commerce', { enabled: true })
    const mug = await createEntry(admin(), 'commerce-products', { data: { title: 'Mok', slug: 'mok', variants: [{ sku: 'MOK', priceCents: 1250 }] } })
    await publishEntry(admin(), 'commerce-products', mug.id, {})
    const template = await createEntry(admin(), PAGES, { data: { title: 'Product', slug: 'sjabloon', templateFor: 'commerce-products', itemPath: 'winkel', content: { version: 2, nodes: [] } } })
    await publishEntry(admin(), PAGES, template.id, {})
  })
  afterAll(() => test.close())

  const admin = () => test.ctx('admin')

  const deleteRedirectsFrom = (from: string) => test.db.delete(websiteRedirects).where(eq(websiteRedirects.fromPath, from))
  // The site's pages and redirects as the read API serves them, under the website plugin's prefix (decision 0013).
  const paths = async () => (await readPluginModel(admin(), '/website/pages') as { path: string }[]).map(page => page.path)
  const redirects = async () => (await readPluginModel(admin(), '/website/redirects') as { from: string, to: string, status: number }[]).map(redirect => `${redirect.from} → ${redirect.to} (${redirect.status})`).sort()

  it('redirects its item pages while it is off, and takes the redirects away when it is back', async () => {
    expect(await paths()).toEqual(expect.arrayContaining(['/winkel/mok', '/en/winkel/mok']))
    expect((await getPluginImpact(admin(), 'commerce')).itemPages).toBe(2)

    // It holds data (a product), and switches off without its name typed: only uninstalling asks for it.
    await turnOffPlugin(admin(), 'commerce', { redirectItemsTo: '/' })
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
    await turnOffPlugin(admin(), 'commerce', { redirectItemsTo: '/' })
    // While it is off, the old address leads home (no chain through the product page).
    expect(await redirects()).toContain('/oude-mok → / (301)')

    await refreshPluginSwitch(test.db)
    await setPluginEnabled(admin(), 'commerce', { enabled: true })
    expect(await redirects()).toEqual(['/oude-mok → /winkel/mok (301)'])
    await deleteRedirectsFrom('/oude-mok')
  })

  it('refuses a turn-off target that is not a redirect target, and normalises it', async () => {
    for (const target of ['/a?b', '/a/../b', 'winkel', 'ftp://x.nl']) {
      await expect(turnOffPlugin(admin(), 'commerce', { redirectItemsTo: target })).rejects.toMatchObject({ code: 'VALIDATION' })
    }
    await turnOffPlugin(admin(), 'commerce', { redirectItemsTo: '/aanbod/' })
    expect(await redirects()).toEqual(['/en/winkel/mok → /aanbod (302)', '/winkel/mok → /aanbod (302)'])
    await refreshPluginSwitch(test.db)
    await setPluginEnabled(admin(), 'commerce', { enabled: true })
    expect(await redirects()).toEqual([])
  })

  it('uninstalls it with its collections: backed up first, then gone', async () => {
    await turnOffPlugin(admin(), 'commerce', {})
    expect(await redirects()).toEqual([])
    const backup = await uninstallPlugin(admin(), 'commerce', { confirm: 'commerce' })
    expect(await test.db.select().from(commerceProducts)).toEqual([])
    const data = await getPluginBackup(admin(), backup.id) as { collections: Record<string, { data: { title: string } }[]> }
    expect(data.collections['commerce-products']!.map(entry => entry.data.title)).toEqual(['Mok'])
  })
})
