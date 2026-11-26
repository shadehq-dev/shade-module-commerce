/**
 * `@shadestack/commerce-client`: the shop's state and actions for any frontend, without the website plugin. The typed
 * route functions call the shop's visitor routes (in the browser and on a server); `createCart` is a visitor's cart as
 * a store (`subscribe`, `getSnapshot`) with its actions, sharing the kept cart id `shade.kept.cart` with the shop's
 * starter components. See the README for the contract and the framework snippets.
 */
export { addToCart, checkoutCart, getProduct, setCartCode, setCartQuantity, viewCart } from './routes.ts'
export type { RouteOptions } from './routes.ts'
export { CART_KEPT_NAME, createCart } from './cart.ts'
export type { Cart, CartData, CartDelivery, CartError, CartOptions, CartState, CheckoutForm } from './cart.ts'
export type { CartChangeAnswer, CartChangeInput, CartCheckoutAnswer, CartCheckoutInput, CartCodeAnswer, CartCodeInput, CartView, CartViewQuery, Product, ProductQuery, ShippingCountry } from './types.ts'
