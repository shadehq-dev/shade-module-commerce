import { and, count, eq, gte, inArray, isNull, lt, notExists, sql } from 'drizzle-orm'
import { contactEmail, defineModule, ownedByOrganisation } from '@shadestack/module-sdk/server'
import { COMMERCE_ACTIONS } from './shared/actions.ts'
import { categories, products } from './shared/collections.ts'
import { OrderEventData } from './shared/events.ts'
import { SETTINGS_FIELDS } from './shared/settings.ts'
import {
  commerceOrderLines,
  commerceOrders,
  commerceStock,
  commerceCarts,
  commerceInvoices,
  commerceProfiles,
  commerceOrganisationAddresses,
  commerceOrganisationSettings,
  commercePromotions,
  commercePriceHistory,
  commerceOrderDiscounts
} from './server/commerce.sql.ts'
import { KEEP_PRICES_DAYS, purgeEndedPromotions, purgeOldPrices, recordPrices } from './server/promotions.ts'
import { collectionTables } from './server/collections.generated.sql.ts'
import { productsSource } from './server/products.ts'
import { commerceTools } from './server/mcp.ts'
import { EMAIL_TEMPLATES } from './server/email-templates.ts'
import { ossSales } from './server/oss.ts'
import { routes } from './server/routes.ts'
import { STARTERS } from './server/starters.ts'
import { orderEmailJob } from './server/notify.ts'
import { paymentEvent, releaseExpiredReservations, uniqueSkus } from './server/service.ts'

export * from './shared/actions.ts'
export * from './shared/collections.ts'
export * from './shared/schema.ts'

/**
 * The shop (decision 0013): products and categories as content, checkout with stock reservations, payment
 * through the payments module (Mollie's hosted checkout), orders and stock in the admin.
 */
