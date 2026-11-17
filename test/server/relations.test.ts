import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import commerce from '../../plugin.ts'
import { createEntry, getEntry, listEntries, listPublicEntries, publishEntry } from '@shadestack/plugin-sdk/testing'
import type { ServiceContext } from '@shadestack/plugin-sdk/server'
import { TEST_DATABASE_URL, testInstance, type TestInstance } from '@shadestack/plugin-sdk/testing'

const pluginsDir = fileURLToPath(new URL('../../..', import.meta.url))

/*
 * Relations loaded with `depth` (products → their category) are checked per target collection: an actor that may
 * read products but not categories gets the category's id, never its data.
 */
describe.skipIf(!TEST_DATABASE_URL)('relations loaded with depth', () => {
  let test: TestInstance
  let productId: string
  let categoryId: string

  const admin = () => test.ctx('admin')
  /** A data token (decision 0006) that may read products only (its actions as core's `dataTokenActions` gives them). */
  const productsToken = () => test.ctx('admin', { extra: { actor: { ...admin().actor!, token: { kind: 'data', actions: ['collections.commerce-products.read'] } } satisfies NonNullable<ServiceContext['actor']> } })

  beforeAll(async () => {
    test = await testInstance([commerce], { pluginsDir })
    const category = await createEntry(admin(), 'commerce-categories', { data: { title: 'Mokken', slug: 'mokken', description: 'Alleen voor intern gebruik' } })
    categoryId = category.id
    await publishEntry(admin(), 'commerce-categories', categoryId, {})
    const product = await createEntry(admin(), 'commerce-products', { data: { title: 'Mok', slug: 'mok', category: categoryId, variants: [{ sku: 'MOK', label: '', priceCents: 1250 }] } })
    productId = product.id
    await publishEntry(admin(), 'commerce-products', productId, {})
  }, 60_000)
  afterAll(() => test.close())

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
