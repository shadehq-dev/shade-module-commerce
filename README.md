<picture><source media="(prefers-color-scheme: dark)" srcset=".github/brand/shade-logo-white.svg"><img src=".github/brand/shade-logo-ink.svg" alt="SHADE" height="40"></picture>

# Commerce

A SHADE module (`commerce`): products and categories as content, a product grid, cart and order status on the
website, checkout with stock reservations and payment through the payments module (Mollie's hosted checkout), which it requires,
orders and stock in the admin, order confirmations by email. It uses SHADE only through `@shadestack/module-sdk`, and
works with SHADE `^0.1.0`.

## Working on it
In the SHADE workspace (`shade-workspace`, with this repository at `modules/commerce`), `pnpm dev` loads it from its
folder as if it were installed: its routes, tables, collections, admin page, texts and blocks (in `astro dev` too).
Install the package and switch it on under *Modules* in the admin; the payments module (with its Mollie key) and email
must be set up first.

```
pnpm test         # its tests, its texts in both languages included (Postgres tests need SHADE_TEST_DATABASE_URL)
pnpm typecheck
pnpm collections  # server/collections.generated.sql.ts, after changing shared/collections.ts
pnpm db:generate  # a migration after changing its tables or collections
pnpm test:e2e     # its admin in a browser: SHADE's test instance with this plugin installed as a package
pnpm test:site    # the shop on SHADE's built site (content from e2e/site-seed.ts)
```

The browser tests need SHADE built first (`pnpm build` in `shade/apps/admin` and `shade/apps/api`), Postgres and Redis (SHADE's test Redis, which starts on its own while Docker runs; or `E2E_REDIS_URL`).
Its products and categories are collections: their tables are generated from `shared/collections.ts` into
`server/collections.generated.sql.ts` and created by its own migrations, like its orders and stock. Its Dutch block,
collection and field labels and error messages are in `admin/locales/labels.nl.json` and `errors.nl.json`.

## Releasing it
```
pnpm package                                       # dist/commerce-<version>.shade-module.json
pnpm exec shade-module sign dist/commerce-<version>.shade-module.json --name <key name> --key <private key file>
```

An instance installs the signed package on its Modules screen when it trusts the key (`SHADE_TRUSTED_MODULE_KEYS`).
Anyone can build this module from its source and sign it with a key of their own; an instance trusts the keys its operator sets in `SHADE_TRUSTED_MODULE_KEYS`, or an admin approves the package.
The private key never goes in this repository. Raise `version` in `module.ts` and `package.json` for every release,
and in `client/package.json` with a section in `client/CHANGELOG.md`: pushing the tag `v<version>` publishes the
client package for frontends to npm, with provenance (`.github/workflows/release.yml`).

The VAT rates are SHADE's since batch EB4 (its tax part, decision 0002 point 21.6): their check before a release is
SHADE's (`pnpm vat-rates:check`), and a business sets a changed rate on Settings, *VAT rates*.

See *Writing a module* in the SHADE docs, and *Shop* for what it does.

## Code and tests

Keep this section true in the same pull request as the code it describes.

What [Shop (the commerce module)](https://docs.shadehq.dev/guide/plugins/shop) in the docs is made of in the code, and its tests.

### Code

- Paths are from this repository's root.
- Collections' tables: `server/collections.generated.sql.ts` (`pnpm collections`), created by its own migration
  (`0000_commerce.sql`, with its other tables, one baseline since 17 November 2026; a published product or category
  always has its published version, SHADE's `publishedVersionCheck`); its code queries them from there.
- Visitor texts (the starters' words, the cart's, the invoice's and the emails' wording): `locales/en.json` and `locales/nl.json`, read through
  the SDK's `messages` and `textsIn` (`starters.…`, `cart.…`, `products.…`, `invoice.…`, `notify.…`); a third language is one more
  `locales/<language>.json`, no code (`test/flows/third-language.test.ts`; keys checked in `test/shared/locales.test.ts`).
- Texts: `admin/locales/` with `labels.nl.json` and `errors.nl.json`, checked by `test/module.test.ts`
  (`checkModuleTexts`).
- Module: `modules/commerce/plugin.ts` (manifest: services, settings, collections, data source, tables,
  routes, the payments module it requires and the payment events it hears (`on`), admin page with its badge, permissions, guards, publish check, job). See
  [modules](https://docs.shadehq.dev/developers/plugins).
- Permissions: `shared/actions.ts` (`commerce.orders.read`, `.manage`, `.refund`, `commerce.stock.manage`,
  `commerce.promotions.manage`). Editors get all but `commerce.orders.refund` and `commerce.promotions.manage` by
  default; the *Shop manager* has promotions by default. Its team roles (`permissions.roles` in `module.ts`, labels under
  `commerce.roles` in `admin/locales`): *Shop manager* (always `orders.read` and `orders.refund`; `orders.manage` and
  `stock.manage` by default; manages the members of all three), *Order handler* (`orders.read`, `orders.manage`) and
  *Stock clerk* (`stock.manage`). `refundOrder` checks `commerce.orders.refund`; the Orders page shows the refund with
  it only.
- Shared: `shared/countries.ts` (`EU_COUNTRIES`, the 27 VAT knows; `SHIPPING_COUNTRY_CHOICES`, those and the export
  countries a shop may ship to; `DEFAULT_SHIPPING_COUNTRIES`), `shared/money.ts` (`eur`: cents as a money amount, `Money`, in euro; written with the SDK's `formatMoney`), `shared/format.ts` (`formatVatRate`; the locale a page writes money in is the SDK's `formattingLocale`), `shared/shipping.ts`, `shared/schema.ts` (Zod: `CheckoutInput`, `Order`, `OrderStatus`, `RefundInput`, `SetStockInput`…), `shared/collections.ts`, `shared/actions.ts`.
- Payments: `server/payments.ts`, the payments module's calls (`start`, `get`, `getMany`, `cancel`, `refund`; SHADE
  decision 0012 point 25) with its contract from `@shadestack/module-payments/shared`. Tests stand in for Mollie with
  `@shadestack/module-payments/testing` (`fakeMollie`) and run the queued jobs to deliver the payment events.
- Services: `server/service.ts` — `checkout`, `orderStatus` (public); `myOrders` (a signed-in visitor's own: the
  orders placed with the account's verified address, as a guest too, the newest 50); `paymentEvent` (the payments module's `payments.payment.<status>`, heard durably; only the shop's own, the payment
  read again) with `onPaymentStatus`, `releaseExpiredReservations`; `listOrders` (a page's lines, invoices and payments
  in one query each, the payments module's `getMany` call), `getOrder`, `updateOrderStatus`, `refundOrder`. `server/stock.ts` —
  `getStockLevels` (public), `listStock` (at most 2,000 tracked SKUs; more is refused with CONFLICT), `setStock`, and `publishedVariants`, which reads the published product
  versions' variants. `server/email-templates.ts` declares the customer's order confirmation as an email an admin may edit (manifest `emailTemplates`, SHADE decision 0013 point 25: `commerce.order-confirmation`, English and Dutch; `notifyPaid` writes it with `composeModuleEmail`, the order's lines, totals and invoice note filled in as text). `server/notify.ts` holds the order emails and their job (`orderEmailJob`, manifest `jobs`, the
  `queue` capability's `emails` queue: 6 retries a minute apart, doubling); `server/order-emails.ts` queues one
  (`queueOrderEmail`, ids only) in the order change's transaction: paid (customer, with the invoice; shop), refunded
  (with the credit invoice) and shipped (with the carrier and tracking number; `shared/tracking.ts` holds the known
  carriers and their https tracking pages). `onPaymentStatus` also records a refund the payment holds and the order does
  not (made in Mollie's dashboard: the payments module states `payments.payment.refunded`), through the same
  `recordRefund` as `refundOrder`. `server/settings.ts` holds the shop's typed settings. The cart and checkout charge the business's VAT rates in
  force (SHADE's `vatRatesAt`, decision 0002 point 21.6); `server/eu-vat.ts` and `server/vat.ts` are the shop's own on
  SHADE's tax part: its home country, its settings and `chargeOrder`. A business's VAT number is checked with SHADE's
  `checkVatNumber` (in VIES when the business switched that on) before the order's transaction; VIES saying no refuses
  it, and the order keeps which check decided (`vat_number_check`). `server/oss.ts`: `ossSales`, the manifest part
  `taxSales`: the invoices and credit invoices of a period at another EU country's VAT, for the business's
  One-Stop-Shop report.
- Data source: `server/products.ts` (`commerce.products`, reads public entries as the system actor).
- Publish check: `uniqueSkus` (manifest `publishChecks`, `shade/features/entries/server/publish-checks.ts`); it locks
  the SKUs' stock rows (created when missing, in SKU order as checkout does), so two publishes with one SKU take turns.
- Tables (`server/commerce.sql.ts`, migrations `migrations/0000_commerce.sql` and `0001_vat_category.sql` (the products'
  `vat_category`) to `0003_commerce_published_read_indexes.sql` (the versions tables' indexes and the unique
  `published_version_id` SHADE plans for published reads) and `0004_contacts.sql` (an order's `contact_id`, SHADE's
  contact of the customer's address, instead of the address: SHADE decision 0002 point 24); VAT: `vat_cents` and `vat` on orders,
  `vat_rate` (with decimals) on lines, `vat_country`, `reverse_charge`, `company`, `vat_number`): `commerce_orders`,
  `commerce_order_lines` and `commerce_stock` (`0008_tax.sql`: `commerce_vat_rates` went to SHADE's `vat_rates`, and
  orders gained `vat_number_check`; `0011_holds.sql`: `commerce_reservations`, `commerce_stock.reserved` and
  `commerce_orders.ip_hash` went to SHADE's holds). Database checks keep totals consistent (total = subtotal + shipping,
  refunded ≤ total, line total = unit × quantity, on hand ≥ 0). Products and categories are generated collection tables.
- Ordering for an organisation (SHADE decision 0009, batch M4c; `server/organisations.ts`): roles per organisation
  `viewer` (`organisation-orders.read`) and `buyer` (includes viewer; `organisation-orders.place`,
  `organisation-addresses.manage`), both `givenByRank: 'manager'`. Account routes under `/my/organisations/:organisation/`
  (orders, addresses, checkout); each checks the organisation is the account's (`organisationsOf`) and that a role
  there gives the ability. `checkout` takes the organisation in its `meta`, never from a request's body, and the order
  keeps `organisation_id` (`organisationReference(…, { keep: true })`: null once the organisation is deleted) and
  `organisation_name`. `commerce_organisation_addresses` (`organisationReference`, cascade) is listed by the personal
  data source `organisation-addresses` (found by the person's organisations, kept as the organisation's). The team's
  panel on SHADE's Organisations screen: `admin/OrganisationOrders.vue` (`GET /organisations/:id`, `organisationPanel`,
  `commerce.orders.read`). Migration `0012_organisations.sql`. Tested in `test/server/organisations.test.ts`.
- Approvals (M4d): `commerce_organisation_settings.approval_above_cents` (with VAT; set by the organisation's owners
  and managers by their place from `organisationsOf`, or by the team); `approver` (includes viewer,
  `organisation-orders.approve`, `givenByRank: 'owner'`). Above the amount `checkout` places the order as
  `awaiting-approval` (no payment, holds until the shop's `approvalHours`, 72 by default; the unpaid cap counts it) and
  queues the `awaiting-approval` email: the organisation's approvers but the buyer (`accountsWithRole`), else the
  shop's notify list for the team. `approveOrder` (an approver of that organisation, never on their own order, or the
  team with `commerce.orders.manage`) moves it to `pending`, extends its holds to the reservation from now
  (`extendGroup`), starts the payment (`startOrderPayment`, shared with checkout) and emails the buyer the link;
  `rejectOrder` cancels it with a reason, releases its stock and emails the buyer. `releaseExpiredReservations` expires
  waiting orders past their hours too. Migration `0013_approvals.sql`.
- Stock reservations are SHADE's holds (decision 0002 point 21.5, batch E1b; `server/stock.ts`): one hold per tracked
  SKU of an order (resource `sku:<SKU>`, `skuResource`) in the order's group (`order:<id>`, `orderGroup`), until the
  order's `expires_at` (`reservationMinutes`). Reserved = the SKU's holds counting now (`reservedOf`, SHADE's
  `heldCounts`); available = on hand − reserved. The checkout locks the stock rows, checks, then holds each with the
  on-hand count as capacity, so the holds check again under their own lock. On payment each stock hold is confirmed
  as **taken** (kept as proof, no longer counted) as its units leave `on_hand`; a hold that had lapsed or been
  released takes the units from free stock, or marks the order `oversold`. A failed, expired or cancelled order
  releases its group.
- The cart on the server (the shop's starter components): `server/cart.ts` (`changeCart`, which reads and writes the
  cart under its row lock so two adds at once keep both lines, `viewCart`,
  `productForCart`, `checkoutCart`), the table `commerce_carts` (lines by SKU and quantity,
  no prices, no personal data), retention `carts` (30 days after the last change); `shared/schema.ts`'s
  `CartChangeInput`, `CartViewQuery`, `CartCheckoutInput` (flat fields, `fullName`, a ticked `consent` as the terms;
  `CartAnswer.termsText` is the setting `termsTexts` in the page's language, `textFor` in `server/settings.ts`)
  and, since batch NL1b, a separate `houseNumber` (the order's `line1` is street and number together) and a business's
  `kvkNumber` (the column `commerce_orders.kvk_number`, shown in the admin). The cart starter's address and company
  fields show six `kept: 'session'` states (`SHARED_STATES` in `server/starters.ts`: `addrStreet`, `addrNumber`,
  `addrPostcode`, `addrTown`, `bizName`, `bizKvk`) that the Dutch services module's lookup blocks fill in, and clears
  them when the order is placed
  and the answers the routes declare (`CartAnswer`, `CartChangeAnswer`, `ProductAnswer`, `CartCheckoutAnswer`,
  `OrderStatusAnswer`, `MyOrdersAnswer`, SHADE decision 0015).
- `server/starters.ts`: the Product grid, Add to cart, Cart, Order status and My orders (for the account page)
  starter components as data (`STARTERS`),
  given to the website editor with `contributes: { website: { starters } }` (SHADE decision 0012), built with the
  website module's SDK (`@shadestack/module-website/sdk`, an optional peer it bundles: without the website module
  installed the starters are simply not registered, and the shop still works; SHADE decision website:0001 point 13) and
  checked in `test/server/starters.test.ts` with its `checkComponent` (`@shadestack/module-website/sdk/testing`). Add to cart and Cart
  keep the cart's id in a kept state `cart`; Cart checks out idempotently and keeps the order's id in a kept state
  `order`, which Order status asks about while it is pending: as soon as the order changes (realtime updates, SHADE decision 0014
  point 11) and every 30 seconds in case it missed one.
- `client/`: `@shadestack/commerce-client`, the shop's state and actions for frontends without the website module
  (SHADE decision 0016 point 3): typed functions for the cart, product and order routes; `createCart`, a cart store that
  keeps its id under `shade.kept.cart`, the Cart starter's kept state; `createOrderStatus`, the order kept under
  `shade.kept.order` followed as Order status follows it; and `createMyOrders`. A package of its own in the workspace
  (`modules/*/client`), with its peer `@shadestack/client` and nothing else at run time, released with the module at
  its version (`.github/workflows/release.yml`, the workspace's `pnpm release:client modules/commerce`). Its README is
  the contract.
- Promotions and discount codes (SH1): rules and the price history in `shared/promotions.ts` and `server/promotions.ts`
  (team functions behind `commerce.promotions.manage`; `recordPrices`, a publish check after `uniqueSkus`, keeps
  `commerce_price_history`; retention `promotions` and `price-history`, at least `KEEP_PRICES_DAYS`); the pure pricing
  in `server/pricing.ts` (`applyPromotions` for stacking, `priceWithWas` for the lowest price of the 30 days before a
  reduction). Codes are SHADE's codes (EB3) with the purpose `commerce-discount`, random or with a chosen `text`,
  issued, redeemed and released only in `server/discount-codes.ts`; checkout redeems the code in its transaction and
  writes `commerce_order_discounts` (an order ending unpaid gives the use back, `endUnpaid` in `server/service.ts`;
  paid after all, it takes it again), and
  lines keep `discountCents` (gross; VAT on the rest, `chargeOrder` in `server/eu-vat.ts`). The cart keeps a code
  (`POST /cart/code`, 10 a minute per IP). Admin page `admin/PromotionsPage.vue`.
- Invoices: `server/invoices.ts` (`issueInvoice` in the payment's transaction, `issueCredit`
  in the refund's, `invoiceFile` for the team, `invoicesOf`), tables `commerce_invoices` (number, kind, order, the
  invoice a credit names, amounts, `fiscal_record_id`; `0009_invoice_files.sql` and `0010_fiscal_records.sql`). The PDF
  is made by `server/pdf.ts`, a small writer of the shop's own (A4, standard Helvetica, WinAnsi, text, lines and boxes;
  no dependency), and issued as one of SHADE's fiscal records (`issueFiscalRecord`, decision 0002 point 21.9: numbered
  from the series `invoices`, kept as issued until the end of seven whole years, the Dutch term and the default for Dutch setups, counted as kept in a person's data);
  the shop has no `files` capability. The customer's paid email and refund email attach it
  (`invoiceAttachment`). The seller's name and address are the business's main location (SHADE's `mainLocation`,
  decision 0002 point 21.3; the site's name while there is none), written its country's way, and the customer's
  address too (`formatAddress`); settings `kvkNumber`, `sellerVatNumber`.
- Numbers (SHADE's numbering, decision 0002 point 21.7, in the change's transaction, the year in the site's time zone):
  orders from the series `orders` (`2026-000123`, at checkout, `nextNumber`), invoices and credit invoices from one
  series `invoices` (`2026-0001`, when paid or refunded, through `issueFiscalRecord`), so orders never paid leave no gap
  in the invoices.
- Countries and addresses (SHADE's locations, decision 0002 point 21.3): `shared/countries.ts` takes the EU's 27 from
  the SDK and keeps the shop's own choices (export countries, the default shipping countries); a delivery address's
  postcode must be one of its country's (`checkPostcode` on `Address`).
- Contacts (SHADE decision 0002 point 24): an order refers to the customer's contact (`contactReference`, found or
  added at checkout with `findOrAddContact`); its address is `contactEmail(contactId)`. The personal data source
  `orders` finds by contact, erases orders never paid and over (failed, expired, cancelled) and keeps the rest;
  a signed-in account's own orders are `ownedByContact`. The People screen's panel `orders` (`admin/ContactOrders.vue`,
  `GET /api/packages/commerce/contacts/:id/orders`, `commerce.orders.read`) lists a contact's newest 20.
- Unpaid orders (security review S2): a per-holder quota on SHADE's holds (Dimitri, 18 November 2026). Each order holds
  one place of the resource `orders` (no capacity) in its group, held by its contact (`contact:<id>`, so one email
  address in any letters) and the IP's key for this cap alone (`ip:<key>`, SHADE's `visitorKey`, purpose
  `commerce.unpaid`, never the IP), with a quota of `MAX_UNPAID_ORDERS` (3): a fourth running one from either is
  CONFLICT `commerce.errors.tooManyUnpaid` (`holdUnpaid`). The holds lock per holder, before the stock rows, so two
  checkouts at once take turns. The hold is released when the order is paid, and with its group when it fails, expires
  or is cancelled; an ended hold keeps nobody's key. The hold (`reservationMinutes`) is 10 minutes by default.
- Admin: `admin/OrdersPage.vue` (built from SHADE's admin patterns `ListDetail`, `StatusBadge`, `KeyValue` and `Timeline`;
  an order's history from `admin/order-history.ts`), `admin/locales/{en,nl}.json`.
- Audit actions: `commerce.checkout`, `commerce.payment`, `commerce.orders.manage`, `commerce.orders.expire`, `commerce.stock.manage`
  ([audit](https://docs.shadehq.dev/guide/users-and-security/audit)).

API routes (`server/routes.ts`):

| Method and path | Auth | Purpose |
| --- | --- | --- |
| `GET /api/v1/account/commerce/cart/view?cart&locale&country&vatNumber` | public, 240/min/IP | A cart's lines and totals in the page's language (`CartAnswer`) |
| `POST /api/v1/account/commerce/cart/add`, `/cart/set` (`{ cart, sku, quantity }`) | public, 60 and 120/min/IP | A new cart or the same: `{ id, count }` |
| `POST /api/v1/account/commerce/cart/checkout` | public, idempotent, 10/min/IP, at most 3 unpaid orders per email address and per IP (CONFLICT `commerce.errors.tooManyUnpaid`) | A cart and its form to an order: `{ order, number, pay }` |
| `GET /api/v1/account/commerce/product?slug&locale` | public, 240/min/IP | A product's variants with prices and whether they can be bought (`ProductAnswer`) |
| `GET /api/v1/account/commerce/order-status?order` | public, 60/min/IP | Number, status and `tracking` (carrier, number, a known carrier's https page or null; SH3), the order in the address; realtime on `order:<id>`, told after each change of the order's status (`sendRealtimeUpdate`) |
| `GET /api/v1/account/commerce/my/orders?locale` | visitor (the optional `users` capability on) | `myOrders` → `{ orders }`: the account's own orders, newest first, each with its number, `placed`, `status` and `total` in the page's language |
| `GET /api/packages/commerce/orders` | session | List (page, perPage, search, status) |
| `GET /api/packages/commerce/orders/:id` | session | One order |
| `PATCH /api/packages/commerce/orders/:id/status` | session | Shipped or cancelled, optional note; shipped may carry `carrier` and `trackingNumber` (both or neither) |
| `PUT /api/packages/commerce/orders/:id/tracking` | session or service, `commerce.orders.manage` | Set or correct the carrier and tracking number of a paid or shipped order (SH3; how a carrier module sets them) |
| `POST /api/packages/commerce/orders/:id/refund` | session | Refund (amount, reason); makes its credit invoice |
| `GET /api/packages/commerce/orders/:id/invoices/:invoice` | session, `commerce.orders.read` | The invoice or credit invoice as a PDF to download |
| `GET /api/packages/commerce/orders/to-ship-count` | session, `commerce.orders.read` | Paid orders not shipped yet: the sidebar badge and the Inbox's count |
| `GET /api/packages/commerce/orders/to-ship/inbox` | session, `commerce.orders.read` | The newest 20 of them for the admin's Inbox (the manifest's inbox source), each opening at `?status=paid&order=<id>` |
| `GET /api/packages/commerce/orders/search?q=` | session, `commerce.orders.read` | Orders by number, name or email, newest first, at most five, for the admin's search (the manifest's search source), each opening at `?search=<number>&order=<id>` |
| `GET /api/packages/commerce/stock-levels` | session | Tracked SKUs with stock |
| `PUT /api/packages/commerce/stock/:sku` | session | Set on-hand count (`{ onHand, expectedOnHand }`: CONFLICT when the count it replaces changed meanwhile) |

**Order events** (decisions 0013 point 16 and 0014): the manifest part `emits` in `module.ts` declares `order.created`,
`order.paid`, `order.cancelled` and `order.refunded`, each with its data (`OrderEventData`, `shared/events.ts`; its amounts as SHADE's `Money`, `{ amount, currency }`)
as its external view and marked personal; `sendOrderEvent` in `server/service.ts` emits one in the transaction of the change
(checkout, a payment's status, the reservation's expiry, a cancel, a refund) through the SDK's `emit`. The optional
`webhooks` capability sends them to the addresses an admin picked, and nothing while it is skipped. See Webhooks.

### Tests

- `modules/commerce/test/server/order-transitions.test.ts`: `ORDER_TRANSITIONS` (`server/order-transitions.ts`), the one table of the moves an order's status may make, on SHADE's lifecycle guard (`ORDER_LIFECYCLE`, `defineLifecycle`, decision 0002 point 21.10); every status write in `server/service.ts` is its `move`: only from a source status, with the audit entry and the order event in the same transaction. `service.test.ts` "does not undo a payment when the checkout fails after it": the checkout failure branch leaves a paid order paid.
- `modules/commerce/test/module.test.ts`: the manifest passes the loader checks.
- `modules/commerce/test/server/pdf.test.ts`: a valid PDF (every object where the cross-reference table says), € and Dutch
  letters in WinAnsi, widths, right alignment and wrapping.
- `modules/commerce/test/server/invoices.test.ts`: "makes an invoice when an order is paid, numbered without gaps, attached
  to the customer's email, and a credit invoice for a refund" (what the PDF says, the download's permission, the
  person's data).
  Its part of the One-Stop-Shop report: a German consumer's invoice and credit invoice at Germany's VAT, not a
  reverse-charged business or a Dutch sale, and nothing outside the period.
- `modules/commerce/test/server/service.test.ts`: "tells other systems about its orders": nothing while the capability is
  off; then placed, paid, refunded and a failed payment's cancel, each with the order's data.
- `modules/commerce/test/server/service.test.ts` (Postgres, fake Mollie provider): checkout with server prices,
  merging lines, stock holds and idempotent retry; unknown, unpublished and sold-out items refused; the last item
  never sold twice under concurrency; stock taken once on payment and both emails queued with it, sent by the job
  (`runQueuedJobs`); a refund made in Mollie's dashboard recorded once, with its credit invoice and email, and only
  the rest refunded later; release on failed payment
  and on expiry; late payment taken when stock is there, oversold when not; ship, cancel and refund with
  permissions (AI refused; refunding needs `commerce.orders.refund`, which the editor defaults, the order handler and
  the stock clerk lack and the shop manager holds); the order list's queries the same for one order as for three,
  each item as `getOrder` gives it; stock never below reserved and rough public signals; cart pricing; the data source;
  required terms and the shipping countries; the shop's terms text per language, a text of its own refused (S9); the IP's
  key gone from its hold once an order is paid, failed, expired or cancelled; at most three unpaid orders per email address and per IP, also for two
  checkouts at once; the order page in the customer's language; SKUs unique on publish;
  cancelling cancels the payment at Mollie, shipping emails the customer, the to-ship count;
  One-Stop-Shop VAT for a consumer in Germany, reverse charge for a German business (and its email), a VAT number
  of another country refused; the weight surcharge once the parcel reaches a band, and the cart's weights; a
  signed-in visitor's own orders by their account's address (in any letters), newest first, in the page's language,
  nobody else's, and none without an account; a country outside the shop's shipping countries refused, Czech VAT with
  One-Stop-Shop once the shop ships there, and an export to the United States at 0% (a business there too), its
  email saying so.
- `modules/commerce/test/server/pricing.test.ts`: stacking (the best automatic promotion per product, a combining
  code on top, the larger of the two otherwise, free shipping counted in), a promotion's minimum and scope, an amount
  spread over the lines without losing a cent, the lowest price of the 30 days before a reduction, and VAT after the
  discount (reverse charge too).
- `modules/commerce/test/server/promotions.test.ts` (Postgres, the Voorbeeld parts catalogue): prices kept from
  publishing; an automatic promotion off before VAT and kept with the order; a code's use the order's, never past its
  limit with two checkouts at once; a code with a chosen text, its use given back when the order fails, lapses or is
  cancelled and taken again when it is paid after all; the larger of a code and the automatic promotion; a refused code not kept; free
  shipping with a code and the invoice's discount; the lowest price of 30 days on the product's pages; only the end of
  a started promotion changes; the shop manager's, not editors' or order handlers'.
- `modules/commerce/test/shared/shipping.test.ts`: `shippingFor` per country, free shipping, and the heaviest weight band
  reached.
- `modules/commerce/test/server/eu-vat.test.ts`: the shop's VAT on SHADE's tax part: all 27 EU countries with rates and
  VAT number formats (Greece's `EL`), a product's VAT category read or refused, rates per country and category, the same price with another country's
  VAT, a business abroad charged without VAT, an export outside the EU without VAT at 0%, and charging from the rates
  in force.
- `modules/commerce/test/server/vat-rates.test.ts` (Postgres): the business's own rate (SHADE's `vat_rates`) in the
  cart and at checkout; a pending rate before and at 00:00 in the site's time zone; past orders unchanged; a business's
  VAT number decided by its format while VIES is off, by VIES once on, refused when VIES says no, and left to the
  format, recorded, when VIES does not answer.
- `modules/commerce/test/scripts/vat-rates-check.test.ts`: the release warning after 12 months.
- `modules/commerce/test/server/turn-off.test.ts` (Postgres): product pages redirected while off and restored when
  on; uninstall backs up and deletes the products.
- `modules/commerce/e2e/commerce.spec.ts` (Playwright): switching the shop on and setting stock on the Stock tab; a
  duplicate SKU refused on publish; the *Require accepting the terms* and *Shipping by weight* settings; switching it
  off with redirects for product pages; the *VAT rates* section (a rate from now, from a date, back to the default).
- `test/server/cart.test.ts`: the cart on the server (a new cart then the same, lines kept in place, at today's
  prices with shipping and VAT; two adds to one cart at the same moment keep both; only what is for sale, at most 99; checked out with its form and removed; a bot's
  honeypot refused; a product's variants with prices and stock; carts gone after 30 days).
- `test/contract/client-types.test.ts` (in `pnpm typecheck`): the client package's types are `z.input` of each route's
  input and `z.output` of its answer. `test/contract/client-routes.test.ts` (Postgres, fake Mollie): the client's route
  functions and cart on the real routes, served as SHADE's account API serves them (idempotent answers kept by key):
  a product, an empty cart, a cart filled, a refused SKU and email with their fields, and a checkout whose answer is
  lost placing one order.
- `client/test/`: the client package's own tests (`pnpm test` in `client/`, a fake fetch and storage): the routes'
  addresses, query, body and idempotency key; the cart's state replaced on every change, its id kept and told as the
  starters keep it, heard from islands and other tabs; checkout's key reused through no answer, 5xx, 429 and a 409
  still running, new after a success, a refusal or a changed form; nothing touched on a server.
- `modules/commerce/e2e/site/shop.spec.ts` ("a customer buys from the shop and pays"), on the pages the website
  module's site seed made for the starters and the products' template this module's `e2e/site-seed.ts` adds
  (/winkel/<slug>, Add to cart bound to the slug): grid prices, axe; the mug added, the poster's large size chosen,
  the cart's id kept in the browser; the cart total with shipping and VAT, axe; checkout through a fake Mollie; the
  order page shows paid and the cart id is cleared; the order and stock in the admin API. "The cart adds the weight
  surcharge …": two large posters (2 kg each) ship for € 4,95, three for € 7,95; removed, the cart is empty.
- `modules/commerce/e2e/site/my-orders.spec.ts`, on `/account` (the website module's site seed puts My orders there):
  signed out it asks to sign in; Ann, signed in, sees her shipped order from the seed (placed as a guest), axe. Her
  order's page shows its PostNL tracking number linked to PostNL's tracking page, axe.
- The browser tests run against SHADE's test instance with commerce installed as a package (`pnpm test:e2e`,
  `pnpm test:site`; see [Its browser tests](https://docs.shadehq.dev/developers/plugins/sdk-and-tooling#its-browser-tests)).

**By design**: orders from before VAT was recorded show no VAT breakdown; there is nothing to show it from.

## Behaviour in detail

Facts the guide used to give, kept here for developers.

- The products data source's category setting is named `category`, not `filterCategory` like collection sources.
- Checkout needs an `Idempotency-Key` header of 8–128 printable characters; a retry with the same key returns the same
  order and payment page while it waits for payment, answers the order without a payment page once it is paid, and is
  refused if that attempt had failed. At checkout the tracked SKUs are locked in SKU
  order; a shortage is CONFLICT listing what is left. The order number is a sequence per UTC year taken inside the
  checkout transaction. Mollie's return address is `<site URL>/<order page>?order=<id>`. Shipping countries are
  the setting *Shipping countries* (`shippingCountries`, chosen from `SHIPPING_COUNTRY_CHOICES` in
  `shared/countries.ts`; by default the 14 of before), the same list the cart offers; VAT knows all 27 EU countries
  whichever are chosen, and a country outside the EU is an export at 0%. A cart shown for a country the shop does
  not ship to is worked out for its first shipping country. Missing terms with *Require accepting
  the terms*, or a text that is none of `termsTexts` (the setting, per language; `DEFAULT_TERMS_TEXTS` when empty),
  is VALIDATION on `terms`, and the shop's text is what is kept (security review S9), with SHADE's proof of it
  (`acceptedText` and `acceptTerms`, decision 0002 point 21.11: terms `checkout`, the order, goods, so 14 days of
  withdrawal from receipt); stock below reserved is VALIDATION; disallowed status changes are CONFLICT. The
  Shipped status is stored as `fulfilled`. During a refund the order and its payment stay locked from the check until
  the refund is recorded. Unpaid orders go after 90 days by the retention kind `commerce.unpaid-orders`. The
  reservation job is `commerce.release-reservations` (every minute, `releaseExpiredReservations`, at most 100 orders a run, the longest due first). VAT and shipping run
  the same code in the cart and at checkout (`server/vat.ts`, `shippingFor` in `shared/shipping.ts`; EU rules in `server/eu-vat.ts`).

## Licence

Apache-2.0, like SHADE: see `LICENSE` and `NOTICE`.

RG Digital made the name SHADE and its logo. See [BRAND.md](https://github.com/shadehq-dev/shade/blob/main/BRAND.md).
