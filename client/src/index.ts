/**
 * `@shadestack/commerce-client`: the shop's state and actions for any frontend, without the website plugin. The typed
 * route functions call the shop's visitor routes (in the browser and on a server); `createCart` is a visitor's cart as
 * a store (`subscribe`, `getSnapshot`) with its actions, sharing the kept cart id `shade.kept.cart` with the shop's
 * starter components; `createOrderStatus` follows the order kept under `shade.kept.order` until it is paid, and
 * `createMyOrders` lists a signed-in visitor's own orders. See the README for the contract and the framework snippets.
 */
export { addToCart, checkoutCart, getMyOrders, getOrderStatus, getProduct, setCartCode, setCartQuantity, viewCart } from './routes.ts'
export type { RouteOptions } from './routes.ts'
export { CART_KEPT_NAME, createCart } from './cart.ts'
export type { Cart, CartData, CartDelivery, CartOptions, CartState, CheckoutForm } from './cart.ts'
export { createMyOrders, createOrderStatus, ORDER_KEPT_NAME } from './orders.ts'
export type { MyOrdersData, MyOrdersOptions, MyOrdersState, MyOrdersStore, OrderStatusData, OrderStatusOptions, OrderStatusState, OrderStatusStore } from './orders.ts'
export type { ShopError } from './errors.ts'
export type { CartChangeAnswer, CartChangeInput, CartCheckoutAnswer, CartCheckoutInput, CartCodeAnswer, CartCodeInput, CartView, CartViewQuery, MyOrder, MyOrders, MyOrdersQuery, OrderStatus, OrderStatusQuery, Product, ProductQuery, ShippingCountry } from './types.ts'
