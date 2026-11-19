import { and, asc, count, desc, eq } from 'drizzle-orm'
import { assertCan, conflict, forbidden, normalizeUuid, notFound, organisationsOf, ownedByOrganisation, parseInput, unauthorized, type PluginAccount, type ServiceContext } from '@shadestack/plugin-sdk/server'
import { formatMoney } from '@shadestack/plugin-sdk/shared'
import { eur } from '../shared/money.ts'
import { MyOrdersQuery, OrganisationAddressInput, OrganisationCheckoutInput, type OrderStatus, type OrganisationAddress } from '../shared/schema.ts'
import { cartToCheck, removeCart } from './cart.ts'
import { commerceOrders, commerceOrganisationAddresses } from './commerce.sql.ts'
import { checkout } from './service.ts'
import { pageLocale } from './settings.ts'

/*
 * Ordering for an organisation (SHADE decision 0054, batch M4c): commerce B2B. Its roles are given per organisation,
 * by that organisation's owners and managers (`givenByRank`): a **viewer** reads the organisation's orders, a **buyer**
 * also orders for it, to one of its delivery addresses, and keeps those addresses. The order keeps the organisation's
 * name, as it keeps its address, and stays while the law keeps it, also when the organisation goes. "Organisation" in
 * the code; the screens may say company.
 */

/** The abilities of the roles per organisation (`plugin.ts`). */
export const ORGANISATION_ABILITIES = {
  readOrders: 'organisation-orders.read',
  placeOrders: 'organisation-orders.place',
  manageAddresses: 'organisation-addresses.manage'
} as const

/**
 * The organisation, when the signed-in account belongs to it and one of its roles there gives the ability; FORBIDDEN
 * otherwise (the same for an organisation it is not in). UNAUTHORIZED without an account.
 */
async function organisationFor(ctx: ServiceContext, account: PluginAccount | undefined, organisationId: string, ability: string): Promise<{ id: string, name: string }> {
  if (!account?.id) throw unauthorized('Sign in first')
  const id = normalizeUuid(organisationId)
  const organisation = id ? (await organisationsOf(ctx, account)).find(one => one.id === id) : undefined
  const allowed = account.roles.some(role => role.scope === id && role.abilities.includes(ability))
  if (!organisation || !allowed) throw forbidden('Your roles in this organisation do not allow this')
  return organisation
}

const toAddress = (row: typeof commerceOrganisationAddresses.$inferSelect): OrganisationAddress => ({ id: row.id, label: row.label, name: row.name, address: row.address })

/** At most this many addresses an organisation keeps (its error message says 50). */
const MAX_ADDRESSES = 50

// ─── the site: buyers and viewers ───────────────────────────────────────────────────────────────

/** An organisation's delivery addresses, by label, for its buyers. */
export async function organisationAddresses(ctx: ServiceContext, account: PluginAccount | undefined, organisationId: string): Promise<{ addresses: OrganisationAddress[] }> {
  const organisation = await organisationFor(ctx, account, organisationId, ORGANISATION_ABILITIES.placeOrders)
  const rows = await ctx.db.select().from(commerceOrganisationAddresses)
    .where(eq(commerceOrganisationAddresses.organisationId, organisation.id)).orderBy(asc(commerceOrganisationAddresses.label))
  return { addresses: rows.map(toAddress) }
}

/** Adds an address to the organisation (`addressId` absent) or changes one of its own. NOT_FOUND for another's. */
export async function saveOrganisationAddress(ctx: ServiceContext, account: PluginAccount | undefined, organisationId: string, raw: unknown, addressId?: string): Promise<{ addresses: OrganisationAddress[] }> {
  const organisation = await organisationFor(ctx, account, organisationId, ORGANISATION_ABILITIES.manageAddresses)
  const input = parseInput(OrganisationAddressInput, raw)
  if (addressId === undefined) {
    const [kept] = await ctx.db.select({ value: count() }).from(commerceOrganisationAddresses).where(eq(commerceOrganisationAddresses.organisationId, organisation.id))
    if ((kept?.value ?? 0) >= MAX_ADDRESSES) throw conflict('An organisation keeps at most 50 addresses')
    await ctx.db.insert(commerceOrganisationAddresses).values({ organisationId: organisation.id, ...input })
  } else {
    const id = normalizeUuid(addressId)
    const [changed] = id
      ? await ctx.db.update(commerceOrganisationAddresses).set(input)
        .where(and(eq(commerceOrganisationAddresses.id, id), eq(commerceOrganisationAddresses.organisationId, organisation.id))).returning({ id: commerceOrganisationAddresses.id })
      : []
    if (!changed) throw notFound('Address not found')
  }
  return organisationAddresses(ctx, account, organisationId)
}

/** Removes one of the organisation's addresses. NOT_FOUND for another's. */
export async function deleteOrganisationAddress(ctx: ServiceContext, account: PluginAccount | undefined, organisationId: string, addressId: string): Promise<{ addresses: OrganisationAddress[] }> {
  const organisation = await organisationFor(ctx, account, organisationId, ORGANISATION_ABILITIES.manageAddresses)
  const id = normalizeUuid(addressId)
  const [gone] = id
    ? await ctx.db.delete(commerceOrganisationAddresses)
      .where(and(eq(commerceOrganisationAddresses.id, id), eq(commerceOrganisationAddresses.organisationId, organisation.id))).returning({ id: commerceOrganisationAddresses.id })
    : []
  if (!gone) throw notFound('Address not found')
  return organisationAddresses(ctx, account, organisationId)
}

