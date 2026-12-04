import { normalizeUuid, parseInput, validation, type ModuleRoute } from '@shadestack/module-sdk/server'
import { CartAnswer, CartChangeAnswer, CartChangeInput, CartCheckoutAnswer, CartCheckoutInput, CartCodeAnswer, CartCodeInput, CartViewQuery, MyOrdersAnswer, MyOrdersQuery, MyProfileAnswer, MyProfileInput, OrganisationAddressInput, OrganisationAddressesAnswer, OrganisationCheckoutAnswer, OrganisationCheckoutInput, OrganisationShopSettings, ApproveOrderAnswer, RejectOrderInput, OrderListQuery, OrderStatusAnswer, ProductAnswer, RefundInput, SetStockInput, TrackingInput, UpdateOrderStatusInput } from '../shared/schema.ts'
import { changeCart, checkoutCart, productForCart, setCartCode, viewCart } from './cart.ts'
import { createPromotion, deletePromotion, endPromotion, issueCodes, listPromotions, updatePromotion } from './promotions.ts'
import { invoiceFile } from './invoices.ts'
import { deleteMyProfile, myProfile, saveMyProfile } from './profile.ts'
import { approveForOrganisation, checkoutForOrganisation, deleteOrganisationAddress, organisationAddresses, organisationOrders, organisationPanel, organisationShopSettings, rejectForOrganisation, saveOrganisationAddress, saveOrganisationShopSettings, saveOrganisationShopSettingsByTeam } from './organisations.ts'
import { approveOrder, contactOrders, getOrder, rejectOrder, listOrders, myOrders, orderStatus, ordersToShip, ordersToShipInbox, refundOrder, searchOrders, setOrderTracking, toShipCount, updateOrderStatus } from './service.ts'
import { listStock, setStock } from './stock.ts'

/**
 * Thin: parse, call the service, return. Public routes (`auth: 'public'`) and account routes (`auth: 'account'`, SHADE
 * decision 0009) are served at /api/v1/account/commerce/*, the rest at /api/packages/commerce/*. Payments come in through the payments service. The
 * routes the shop's starter components call (the cart on the server, a product's variants, an order's status) say
 * what they answer (SHADE decision 0015): SHADE sends only that.
 */
