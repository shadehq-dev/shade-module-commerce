# 0001 — The shop's shipping rules

**Status: Accepted** (points accepted from 21 October 2026; moved from SHADE's records on 27 November 2026). Built. The shop's VAT, as core's tax part, stays in SHADE's [0002](https://github.com/shadehq-dev/shade/blob/main/docs/decisions/0002-what-belongs-in-core.md) point 25. Changes: [history](history/0001.md).

## Context
The shop's tax and shipping rules were one point of SHADE's records (old 0028, old 0029 and old 0030). The points
below were the shipping half of SHADE's [0002](https://github.com/shadehq-dev/shade/blob/main/docs/decisions/0002-what-belongs-in-core.md) point 25 (before 26
November 2026, 0018 point 9) until 27 November 2026, moved word for word and numbered from 1; SHADE's index maps them.
The VAT categories, rates, reverse charge, exports and the One-Stop-Shop split stay in core's point, as the business
layer's tax part.

## Decision
1. **Shipping follows the goods**: on an order with several rates, shipping and its VAT are split over the rates in
   proportion to the goods at each rate (the Dutch tax office's rule); shipping alone counts at the standard rate.
   With OSS, shipping follows the goods at the delivery country's rates; when reverse-charged, it goes without VAT in
   the same proportion as the goods. The shop ships to the countries in its *Shipping countries* setting
   (`shippingCountries`: EU countries and up to 8 export countries, each with an optional amount of its own; checkout
   refuses any other), and shipping is that country's amount or the shop's one amount. Free shipping from an amount (0 means never) still wins over any weight.
2. **Shipping by weight**: a weight per variant in grams with packaging (empty weighs nothing; a nullable
   `weight_grams` column on the variant tables); the parcel's weight is the sum of each line's weight × quantity. Up
   to 10 weight bands add a surcharge on top of the country's amount (or the shop's one amount); the heaviest band the
   parcel reaches counts, and below the lightest band nothing is added. Free shipping still wins: a shop that doesn't
   want that for heavy goods leaves the free-shipping amount at 0. Heavy orders are not split into several parcels: a
   shop that needs it sets a high band.

## Rejected alternatives
- **A country × weight grid** (old 0030): up to 140 amounts for what a base price per country plus weight bands gives
  roughly, as most carriers' rates do.

## Consequences
- Countries outside the shop's 14 (`SHIPPING_COUNTRIES`) are not offered.

## Revisit when
- A client needs a maximum weight per parcel, or heavy orders split into several parcels.
