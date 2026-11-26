# @shadestack/commerce-client

The shop's state and actions for any frontend, without the website plugin: typed functions for the commerce plugin's
visitor routes, and a visitor's cart as a store. It works the same in Astro, Next, Nuxt, SvelteKit or a page with no
framework, since it has no framework of its own.

| This package | Fits the commerce plugin | Fits the frontend kit (`@shadestack/client`) |
|---|---|---|
| 0.2.0 | 0.2.0 | `^0.1.0` |

It is released with the commerce plugin, at the plugin's version. Its only dependency is the kit's client, as a peer:

```
pnpm add @shadestack/commerce-client @shadestack/client
```

The routes are SHADE's account API (`/api/v1/account/commerce/*`). A frontend reaches it on its own domain, where its
proxy sends `/api/v1/account/*` to SHADE, so the visitor's cookies stay first-party; `baseUrl` is for an API on another
address (a server calling SHADE directly with `SHADE_API_URL`).

## Route functions

One per visitor route, each a thin wrapper around the kit's `callAccountRoute`. They take the route's input and the
options `baseUrl`, `fetch`, `headers` and `signal`, and reject with `ShadeApiError` (`status`, `code`, `key`, `issues`)
for an answer that isn't 2xx.

| Function | Route |
|---|---|
| `getProduct({ slug, locale })` | `GET /product`: a product's variants, prices and whether they can be bought now |
| `viewCart({ cart, locale, country, vatNumber })` | `GET /cart/view`: a cart's lines and totals in the page's language |
| `addToCart({ cart, sku, quantity })` | `POST /cart/add`: a new cart when `cart` is `''` |
| `setCartQuantity({ cart, sku, quantity })` | `POST /cart/set`: 0 removes the line |
| `setCartCode({ cart, code, locale })` | `POST /cart/code`: `''` takes the code out |
| `checkoutCart(form, { idempotencyKey })` | `POST /cart/checkout`: the order and the address to pay at |

A product page rendered on the server reads its product with `getProduct` and `baseUrl: SHADE_API_URL`. The cart
itself renders in the browser, where its id is.

## The cart

```ts
import { createCart } from '@shadestack/commerce-client'

const cart = createCart({ locale: 'nl' })
await cart.load()
await cart.add('MOK', 2)
const { pay } = await cart.checkout({ fullName, email, line1, houseNumber, postalCode, city, country: 'NL' })
location.assign(pay)
```

`createCart(options)` makes a cart per use, never a module's, so on a server one visitor's cart can't reach another's
page. Its options are the route functions' plus `locale` (two letters, for the words, the amounts and the payment page),
`country` and `vatNumber` (what the totals are worked out for) and `storage` (local storage by default; `null` keeps
the id in memory only). It gives `store` and its actions:

- `load()` shows the cart. Without one it shows an empty cart, which still holds the shop's countries and terms for
  the form.
- `add(sku, quantity = 1)`, `set(sku, quantity)` and `remove(sku)` change it and show it again; adding to no cart
  starts one.
- `setCode(code)` tries a discount code and answers `{ applied, message }`; `setDelivery({ country, vatNumber })`
  works the totals out again.
- `checkout(form)` places the order and answers `{ order, number, pay }`; send the browser to `pay`. Then the cart is
  empty.
- `stop()` stops hearing the page's other islands and tabs.

The store's state is `{ status, data, error }`: `status` is `idle`, `loading`, `saving` or `error`; `data` is
`{ id, view, delivery }`, with `view` the cart as last shown (`null` before `load` and after checkout); `error` is
`{ status, code, key, message, issues }`, with `issues` the first problem per field (`{ email: '…' }`), to show beside
it, and `status` null when no answer came. Actions also reject with the error. The words are yours: pick them by `key`
(`commerce.errors.tooManyUnpaid`, `api.errors.maintenance`) or by `code` (`RATE_LIMITED`, `UNAVAILABLE`). The state is
replaced on every change, never changed in place.

### Checking out once

Checkout needs an idempotency key, and the cart keeps one per attempt. A retry after no answer, a 5xx, a 429, or a 409
saying the attempt is still running sends the same key, so it gets the order the first try may have placed instead of
a second one. A success, any other refusal (the same key would get the same refusal again) or a changed form starts a
new attempt. The key is kept in memory only: a reload starts a new attempt, and the shop's limit of three unpaid orders
per address bounds that.

### In a framework

The store follows one contract: `subscribe(listener)` tells the listener the state at once and after each change, and
returns the function that stops it; `getSnapshot()` gives the state. Svelte reads it as a store as it is:

```svelte
<script>
  import { createCart } from '@shadestack/commerce-client'
  const cart = createCart()
  const state = cart.store
  cart.load()
</script>
<p>{$state.data.view?.count ?? 0} items</p>
```

React:

```tsx
const [cart] = useState(() => createCart())
const state = useSyncExternalStore(cart.store.subscribe, cart.store.getSnapshot, cart.store.getServerSnapshot)
useEffect(() => {
  cart.load()
  return cart.stop
}, [cart])
```

Vue:

```ts
const cart = createCart()
const state = shallowRef(cart.store.getSnapshot())
onMounted(() => cart.load())
onScopeDispose(cart.store.subscribe(next => { state.value = next }))
onScopeDispose(cart.stop)
```

On a server a cart stays `idle` and touches no storage or page events, even when an action runs.

## The kept cart id: `shade.kept.cart`

The cart lives on SHADE; the browser keeps only its id. This is a contract between this package and the shop's
starter components (Add to cart and Cart, through the islands' runtime), so a site that mixes them with pages of its
own has one cart:

- The id is kept in local storage under `shade.kept.cart`, as JSON: a string, `""` when there is no cart.
- A change is told to the page with the `shade:kept` event on `window`, its `detail` being
  `{ name: 'cart', type: 'text', value: '<id>', from: '<who changed it>' }`. The cart hears the starters' changes the
  same way, and other tabs' through the `storage` event, and shows the cart again when it was shown.
- After checkout the id is `""` again.

Renaming the key or the event breaks carts, so both sides test it: the kit (`@shadestack/client/kept`, shared with
the islands' runtime) and this package (`test/cart.test.ts`).

**No consent needed.** The id is strictly necessary for what the visitor asked for: it exists only once they add
something to a cart, holds no personal data and is not sent anywhere but the shop. SHADE's consent categories are for
what plugins load from elsewhere (an embedded map, a tracking pixel; decision 0018 point 6), and the commerce plugin
declares none: the id is kept whatever the visitor chose in the banner, *Only necessary* included, as the starter
components keep it.

## Working on it

In the SHADE workspace, from this folder:

```
pnpm test       # its own tests: the store against a fake fetch and storage
pnpm typecheck
```

The plugin's own checks hold this package to the routes: `test/contract/client-types.test.ts` (in the plugin's
`pnpm typecheck`) checks that these types are the JSON forms of the schemas each route declares, and
`test/contract/client-routes.test.ts` (its Postgres tests) runs the route functions and the cart against the real
routes. `pnpm release:client plugins/commerce` at the workspace's root builds, packs and checks it (a dry run); the
plugin's release workflow publishes it with npm provenance.

## Licence

Apache-2.0, like SHADE: see the repository's `LICENSE` and `NOTICE`.
