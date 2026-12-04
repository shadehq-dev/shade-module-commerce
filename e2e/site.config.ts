import { moduleSiteE2eConfig } from '@shadestack/e2e/module-config'

// SHADE's built site with this module installed and e2e/site-seed.ts's content (SHADE's e2e/module-config.ts). Its pages are the website module's (decision 0012), installed first from the SHADE
// workspace's modules/website, with its content.
export default moduleSiteE2eConfig(new URL('..', import.meta.url), {
  modules: [new URL('../../payments', import.meta.url), new URL('../../website', import.meta.url)],
  // The payments module's Mollie answered by SHADE's stand-in for Mollie's API, so a whole purchase runs.
  standIns: { 'payments.mollie': 'mollie' }
})