export default defineModule({
  name: 'commerce',
  version: '0.2.0',
  shade: '^0.1.0-next.0',
  description: 'Products, orders, stock and hosted checkout.',
  // It takes payments through the payments module (SHADE decision 0012 point 25): its calls start, read, cancel and refund
  // the shop's payments, and its events say when one changed.
  requires: { payments: '^0.1.0' },
  // What the module's own actor reads (decision 0011): its products and categories, for the products data source.
  uses: ['collections.commerce-products.read', 'collections.commerce-categories.read'],

  // What it may do (SHADE decision 0011): its public routes, releasing expired reservations on a schedule, payment
  // events from the payments module, order confirmations by email and the orders' personal data. Payments and email are
  // set up before it can be switched on (the payments module's own key first, which it requires).
  // Customers order without an account, so it works with accounts' accounts off; a visitor's own orders (`/my/orders`)
  // and saved delivery details (`/my/profile`) answer only while the optional accounts capability is on.
  capabilities: {
    http: {},
    schedule: {},
    // The payments module's events (`on`, below): its payments' changes, heard durably.
    subscribe: {},
    email: {},
    personalData: {},
    accounts: { need: 'optional' },
    // Its dashboard module (decision 0012 point 22): the orders to ship.
    adminPlaces: {},
    // Its team roles: shop manager, order handler and stock clerk (module roles).
    teamRoles: {},
    // The order status page hears when its order changes (decision 0014 point 11): only "ask again", nothing leaves.
    realtime: {},
    // The order emails (paid, refunded, shipped) as jobs queued with the order's change, so none is lost when SHADE
    // stops between the change and the send. A job holds only ids; the email is written when it runs.
    queue: { queues: { emails: { retries: 6, backoffMs: 60_000, concurrency: 2 } }, data: { purpose: 'commerce.privacy.emails', personal: 'none' } },
    // Its order events (`emits`, below) for other systems (decision 0013 point 16; Dimitri, 31 October 2026): optional,
    // so a shop without a bookkeeping or warehouse link skips it, and sends nothing.
    webhooks: { need: 'optional' }
  },

  // The order events (decision 0014), emitted with each change and sent to the webhook addresses that take them, with
  // who ordered, where it goes, what is in it and the money: personal data, so the consent says so.
  emits: {
    'order.created': { description: 'A customer placed an order and went to pay (not paid yet)', data: OrderEventData, external: true, personal: true },
    'order.paid': { description: 'An order was paid', data: OrderEventData, external: true, personal: true },
    'order.cancelled': { description: 'An order was cancelled, or its payment failed or expired', data: OrderEventData, external: true, personal: true },
    'order.refunded': { description: 'An order was refunded, in part or in full', data: OrderEventData, external: true, personal: true }
  },

  settings: { fields: SETTINGS_FIELDS },

  collections: [categories, products],
  dataSources: [productsSource],
  // A SKU belongs to one product: stock is kept per SKU. Once that holds, its price goes into the price history (SH1).
  publishChecks: {
    'commerce-products': async (tx, entry, ctx) => {
      const issues = await uniqueSkus(tx, entry, ctx)
      return issues.length ? issues : recordPrices(tx, entry, ctx)
    }
  },

  // A signed-in customer's delivery details, one row per account (SHADE decision 0009 point 16): SHADE finds, exports
  // and erases it with the account. Roles per organisation (SHADE decision 0009, commerce B2B), given there by the
  // organisation's owners and managers: a viewer reads its orders, a buyer also orders for it and keeps its addresses.
  accounts: {
    profile: { table: 'commerce_profiles', column: 'account_id' },
    roles: {
      viewer: { scope: 'organisation', can: ['organisation-orders.read'], givenByRank: 'manager' },
      buyer: { scope: 'organisation', includes: ['viewer'], can: ['organisation-orders.place', 'organisation-addresses.manage'], givenByRank: 'manager' },
      // Approves the organisation's orders above its approval amount (M4d): given by its owners only.
      approver: { scope: 'organisation', includes: ['viewer'], can: ['organisation-orders.approve'], givenByRank: 'owner' }
    }
  },

  db: {
    tables: { commerceOrders, commerceOrderLines, commerceStock, commerceCarts, commerceInvoices, commerceProfiles, commerceOrganisationAddresses, commerceOrganisationSettings, commercePromotions, commercePriceHistory, commerceOrderDiscounts },
    migrationsFolder: 'migrations',
    // Its products' and categories' tables (`pnpm collections`), in its own migrations too.
    collectionTables
  },

  // The emails admins may edit on SHADE's Messages screen (decision 0013 point 25): the order confirmation.
  emailTemplates: EMAIL_TEMPLATES,

  server: { routes },

  // Read-only tools for an AI assistant (SH4): orders to ship, today's sales and low stock.
  mcp: { tools: commerceTools },

  // The shop's starter components for the website editor (SHADE decision 0012): Product grid, Add to cart, Cart and
  // Order status, only while the website module is installed and on; another frontend calls the same routes.
  contributes: { website: { starters: STARTERS } },
  // Its payments' changes (SHADE decision 0012 point 24), heard durably: retried when the shop fails, kept while it is off.
  on: {
    'payments.payment.paid': paymentEvent,
    'payments.payment.failed': paymentEvent,
    'payments.payment.canceled': paymentEvent,
    'payments.payment.expired': paymentEvent,
    'payments.payment.refunded': paymentEvent
  },
  jobs: [orderEmailJob],

  admin: {
    locales: 'admin/locales',
    pages: [
      { path: '/modules/commerce/orders', name: 'commerce-orders', file: 'admin/OrdersPage.vue' },
      { path: '/modules/commerce/promotions', name: 'commerce-promotions', file: 'admin/PromotionsPage.vue' }
    ],
    sidebar: [
      // The badge: paid orders not marked shipped yet (decision 12).
      { label: 'commerce.sidebar.orders', icon: 'i-lucide-shopping-bag', to: '/modules/commerce/orders', requires: 'commerce.orders.read', badge: '/orders/to-ship-count', section: 'sales', keywords: ['commerce.sidebar.ordersKeywords'] },
      // Discount codes and automatic promotions (SH1).
      { label: 'commerce.sidebar.promotions', icon: 'i-lucide-badge-percent', to: '/modules/commerce/promotions', requires: 'commerce.promotions.manage', section: 'sales' }
    ],
    // What waits: the same paid orders to ship, in SHADE's Inbox too.
    inbox: [
      { id: 'orders-to-ship', label: 'commerce.widgets.toShip', icon: 'i-lucide-package', requires: 'commerce.orders.read', count: '/orders/to-ship-count', items: '/orders/to-ship/inbox', to: '/modules/commerce/orders?status=paid' }
    ],
    // SHADE's search palette (Ctrl+K): orders by number, name or email.
    search: [
      { id: 'orders', label: 'commerce.sidebar.orders', icon: 'i-lucide-shopping-bag', requires: 'commerce.orders.read', route: '/orders/search' }
    ],
    // What a person ordered, on SHADE's People screen (SHADE decision 0002 point 24.5).
    contactPanels: [
      { id: 'orders', label: 'commerce.contactPanel.title', file: 'admin/ContactOrders.vue', requires: 'commerce.orders.read' }
    ],
    // What an organisation ordered and where it ships, on SHADE's Organisations screen (SHADE decision 0009 point 28).
    organisationPanels: [
      { id: 'orders', label: 'commerce.organisationPanel.title', file: 'admin/OrganisationOrders.vue', requires: 'commerce.orders.read' }
    ],
    widgets: [
      { id: 'to-ship', label: 'commerce.widgets.toShip', description: 'commerce.widgets.toShipDescription', file: 'admin/ToShipWidget.vue', requires: 'commerce.orders.read', size: 'small', sizes: ['small', 'medium'] }
    ]
  },

  permissions: {
    actions: COMMERCE_ACTIONS,
    // Refunding is not among the editor defaults: the shop manager role holds it (module roles).
    grants: {
      editor: ['commerce.orders.read', 'commerce.orders.manage', 'commerce.stock.manage'],
      // The AI's read-only tools (SH4): numbers and products, never who ordered, so not `commerce.orders.read`.
      ai: ['commerce.read']
    },
    // Its team roles, given to editors on the Team screen; admins keep everything. The shop manager gives all three
    // (`team.roles.give`: invites, removes and moves their members between these roles; SHADE decision 0010).
    roles: {
      'shop-manager': {
        label: 'commerce.roles.shopManager.label',
        description: 'commerce.roles.shopManager.description',
        required: ['commerce.orders.read', 'commerce.orders.refund', { action: 'team.roles.give', roles: ['shop-manager', 'order-handler', 'stock-clerk'] }],
        actions: ['commerce.orders.manage', 'commerce.stock.manage', 'commerce.promotions.manage']
      },
      'order-handler': {
        label: 'commerce.roles.orderHandler.label',
        description: 'commerce.roles.orderHandler.description',
        required: ['commerce.orders.read', 'commerce.orders.manage']
      },
      'stock-clerk': {
        label: 'commerce.roles.stockClerk.label',
        description: 'commerce.roles.stockClerk.description',
        required: ['commerce.stock.manage']
      }
    }
  },

  // Unpaid or unshipped orders when switching off: the business still owes them something (decision 0011).
  guards: async (ctx) => {
    const [pending] = await ctx.db.select({ value: count() }).from(commerceOrders).where(eq(commerceOrders.status, 'pending'))
    const [paid] = await ctx.db.select({ value: count() }).from(commerceOrders).where(eq(commerceOrders.status, 'paid'))
    return [
      ...(pending?.value ? [{ level: 'warn' as const, message: `${pending.value} order(s) are waiting for payment.` }] : []),
      ...(paid?.value ? [{ level: 'warn' as const, message: `${paid.value} paid order(s) are not marked shipped yet.` }] : [])
    ]
  },

  schedules: [
    { name: 'release-reservations', intervalMs: 60_000, run: async (ctx) => { await releaseExpiredReservations(ctx) } }
  ],

  // Orders are bookkeeping records: Dutch law keeps them seven years (decision 0017). Lines and reservations go
  // with their order.
  retention: [
    // A cart holds nothing personal; one nobody changed for 30 days is left behind (the shop's starter components).
    {
      key: 'carts',
      label: 'commerce.retention.carts',
      help: 'commerce.retention.cartsHelp',
      defaultDays: 30,
      minDays: 1,
      purge: async (db, before) => (await db.delete(commerceCarts).where(lt(commerceCarts.updatedAt, before)).returning({ id: commerceCarts.id })).length
    },
    {
      key: 'orders',
      label: 'commerce.retention.orders',
      help: 'commerce.retention.ordersHelp',
      defaultDays: 2557,
      minDays: 2557,
      // An order goes with its invoices: not before its newest one (a credit invoice, years after the order) is old enough too.
      purge: async (db, before) => (await db.delete(commerceOrders)
        .where(and(lt(commerceOrders.createdAt, before), notExists(db.select({ id: commerceInvoices.id }).from(commerceInvoices).where(and(eq(commerceInvoices.orderId, commerceOrders.id), gte(commerceInvoices.createdAt, before))))))
        .returning({ id: commerceOrders.id })).length
    },
    // Promotions that ended long ago (SH1): their orders keep the name and the amounts. Never within the 30 days the
    // lowest price looks back over.
    {
      key: 'promotions',
      label: 'commerce.retention.promotions',
      help: 'commerce.retention.promotionsHelp',
      defaultDays: 365,
      minDays: KEEP_PRICES_DAYS,
      purge: purgeEndedPromotions
    },
    // Each SKU's past prices (SH1), for the lowest price of the last 30 days.
    {
      key: 'price-history',
      label: 'commerce.retention.priceHistory',
      help: 'commerce.retention.priceHistoryHelp',
      defaultDays: 90,
      minDays: KEEP_PRICES_DAYS,
      purge: purgeOldPrices
    },
    // An order never paid (failed, expired, cancelled before payment) is no bookkeeping record: it goes much sooner
    // (decision 27). A pending order is still waiting for its payment, and anything paid stays seven years.
    {
      key: 'unpaid-orders',
      label: 'commerce.retention.unpaidOrders',
      help: 'commerce.retention.unpaidOrdersHelp',
      defaultDays: 90,
      minDays: 30,
      purge: async (db, before) => (await db.delete(commerceOrders)
        .where(and(isNull(commerceOrders.paidAt), inArray(commerceOrders.status, ['failed', 'expired', 'cancelled']), lt(commerceOrders.createdAt, before)))
        .returning({ id: commerceOrders.id })).length
    }
  ],

  // The shop's sales and refunds at other EU countries' VAT, for the business's One-Stop-Shop report (SHADE decision 0002
  // point 21.6).
  taxSales: ossSales,

  // What a person can ask to see (decision 0017), by their contacts (SHADE decision 0002 point 24). Paid orders are
  // bookkeeping records: the law keeps them seven years, after which retention deletes them; a request to delete them
  // is counted, not carried out. Orders never paid and over (failed, expired, cancelled) are no such record and go;
  // a pending one waits for its payment, so it stays until it is over.
  personalData: [
    // An organisation's delivery addresses (SHADE decision 0009): found for the people of the organisation, kept with
    // it and gone with it, never erased with one person.
    {
      key: 'organisation-addresses',
      label: 'commerce.privacy.organisationAddresses',
      keepReason: 'commerce.privacy.organisationAddressesKept',
      tables: [commerceOrganisationAddresses, commerceOrganisationSettings],
      find: async (ctx, email) => (await ctx.db.select().from(commerceOrganisationAddresses).where(ownedByOrganisation(commerceOrganisationAddresses.organisationId, { email })))
        .map(row => ({ label: row.label, name: row.name, address: row.address }))
    },
    {
      key: 'orders',
      label: 'commerce.privacy.orders',
      keepReason: 'commerce.privacy.ordersKept',
      tables: [commerceOrders],
      find: async (ctx, _email, _accountIds, contactIds) => {
        const rows = contactIds.length
          ? await ctx.db.select({ row: commerceOrders, email: contactEmail(commerceOrders.contactId) }).from(commerceOrders).where(inArray(commerceOrders.contactId, [...contactIds]))
          : []
        const lines = rows.length ? await ctx.db.select().from(commerceOrderLines).where(inArray(commerceOrderLines.orderId, rows.map(({ row }) => row.id))).orderBy(commerceOrderLines.position) : []
        return rows.map(({ row, email }) => ({
          number: row.number,
          status: row.status,
          name: row.name,
          email,
          company: row.company,
          vatNumber: row.vatNumber,
          locale: row.locale,
          shippingAddress: row.shippingAddress,
          lines: lines.filter(line => line.orderId === row.id).map(line => ({ sku: line.sku, title: line.title, quantity: line.quantity, totalCents: line.totalCents })),
          shippingCents: row.shippingCents,
          totalCents: row.totalCents,
          refundedCents: row.refundedCents,
          vat: row.vat,
          terms: row.terms,
          createdAt: row.createdAt.toISOString(),
          paidAt: row.paidAt?.toISOString() ?? null
        }))
      },
      erase: async (ctx, _email, _accountIds, contactIds) => contactIds.length
        ? (await ctx.db.delete(commerceOrders).where(and(
            inArray(commerceOrders.contactId, [...contactIds]),
            isNull(commerceOrders.paidAt),
            inArray(commerceOrders.status, ['failed', 'expired', 'cancelled'])
          )).returning({ id: commerceOrders.id })).length
        : 0
    }
  ]
})
