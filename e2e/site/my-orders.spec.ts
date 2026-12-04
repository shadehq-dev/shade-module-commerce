import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { expectAccessible } from '@shadestack/e2e/a11y'
import { PREVIEW_FILE } from '@shadestack/e2e/site-paths'
import { ANNS_ORDER } from '../site-seed.ts'

/*
 * A visitor's own orders on SHADE's built site (the Features page's "orders of their own"), with e2e/site-seed.ts's
 * shipped order that Ann placed as a guest. She signs in on the site's account page, where the website module's site
 * seed also puts this module's My orders starter. Run with `pnpm test:site` after building SHADE.
 */

const { visitor } = JSON.parse(readFileSync(PREVIEW_FILE, 'utf8')) as { visitor: { email: string, password: string } }

// SHADE's site tests switch a consent banner on; this visitor has chosen already.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('shade-consent', JSON.stringify({ asked: ['test-consent.embed'], granted: [], at: new Date().toISOString() })))
})

test('signed out, the account page asks to sign in; signed in, it lists the visitor\'s own orders', async ({ page }) => {
  expect(visitor.email.toLowerCase()).toBe(ANNS_ORDER.email)
  await page.goto('/account')
  await expect(page.getByText('Meld je aan om je bestellingen te zien.')).toBeVisible()

  const form = page.getByRole('main')
  await form.getByLabel('E-mail').fill(visitor.email)
  await form.getByLabel('Wachtwoord').fill(visitor.password)
  await form.getByRole('button', { name: 'Inloggen' }).click()
  await expect(page.getByText('Ingelogd als')).toBeVisible()

  const order = page.getByRole('listitem').filter({ hasText: ANNS_ORDER.number })
  await expect(order).toContainText('Verzonden')
  await expect(order).toContainText('€ 17,45')
  await expect(page.getByText('Meld je aan om je bestellingen te zien.')).toBeHidden()
  await expectAccessible(page)
})

test('the order page of a shipped order shows its carrier, with the tracking number linked to the carrier\'s page (SH3)', async ({ page }) => {
  await page.addInitScript(id => localStorage.setItem('shade.kept.order', JSON.stringify(id)), ANNS_ORDER.id)
  await page.goto('/commerce-order-status')
  const state = page.getByRole('status')
  await expect(state).toContainText('Verzonden met PostNL, trackingnummer 3SVBLD0000042')
  await expect(state.getByRole('link', { name: '3SVBLD0000042' })).toHaveAttribute('href', 'https://jouw.postnl.nl/track-and-trace/3SVBLD0000042-NL-1011AA')
  await expectAccessible(page)
})