const ORGANISATION_ORDERS = 50

/** The organisation's orders, newest first (the newest 50), as `myOrders` shows a person's own: for its viewers and buyers. */
export async function organisationOrders(ctx: ServiceContext, account: PluginAccount | undefined, organisationId: string, raw: unknown): Promise<{ orders: { id: string, number: string, placed: string, status: OrderStatus, total: string }[] }> {
  const organisation = await organisationFor(ctx, account, organisationId, ORGANISATION_ABILITIES.readOrders)
  const language = await pageLocale(ctx, parseInput(MyOrdersQuery, raw).locale)
  const rows = await ctx.db.select({ id: commerceOrders.id, number: commerceOrders.number, status: commerceOrders.status, totalCents: commerceOrders.totalCents, createdAt: commerceOrders.createdAt })
    .from(commerceOrders)
    .where(and(eq(commerceOrders.organisationId, organisation.id), ownedByOrganisation(commerceOrders.organisationId, account, ORGANISATION_ABILITIES.readOrders)))
    .orderBy(desc(commerceOrders.createdAt), desc(commerceOrders.id)).limit(ORGANISATION_ORDERS)
  return { orders: rows.map(row => ({ id: row.id, number: row.number, placed: row.createdAt.toISOString(), status: row.status, total: formatMoney(eur(row.totalCents), language) })) }
}

/**
 * A buyer checks out a cart for their organisation (`checkout`'s prices, VAT, stock and payment): to one of its
 * addresses, as the organisation (its name as the business, with its VAT number when given), with the buyer's own
 * confirmed address as who ordered. The order keeps the organisation and its name. Idempotent by the request's key.
 */
export async function checkoutForOrganisation(ctx: ServiceContext, account: PluginAccount | undefined, organisationId: string, raw: unknown, meta: { idempotencyKey: string, ip: string | null }): Promise<{ order: string, number: string, pay: string }> {
  const organisation = await organisationFor(ctx, account, organisationId, ORGANISATION_ABILITIES.placeOrders)
  const input = parseInput(OrganisationCheckoutInput, raw)
  const addressId = normalizeUuid(input.address)
  const [address] = addressId
    ? await ctx.db.select().from(commerceOrganisationAddresses)
      .where(and(eq(commerceOrganisationAddresses.id, addressId), eq(commerceOrganisationAddresses.organisationId, organisation.id)))
    : []
  if (!address) throw notFound('Address not found')
  const { cart, lines } = await cartToCheck(ctx.db, input.cart)
  const result = await checkout(ctx, {
    lines,
    email: account!.email,
    name: address.name,
    shippingAddress: address.address,
    ...(input.locale ? { locale: input.locale } : {}),
    ...(input.consent ? { terms: input.consent } : {}),
    ...(input.vatNumber ? { business: { company: organisation.name, vatNumber: input.vatNumber } } : {})
  }, { ...meta, organisation })
  await removeCart(ctx.db, cart.id)
  return { order: result.orderId, number: result.orderNumber, pay: result.checkoutUrl }
}

// ─── the team: the organisation's panel on SHADE's Organisations screen ────────────────────────

const PANEL_ORDERS = 20

/**
 * An organisation's orders and addresses for its panel on SHADE's Organisations screen (decision 0054 point 8): the
 * newest 20 orders with how many there are, and every address. Permission `commerce.orders.read`; an id that is no
 * organisation's has none.
 */
export async function organisationPanel(ctx: ServiceContext, organisationId: string): Promise<{ count: number, orders: { id: string, number: string, status: OrderStatus, totalCents: number, createdAt: string }[], addresses: OrganisationAddress[] }> {
  assertCan(ctx.actor, 'commerce.orders.read')
  const id = normalizeUuid(organisationId)
  if (!id) return { count: 0, orders: [], addresses: [] }
  const theirs = eq(commerceOrders.organisationId, id)
  const [rows, [total], addresses] = await Promise.all([
    ctx.db.select({ id: commerceOrders.id, number: commerceOrders.number, status: commerceOrders.status, totalCents: commerceOrders.totalCents, createdAt: commerceOrders.createdAt })
      .from(commerceOrders).where(theirs).orderBy(desc(commerceOrders.createdAt), desc(commerceOrders.id)).limit(PANEL_ORDERS),
    ctx.db.select({ value: count() }).from(commerceOrders).where(theirs),
    ctx.db.select().from(commerceOrganisationAddresses).where(eq(commerceOrganisationAddresses.organisationId, id)).orderBy(asc(commerceOrganisationAddresses.label))
  ])
  return { count: total?.value ?? 0, orders: rows.map(row => ({ ...row, createdAt: row.createdAt.toISOString() })), addresses: addresses.map(toAddress) }
}
