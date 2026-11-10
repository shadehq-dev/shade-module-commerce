import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { formatVatRate } from '../../shared/format.ts'

// The order screen's VAT line: the page passes the rate through formatVatRate (which adds the %), so the locale text
// must not add another one.
const locale = (file: string) => JSON.parse(readFileSync(new URL(`../../admin/locales/${file}`, import.meta.url), 'utf8')) as { commerce: { orders: { includingVat: string } } }

describe('the order screen VAT line', () => {
  it('shows a Dutch rate with a decimal comma and one % sign', () => {
    const text = locale('nl.json').commerce.orders.includingVat
    expect(text.replace('{rate}', formatVatRate(5.5, 'nl-NL'))).toBe('waarvan btw 5,5%')
  })

  it('shows an English rate with a decimal point and one % sign', () => {
    const text = locale('en.json').commerce.orders.includingVat
    expect(text.replace('{rate}', formatVatRate(5.5, 'en-GB'))).toBe('including VAT 5.5%')
  })
})
