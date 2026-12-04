import { money, type Money } from '@shadestack/module-sdk/shared'

/*
 * The shop's money (decision 0002 point 25): amounts are integer cents of one currency, stored as plain integers in the
 * `…Cents` columns and worked with as the SDK's money amounts (`Money`), so arithmetic is exact, rounds half-up and cannot mix
 * currencies. The shop sells in euro only.
 */
export const SHOP_CURRENCY = 'EUR'

/** Cents as the shop's money. */
export const eur = (cents: number): Money => money(cents, SHOP_CURRENCY)
