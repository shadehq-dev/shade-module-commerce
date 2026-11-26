# Changelog

`@shadestack/commerce-client` is released with the commerce plugin, at the plugin's version.

## 0.2.0

The first release, for the commerce plugin 0.2.0 and the frontend kit `^0.1.0`.

- Typed route functions for the shop's visitor routes: `viewCart`, `addToCart`, `setCartQuantity`, `setCartCode`,
  `checkoutCart` and `getProduct`.
- `createCart()`: a visitor's cart as a store, with `load`, `add`, `set`, `remove`, `setCode`, `setDelivery` and an
  idempotent `checkout`. The cart's id is kept under `shade.kept.cart`, shared with the shop's starter components.
