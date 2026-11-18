import { normalizeUuid, parseInput, validation, type PluginRoute } from '@shadestack/plugin-sdk/server'
import { CartAnswer, CartChangeAnswer, CartChangeInput, CartCheckoutAnswer, CartCheckoutInput, CartViewQuery, MyOrdersAnswer, MyOrdersQuery, MyProfileAnswer, MyProfileInput, OrderListQuery, OrderStatusAnswer, ProductAnswer, RefundInput, SetStockInput, TrackingInput, UpdateOrderStatusInput, VatRateChange } from '../shared/schema.ts'
import { changeCart, checkoutCart, productForCart, viewCart } from './cart.ts'
import { invoiceFile } from './invoices.ts'
import { deleteMyProfile, myProfile, saveMyProfile } from './profile.ts'
import { contactOrders, getOrder, listOrders, myOrders, orderStatus, ordersToShip, refundOrder, setOrderTracking, toShipCount, updateOrderStatus } from './service.ts'
import { listStock, setStock } from './stock.ts'
import { listVatRates, setVatRate } from './vat-rates.ts'

/**
 * Thin: parse, call the service, return. Public routes (`auth: 'public'`) and user routes (`auth: 'user'`, SHADE
 * decision 0011) are served at /api/v1/user/commerce/*, the rest at /api/plugins/commerce/*. Payments come in through the payments service. The
 * routes the shop's starter components call (the cart on the server, a product's variants, an order's status) say
 * what they answer (SHADE decision 0014): SHADE sends only that.
 */
