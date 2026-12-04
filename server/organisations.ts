import { and, asc, count, desc, eq } from 'drizzle-orm'
import { assertCan, conflict, forbidden, normalizeUuid, notFound, organisationsOf, ownedByOrganisation, parseInput, unauthorized, type ModuleAccount, type ServiceContext } from '@shadestack/module-sdk/server'
import { formatMoney } from '@shadestack/module-sdk/shared'
import { eur } from '../shared/money.ts'
import { MyOrdersQuery, OrganisationAddressInput, OrganisationCheckoutInput, OrganisationShopSettings, type Order, type OrderStatus, type OrganisationAddress } from '../shared/schema.ts'
import { cartToCheck, removeCart } from './cart.ts'
import { commerceOrders, commerceOrganisationAddresses, commerceOrganisationSettings } from './commerce.sql.ts'
import { approveOrder, checkout, rejectOrder } from './service.ts'
import { pageLocale } from './settings.ts'

/*
 * Ordering for an organisation (SHADE decision 0009, batch M4c): commerce B2B. Its roles are given per organisation,
 * by that organisation's owners and managers (`givenByRank`): a **viewer** reads the organisation's orders, a **buyer**
 * also orders for it, to one of its delivery addresses, and keeps those addresses. The order keeps the organisation's
 * name, as it keeps its address, and stays while the law keeps it, also when the organisation goes. "Organisation" in
 * the code; the screens may say company.
 */

/** The abilities of the roles per organisation (`module.ts`). */
export const ORGANISATION_ABILITIES = {
  readOrders: 'organisation-orders.read',
  approveOrders: 'organisation-orders.approve',
  placeOrders: 'organisation-orders.place',
  manageAddresses: 'organisation-addresses.manage'
} as const

/**
 * The organisation, when the signed-in account belongs to it and one of its roles there gives the ability; FORBIDDEN
 * otherwise (the same for an organisation it is not in). UNAUTHORIZED without an account.
 */
