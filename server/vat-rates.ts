import { and, eq } from 'drizzle-orm'
import { assertPluginAdmin, inTransaction, localParts, parseInput, readSiteSettings, recordAudit, teamMemberIdOf, validation, zonedInstant, type DbOrTx, type ServiceContext } from '@shadestack/plugin-sdk/server'
import type * as z from 'zod'
import { EU_COUNTRIES, isEuCountry, type EuCountry } from '../shared/countries.ts'
import { VatRateChange, type VatRatesView } from '../shared/schema.ts'
import { commerceVatRates } from './commerce.sql.ts'
import { EU_VAT_RATES, EU_VAT_RATES_AS_OF, VAT_KINDS, type VatKind, type VatRateTable } from './eu-vat.ts'

/*
 * The shop's own VAT rates (V1a, 16 November 2026): the defaults (`EU_VAT_RATES`, dated `EU_VAT_RATES_AS_OF`) unless
 * the shop set a rate of its own for a country and kind, now or from a date. A pending rate is in force from 00:00 on
 * its date in the site's time zone; the cart and checkout read the rates in force when they compute, so an order
 * placed just after midnight gets the new rate. Orders keep the rates they were charged: a change never touches one.
 */

type Row = typeof commerceVatRates.$inferSelect

/** When a pending rate's date starts: 00:00 that day in the site's time zone. */
export const startOfDate = (date: string, timeZone: string): Date => zonedInstant(date, '00:00', timeZone)

/** A row as it stands at `at`: a pending rate whose start has passed is the rate in force, and nothing is pending. */
function settled(row: Pick<Row, 'rate' | 'pendingRate' | 'pendingFrom'>, at: Date, timeZone: string) {
  if (row.pendingFrom !== null && row.pendingRate !== null && at >= startOfDate(row.pendingFrom, timeZone)) {
    return { rate: row.pendingRate, pendingRate: null, pendingFrom: null }
  }
  return { rate: row.rate, pendingRate: row.pendingRate, pendingFrom: row.pendingFrom }
}

/** The rates in force at `at`, from the shop's rows over the defaults. */
export function ratesInForce(rows: readonly Pick<Row, 'country' | 'kind' | 'rate' | 'pendingRate' | 'pendingFrom'>[], at: Date, timeZone: string): VatRateTable {
  const table = Object.fromEntries(EU_COUNTRIES.map(country => [country, { ...EU_VAT_RATES[country] }])) as Record<EuCountry, Record<VatKind, number>>
  for (const row of rows) {
    const rate = settled(row, at, timeZone).rate
    if (rate !== null && isEuCountry(row.country)) table[row.country][row.kind] = rate
  }
  return table
}

/** The rates the cart and checkout charge at `at` (no permission: what a cart shows is public). */
export async function vatRatesAt(db: DbOrTx, at: Date): Promise<VatRateTable> {
  const rows = await db.select().from(commerceVatRates)
  if (!rows.length) return EU_VAT_RATES
  return ratesInForce(rows, at, (await readSiteSettings(db)).timeZone)
}

/** The VAT rates panel: per country and kind the default, the shop's own rate in force (if any) and a pending one. */
export async function listVatRates(ctx: ServiceContext, now = new Date()): Promise<VatRatesView> {
  assertPluginAdmin(ctx)
  const [rows, { timeZone }] = await Promise.all([ctx.db.select().from(commerceVatRates), readSiteSettings(ctx.db)])
  return {
    asOf: EU_VAT_RATES_AS_OF,
    timeZone,
    today: localParts(now, timeZone).date,
    countries: EU_COUNTRIES.map(country => ({
      country,
      ...Object.fromEntries(VAT_KINDS.map((kind) => {
        const row = rows.find(entry => entry.country === country && entry.kind === kind)
        const state = row ? settled(row, now, timeZone) : { rate: null, pendingRate: null, pendingFrom: null }
        const fallback = EU_VAT_RATES[country][kind]
        return [kind, {
          default: fallback,
          own: state.rate,
          current: state.rate ?? fallback,
          pending: state.pendingRate !== null && state.pendingFrom !== null ? { rate: state.pendingRate, from: state.pendingFrom } : null
        }]
      }))
    })) as VatRatesView['countries']
  }
}

const percent = (rate: number) => `${rate}%`

/**
 * Changes a country's rate of one kind (plugin admins only, `plugins.manage`, like the shop's other settings):
 * `rate` sets the shop's own rate now (null: back to the default), `pending` sets the rate from a later date or takes
 * it away (null). Rates are 0–30 with at most one decimal. Each change is an audit entry naming the country, the kind
 * and the rates.
 */
export async function setVatRate(ctx: ServiceContext, input: z.input<typeof VatRateChange>, now = new Date()): Promise<VatRatesView> {
  assertPluginAdmin(ctx)
  const change = parseInput(VatRateChange, input)
  const { country, kind } = change
  const { timeZone } = await readSiteSettings(ctx.db)
  const today = localParts(now, timeZone).date
  if (change.pending && change.pending.from <= today) {
    throw validation('Invalid input', [{ path: 'pending.from', message: 'Start after today; a rate from today is set without a date' }])
  }
  const fallback = EU_VAT_RATES[country][kind]

  await inTransaction(ctx, async ({ db: tx }) => {
    const [row] = await tx.select().from(commerceVatRates).where(and(eq(commerceVatRates.country, country), eq(commerceVatRates.kind, kind))).for('update')
    const before = row ? settled(row, now, timeZone) : { rate: null, pendingRate: null, pendingFrom: null }
    const after = { ...before }
    const said: string[] = []
    if (change.rate !== undefined) {
      after.rate = change.rate === fallback ? null : change.rate
      said.push(change.rate === null ? `back to the default ${percent(fallback)}` : `${percent(before.rate ?? fallback)} → ${percent(change.rate)}`)
    }
    if (change.pending !== undefined) {
      after.pendingRate = change.pending?.rate ?? null
      after.pendingFrom = change.pending?.from ?? null
      said.push(change.pending ? `${percent(change.pending.rate)} from ${change.pending.from}` : `pending ${percent(before.pendingRate ?? 0)} from ${before.pendingFrom ?? '?'} taken away`)
    }
    if (after.rate === null && after.pendingRate === null) {
      await tx.delete(commerceVatRates).where(and(eq(commerceVatRates.country, country), eq(commerceVatRates.kind, kind)))
    } else {
      const values = { ...after, updatedAt: now, updatedBy: teamMemberIdOf(ctx) }
      await tx.insert(commerceVatRates).values({ country, kind, ...values }).onConflictDoUpdate({ target: [commerceVatRates.country, commerceVatRates.kind], set: values })
    }
    await recordAudit(tx, ctx, {
      action: 'commerce.vat-rates.update',
      targetType: 'commerce-vat-rate',
      targetId: `${country}-${kind}`,
      summary: `VAT rate ${country} ${kind}: ${said.join('; ')}`,
      meta: { country, kind, rate: after.rate ?? fallback, ...(after.pendingFrom ? { pendingRate: after.pendingRate, pendingFrom: after.pendingFrom } : {}) }
    })
  })
  return listVatRates(ctx, now)
}
