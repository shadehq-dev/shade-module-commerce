import { fileURLToPath } from 'node:url'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import payments from '@shadestack/plugin-payments'
import { fakeMollie, paymentsPayments, storeMollieKey, type FakeMollie } from '@shadestack/plugin-payments/testing'
import { createEntry, findPersonalData, grantCapability, publishEntry, tables, testInstance, type TestInstance } from '@shadestack/plugin-sdk/testing'
import type { PluginAccount, ServiceContext } from '@shadestack/plugin-sdk/server'
import commerce from '../../plugin.ts'
import { commerceOrderLines, commerceOrders, commerceOrganisationAddresses } from '../../server/commerce.sql.ts'
import { changeCart } from '../../server/cart.ts'
import { checkoutForOrganisation, deleteOrganisationAddress, organisationAddresses, organisationOrders, organisationPanel, saveOrganisationAddress } from '../../server/organisations.ts'
import { getOrder } from '../../server/service.ts'

/** Counters in memory, as the payments plugin's tests give them. */
function memoryCounters(): NonNullable<ServiceContext['counters']> {
  const counts = new Map<string, number>()
  return {
    hit: async (key, window) => {
      const count = (counts.get(key) ?? 0) + 1
      counts.set(key, count)
      return { count, allowed: count <= window.limit, resetAt: Date.now() + window.windowMs }
    },
    peek: async key => counts.get(key) ?? 0,
    reset: async key => void counts.delete(key),
    keys: async prefix => [...counts.keys()].filter(key => key.startsWith(prefix))
  }
}

/** An organisation's id, as core's table types it. */
type OrganisationKey = typeof tables.organisations.$inferSelect['id']

const pluginsDir = fileURLToPath(new URL('../../..', import.meta.url))
const warehouse = { label: 'Warehouse', name: 'Inkoop Acme', address: { line1: 'Voorbeeldstraat 1', postalCode: '1011 AB', city: 'Amsterdam', country: 'NL' as const } }

/*
 * Ordering for an organisation (SHADE decision 0054, batch M4c): a buyer orders for their organisation to one of its
 * addresses, a viewer reads its orders, nobody else sees them, and the order keeps the organisation's name when the
 * organisation goes.
 */
