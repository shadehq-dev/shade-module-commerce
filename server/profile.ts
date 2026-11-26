import { ownedBy, parseInput, unauthorized, type PluginAccount, type ServiceContext } from '@shadestack/plugin-sdk/server'
import { MyProfileInput, type MyProfileAnswer } from '../shared/schema.ts'
import { commerceProfiles } from './commerce.sql.ts'

/*
 * A signed-in customer's delivery details, kept on their account (SHADE decision 0009 point 16: the plugin's profile
 * table, one row per account): the name and address a checkout fills in for them. SHADE finds, exports and erases the
 * row with the account. Orders keep their own copy as charged; changing the profile never changes an order.
 */

/** The signed-in account's delivery details, or null when they saved none. UNAUTHORIZED without an account. */
export async function myProfile(ctx: ServiceContext, account: PluginAccount | undefined): Promise<MyProfileAnswer> {
  const [row] = await ctx.db.select({ name: commerceProfiles.name, shippingAddress: commerceProfiles.shippingAddress })
    .from(commerceProfiles).where(ownedBy(commerceProfiles.accountId, account))
  return { profile: row ?? null }
}

/**
 * Saves the signed-in account's delivery details (name and an address in a country the shop ships to), replacing what
 * was there. UNAUTHORIZED without an account; VALIDATION for a malformed one.
 */
export async function saveMyProfile(ctx: ServiceContext, account: PluginAccount | undefined, raw: unknown): Promise<MyProfileAnswer> {
  if (!account?.id) throw unauthorized('Sign in first')
  const input = parseInput(MyProfileInput, raw)
  const values = { name: input.name, shippingAddress: input.shippingAddress, updatedAt: new Date() }
  await ctx.db.insert(commerceProfiles).values({ accountId: account.id, ...values })
    .onConflictDoUpdate({ target: commerceProfiles.accountId, set: values })
  return myProfile(ctx, account)
}

/** Forgets the signed-in account's delivery details. UNAUTHORIZED without an account. */
export async function deleteMyProfile(ctx: ServiceContext, account: PluginAccount | undefined): Promise<MyProfileAnswer> {
  await ctx.db.delete(commerceProfiles).where(ownedBy(commerceProfiles.accountId, account))
  return { profile: null }
}
