import { eq } from 'drizzle-orm'
import '../../../blocks'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import commerce from '../plugin'
import type { ServiceContext } from '../../../platform/context'
import { tables } from '../../../platform/db'
import { createTestDatabase, TEST_DATABASE_URL, type TestDatabase } from '../../../platform/db/testing'
import { noopHooks } from '../../../platform/hooks'
import { registerCollectionActions, resetPermissions } from '../../../platform/permissions'
import { loadPlugins, setPluginSwitch } from '../../../platform/plugins'
import { createVault } from '../../../platform/vault'
import { SYSTEM_ACTOR_ID } from '../../../features/audit/server/audit'
import { updateEmailSettings } from '../../../features/email/server/email'
import { builtinCollections, clearCollections, registerCollections } from '../../../features/entries/shared'
import { createEntry, publishEntry } from '../../../features/entries/server/collections'
import { updatePaymentSettings } from '../../../features/payments/server/payments'
import { refreshPluginSwitch, setPluginEnabled } from '../../../features/plugins/server/plugins'
import { getPluginBackup, getPluginImpact, turnOffPlugin, uninstallPlugin } from '../../../features/plugins/server/turn-off'
import { listPublicPages } from '../../../features/publishing/server/public'
import { createRedirect, listPublicRedirects } from '../../../features/redirects/server/redirects'
import { categories, products } from '../shared/collections'

const pluginsDir = fileURLToPath(new URL('../..', import.meta.url))

describe.skipIf(!TEST_DATABASE_URL)('switching off and uninstalling a plugin with item pages', () => {
  let test: TestDatabase

  beforeAll(async () => {
    registerCollections([...builtinCollections, categories, products])
    registerCollectionActions([...builtinCollections, categories, products])
    test = await createTestDatabase()
    await loadPlugins([commerce], { db: test.db, migrate: true, pluginsDir })
    await test.db.insert(tables.settings).values({
      id: 1,
      values: { siteName: 'Voorbeeld', siteUrl: 'https://example.org', languages: { default: 'nl', others: [{ code: 'en', visible: true }] }, defaultSeo: { titleTemplate: '%s' } } as never
    })
    await updateEmailSettings(admin(), { driver: 'smtp', fromName: 'Voorbeeld', fromAddress: 'winkel@voorbeeld.test', smtp: { host: 'smtp.voorbeeld.test', port: 587, secure: false, username: '' } })
    await updatePaymentSettings(admin(), { provider: 'mollie', mollieApiKey: `test_${'a'.repeat(30)}` })
    await setPluginEnabled(admin(), 'commerce', { enabled: true })
    const mug = await createEntry(admin(), 'commerce-products', { data: { title: 'Mok', slug: 'mok', variants: [{ sku: 'MOK', priceCents: 1250 }] } })
    await publishEntry(admin(), 'commerce-products', mug.id, {})
    const template = await createEntry(admin(), 'pages', { data: { title: 'Product', slug: 'sjabloon', templateFor: 'commerce-products', itemPath: 'winkel', content: [] } })
    await publishEntry(admin(), 'pages', template.id, {})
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
      get storage(): never {
        throw new Error('unused')
      },
      deploy: { request: () => {}, flush: async () => {} },
      hooks: noopHooks,
      vault: createVault('a-test-secret-that-is-long-enough-to-use')
    }
  }

  const deleteRedirectsFrom = (from: string) => test.db.delete(tables.redirects).where(eq(tables.redirects.fromPath, from))
  const paths = async () => (await listPublicPages(admin())).map(page => page.path)
  const redirects = async () => (await listPublicRedirects(admin())).map(redirect => `${redirect.from} → ${redirect.to} (${redirect.status})`).sort()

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
    // Removed in the switch's transaction, and audited.
    const audit = await test.db.select().from(tables.auditLog)
    expect(audit.map(entry => entry.summary)).toContain('Removed 2 redirect(s) of the commerce plugin\'s item pages')
  })

  it('points a redirect at the item page again when the plugin is back', async () => {
    // An old address of the shop leads to the product page.
    await createRedirect(admin(), { from: '/oude-mok', to: '/winkel/mok', status: 301 })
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
    expect(await test.db.select().from(tables.commerceProducts)).toEqual([])
    const data = await getPluginBackup(admin(), backup.id) as { collections: Record<string, { data: { title: string } }[]> }
    expect(data.collections['commerce-products']!.map(entry => entry.data.title)).toEqual(['Mok'])
  })
})
