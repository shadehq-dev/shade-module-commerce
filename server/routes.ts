import { normalizeUuid, parseInput, validation, type PluginRoute } from '@shadestack/plugin-sdk/server'
import { CartAnswer, CartChangeAnswer, CartChangeInput, CartCheckoutAnswer, CartCheckoutInput, CartViewQuery, CheckoutInput, OrderListQuery, OrderStatusAnswer, ProductAnswer, RefundInput, SetStockInput, StockQuery, UpdateOrderStatusInput } from '../shared/schema'
import { changeCart, checkoutCart, productForCart, viewCart } from './cart'
import { invoiceFile } from './invoices'
import { cartLines, checkout, getOrder, getStockLevels, listOrders, listStock, orderStatus, refundOrder, setStock, shippingCents, toShipCount, updateOrderStatus } from './service'

/**
 * Thin: parse, call the service, return. Public routes (`auth: 'public'`) are served at
 * /api/v1/user/commerce/*, the rest at /api/plugins/commerce/*. Payments come in through the payments service. The
 * routes the shop's starter components call (the cart on the server, a product's variants, an order's status) say
 * what they answer (SHADE decision 0014): SHADE sends only that.
 */
export const routes: PluginRoute[] = [
  // ─── visitors ───
  {
    method: 'POST',
    path: '/checkout',
    auth: 'public',
    idempotent: true,
    rateLimit: { limit: 10, windowMs: 60_000, key: 'ip' },
    handler: (ctx, request) => {
      const key = request.headers['idempotency-key']
      if (!key) throw validation('Idempotency-Key header is required')
      return checkout(ctx, parseInput(CheckoutInput, request.body), { idempotencyKey: key })
    }
  },
  {
    method: 'GET',
    path: '/stock',
    auth: 'public',
    rateLimit: { limit: 120, windowMs: 60_000, key: 'ip' },
    handler: (ctx, request) => getStockLevels(ctx, parseInput(StockQuery, request.query).skus)
  },
  {
    // The cart shows what is in it at today's prices (the browser keeps only SKUs and quantities).
    method: 'GET',
    path: '/cart',
    auth: 'public',
    rateLimit: { limit: 120, windowMs: 60_000, key: 'ip' },
    handler: async (ctx, request) => ({ lines: await cartLines(ctx, parseInput(StockQuery, request.query).skus), ...await shippingCents(ctx) })
  },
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
      return checkoutCart(ctx, request.body, { idempotencyKey: key })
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
    live: (request) => {
      const id = normalizeUuid(typeof request.query.order === 'string' ? request.query.order : '')
      return id ? `order:${id}` : null
    },
    handler: (ctx, request) => orderStatus(ctx, typeof request.query.order === 'string' ? request.query.order : '')
  },
  {
    // The confirmation page polls this until the payment is through.
    method: 'GET',
    path: '/orders/:id/status',
    auth: 'public',
    rateLimit: { limit: 60, windowMs: 60_000, key: 'ip' },
    handler: (ctx, request) => orderStatus(ctx, request.params.id ?? '')
  },

  // ─── the business ───
  { method: 'GET', path: '/orders', handler: (ctx, request) => listOrders(ctx, parseInput(OrderListQuery, request.query)) },
  { method: 'GET', path: '/orders/to-ship-count', handler: ctx => toShipCount(ctx) },
  { method: 'GET', path: '/orders/:id', handler: (ctx, request) => getOrder(ctx, request.params.id ?? '') },
  {
    method: 'PATCH',
    path: '/orders/:id/status',
    handler: (ctx, request) => updateOrderStatus(ctx, request.params.id ?? '', parseInput(UpdateOrderStatusInput, request.body))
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
  }
]
