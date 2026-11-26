# Changelog

`@shadestack/commerce-client` is released with the commerce plugin, at the plugin's version.

## 0.2.0

The first release, for the commerce plugin 0.2.0 and the frontend kit `^0.1.0`.

- Typed route functions for the shop's visitor routes: `viewCart`, `addToCart`, `setCartQuantity`, `setCartCode`,
  `checkoutCart`, `getProduct`, `getOrderStatus` and `getMyOrders`.
- `createCart()`: a visitor's cart as a store, with `load`, `add`, `set`, `remove`, `setCode`, `setDelivery` and an
  idempotent `checkout`. The cart's id is kept under `shade.kept.cart`, shared with the shop's starter components;
  the placed order's under `shade.kept.order`.
- `createOrderStatus()`: the order page's store. It shows the kept order (or one it is given) and follows it while
  it is open (awaiting approval or its payment being processed): at once on the route's server-sent events, and every 30 seconds as a fallback, for
  two minutes at most.
- `createMyOrders()`: a signed-in visitor's own orders as a store.
- Every store's error is a `ShopError`: `status`, `code`, `key`, `message` and `issues` by field.
