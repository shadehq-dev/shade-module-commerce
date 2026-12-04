import { eq } from 'drizzle-orm'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import payments from '@shadestack/module-payments'
import commerce from '../../module.ts'
// Item pages and redirects are the website module's (decision 0012): loaded beside this one.
import website from '@shadestack/module-website'
import { PAGES, websiteCollections } from '@shadestack/module-website/collections'
import { websiteRedirects } from '@shadestack/module-website/tables'
import {
  createEntry,
  getModuleBackup,
  getModuleImpact,
  moduleContext,
  publishEntry,
  readModuleModel,
  refreshInstalledModuleSwitch,
  runQueuedJobs,
  setModuleEnabled as switchNow,
  tables,
  testInstance,
  type TestInstance,
  turnOffModule as turnOffNow,
  uninstallModule,
  updateEmailSettings
} from '@shadestack/module-sdk/testing'
import type { ServiceContext } from '@shadestack/module-sdk/server'
import { commerceProducts } from '../../server/collections.generated.sql.ts'

// The website module hears a switch on SHADE's worker, after it (SHADE decision 0014): these run its deliveries as the
// worker would, so its redirects follow at once.
const deliver = async (ctx: ServiceContext) => {
  for (let round = 0; round < 5 && (await runQueuedJobs(ctx)).length; round++);
}
const setModuleEnabled: typeof switchNow = async (...args) => {
  const info = await switchNow(...args)
  await deliver(args[0])
  return info
}
const turnOffModule: typeof turnOffNow = async (...args) => {
  const impact = await turnOffNow(...args)
  await deliver(args[0])
  return impact
}

const modulesDir = fileURLToPath(new URL('../../..', import.meta.url))

describe('switching off and uninstalling a plugin with item pages', () => {
  let test: TestInstance

  beforeAll(async () => {
    test = await testInstance([website, commerce, payments], {
      modulesDir,
      site: { languages: { default: 'nl', others: [{ code: 'en', visible: true }] } }
    })
    await refreshInstalledModuleSwitch(test.owner)
    await updateEmailSettings(admin(), { driver: 'smtp', fromName: 'Voorbeeld', fromAddress: 'winkel@voorbeeld.test', smtp: { host: 'smtp.voorbeeld.test', port: 587, secure: false, username: '' } })
    await setModuleEnabled(admin(), 'commerce', { enabled: true })
    const mug = await createEntry(admin(), 'commerce-products', { data: { title: 'Mok', slug: 'mok', variants: [{ sku: 'MOK', priceCents: 1250 }] } })
    await publishEntry(admin(), 'commerce-products', mug.id, {})
    const template = await createEntry(admin(), PAGES, { data: { title: 'Product', slug: 'sjabloon', templateFor: 'commerce-products', itemPath: 'winkel', content: { version: 2, nodes: [] } } })
    await publishEntry(admin(), PAGES, template.id, {})
    // SHADE follows the addresses after each publish on the worker; the site's `/pages` reads what it stored.
    await deliver(admin())
  })
  afterAll(() => test.close())

  const admin = () => test.ctx('admin')

  const deleteRedirectsFrom = (from: string) => test.owner.delete(websiteRedirects).where(eq(websiteRedirects.fromPath, from))
  // The site's pages and redirects as the read API serves them, under the website module's prefix (decision 0012).
  const paths = async () => (await readModuleModel(admin(), '/website/pages') as { path: string }[]).map(page => page.path)
  const redirects = async () => (await readModuleModel(admin(), '/website/redirects') as { from: string, to: string, status: number }[]).map(redirect => `${redirect.from} → ${redirect.to} (${redirect.status})`).sort()

  it('redirects its item pages while it is off, and takes the redirects away when it is back', async () => {
    expect(await paths()).toEqual(expect.arrayContaining(['/winkel/mok', '/en/winkel/mok']))
    expect((await getModuleImpact(admin(), 'commerce')).itemPages).toBe(2)

    // It holds data (a product), and switches off without its name typed: only uninstalling asks for it.
    await turnOffModule(admin(), 'commerce', { redirectItemsTo: '/' })
    // The product page is gone from the site (and the site still builds), its addresses lead home for now.
    expect(await paths()).not.toContain('/winkel/mok')
    expect(await redirects()).toEqual(['/en/winkel/mok → / (302)', '/winkel/mok → / (302)'])

    await refreshInstalledModuleSwitch(test.owner)
    await setModuleEnabled(admin(), 'commerce', { enabled: true })
    expect(await paths()).toContain('/winkel/mok')
    expect(await redirects()).toEqual([])
    // Removed when the website module hears the switch, and audited.
    const audit = await test.owner.select().from(tables.auditLog)
    expect(audit.map(entry => entry.summary)).toContain('Removed 2 redirect(s) of the commerce plugin\'s item pages')
  })

  it('points a redirect at the item page again when the plugin is back', async () => {
    // An old address of the shop leads to the product page.
    // As the editor adds one: through the website module's own route.
    const add = website.server!.routes.find(route => route.method === 'POST' && route.path === '/redirects')!
    await add.handler(moduleContext(admin(), 'website'), { params: {}, query: {}, body: { from: '/oude-mok', to: '/winkel/mok', status: 301 }, headers: {}, ip: null })
    await turnOffModule(admin(), 'commerce', { redirectItemsTo: '/' })
    // While it is off, the old address leads home (no chain through the product page).
    expect(await redirects()).toContain('/oude-mok → / (301)')

    await refreshInstalledModuleSwitch(test.owner)
    await setModuleEnabled(admin(), 'commerce', { enabled: true })
    expect(await redirects()).toEqual(['/oude-mok → /winkel/mok (301)'])
    await deleteRedirectsFrom('/oude-mok')
  })

  it('refuses a turn-off target that is not a redirect target, and normalises it', async () => {
    for (const target of ['/a?b', '/a/../b', 'winkel', 'ftp://x.nl']) {
      await expect(turnOffModule(admin(), 'commerce', { redirectItemsTo: target })).rejects.toMatchObject({ code: 'VALIDATION' })
    }
    await turnOffModule(admin(), 'commerce', { redirectItemsTo: '/aanbod/' })
    expect(await redirects()).toEqual(['/en/winkel/mok → /aanbod (302)', '/winkel/mok → /aanbod (302)'])
    await refreshInstalledModuleSwitch(test.owner)
    await setModuleEnabled(admin(), 'commerce', { enabled: true })
    expect(await redirects()).toEqual([])
  })

  it('uninstalls it with its collections: backed up first, then gone', async () => {
    await turnOffModule(admin(), 'commerce', {})
    expect(await redirects()).toEqual([])
    const backup = await uninstallModule(admin(), 'commerce', { confirm: 'commerce' })
    expect(await test.owner.select().from(commerceProducts)).toEqual([])
    const data = await getModuleBackup(admin(), backup.id) as { collections: Record<string, { data: { title: string } }[]> }
    expect(data.collections['commerce-products']!.map(entry => entry.data.title)).toEqual(['Mok'])
  })
})
