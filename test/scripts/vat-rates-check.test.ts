import { describe, expect, it } from 'vitest'
import { staleRatesWarning } from '../../scripts/vat-rates-check.ts'

describe('the VAT rate check before a release (V1b)', () => {
  it('warns once the default rates are older than 12 months, and not before', () => {
    expect(staleRatesWarning('2026-01-01', '2026-11-16')).toBeNull()
    expect(staleRatesWarning('2026-01-01', '2027-01-01')).toBeNull()
    expect(staleRatesWarning('2026-01-01', '2027-01-02')).toContain('as of 2026-01-01, more than 12 months ago')
  })
})
