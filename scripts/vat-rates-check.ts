import { EU_VAT_RATES_AS_OF } from '../server/eu-vat.ts'

/*
 * The VAT rate check before each commerce release (V1b, 16 November 2026), run by `pnpm package`: it says how old the
 * default rates are, for the release notes, and warns when they are older than 12 months. It warns only and asks
 * nothing outside: comparing the table with the European Commission's published rates is the releaser's step (README,
 * "Releasing it"). An instance never fetches rates (decision 0001).
 */

/** The warning when the default rates were checked more than 12 months before `today` (`YYYY-MM-DD`), else null. */
export function staleRatesWarning(asOf: string, today: string): string | null {
  const [year, month, day] = asOf.split('-').map(Number) as [number, number, number]
  const due = new Date(Date.UTC(year + 1, month - 1, day)).toISOString().slice(0, 10)
  return today > due
    ? `The default VAT rates (EU_VAT_RATES in server/eu-vat.ts) are as of ${asOf}, more than 12 months ago: compare them with the European Commission's "VAT rates in the EU" list, and update the table and EU_VAT_RATES_AS_OF in their own pull request first.`
    : null
}

if (import.meta.main) {
  console.log(`Default VAT rates as of ${EU_VAT_RATES_AS_OF} (for the release notes).`)
  const warning = staleRatesWarning(EU_VAT_RATES_AS_OF, new Date().toISOString().slice(0, 10))
  if (warning) console.warn(`\nWarning: ${warning}\n`)
}
