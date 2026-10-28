<picture><source media="(prefers-color-scheme: dark)" srcset=".github/brand/shade-logo-white.svg"><img src=".github/brand/shade-logo-ink.svg" alt="SHADE" height="40"></picture>

# Commerce

A SHADE plugin (`commerce`): products and categories as content, a product grid, cart and order status on the
website, checkout with stock reservations and payment through SHADE's payments service (Mollie's hosted checkout),
orders and stock in the admin, order confirmations by email. It uses SHADE only through `@shadestack/plugin-sdk`, and
works with SHADE `^0.1.0`.

## Working on it
In the SHADE workspace (`shade-workspace`, with this repository at `plugins/commerce`), `pnpm dev` loads it from its
folder as if it were installed: its routes, tables, collections, admin page, texts and blocks (in `astro dev` too).
Install the package and switch it on under *Plugins* in the admin; payments and email must be set up first.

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
pnpm package                                       # dist/commerce-<version>.shade-plugin.json
pnpm exec shade-plugin sign dist/commerce-<version>.shade-plugin.json --name <key name> --key <private key file>
```

An instance installs the signed package on its Plugins screen when it trusts the key (`SHADE_TRUSTED_PLUGIN_KEYS`).
The private key never goes in this repository. Raise `version` in `plugin.ts` and `package.json` for every release.

See *Writing a plugin* in the SHADE docs, and *Shop* for what it does.

## Licence

Apache-2.0, like SHADE: see `LICENSE` and `NOTICE`.

The name SHADE and its logo belong to RG Digital and are not covered by the licence: see [TRADEMARKS.md](https://github.com/shadehq-dev/shade/blob/main/TRADEMARKS.md).