export const routes: ModuleRoute[] = [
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
    // Where discount codes are tried (SH1): a code is 50 random bits, and this route allows ten tries a minute per address.
    method: 'POST',
    path: '/cart/code',
    auth: 'public',
    rateLimit: { limit: 10, windowMs: 60_000, key: 'ip' },
    doc: { summary: 'Puts a discount code in a cart, or takes it out with an empty one', body: CartCodeInput },
    answer: CartCodeAnswer,
    handler: (ctx, request) => setCartCode(ctx, request.body)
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
    // again as soon as the order changes (decision 0014 point 11): whoever has the unguessable id may read it.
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
  // A visitor's own orders, signed in on the site (SHADE decision 0009): those placed with their account's address.
  {
    method: 'GET',
    path: '/my/orders',
    auth: 'account',
    doc: { summary: 'The account\'s own orders, newest first, with their totals in the page\'s language', query: MyOrdersQuery },
    answer: MyOrdersAnswer,
    handler: (ctx, request) => myOrders(ctx, request.account, request.query)
  },
  // A signed-in visitor's delivery details, kept on their account (SHADE decision 0009 point 16, the profile table).
  {
    method: 'GET',
    path: '/my/profile',
    auth: 'account',
    doc: { summary: 'The account\'s saved name and delivery address, or null' },
    answer: MyProfileAnswer,
    handler: (ctx, request) => myProfile(ctx, request.account)
  },
  {
    method: 'PUT',
    path: '/my/profile',
    auth: 'account',
    rateLimit: { limit: 20, windowMs: 10 * 60_000, key: 'account' },
    doc: { summary: 'Saves the account\'s name and delivery address', body: MyProfileInput },
    answer: MyProfileAnswer,
    handler: (ctx, request) => saveMyProfile(ctx, request.account, request.body)
  },
  {
    method: 'DELETE',
    path: '/my/profile',
    auth: 'account',
    rateLimit: { limit: 20, windowMs: 10 * 60_000, key: 'account' },
    doc: { summary: 'Forgets the account\'s saved name and delivery address' },
    answer: MyProfileAnswer,
    handler: (ctx, request) => deleteMyProfile(ctx, request.account)
  },

  // ─── ordering for an organisation (SHADE decision 0009): its viewers and buyers, by their roles there ───
  {
    method: 'GET',
    path: '/my/organisations/:organisation/orders',
    auth: { account: 'organisation-orders.read' },
    doc: { summary: 'An organisation\'s orders, newest first, for its viewers and buyers', query: MyOrdersQuery },
    answer: MyOrdersAnswer,
    handler: (ctx, request) => organisationOrders(ctx, request.account, request.params.organisation ?? '', request.query)
  },
  {
    method: 'GET',
    path: '/my/organisations/:organisation/addresses',
    auth: { account: 'organisation-orders.place' },
    doc: { summary: 'An organisation\'s delivery addresses, for its buyers' },
    answer: OrganisationAddressesAnswer,
    handler: (ctx, request) => organisationAddresses(ctx, request.account, request.params.organisation ?? '')
  },
  {
    method: 'POST',
    path: '/my/organisations/:organisation/addresses',
    auth: { account: 'organisation-addresses.manage' },
    rateLimit: { limit: 30, windowMs: 10 * 60_000, key: 'account' },
    doc: { summary: 'Adds a delivery address to the organisation', body: OrganisationAddressInput },
    answer: OrganisationAddressesAnswer,
    handler: (ctx, request) => saveOrganisationAddress(ctx, request.account, request.params.organisation ?? '', request.body)
  },
  {
    method: 'PUT',
    path: '/my/organisations/:organisation/addresses/:address',
    auth: { account: 'organisation-addresses.manage' },
    rateLimit: { limit: 30, windowMs: 10 * 60_000, key: 'account' },
    doc: { summary: 'Changes one of the organisation\'s delivery addresses', body: OrganisationAddressInput },
    answer: OrganisationAddressesAnswer,
    handler: (ctx, request) => saveOrganisationAddress(ctx, request.account, request.params.organisation ?? '', request.body, request.params.address ?? '')
  },
  {
    method: 'DELETE',
    path: '/my/organisations/:organisation/addresses/:address',
    auth: { account: 'organisation-addresses.manage' },
    rateLimit: { limit: 30, windowMs: 10 * 60_000, key: 'account' },
    doc: { summary: 'Removes one of the organisation\'s delivery addresses' },
    answer: OrganisationAddressesAnswer,
    handler: (ctx, request) => deleteOrganisationAddress(ctx, request.account, request.params.organisation ?? '', request.params.address ?? '')
  },
  {
    method: 'POST',
    path: '/my/organisations/:organisation/checkout',
    auth: { account: 'organisation-orders.place' },
    idempotent: true,
    rateLimit: { limit: 10, windowMs: 60_000, key: 'account' },
    doc: { summary: 'Places the order of a cart for the organisation, to one of its addresses, and gives the address to pay at (none while it waits for approval)', body: OrganisationCheckoutInput },
    answer: OrganisationCheckoutAnswer,
    handler: (ctx, request) => {
      const key = request.headers['idempotency-key']
      if (!key) throw validation('Idempotency-Key header is required')
      return checkoutForOrganisation(ctx, request.account, request.params.organisation ?? '', request.body, { idempotencyKey: key, ip: request.ip })
    }
  },

  // Approvals (M4d): the organisation's approval amount, and its approvers' decisions.
  {
    method: 'GET',
    path: '/my/organisations/:organisation/settings',
    auth: 'account',
    doc: { summary: 'The organisation\'s shop settings: the amount above which its orders wait for an approver' },
    answer: OrganisationShopSettings,
    handler: (ctx, request) => organisationShopSettings(ctx, request.account, request.params.organisation ?? '')
  },
  {
    method: 'PUT',
    path: '/my/organisations/:organisation/settings',
    auth: 'account',
    rateLimit: { limit: 20, windowMs: 10 * 60_000, key: 'account' },
    doc: { summary: 'Sets the organisation\'s approval amount (its owners and managers)', body: OrganisationShopSettings },
    answer: OrganisationShopSettings,
    handler: (ctx, request) => saveOrganisationShopSettings(ctx, request.account, request.params.organisation ?? '', request.body)
  },
  {
    method: 'POST',
    path: '/my/organisations/:organisation/orders/:order/approve',
    auth: { account: 'organisation-orders.approve' },
    rateLimit: { limit: 30, windowMs: 10 * 60_000, key: 'account' },
    doc: { summary: 'Approves one of the organisation\'s orders that waits, never one\'s own, and gives the address to pay at' },
    answer: ApproveOrderAnswer,
    handler: (ctx, request) => approveForOrganisation(ctx, request.account, request.params.organisation ?? '', request.params.order ?? '')
  },
  {
    method: 'POST',
    path: '/my/organisations/:organisation/orders/:order/reject',
    auth: { account: 'organisation-orders.approve' },
    rateLimit: { limit: 30, windowMs: 10 * 60_000, key: 'account' },
    doc: { summary: 'Rejects one of the organisation\'s orders that waits, saying why', body: RejectOrderInput },
    handler: async (ctx, request) => {
      await rejectForOrganisation(ctx, request.account, request.params.organisation ?? '', request.params.order ?? '', request.body)
      return { rejected: true }
    }
  },

  // ─── the business ───
  // ─── promotions (SH1): `commerce.promotions.manage`, checked in the service ───
  { method: 'GET', path: '/promotions', handler: ctx => listPromotions(ctx) },
  { method: 'POST', path: '/promotions', handler: (ctx, request) => createPromotion(ctx, request.body) },
  { method: 'PUT', path: '/promotions/:id', handler: (ctx, request) => updatePromotion(ctx, request.params.id ?? '', request.body) },
  { method: 'POST', path: '/promotions/:id/end', handler: (ctx, request) => endPromotion(ctx, request.params.id ?? '') },
  { method: 'DELETE', path: '/promotions/:id', handler: (ctx, request) => deletePromotion(ctx, request.params.id ?? '') },
  { method: 'POST', path: '/promotions/:id/codes', handler: (ctx, request) => issueCodes(ctx, request.params.id ?? '', request.body) },
  { method: 'GET', path: '/orders', handler: (ctx, request) => listOrders(ctx, parseInput(OrderListQuery, request.query)) },
  { method: 'GET', path: '/orders/to-ship-count', handler: ctx => toShipCount(ctx) },
  { method: 'GET', path: '/orders/to-ship', handler: ctx => ordersToShip(ctx) },
  // SHADE's Inbox lists these beside what else waits (the manifest's `admin.inbox`).
  { method: 'GET', path: '/orders/to-ship/inbox', handler: ctx => ordersToShipInbox(ctx) },
  // SHADE's search palette finds orders by number, name or email (the manifest's `admin.search`).
  { method: 'GET', path: '/orders/search', handler: (ctx, request) => searchOrders(ctx, request.query) },
  { method: 'GET', path: '/orders/:id', handler: (ctx, request) => getOrder(ctx, request.params.id ?? '') },
  // A contact's orders, for its panel on SHADE's People screen (SHADE decision 0002 point 24.5).
  { method: 'GET', path: '/contacts/:id/orders', handler: (ctx, request) => contactOrders(ctx, request.params.id ?? '') },
  // An organisation's orders and addresses, for its panel on SHADE's Organisations screen (SHADE decision 0009 point 28).
  { method: 'GET', path: '/organisations/:id', handler: (ctx, request) => organisationPanel(ctx, request.params.id ?? '') },
  { method: 'PUT', path: '/organisations/:id/settings', handler: (ctx, request) => saveOrganisationShopSettingsByTeam(ctx, request.params.id ?? '', request.body) },
  // The team decides on an order that waits for approval (M4d), also when the buyer is the organisation's only approver.
  { method: 'POST', path: '/orders/:id/approve', handler: (ctx, request) => approveOrder(ctx, request.params.id ?? '', { team: true }) },
  { method: 'POST', path: '/orders/:id/reject', handler: (ctx, request) => rejectOrder(ctx, request.params.id ?? '', { team: true }, request.body) },
  {
    method: 'PATCH',
    path: '/orders/:id/status',
    handler: (ctx, request) => updateOrderStatus(ctx, request.params.id ?? '', parseInput(UpdateOrderStatusInput, request.body))
  },
  {
    // What it is shipped with (SH3): the team after shipping, or a carrier module as its service (SH5).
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
    // An order's invoice or credit invoice, as a PDF to download (the shop's private files, decision 0013 point 17).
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
  // ─── the VAT rates settings section (module admins only, checked in the service) ───
]
