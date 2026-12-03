import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createEntry, grantCapability, publishEntry, testInstance, updateEmailSettings, type TestInstance } from '@shadestack/plugin-sdk/testing'
import payments from '@shadestack/plugin-payments'
import { storeMollieKey } from '@shadestack/plugin-payments/testing'
import commerce from '../../plugin.ts'
import { commerceStock } from '../../server/commerce.sql.ts'
import { listOrders } from '../../server/service.ts'
import { seedSampleOrders } from '../../testing/sample.ts'

const pluginDirs = { commerce: fileURLToPath(new URL('../..', import.meta.url)), payments: fileURLToPath(new URL('../../../payments', import.meta.url)) }

describe('sample orders', () => {
  let test: TestInstance

  beforeAll(async () => {
    test = await testInstance([commerce, payments], {
      pluginDirs,
      settings: { commerce: { shippingCents: 495, reservationMinutes: 30, notify: [] } },
      context: () => ({ mail: { send: async () => {} } })
    })
    await grantCapability(test.db, 'payments', 'network', { hosts: ['api.mollie.com'] })
    await storeMollieKey({ ...test, db: test.owner })
    const ctx = test.ctx()
    await updateEmailSettings(ctx, { driver: 'smtp', fromName: 'Voorbeeld', fromAddress: 'winkel@voorbeeld.test', smtp: { host: 'smtp.voorbeeld.test', port: 587, secure: false, username: '' } })
    const band = await createEntry(ctx, 'commerce-products', { data: { title: 'Band', slug: 'band', variants: [{ sku: 'BAND', label: '', priceCents: 2995, trackStock: true }] } })
    await publishEntry(ctx, 'commerce-products', band.id, {})
    const lamp = await createEntry(ctx, 'commerce-products', { data: { title: 'Lamp', slug: 'lamp', variants: [{ sku: 'LAMP', label: '', priceCents: 1495 }] } })
    await publishEntry(ctx, 'commerce-products', lamp.id, {})
    await test.owner.insert(commerceStock).values({ sku: 'BAND', onHand: 20 }).onConflictDoUpdate({ target: commerceStock.sku, set: { onHand: 20 } })
  }, 60_000)
  afterAll(() => test.close())

  it('places orders through checkout and takes them to paid, shipped and refunded, and adds nothing on a second run', async () => {
    expect(await seedSampleOrders(test.ctx(), { skus: ['BAND', 'LAMP'] })).toEqual({ placed: 6 })
    const { items } = await listOrders(test.ctx(), { perPage: 50 })
    const count = (status: string) => items.filter(order => order.status === status).length
    expect([count('paid'), count('fulfilled'), count('refunded')]).toEqual([3, 2, 1])
    expect(items.find(order => order.status === 'refunded')!.refundedCents).toBe(items.find(order => order.status === 'refunded')!.totalCents)

    expect(await seedSampleOrders(test.ctx(), { skus: ['BAND', 'LAMP'] })).toEqual({ placed: 0 })
    expect((await listOrders(test.ctx(), { perPage: 50 })).items).toHaveLength(6)
  })

  it('refuses without SKUs', async () => {
    await expect(seedSampleOrders(test.ctx(), { skus: [] })).rejects.toThrow('No SKUs')
  })
})