describe('commerce for organisations (SHADE decision 0054)', () => {
  let test: TestInstance
  let mollie: FakeMollie
  let counters: ReturnType<typeof memoryCounters>

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
    test = await testInstance([commerce, payments], {
      pluginsDir,
      settings: { commerce: { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'] } },
      context: () => ({ mail: { send: async () => {} }, messages: { publish: async () => {}, subscribe: async () => async () => {} }, ...(counters ? { counters } : {}) })
    })
    await grantCapability(test.db, 'payments', 'network', { hosts: ['api.mollie.com'] })
    const mug = await createEntry(test.ctx('admin'), 'commerce-products', { data: { title: 'Mok', slug: 'mok', variants: [{ sku: 'MOK', label: '', priceCents: 1250, trackStock: false }] } })
    await publishEntry(test.ctx('admin'), 'commerce-products', mug.id, {})
  }, 60_000)
  afterAll(async () => {
    vi.useRealTimers()
    await test.close()
  })
  afterEach(() => mollie.restore())
  beforeEach(async () => {
    vi.setSystemTime(Date.now() + 61_000)
    counters = memoryCounters()
    mollie = fakeMollie()
    await test.db.delete(tables.holds)
    await test.db.delete(commerceOrderLines)
    await test.db.delete(commerceOrders)
    await test.db.delete(paymentsPayments)
    await test.db.delete(tables.organisations)
    await test.db.delete(tables.accounts)
    await storeMollieKey(test)
  })

  const site = () => test.ctx(null)

  /** An account in an organisation, with the plugin's roles there as an account route hands them over. */
  async function member(email: string, organisationId: OrganisationKey, roles: ('buyer' | 'viewer')[]): Promise<PluginAccount> {
    const [account] = await test.db.insert(tables.accounts).values({ email, name: email.split('@')[0]! }).returning()
    await test.db.insert(tables.accountLogins).values({ id: account!.id, email, name: account!.name, emailVerified: true })
    await test.db.insert(tables.organisationMembers).values({ organisationId, accountId: account!.id, rank: 'member' })
    const abilities = { viewer: ['organisation-orders.read'], buyer: ['organisation-orders.place', 'organisation-addresses.manage', 'organisation-orders.read'] }
    return { id: account!.id, email, roles: roles.map(role => ({ role, scope: organisationId, abilities: abilities[role] })) }
  }
  async function organisation(name: string): Promise<OrganisationKey> {
    const [row] = await test.db.insert(tables.organisations).values({ name }).returning()
    return row!.id
  }
  const cart = async () => (await changeCart(site(), { sku: 'MOK', quantity: 2 }, true)).id

  it('lets a buyer keep the organisation\'s addresses and order to one of them, as the organisation', async () => {
    const acme = await organisation('Acme BV')
    const buyer = await member('inkoop@acme.test', acme, ['buyer'])
    const viewer = await member('boekhouding@acme.test', acme, ['viewer'])

    const { addresses: [saved] } = await saveOrganisationAddress(site(), buyer, acme, warehouse)
    expect(saved).toMatchObject({ label: 'Warehouse', name: 'Inkoop Acme' })
    await expect(saveOrganisationAddress(site(), viewer, acme, warehouse)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(organisationAddresses(site(), viewer, acme)).rejects.toMatchObject({ code: 'FORBIDDEN' })

    const placed = await checkoutForOrganisation(site(), buyer, acme, { cart: await cart(), address: saved!.id, vatNumber: 'NL123456789B01' }, { idempotencyKey: 'b2b-1', ip: null })
    expect(placed.pay).toMatch(/^https:\/\/mollie\.test\/checkout\//)
    const order = await getOrder(test.ctx('admin'), placed.order)
    expect(order).toMatchObject({ organisationName: 'Acme BV', company: 'Acme BV', vatNumber: 'NL123456789B01', email: 'inkoop@acme.test', name: 'Inkoop Acme', shippingAddress: warehouse.address })

    // Its viewers and buyers read it; a viewer does not order.
    expect((await organisationOrders(site(), viewer, acme, {})).orders).toMatchObject([{ id: placed.order }])
    await expect(checkoutForOrganisation(site(), viewer, acme, { cart: await cart(), address: saved!.id }, { idempotencyKey: 'b2b-2', ip: null })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    // The team sees it on the organisation's panel.
    expect(await organisationPanel(test.ctx('admin'), acme)).toMatchObject({ count: 1, orders: [{ id: placed.order }], addresses: [{ label: 'Warehouse' }] })
    await expect(organisationPanel(test.ctx('ai'), acme)).rejects.toMatchObject({ code: 'FORBIDDEN' })

    await deleteOrganisationAddress(site(), buyer, acme, saved!.id)
    expect((await organisationAddresses(site(), buyer, acme)).addresses).toEqual([])
  })

  it('keeps one organisation\'s orders and addresses from another\'s people, whatever they send', async () => {
    const acme = await organisation('Acme BV')
    const other = await organisation('Other BV')
    const buyer = await member('inkoop@acme.test', acme, ['buyer'])
    const stranger = await member('inkoop@other.test', other, ['buyer'])
    const { addresses: [saved] } = await saveOrganisationAddress(site(), buyer, acme, warehouse)
    await checkoutForOrganisation(site(), buyer, acme, { cart: await cart(), address: saved!.id }, { idempotencyKey: 'b2b-3', ip: null })

    await expect(organisationOrders(site(), stranger, acme, {})).rejects.toMatchObject({ code: 'FORBIDDEN' })
    // A role for one organisation claimed for another: still refused, the account is not in it.
    await expect(organisationOrders(site(), { ...stranger, roles: stranger.roles.map(role => ({ ...role, scope: acme })) }, acme, {})).rejects.toMatchObject({ code: 'FORBIDDEN' })
    // Another organisation's address is no address of one's own.
    const { addresses: [theirs] } = await saveOrganisationAddress(site(), stranger, other, warehouse)
    await expect(checkoutForOrganisation(site(), buyer, acme, { cart: await cart(), address: theirs!.id }, { idempotencyKey: 'b2b-4', ip: null })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(deleteOrganisationAddress(site(), stranger, other, saved!.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(organisationOrders(site(), undefined, acme, {})).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
  })

  it('keeps an organisation\'s orders when it is deleted, with its name; its addresses go with it', async () => {
    const acme = await organisation('Acme BV')
    const buyer = await member('inkoop@acme.test', acme, ['buyer'])
    const { addresses: [saved] } = await saveOrganisationAddress(site(), buyer, acme, warehouse)
    const placed = await checkoutForOrganisation(site(), buyer, acme, { cart: await cart(), address: saved!.id }, { idempotencyKey: 'b2b-5', ip: null })

    // A person's export finds the addresses of their organisations; they are the organisation's to keep.
    const found = await findPersonalData(test.ctx('admin'), { email: 'inkoop@acme.test' })
    expect(found.kinds.find(kind => kind.key === 'commerce.organisation-addresses')).toMatchObject({ records: [{ label: 'Warehouse' }], erasable: false })

    await test.db.delete(tables.organisations).where(eq(tables.organisations.id, acme))
    const [row] = await test.db.select().from(commerceOrders).where(eq(commerceOrders.id, placed.order))
    expect(row).toMatchObject({ organisationId: null, organisationName: 'Acme BV' })
    expect(await test.db.select().from(commerceOrganisationAddresses)).toEqual([])
  })
})
