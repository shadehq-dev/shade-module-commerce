import { pluginSiteE2eConfig } from '@shadestack/e2e/plugin-config'

// SHADE's built site with this plugin installed and e2e/site-seed.ts's content (SHADE's e2e/plugin-config.ts). Its pages are the website plugin's (decision 0013), installed first from the SHADE
// workspace's plugins/website, with its content.
export default pluginSiteE2eConfig(new URL('..', import.meta.url), {
  plugins: [new URL('../../payments', import.meta.url), new URL('../../website', import.meta.url)],
  // The payments plugin's Mollie answered by SHADE's stand-in for Mollie's API, so a whole purchase runs.
  standIns: { 'payments.mollie': 'mollie' }
})
