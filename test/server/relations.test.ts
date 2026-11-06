import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import commerce from '../../plugin'
import { createEntry, getEntry, listEntries, listPublicEntries, publishEntry } from '@shadestack/plugin-sdk/testing'
import { SYSTEM_ACTOR_ID, type ServiceContext } from '@shadestack/plugin-sdk/server'
import {
  TEST_DATABASE_URL,
  builtinCollections,
  clearCollections,
  createTestDatabase,
  loadPlugins,
  noopHooks,
  registerCollectionActions,
  registerCollections,
  resetPermissions,
  setPluginSwitch,
  type TestDatabase
} from '@shadestack/plugin-sdk/testing'
import { categories, products } from '../../shared/collections'

const pluginsDir = fileURLToPath(new URL('../../..', import.meta.url))

/*
 * Relations loaded with `depth` (products → their category) are checked per target collection: an actor that may
 * read products but not categories gets the category's id, never its data.
 */
describe.skipIf(!TEST_DATABASE_URL)('relations loaded with depth', () => {
  let test: TestDatabase
  let productId: string
  let categoryId: string

  const ctx = (actor: ServiceContext['actor']): ServiceContext => ({
    db: test.db,
    actor,
    via: 'admin',
    get files(): never {
      throw new Error('unused')
    },
    rebuild: { request: () => {}, flush: async () => {} },
    hooks: noopHooks
  })
  const admin = () => ctx({ id: SYSTEM_ACTOR_ID, role: 'admin', name: 'CLI' })
  /** A data token (decision 0006) granted products only. */
  const productsToken = () => ctx({ id: SYSTEM_ACTOR_ID, role: 'admin', name: 'CLI', grants: { 'commerce-products': 'read' } })

  beforeAll(async () => {
    registerCollections([...builtinCollections, categories, products])
    registerCollectionActions([...builtinCollections, categories, products])
    test = await createTestDatabase()
    await loadPlugins([commerce], { db: test.db, migrate: true, pluginsDir })
    setPluginSwitch(['commerce'], ['commerce'])
    const category = await createEntry(admin(), 'commerce-categories', { data: { title: 'Mokken', slug: 'mokken', description: 'Alleen voor intern gebruik' } })
    categoryId = category.id
    await publishEntry(admin(), 'commerce-categories', categoryId, {})
    const product = await createEntry(admin(), 'commerce-products', { data: { title: 'Mok', slug: 'mok', category: categoryId, variants: [{ sku: 'MOK', label: '', priceCents: 1250 }] } })
    productId = product.id
    await publishEntry(admin(), 'commerce-products', productId, {})
  }, 60_000)
  afterAll(async () => {
    setPluginSwitch([], [])
    clearCollections()
    resetPermissions()
    await test.drop()
  })

  it('loads the related entry for an actor who may read both collections', async () => {
    const entry = await getEntry(admin(), 'commerce-products', productId, { depth: 1 })
    expect(entry.data.category).toMatchObject({ id: categoryId, collection: 'commerce-categories', data: { title: 'Mokken' } })
  })

  it('keeps the id of a collection the actor may not read', async () => {
    const token = productsToken()
    expect((await getEntry(token, 'commerce-products', productId, { depth: 2 })).data.category).toBe(categoryId)
    const list = await listEntries(token, 'commerce-products', { depth: 2 })
    expect(list.items[0]!.data.category).toBe(categoryId)
    const published = await listPublicEntries(token, 'commerce-products', { depth: 2 })
    expect(published.items[0]!.data.category).toBe(categoryId)
  })
})
