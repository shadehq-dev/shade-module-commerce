import { and, count, eq, inArray, isNull, lt, sql } from 'drizzle-orm'
import { definePlugin } from '@shadestack/plugin-sdk/server'
import { COMMERCE_ACTIONS } from './shared/actions'
import { categories, products } from './shared/collections'
import { SHIPPING_COUNTRIES } from './shared/schema'
import {
  commerceOrderLines,
  commerceOrderNumbers,
  commerceOrders,
  commerceReservations,
  commerceStock,
  commerceCarts,
  commerceInvoiceNumbers,
  commerceInvoices
} from './server/commerce.sql'
import { collectionTables } from './server/collections.generated.sql'
import { productsSource } from './server/products'
import { routes } from './server/routes'
import { STARTERS } from './server/starters'
import { onPaymentStatus, releaseExpiredReservations, uniqueSkus } from './server/service'

export * from './shared/actions'
export * from './shared/collections'
export * from './shared/schema'

/**
 * The shop (decision 0010): products and categories as content, checkout with stock reservations, payment
 * through the payments service (Mollie's hosted checkout), orders and stock in the admin.
 */
export default definePlugin({
  name: 'commerce',
  version: '0.2.0',
  shade: '^0.1.0',
  description: 'Products, orders, stock and hosted checkout.',
  // What the plugin's own actor reads (decision 0008): its products and categories, for the products data source.
  uses: ['collections.commerce-products.read', 'collections.commerce-categories.read'],

  // What it may do (SHADE decision 0008): its public routes, releasing expired reservations on a schedule, payment
  // through the payments provider, order confirmations by email and the orders' personal data. Payments and email are
  // set up before it can be switched on.
  capabilities: {
    http: {},
    schedule: {},
    payments: {},
    email: {},
    personalData: {},
    // The order status page hears when its order changes (decision 0010 point 24): only "ask again", nothing leaves.
    live: {},
    // Its invoices' PDFs (decision 0010 point 21; Dimitri, 31 October 2026): kept with their orders, seven years.
    files: { maxBytes: 5 * 1024 * 1024 * 1024, data: { purpose: 'commerce.privacy.invoices', personal: 'person', retention: 'orders' } },
    // Its order events for other systems (decision 0010 point 20; Dimitri, 31 October 2026): optional, so a shop
    // without a bookkeeping or warehouse link skips it, and sends nothing.
    webhooks: {
      need: 'optional',
      events: {
        'order.created': 'A customer placed an order and went to pay (not paid yet)',
        'order.paid': 'An order was paid',
        'order.cancelled': 'An order was cancelled, or its payment failed or expired',
        'order.refunded': 'An order was refunded, in part or in full'
      }
    }
  },

  settings: {
    fields: [
      { kind: 'number', name: 'shippingCents', label: 'commerce.settings.shippingCents', help: 'commerce.settings.shippingCentsHelp', min: 0, max: 100_000, defaultValue: 0 },
      {
        kind: 'repeater',
        name: 'shippingCountries',
        label: 'commerce.settings.shippingCountries',
        help: 'commerce.settings.shippingCountriesHelp',
        max: 14,
        itemLabel: 'country',
        addLabel: 'commerce.settings.addShippingCountry',
        fields: [
          { kind: 'select', name: 'country', label: 'commerce.settings.country', required: true, options: SHIPPING_COUNTRIES.map(code => ({ label: `commerce.countries.${code}`, value: code })) },
          { kind: 'number', name: 'cents', label: 'commerce.settings.countryCents', required: true, min: 0, max: 100_000 }
        ]
      },
      {
        // Decision 0018: a surcharge on top of the shipping above, from a parcel weight.
        kind: 'repeater',
        name: 'shippingWeights',
        label: 'commerce.settings.shippingWeights',
        help: 'commerce.settings.shippingWeightsHelp',
        max: 10,
        itemLabel: 'fromGrams',
        addLabel: 'commerce.settings.addShippingWeight',
        fields: [
          { kind: 'number', name: 'fromGrams', label: 'commerce.settings.fromGrams', required: true, min: 1, max: 1_000_000 },
          { kind: 'number', name: 'cents', label: 'commerce.settings.weightCents', required: true, min: 0, max: 100_000 }
        ]
      },
      { kind: 'number', name: 'freeShippingFromCents', label: 'commerce.settings.freeShippingFromCents', help: 'commerce.settings.freeShippingFromCentsHelp', min: 0, max: 10_000_000, defaultValue: 0 },
      { kind: 'number', name: 'reservationMinutes', label: 'commerce.settings.reservationMinutes', help: 'commerce.settings.reservationMinutesHelp', min: 5, max: 1440, defaultValue: 30 },
      { kind: 'text', name: 'confirmationPath', label: 'commerce.settings.confirmationPath', help: 'commerce.settings.confirmationPathHelp', maxLength: 200 },
      { kind: 'textarea', name: 'notify', label: 'commerce.settings.notify', help: 'commerce.settings.notifyHelp', maxLength: 1000 },
      { kind: 'toggle', name: 'oss', label: 'commerce.settings.oss', help: 'commerce.settings.ossHelp', defaultValue: false },
      { kind: 'toggle', name: 'businessCustomers', label: 'commerce.settings.businessCustomers', help: 'commerce.settings.businessCustomersHelp', defaultValue: false },
      { kind: 'toggle', name: 'requireTerms', label: 'commerce.settings.requireTerms', help: 'commerce.settings.requireTermsHelp', defaultValue: false },
      // Who sells, on the invoices (a Dutch invoice names the seller's address, KvK and VAT numbers).
      { kind: 'textarea', name: 'invoiceSeller', label: 'commerce.settings.invoiceSeller', help: 'commerce.settings.invoiceSellerHelp', maxLength: 500 },
      { kind: 'text', name: 'kvkNumber', label: 'commerce.settings.kvkNumber', help: 'commerce.settings.kvkNumberHelp', maxLength: 20 },
      { kind: 'text', name: 'sellerVatNumber', label: 'commerce.settings.sellerVatNumber', help: 'commerce.settings.sellerVatNumberHelp', maxLength: 20 }
    ]
  },

  collections: [categories, products],
  dataSources: [productsSource],
  // A SKU belongs to one product: stock is kept per SKU.
  publishChecks: { 'commerce-products': uniqueSkus },

  db: {
    tables: { commerceOrders, commerceOrderLines, commerceStock, commerceReservations, commerceOrderNumbers, commerceCarts, commerceInvoices, commerceInvoiceNumbers },
    migrationsFolder: 'migrations',
    // Its products' and categories' tables (`pnpm collections`), in its own migrations too.
    collectionTables
  },

  server: { routes },

  // The shop's starter components for the website editor (SHADE decision 0009): Product grid, Add to cart, Cart and
  // Order status, only while the website plugin is installed and on; another frontend calls the same routes.
  contributes: { website: { starters: STARTERS } },
  payments: { onStatus: (ctx, payment) => onPaymentStatus(ctx, payment) },

  admin: {
    locales: 'admin/locales',
    pages: [
      { path: '/plugins/commerce/orders', name: 'commerce-orders', file: 'admin/OrdersPage.vue' }
    ],
    sidebar: [
      // The badge: paid orders not marked shipped yet (decision 12).
      { label: 'commerce.sidebar.orders', icon: 'i-lucide-shopping-bag', to: '/plugins/commerce/orders', requires: 'commerce.orders.read', badge: '/orders/to-ship-count' }
    ]
  },

  permissions: {
    actions: COMMERCE_ACTIONS,
    grants: {
      editor: ['commerce.orders.read', 'commerce.orders.manage', 'commerce.stock.manage']
    }
  },

  // Unpaid or unshipped orders when switching off: the business still owes them something (decision 0007).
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

  // Orders are bookkeeping records: Dutch law keeps them seven years (decision 0018). Lines and reservations go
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
      purge: async (db, before) => (await db.delete(commerceOrders).where(lt(commerceOrders.createdAt, before)).returning({ id: commerceOrders.id })).length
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

  // What a person can ask to see (decision 0018). Orders are bookkeeping records: the law keeps them seven years,
  // after which retention deletes them; a request to delete them is counted, not carried out.
  personalData: [
    {
      key: 'orders',
      label: 'commerce.privacy.orders',
      keepReason: 'commerce.privacy.ordersKept',
      find: async (ctx, email) => (await ctx.db.select().from(commerceOrders).where(sql`lower(${commerceOrders.email}) = ${email}`))
        .map(row => ({ number: row.number, status: row.status, name: row.name, email: row.email, shippingAddress: row.shippingAddress, totalCents: row.totalCents, vat: row.vat, terms: row.terms, createdAt: row.createdAt.toISOString(), paidAt: row.paidAt?.toISOString() ?? null }))
    },
    // Their invoices (the shop's private files): bookkeeping records too, kept with their orders.
    {
      key: 'files',
      label: 'commerce.privacy.invoices',
      keepReason: 'commerce.privacy.ordersKept',
      find: async (ctx, email) => (await ctx.db.select({ number: commerceInvoices.number, kind: commerceInvoices.kind, order: commerceOrders.number, totalCents: commerceInvoices.totalCents, createdAt: commerceInvoices.createdAt })
        .from(commerceInvoices).innerJoin(commerceOrders, eq(commerceOrders.id, commerceInvoices.orderId))
        .where(sql`lower(${commerceOrders.email}) = ${email}`).orderBy(commerceInvoices.number))
        .map(row => ({ ...row, createdAt: row.createdAt.toISOString() }))
    }
  ]
})
