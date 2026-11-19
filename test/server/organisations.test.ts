import { fileURLToPath } from 'node:url'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import payments from '@shadestack/plugin-payments'
import { fakeMollie, paymentsPayments, storeMollieKey, type FakeMollie } from '@shadestack/plugin-payments/testing'
import { createEntry, findPersonalData, grantCapability, publishEntry, runQueuedJobs, tables, testInstance, updateEmailSettings, type EmailDriver, type TestInstance } from '@shadestack/plugin-sdk/testing'
import type { PluginAccount, ServiceContext } from '@shadestack/plugin-sdk/server'
import commerce from '../../plugin.ts'
import { commerceOrderLines, commerceOrders, commerceOrganisationAddresses } from '../../server/commerce.sql.ts'
import { changeCart } from '../../server/cart.ts'
import { approveForOrganisation, checkoutForOrganisation, deleteOrganisationAddress, organisationAddresses, organisationOrders, organisationPanel, organisationShopSettings, rejectForOrganisation, saveOrganisationAddress, saveOrganisationShopSettings, saveOrganisationShopSettingsByTeam } from '../../server/organisations.ts'
import { approveOrder, getOrder, releaseExpiredReservations } from '../../server/service.ts'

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
  let sent: Parameters<EmailDriver['send']>[0][] = []

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
    test = await testInstance([commerce, payments], {
      pluginsDir,
      settings: { commerce: { shippingCents: 495, reservationMinutes: 30, notify: ['winkel@voorbeeld.test'] } },
      context: () => ({ mail: { send: async message => void sent.push(message) }, messages: { publish: async () => {}, subscribe: async () => async () => {} }, ...(counters ? { counters } : {}) })
    })
    await grantCapability(test.db, 'payments', 'network', { hosts: ['api.mollie.com'] })
    await updateEmailSettings(test.ctx('admin'), { driver: 'smtp', fromName: 'Voorbeeld', fromAddress: 'winkel@voorbeeld.test', smtp: { host: 'smtp.voorbeeld.test', port: 587, secure: false, username: '' } })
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
    sent = []
    mollie = fakeMollie()
    await test.db.delete(tables.queueOutbox)
    await test.db.delete(tables.holds)
    await test.db.delete(commerceOrderLines)
    await test.db.delete(commerceOrders)
    await test.db.delete(paymentsPayments)
    await test.db.delete(tables.organisations)
    await test.db.delete(tables.accounts)
    await storeMollieKey(test)
  })

  const site = () => test.ctx(null)

  /**
   * An account in an organisation with the plugin's roles there: stored as SHADE keeps them, and as an account route
   * hands them over.
   */
  async function member(email: string, organisationId: OrganisationKey, roles: ('buyer' | 'viewer' | 'approver')[], rank: 'owner' | 'manager' | 'member' = 'member'): Promise<PluginAccount> {
    const [account] = await test.db.insert(tables.accounts).values({ email, name: email.split('@')[0]! }).returning()
    await test.db.insert(tables.accountLogins).values({ id: account!.id, email, name: account!.name, emailVerified: true })
    await test.db.insert(tables.organisationMembers).values({ organisationId, accountId: account!.id, rank })
    if (roles.length) await test.db.insert(tables.accountRoles).values(roles.map(role => ({ accountId: account!.id, role: `commerce:${role}`, scope: organisationId, scopeTable: 'organisation' })))
    const abilities = { viewer: ['organisation-orders.read'], buyer: ['organisation-orders.place', 'organisation-addresses.manage', 'organisation-orders.read'], approver: ['organisation-orders.approve', 'organisation-orders.read'] }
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

  it('lets the organisation\'s owners and managers set its approval amount, and every member read it (M4d)', async () => {
    const acme = await organisation('Acme BV')
    const manager = await member('baas@acme.test', acme, [], 'manager')
    const buyer = await member('inkoop@acme.test', acme, ['buyer'])
    expect(await organisationShopSettings(site(), buyer, acme)).toEqual({ approvalAboveCents: null })
    await expect(saveOrganisationShopSettings(site(), buyer, acme, { approvalAboveCents: 10_000 })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(await saveOrganisationShopSettings(site(), manager, acme, { approvalAboveCents: 10_000 })).toEqual({ approvalAboveCents: 10_000 })
    await saveOrganisationShopSettingsByTeam(test.ctx('admin'), acme, { approvalAboveCents: 2000 })
    expect(await organisationShopSettings(site(), buyer, acme)).toEqual({ approvalAboveCents: 2000 })
    await expect(saveOrganisationShopSettingsByTeam(test.ctx('ai'), acme, { approvalAboveCents: null })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('holds an order above the amount for an approver, who approves it and may pay at once; never their own (M4d)', async () => {
    const acme = await organisation('Acme BV')
    await saveOrganisationShopSettingsByTeam(test.ctx('admin'), acme, { approvalAboveCents: 2000 })
    const buyer = await member('inkoop@acme.test', acme, ['buyer', 'approver'])
    const approver = await member('cfo@acme.test', acme, ['approver'])
    const viewer = await member('boekhouding@acme.test', acme, ['viewer'])
    const { addresses: [saved] } = await saveOrganisationAddress(site(), buyer, acme, warehouse)
    const checkoutAt = Date.now()

    // Two mugs (25 euros with shipping): above 20 euros, so it waits; no payment yet.
    const placed = await checkoutForOrganisation(site(), buyer, acme, { cart: await cart(), address: saved!.id }, { idempotencyKey: 'approve-1', ip: null })
    expect(placed).toMatchObject({ pay: null, awaitingApproval: true })
    expect(await checkoutForOrganisation(site(), buyer, acme, { cart: await cart(), address: saved!.id }, { idempotencyKey: 'approve-1', ip: null })).toMatchObject({ order: placed.order, pay: null })
    const [waiting] = await test.db.select().from(commerceOrders).where(eq(commerceOrders.id, placed.order))
    expect(waiting).toMatchObject({ status: 'awaiting-approval', paymentId: null })
    // Held for the shop's approval hours (72 by default).
    expect(waiting!.expiresAt.getTime() - checkoutAt).toBeGreaterThan(71 * 3_600_000)
    expect(mollie.created).toHaveLength(0)

    // Its approvers are told, but not the buyer, who is one of them.
    await runQueuedJobs(test.ctx('admin'))
    expect(sent.map(message => message.to)).toEqual([['cfo@acme.test']])

    await expect(approveForOrganisation(site(), buyer, acme, placed.order)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(approveForOrganisation(site(), viewer, acme, placed.order)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const approved = await approveForOrganisation(site(), approver, acme, placed.order)
    expect(approved.pay).toMatch(/^https:\/\/mollie\.test\/checkout\//)
    const [now] = await test.db.select().from(commerceOrders).where(eq(commerceOrders.id, placed.order))
    expect(now).toMatchObject({ status: 'pending' })
    expect(now!.approvedAt).not.toBeNull()
    // The payment window starts now: the shop's reservation (30 minutes here).
    expect(now!.expiresAt.getTime() - Date.now()).toBeLessThan(31 * 60_000)
    await expect(approveForOrganisation(site(), approver, acme, placed.order)).rejects.toMatchObject({ code: 'CONFLICT' })
    sent = []
    await runQueuedJobs(test.ctx('admin'))
    expect(sent).toMatchObject([{ to: ['inkoop@acme.test'] }])
    expect(sent[0]!.text).toContain(approved.pay)
  })

  it('lets an approver reject a waiting order, the team decide when the buyer is the only approver, and lapses one left alone (M4d)', async () => {
    const acme = await organisation('Acme BV')
    await saveOrganisationShopSettingsByTeam(test.ctx('admin'), acme, { approvalAboveCents: 0 })
    const buyer = await member('inkoop@acme.test', acme, ['buyer', 'approver'])
    const { addresses: [saved] } = await saveOrganisationAddress(site(), buyer, acme, warehouse)

    // The buyer is the only approver: the shop is told, and the team decides.
    const first = await checkoutForOrganisation(site(), buyer, acme, { cart: await cart(), address: saved!.id }, { idempotencyKey: 'reject-1', ip: null })
    await runQueuedJobs(test.ctx('admin'))
    expect(sent.map(message => message.to)).toEqual([['winkel@voorbeeld.test']])
    await expect(approveOrder(test.ctx('ai'), first.order, { team: true })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await approveOrder(test.ctx('admin'), first.order, { team: true })
    expect((await getOrder(test.ctx('admin'), first.order)).status).toBe('pending')

    // An approver rejects, saying why: cancelled, and the buyer told.
    const approver = await member('cfo@acme.test', acme, ['approver'])
    const second = await checkoutForOrganisation(site(), buyer, acme, { cart: await cart(), address: saved!.id }, { idempotencyKey: 'reject-2', ip: null })
    await expect(rejectForOrganisation(site(), approver, acme, second.order, { reason: '' })).rejects.toMatchObject({ code: 'VALIDATION' })
    expect(await rejectForOrganisation(site(), approver, acme, second.order, { reason: 'Too many mugs' })).toMatchObject({ status: 'cancelled', rejectionReason: 'Too many mugs' })
    sent = []
    await runQueuedJobs(test.ctx('admin'))
    expect(sent.filter(message => message.to.includes('inkoop@acme.test')).some(message => message.text.includes('Too many mugs'))).toBe(true)

    // One nobody answers lapses after the approval hours, as an unpaid one does.
    const third = await checkoutForOrganisation(site(), buyer, acme, { cart: await cart(), address: saved!.id }, { idempotencyKey: 'reject-3', ip: null })
    await releaseExpiredReservations(test.ctx(null), new Date(Date.now() + 73 * 3_600_000))
    expect((await getOrder(test.ctx('admin'), third.order)).status).toBe('expired')
  })
})
