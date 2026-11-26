import { pluginE2eConfig } from '@shadestack/e2e/plugin-config'

// The admin, against SHADE's test instance with this plugin installed as a package (SHADE's e2e/plugin-config.ts), and
// the website plugin (decision 0012), whose redirects follow the shop when it is switched off.
export default pluginE2eConfig(new URL('..', import.meta.url), { plugins: [new URL('../../payments', import.meta.url), new URL('../../website', import.meta.url)] })
