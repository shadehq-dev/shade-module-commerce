import { fileURLToPath } from 'node:url'
import { checkPluginTexts, validatePlugin } from '@shadestack/plugin-sdk/testing'
import { describe, expect, it } from 'vitest'
import commerce from '../plugin.ts'
import { SETTINGS_FIELDS } from '../shared/settings.ts'

describe('commerce manifest', () => {
  it('passes the loader checks', () => {
    expect(() => validatePlugin(commerce)).not.toThrow()
  })

  it('declares its four order events in emits, each sent to webhooks and marked personal, and lists none under webhooks', () => {
    expect(Object.keys(commerce.emits ?? {})).toEqual(['order.created', 'order.paid', 'order.cancelled', 'order.refunded'])
    for (const declaration of Object.values(commerce.emits ?? {})) expect(declaration).toMatchObject({ external: true, personal: true })
    expect(commerce.capabilities?.webhooks).toEqual({ need: 'optional' })
  })

  it('holds stock for 10 minutes by default while the customer pays (security review S2)', () => {
    expect(SETTINGS_FIELDS.find(field => field.name === 'reservationMinutes')).toMatchObject({ min: 5, max: 1440, defaultValue: 10 })
  })

  it('has its texts in English and Dutch: admin texts, labels of its collections, error messages', () => {
    expect(checkPluginTexts(commerce, fileURLToPath(new URL('..', import.meta.url)))).toEqual([])
  })
})
