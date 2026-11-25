import * as z from 'zod'

/*
 * Promotions (SH1): a discount the shop gives, automatically or with a code. What one says, as the admin and the
 * routes see it. The rules that apply them are in `server/pricing.ts`.
 * - `kind`: a percentage off (`percent`), an amount off the order (`amount`, split over its lines) or free shipping.
 * - `trigger`: `automatic` applies by itself while it runs; `code` only with one of its codes at checkout.
 * - `scope`: which products it is for: all, some categories or some SKUs. A minimum counts what those cost.
 * - A code promotion that `combines` adds to the automatic promotions; otherwise the customer gets the larger of the two.
 */

export const PROMOTION_KINDS = ['percent', 'amount', 'free-shipping'] as const
export type PromotionKind = typeof PROMOTION_KINDS[number]
export const PROMOTION_TRIGGERS = ['automatic', 'code'] as const
export type PromotionTrigger = typeof PROMOTION_TRIGGERS[number]
export const PROMOTION_SCOPES = ['all', 'categories', 'skus'] as const
export type PromotionScope = typeof PROMOTION_SCOPES[number]

/** What the pricing rules need of a promotion. */
export interface PromotionRule {
  id: string
  /** Shown to the customer in the cart and on the invoice ("Winter sale"). */
  name: string
  kind: PromotionKind
  trigger: PromotionTrigger
  /** 1 to 100, for `percent`. */
  percent: number | null
  /** For `amount`: cents off the order, including VAT. */
  amountCents: number | null
  scope: PromotionScope
  categoryIds: string[]
  skus: string[]
  /** What the products in scope must cost together (including VAT) before it applies. */
  minimumCents: number | null
  startsAt: Date
  /** Null: until it is ended. */
  endsAt: Date | null
  /** A code promotion adds to the automatic promotions. */
  combines: boolean
}

const MAX_SCOPE = 200

export const PromotionInput = z.strictObject({
  name: z.string().trim().min(1, { message: 'Give the promotion a name' }).max(80),
  kind: z.enum(PROMOTION_KINDS),
  trigger: z.enum(PROMOTION_TRIGGERS),
  percent: z.number().int().min(1).max(100).nullish(),
  amountCents: z.number().int().min(1).max(10_000_000).nullish(),
  scope: z.enum(PROMOTION_SCOPES).default('all'),
  categoryIds: z.array(z.uuid()).max(MAX_SCOPE).default([]),
  skus: z.array(z.string().trim().min(1).max(100)).max(MAX_SCOPE).default([]),
  minimumCents: z.number().int().min(0).max(100_000_000).nullish(),
  startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }).nullish(),
  combines: z.boolean().default(false)
}).superRefine((input, issues) => {
  if (input.kind === 'percent' && !input.percent) issues.addIssue({ code: 'custom', path: ['percent'], message: 'Give the percentage off' })
  if (input.kind === 'amount' && !input.amountCents) issues.addIssue({ code: 'custom', path: ['amountCents'], message: 'Give the amount off' })
  if (input.scope === 'categories' && !input.categoryIds.length) issues.addIssue({ code: 'custom', path: ['categoryIds'], message: 'Choose at least one category' })
  if (input.scope === 'skus' && !input.skus.length) issues.addIssue({ code: 'custom', path: ['skus'], message: 'Give at least one SKU' })
  if (input.endsAt && Date.parse(input.endsAt) <= Date.parse(input.startsAt)) issues.addIssue({ code: 'custom', path: ['endsAt'], message: 'It must end after it starts' })
})
export type PromotionInput = z.input<typeof PromotionInput>

/** Codes for a code promotion: one code that works `uses` times, or `count` codes that each work once. */
export const IssueCodesInput = z.strictObject({
  count: z.number().int().min(1).max(1000).default(1),
  /** How many times each code works: 1 for single-use codes. */
  uses: z.number().int().min(1).max(1_000_000).default(1),
  /** The code's own text instead of a random one (`SUMMER25`): one code. */
  text: z.string().trim().regex(/^[A-Za-z0-9]{4,32}$/, { message: 'A code of 4 to 32 letters and digits' }).optional()
}).refine(input => input.count === 1 || input.uses === 1, { message: 'Several codes each work once', path: ['uses'] })
  .refine(input => input.text === undefined || input.count === 1, { message: 'A code you choose is one code', path: ['count'] })
export type IssueCodesInput = z.input<typeof IssueCodesInput>

/** A promotion as the admin lists it. */
export interface Promotion extends Omit<PromotionRule, 'startsAt' | 'endsAt'> {
  startsAt: string
  endsAt: string | null
  /** `scheduled`, `running` or `ended`, now. */
  state: 'scheduled' | 'running' | 'ended'
  /** Orders that used it (any status), and the codes issued for it. */
  orders: number
  codesIssued: number
  createdAt: string
}

/** A promotion's state at `now`. */
export function promotionState(rule: Pick<PromotionRule, 'startsAt' | 'endsAt'>, now: Date): Promotion['state'] {
  if (rule.startsAt > now) return 'scheduled'
  return rule.endsAt && rule.endsAt <= now ? 'ended' : 'running'
}

/** A discount an order got, as the order keeps it. */
export interface OrderDiscount {
  name: string
  kind: PromotionKind
  /** The code typed, for a code promotion. */
  code: string | null
  /** Off the order, as charged (without VAT for a reverse-charge sale or an export). */
  amountCents: number
}