export const routes: PluginRoute[] = [
  // ─── the cart on the server, for the shop's starter components ───
  {
    method: 'GET',
    path: '/cart/view',
    auth: 'public',
    rateLimit: { limit: 240, windowMs: 60_000, key: 'ip' },
    doc: { summary: 'A cart with its lines and totals in the page\'s language, for a delivery country and VAT number', query: CartViewQuery },
    answer: CartAnswer,
    handler: (ctx, request) => viewCart(ctx, request.query)
  },
  {
    method: 'POST',
    path: '/cart/add',
    auth: 'public',
    rateLimit: { limit: 60, windowMs: 60_000, key: 'ip' },
    doc: { summary: 'Adds to a cart (a new one when there is none yet)', body: CartChangeInput },
    answer: CartChangeAnswer,
    handler: (ctx, request) => changeCart(ctx, request.body, true)
  },
  {
    method: 'POST',
    path: '/cart/set',
    auth: 'public',
    rateLimit: { limit: 120, windowMs: 60_000, key: 'ip' },
    doc: { summary: 'Sets how many of a product a cart holds (0 removes it)', body: CartChangeInput },
    answer: CartChangeAnswer,
    handler: (ctx, request) => changeCart(ctx, request.body, false)
  },
  {
    method: 'POST',
    path: '/cart/checkout',
    auth: 'public',
    idempotent: true,
    rateLimit: { limit: 10, windowMs: 60_000, key: 'ip' },
    doc: { summary: 'Places the order of a cart and gives the address to pay at', body: CartCheckoutInput },
    answer: CartCheckoutAnswer,
    handler: (ctx, request) => {
      const key = request.headers['idempotency-key']
      if (!key) throw validation('Idempotency-Key header is required')
      return checkoutCart(ctx, request.body, { idempotencyKey: key, ip: request.ip })
    }
  },
  {
    method: 'GET',
    path: '/product',
    auth: 'public',
    rateLimit: { limit: 240, windowMs: 60_000, key: 'ip' },
    doc: { summary: 'A product\'s variants with their prices and whether they can be bought now' },
    answer: ProductAnswer,
    handler: (ctx, request) => productForCart(ctx, request.query)
  },
  {
    // The order page asks this until the payment is through (its id in the address, so a page's call can send it), and
    // again as soon as the order changes (decision 0010 point 24): whoever has the unguessable id may read it.
    method: 'GET',
    path: '/order-status',
    auth: 'public',
    rateLimit: { limit: 60, windowMs: 60_000, key: 'ip' },
    doc: { summary: 'An order\'s number and status' },
    answer: OrderStatusAnswer,
    realtime: (request) => {
      const id = normalizeUuid(typeof request.query.order === 'string' ? request.query.order : '')
      return id ? `order:${id}` : null
    },
    handler: (ctx, request) => orderStatus(ctx, typeof request.query.order === 'string' ? request.query.order : '')
  },
  // A visitor's own orders, signed in on the site (SHADE decision 0011): those placed with their account's address.
  {
    method: 'GET',
    path: '/my/orders',
    auth: 'user',
    doc: { summary: 'The user\'s own orders, newest first, with their totals in the page\'s language', query: MyOrdersQuery },
    answer: MyOrdersAnswer,
    handler: (ctx, request) => myOrders(ctx, request.user, request.query)
  },
  // A signed-in visitor's delivery details, kept on their account (SHADE decision 0011 point 6, the profile table).
  {
    method: 'GET',
    path: '/my/profile',
    auth: 'user',
    doc: { summary: 'The user\'s saved name and delivery address, or null' },
    answer: MyProfileAnswer,
    handler: (ctx, request) => myProfile(ctx, request.user)
  },
  {
    method: 'PUT',
    path: '/my/profile',
    auth: 'user',
    rateLimit: { limit: 20, windowMs: 10 * 60_000, key: 'user' },
    doc: { summary: 'Saves the user\'s name and delivery address', body: MyProfileInput },
    answer: MyProfileAnswer,
    handler: (ctx, request) => saveMyProfile(ctx, request.user, request.body)
  },
  {
    method: 'DELETE',
    path: '/my/profile',
    auth: 'user',
    rateLimit: { limit: 20, windowMs: 10 * 60_000, key: 'user' },
    doc: { summary: 'Forgets the user\'s saved name and delivery address' },
    answer: MyProfileAnswer,
    handler: (ctx, request) => deleteMyProfile(ctx, request.user)
  },

  // ─── the business ───
  { method: 'GET', path: '/orders', handler: (ctx, request) => listOrders(ctx, parseInput(OrderListQuery, request.query)) },
  { method: 'GET', path: '/orders/to-ship-count', handler: ctx => toShipCount(ctx) },
  { method: 'GET', path: '/orders/to-ship', handler: ctx => ordersToShip(ctx) },
  { method: 'GET', path: '/orders/:id', handler: (ctx, request) => getOrder(ctx, request.params.id ?? '') },
  // A contact's orders, for its panel on SHADE's People screen (SHADE decision 0053 point 6.5).
  { method: 'GET', path: '/contacts/:id/orders', handler: (ctx, request) => contactOrders(ctx, request.params.id ?? '') },
  {
    method: 'PATCH',
    path: '/orders/:id/status',
    handler: (ctx, request) => updateOrderStatus(ctx, request.params.id ?? '', parseInput(UpdateOrderStatusInput, request.body))
  },
  {
    // What it is shipped with (SH3): the team after shipping, or a carrier plugin as its service (SH5).
    method: 'PUT',
    path: '/orders/:id/tracking',
    handler: (ctx, request) => setOrderTracking(ctx, request.params.id ?? '', parseInput(TrackingInput, request.body))
  },
  {
    method: 'POST',
    path: '/orders/:id/refund',
    handler: (ctx, request) => refundOrder(ctx, request.params.id ?? '', parseInput(RefundInput, request.body))
  },
  {
    // An order's invoice or credit invoice, as a PDF to download (the shop's private files, decision 0010 point 21).
    method: 'GET',
    path: '/orders/:id/invoices/:invoice',
    handler: async (ctx, request) => {
      const { number, kind, pdf } = await invoiceFile(ctx, request.params.id ?? '', request.params.invoice ?? '')
      return new Response(new Blob([pdf as Uint8Array<ArrayBuffer>]), { headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${kind === 'credit' ? 'credit-' : ''}${number}.pdf"` } })
    }
  },
  { method: 'GET', path: '/stock-levels', handler: ctx => listStock(ctx) },
  {
    method: 'PUT',
    path: '/stock/:sku',
    handler: (ctx, request) => setStock(ctx, request.params.sku ?? '', parseInput(SetStockInput, request.body))
  },
  // ─── the VAT rates settings section (plugin admins only, checked in the service) ───
  { method: 'GET', path: '/vat-rates', handler: ctx => listVatRates(ctx) },
  { method: 'PUT', path: '/vat-rates', handler: (ctx, request) => setVatRate(ctx, parseInput(VatRateChange, request.body)) }
]