async function organisationFor(ctx: ServiceContext, account: ModuleAccount | undefined, organisationId: string, ability: string): Promise<{ id: string, name: string, rank: string }> {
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
export async function organisationAddresses(ctx: ServiceContext, account: ModuleAccount | undefined, organisationId: string): Promise<{ addresses: OrganisationAddress[] }> {
  const organisation = await organisationFor(ctx, account, organisationId, ORGANISATION_ABILITIES.placeOrders)
  const rows = await ctx.db.select().from(commerceOrganisationAddresses)
    .where(eq(commerceOrganisationAddresses.organisationId, organisation.id)).orderBy(asc(commerceOrganisationAddresses.label))
  return { addresses: rows.map(toAddress) }
}

/** Adds an address to the organisation (`addressId` absent) or changes one of its own. NOT_FOUND for another's. */
export async function saveOrganisationAddress(ctx: ServiceContext, account: ModuleAccount | undefined, organisationId: string, raw: unknown, addressId?: string): Promise<{ addresses: OrganisationAddress[] }> {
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
export async function deleteOrganisationAddress(ctx: ServiceContext, account: ModuleAccount | undefined, organisationId: string, addressId: string): Promise<{ addresses: OrganisationAddress[] }> {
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
export async function organisationOrders(ctx: ServiceContext, account: ModuleAccount | undefined, organisationId: string, raw: unknown): Promise<{ orders: { id: string, number: string, placed: string, status: OrderStatus, total: string }[] }> {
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
 * confirmed address as who ordered. The order keeps the organisation and its name. Above the organisation's approval
 * amount it waits for an approver (M4d): no payment yet (`pay` null). Idempotent by the request's key.
 */
export async function checkoutForOrganisation(ctx: ServiceContext, account: ModuleAccount | undefined, organisationId: string, raw: unknown, meta: { idempotencyKey: string, ip: string | null }): Promise<{ order: string, number: string, pay: string | null, awaitingApproval: boolean }> {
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
  }, { ...meta, organisation: { id: organisation.id, name: organisation.name, approvalAboveCents: (await approvalAbove(ctx, organisation.id)) } })
  await removeCart(ctx.db, cart.id)
  return { order: result.orderId, number: result.orderNumber, pay: result.checkoutUrl, awaitingApproval: result.checkoutUrl === null }
}

// ─── the team: the organisation's panel on SHADE's Organisations screen ────────────────────────

const PANEL_ORDERS = 20

/**
 * An organisation's orders and addresses for its panel on SHADE's Organisations screen (decision 0009 point 28): the
 * newest 20 orders with how many there are, and every address. Permission `commerce.orders.read`; an id that is no
 * organisation's has none.
 */
export async function organisationPanel(ctx: ServiceContext, organisationId: string): Promise<{ count: number, orders: { id: string, number: string, status: OrderStatus, totalCents: number, createdAt: string }[], addresses: OrganisationAddress[], approvalAboveCents: number | null }> {
  assertCan(ctx.actor, 'commerce.orders.read')
  const id = normalizeUuid(organisationId)
  if (!id) return { count: 0, orders: [], addresses: [], approvalAboveCents: null }
  const theirs = eq(commerceOrders.organisationId, id)
  const [rows, [total], addresses] = await Promise.all([
    ctx.db.select({ id: commerceOrders.id, number: commerceOrders.number, status: commerceOrders.status, totalCents: commerceOrders.totalCents, createdAt: commerceOrders.createdAt })
      .from(commerceOrders).where(theirs).orderBy(desc(commerceOrders.createdAt), desc(commerceOrders.id)).limit(PANEL_ORDERS),
    ctx.db.select({ value: count() }).from(commerceOrders).where(theirs),
    ctx.db.select().from(commerceOrganisationAddresses).where(eq(commerceOrganisationAddresses.organisationId, id)).orderBy(asc(commerceOrganisationAddresses.label))
  ])
  return { count: total?.value ?? 0, orders: rows.map(row => ({ ...row, createdAt: row.createdAt.toISOString() })), addresses: addresses.map(toAddress), approvalAboveCents: await approvalAbove(ctx, id) }
}

// ─── approvals (M4d) ────────────────────────────────────────────────────────────────────────────

/** The organisation's approval amount (with VAT, in cents), or null when none of its orders wait. */
async function approvalAbove(ctx: ServiceContext, organisationId: string): Promise<number | null> {
  const [row] = await ctx.db.select({ cents: commerceOrganisationSettings.approvalAboveCents }).from(commerceOrganisationSettings)
    .where(eq(commerceOrganisationSettings.organisationId, organisationId))
  return row?.cents ?? null
}

async function writeApprovalAbove(ctx: ServiceContext, organisationId: string, raw: unknown): Promise<{ approvalAboveCents: number | null }> {
  const { approvalAboveCents } = parseInput(OrganisationShopSettings, raw)
  await ctx.db.insert(commerceOrganisationSettings).values({ organisationId, approvalAboveCents })
    .onConflictDoUpdate({ target: commerceOrganisationSettings.organisationId, set: { approvalAboveCents, updatedAt: new Date() } })
  return { approvalAboveCents }
}

/** The organisation's shop settings, for the account's organisations: any member reads them. FORBIDDEN outside it. */
export async function organisationShopSettings(ctx: ServiceContext, account: ModuleAccount | undefined, organisationId: string): Promise<{ approvalAboveCents: number | null }> {
  if (!account?.id) throw unauthorized('Sign in first')
  const id = normalizeUuid(organisationId)
  const organisation = id ? (await organisationsOf(ctx, account)).find(one => one.id === id) : undefined
  if (!organisation) throw forbidden('Your roles in this organisation do not allow this')
  return { approvalAboveCents: await approvalAbove(ctx, organisation.id) }
}

/**
 * Sets the organisation's approval amount (null: no order waits): its owners and managers on the site, by their place
 * in it (not a role). FORBIDDEN for anyone else.
 */
export async function saveOrganisationShopSettings(ctx: ServiceContext, account: ModuleAccount | undefined, organisationId: string, raw: unknown): Promise<{ approvalAboveCents: number | null }> {
  if (!account?.id) throw unauthorized('Sign in first')
  const id = normalizeUuid(organisationId)
  const organisation = id ? (await organisationsOf(ctx, account)).find(one => one.id === id) : undefined
  if (!organisation || (organisation.rank !== 'owner' && organisation.rank !== 'manager')) throw forbidden('Only the organisation’s owners and managers change this')
  return writeApprovalAbove(ctx, organisation.id, raw)
}

/** The team sets an organisation's approval amount. Permission `commerce.orders.manage`. */
export async function saveOrganisationShopSettingsByTeam(ctx: ServiceContext, organisationId: string, raw: unknown): Promise<{ approvalAboveCents: number | null }> {
  assertCan(ctx.actor, 'commerce.orders.manage')
  const id = normalizeUuid(organisationId)
  if (!id) throw notFound('Organisation not found')
  return writeApprovalAbove(ctx, id, raw)
}

/** An approver of the organisation approves one of its waiting orders, never their own (`approveOrder`). */
export async function approveForOrganisation(ctx: ServiceContext, account: ModuleAccount | undefined, organisationId: string, orderId: string): Promise<{ order: string, pay: string }> {
  const organisation = await organisationFor(ctx, account, organisationId, ORGANISATION_ABILITIES.approveOrders)
  return approveOrder(ctx, orderId, { account: account!.id, email: account!.email, organisationId: organisation.id })
}

/** An approver of the organisation rejects one of its waiting orders, saying why (`rejectOrder`). */
export async function rejectForOrganisation(ctx: ServiceContext, account: ModuleAccount | undefined, organisationId: string, orderId: string, raw: unknown): Promise<Order> {
  const organisation = await organisationFor(ctx, account, organisationId, ORGANISATION_ABILITIES.approveOrders)
  return rejectOrder(ctx, orderId, { account: account!.id, email: account!.email, organisationId: organisation.id }, raw)
}
